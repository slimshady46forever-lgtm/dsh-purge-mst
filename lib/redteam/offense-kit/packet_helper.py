#!/usr/bin/env python3
"""Scapy helper for the DSH Purge Offense Kit.

Modes:
  interfaces  list capture interfaces
  capture     live sniff + deep decode + signature rules -> JSONL
  read        decode a pcap/pcapng or captured JSONL -> JSONL summary
  forge       build a packet from layers or a template and transmit it
  rewrite     mutate captured packets, recompute checksums, write/send

The helper deliberately performs no target allow/deny checks. The Node side
passes an explicit request; JSON is written to stdout and diagnostics to stderr.
"""
from __future__ import annotations

import base64
import binascii
import datetime as _dt
import json
import os
import re
import socket
import sys
import time
import traceback
from collections import Counter, defaultdict

try:
    from scapy.all import (
        ARP, DNS, DNSQR, DNSRR, Ether, ICMP, IP, IPv6, Raw, TCP, UDP,
        PcapReader, PcapNgReader, conf, get_if_list, rdpcap, send, sendp,
        sniff, sr, sr1, wrpcap, wrpcapng,
    )
except Exception as exc:  # pragma: no cover - surfaced to the agent as JSON
    print(json.dumps({"ok": False, "error": "scapy import failed: " + str(exc)}))
    sys.exit(0)

try:
    from scapy.arch.windows import get_windows_if_list
except Exception:
    get_windows_if_list = None


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _printable(data: bytes, limit: int = 4096) -> str:
    chunk = data[:limit]
    text = chunk.decode("latin1", "replace")
    return "".join(ch if (ch in "\r\n\t" or 32 <= ord(ch) < 127) else "." for ch in text)


def _layer_names(pkt) -> list[str]:
    ignore = {"NoPayload", "Padding", "Raw", "CookedLinux", "CookedLinuxV2", "Loopback"}
    out = []
    layer = pkt
    seen = set()
    while layer is not None:
        name = layer.__class__.__name__
        if name == "NoPayload":
            break
        if name not in ignore and name not in seen:
            seen.add(name)
            out.append(name)
        payload = getattr(layer, "payload", None)
        if payload is None or payload is layer:
            break
        layer = payload
    return out


def _tls_sni(data: bytes):
    try:
        if len(data) < 9 or data[0] != 0x16 or data[1] != 0x03:
            return None
        record_len = int.from_bytes(data[3:5], "big")
        hs = data[5:5 + record_len]
        if len(hs) < 4 or hs[0] != 1:
            return None
        pos = 4 + 2 + 32
        if pos >= len(hs):
            return None
        pos += 1 + hs[pos]
        if pos + 2 > len(hs):
            return None
        cipher_len = int.from_bytes(hs[pos:pos + 2], "big")
        pos += 2 + cipher_len
        if pos >= len(hs):
            return None
        pos += 1 + hs[pos]
        if pos + 2 > len(hs):
            return None
        ext_len = int.from_bytes(hs[pos:pos + 2], "big")
        pos += 2
        end = min(len(hs), pos + ext_len)
        while pos + 4 <= end:
            etype = int.from_bytes(hs[pos:pos + 2], "big")
            elen = int.from_bytes(hs[pos + 2:pos + 4], "big")
            pos += 4
            ext = hs[pos:pos + elen]
            pos += elen
            if etype == 0 and len(ext) >= 5:
                # server_name_list length(2), name_type(1), name_length(2), name
                p = 2
                while p + 3 <= len(ext):
                    ntype = ext[p]
                    nlen = int.from_bytes(ext[p + 1:p + 3], "big")
                    name = ext[p + 3:p + 3 + nlen]
                    if ntype == 0:
                        return name.decode("idna", "replace")
                    p += 3 + nlen
        return None
    except Exception:
        return None


def _parse_http(payload: bytes):
    if not payload:
        return None
    head = payload[:65536].split(b"\r\n\r\n", 1)[0]
    first = head.split(b"\r\n", 1)[0].decode("latin1", "replace")
    is_req = bool(re.match(r"^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT) ", first))
    is_res = bool(re.match(r"^HTTP/\d(?:\.\d)? \d{3}", first))
    if not is_req and not is_res:
        return None
    headers = {}
    for line in head.split(b"\r\n")[1:]:
        if b":" not in line:
            continue
        k, v = line.split(b":", 1)
        headers[k.decode("latin1", "replace").strip().lower()] = v.decode("latin1", "replace").strip()
    return {"kind": "request" if is_req else "response", "first_line": first, "headers": headers}


def _extract_fields(pkt):
    src = dst = None
    proto = None
    sport = dport = None
    ip = None
    if pkt.haslayer(IP):
        ip = pkt[IP]
        src, dst, proto = ip.src, ip.dst, int(ip.proto)
    elif pkt.haslayer(IPv6):
        ip6 = pkt[IPv6]
        src, dst = ip6.src, ip6.dst
        proto = int(getattr(ip6, "nh", 0) or getattr(ip6, "payload", None).__class__.__name__.lower() == "tcp" and 6 or 0)
    elif pkt.haslayer(ARP):
        arp = pkt[ARP]
        src, dst = arp.psrc, arp.pdst
        proto = "ARP"
    if pkt.haslayer(TCP):
        src = src or pkt[TCP].underlayer.src
        dst = dst or pkt[TCP].underlayer.dst
        sport, dport, proto = int(pkt[TCP].sport), int(pkt[TCP].dport), 6
    elif pkt.haslayer(UDP):
        src = src or pkt[UDP].underlayer.src
        dst = dst or pkt[UDP].underlayer.dst
        sport, dport, proto = int(pkt[UDP].sport), int(pkt[UDP].dport), 17
    elif pkt.haslayer(ICMP):
        proto = 1
    if src is None and pkt.haslayer(Ether):
        src, dst = pkt[Ether].src, pkt[Ether].dst
    return src, dst, proto, sport, dport


def _extract_payload(pkt) -> bytes:
    chunks = []
    layer = pkt
    while layer is not None:
        if layer.__class__.__name__ == "Raw":
            load = getattr(layer, "load", b"")
            chunks.append(bytes(load) if isinstance(load, (bytes, bytearray)) else str(load).encode("latin1", "replace"))
        payload = getattr(layer, "payload", None)
        if payload is None or payload.__class__.__name__ == "NoPayload":
            break
        layer = payload
    return b"".join(chunks)


def summarize_packet(pkt, index=0, max_payload=4096, include_raw=True):
    raw = bytes(pkt)
    ts = float(getattr(pkt, "time", time.time()))
    src, dst, proto, sport, dport = _extract_fields(pkt)
    payload = _extract_payload(pkt)
    rec = {
        "index": index,
        "timestamp": ts,
        "time": _dt.datetime.fromtimestamp(ts, _dt.timezone.utc).isoformat(),
        "length": len(raw),
        "summary": pkt.summary(),
        "layers": _layer_names(pkt),
        "src": src,
        "dst": dst,
        "proto": proto,
        "sport": sport,
        "dport": dport,
        "payload_length": len(payload),
        "payload_preview": _printable(payload, max_payload),
        "payload_hex_prefix": payload[:256].hex(),
    }
    if include_raw:
        rec["raw_b64"] = _b64(raw)
    if pkt.haslayer(DNS):
        dns = pkt[DNS]
        rec["dns"] = {
            "id": int(dns.id), "qr": int(dns.qr), "opcode": int(dns.opcode), "rcode": int(dns.rcode),
            "questions": [], "answers": [],
        }
        qd = dns.qd
        while qd is not None and getattr(qd, "qname", None) is not None and len(rec["dns"]["questions"]) < 32:
            rec["dns"]["questions"].append({"qname": qd.qname.decode("idna", "replace") if isinstance(qd.qname, bytes) else str(qd.qname), "qtype": int(qd.qtype)})
            qd = getattr(qd, "payload", None)
            if qd is not None and qd.__class__.__name__ in ("NoPayload",):
                break
            if qd is not None and not hasattr(qd, "qname"):
                break
        an = dns.an
        while an is not None and hasattr(an, "rrname") and len(rec["dns"]["answers"]) < 64:
            rec["dns"]["answers"].append({
                "name": an.rrname.decode("idna", "replace") if isinstance(an.rrname, bytes) else str(an.rrname),
                "type": int(an.type), "ttl": int(an.ttl),
                "rdata": str(getattr(an, "rdata", "")),
            })
            an = getattr(an, "payload", None)
            if an is not None and an.__class__.__name__ == "NoPayload":
                break
    if pkt.haslayer(TCP) and payload:
        http = _parse_http(payload)
        if http:
            rec["http"] = http
        sni = _tls_sni(payload)
        if sni:
            rec["tls"] = {"sni": sni}
    return rec


class Analyzer:
    def __init__(self, rules=None, max_payload=4096):
        self.records = []
        self.protocols = Counter()
        self.conversations = Counter()
        self.dns_questions = Counter()
        self.dns_answers = Counter()
        self.http_hosts = Counter()
        self.http_agents = Counter()
        self.tls_sni = Counter()
        self.rule_hits = []
        self.total_bytes = 0
        self.rule_errors = []
        self.rules = []
        for raw in rules or []:
            try:
                if not isinstance(raw, dict) or not raw.get("pattern"):
                    continue
                self.rules.append({
                    "name": str(raw.get("name") or f"rule-{len(self.rules) + 1}"),
                    "scope": str(raw.get("scope") or "payload").lower(),
                    "severity": str(raw.get("severity") or "info"),
                    "regex": re.compile(str(raw["pattern"]), re.I if raw.get("ignore_case", True) else 0),
                })
            except Exception as exc:
                self.rule_errors.append({"rule": raw.get("name") if isinstance(raw, dict) else None, "error": str(exc)})
        self.max_payload = max_payload

    def add_packet(self, pkt, index):
        rec = summarize_packet(pkt, index, self.max_payload)
        self._add_record(rec, full_payload=_extract_payload(pkt))
        return rec

    def add_existing(self, rec):
        rec = dict(rec)
        rec.setdefault("index", len(self.records))
        self._add_record(rec, full_payload=None)
        return rec

    def _match_rules(self, index, rec, full_payload):
        if not self.rules:
            return []
        payload_bytes = full_payload if full_payload is not None else rec.get("payload_preview", "").encode("latin1", "replace")
        payload_text = payload_bytes.decode("latin1", "replace")
        summary = str(rec.get("summary", ""))
        raw_hex = None
        hits = []
        for rule in self.rules:
            candidates = []
            scope = rule["scope"]
            if scope in ("payload", "all", "any"):
                candidates.append(("payload", payload_text))
            if scope in ("summary", "all", "any"):
                candidates.append(("summary", summary))
            if scope in ("hex", "raw"):
                if raw_hex is None:
                    raw = base64.b64decode(rec["raw_b64"]) if rec.get("raw_b64") else payload_bytes
                    raw_hex = raw.hex()
                candidates.append(("hex", raw_hex))
            for field, text in candidates:
                m = rule["regex"].search(text)
                if m:
                    start = max(0, m.start() - 40)
                    evidence = text[start:m.end() + 80].replace("\n", " ").replace("\r", " ")
                    hit = {
                        "rule": rule["name"], "severity": rule["severity"], "scope": field,
                        "packet_index": index, "match": m.group(0)[:256], "evidence": evidence[:400],
                        "src": rec.get("src"), "dst": rec.get("dst"),
                    }
                    hits.append(hit)
                    if len(self.rule_hits) < 10000:
                        self.rule_hits.append(hit)
                    break
        return hits

    def _add_record(self, rec, full_payload):
        self.total_bytes += int(rec.get("length", 0) or 0)
        for name in rec.get("layers", []):
            self.protocols[name] += 1
        proto = rec.get("proto")
        pname = {6: "TCP", 17: "UDP", 1: "ICMP"}.get(proto, str(proto) if proto is not None else "OTHER")
        if rec.get("sport") is not None and rec.get("dport") is not None:
            left = f"{rec.get('src')}:{rec.get('sport')}"
            right = f"{rec.get('dst')}:{rec.get('dport')}"
            rev_left = f"{rec.get('dst')}:{rec.get('dport')}"
            rev_right = f"{rec.get('src')}:{rec.get('sport')}"
            key = f"{pname} {left} -> {right}" if left <= right else f"{pname} {rev_left} -> {rev_right}"
            self.conversations[key] += 1
        elif rec.get("src") or rec.get("dst"):
            self.conversations[f"{pname} {rec.get('src')} -> {rec.get('dst')}"] += 1
        dns = rec.get("dns") or {}
        for q in dns.get("questions", []) or []:
            self.dns_questions[str(q.get("qname", ""))] += 1
        for a in dns.get("answers", []) or []:
            self.dns_answers[str(a.get("name", ""))] += 1
        http = rec.get("http") or {}
        if http:
            h = http.get("headers") or {}
            if h.get("host"):
                self.http_hosts[h["host"]] += 1
            if h.get("user-agent"):
                self.http_agents[h["user-agent"]] += 1
        if (rec.get("tls") or {}).get("sni"):
            self.tls_sni[rec["tls"]["sni"]] += 1
        rec["rule_hits"] = self._match_rules(rec.get("index", len(self.records)), rec, full_payload)
        self.records.append(rec)

    def summary(self, max_list=30):
        return {
            "packets": len(self.records),
            "total_bytes": self.total_bytes,
            "protocols": dict(self.protocols.most_common(max_list)),
            "conversations": [{"flow": k, "packets": v} for k, v in self.conversations.most_common(max_list)],
            "dns_questions": [{"qname": k, "count": v} for k, v in self.dns_questions.most_common(max_list)],
            "dns_answers": [{"name": k, "count": v} for k, v in self.dns_answers.most_common(max_list)],
            "http_hosts": [{"host": k, "count": v} for k, v in self.http_hosts.most_common(max_list)],
            "http_user_agents": [{"user_agent": k, "count": v} for k, v in self.http_agents.most_common(max_list)],
            "tls_sni": [{"sni": k, "count": v} for k, v in self.tls_sni.most_common(max_list)],
            "rule_hit_count": len(self.rule_hits),
            "rule_hits": self.rule_hits[:500],
            "rule_errors": self.rule_errors,
        }


def _write_jsonl(path, records):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        for rec in records:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")


def _read_jsonl_packets(path):
    packets = []
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except Exception:
                continue
            if rec.get("type") in ("meta", "result") or not rec.get("raw_b64"):
                continue
            raw = base64.b64decode(rec["raw_b64"])
            try:
                pkt = Ether(raw)
            except Exception:
                pkt = IP(raw)
            packets.append((pkt, rec))
    return packets


def mode_interfaces(_):
    rows = []
    try:
        if sys.platform.startswith("linux"):
            import psutil

            stats = psutil.net_if_stats()
            for name, entries in psutil.net_if_addrs().items():
                mac = None
                ips = []
                for entry in entries:
                    if entry.family == psutil.AF_LINK and entry.address:
                        mac = entry.address.lower()
                    elif entry.family in (socket.AF_INET, socket.AF_INET6):
                        ips.append(str(entry.address).split("%")[0])
                rows.append({
                    "name": name, "description": name, "guid": None, "mac": mac,
                    "ips": ips, "up": bool(stats[name].isup) if name in stats else False,
                })
        elif get_windows_if_list:
            for item in get_windows_if_list():
                rows.append({
                    "name": item.get("name"), "description": item.get("description"),
                    "guid": item.get("guid"), "mac": item.get("mac"),
                    "ips": item.get("ips", []),
                })
        else:
            for name in get_if_list():
                rows.append({"name": name})
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": True, "backend": "wsl2", "default_iface": str(conf.iface), "interfaces": rows}


def mode_capture(spec):
    iface = spec.get("iface") or None
    bpf = spec.get("filter") or None
    count = int(spec.get("count", 50))
    timeout = float(spec.get("timeout_sec", 10))
    out = spec.get("out")
    if not out:
        raise ValueError("out is required for capture")
    analyzer = Analyzer(spec.get("rules") or [], int(spec.get("max_payload", 4096)))
    started = time.time()
    packets = sniff(iface=iface, filter=bpf, count=count, timeout=timeout, store=True)
    records = []
    for i, pkt in enumerate(packets):
        rec = analyzer.add_packet(pkt, i)
        records.append(rec)
    _write_jsonl(out, records)
    summary = analyzer.summary()
    summary.update({
        "ok": True, "mode": "capture", "iface": str(iface or conf.iface), "bpf": bpf,
        "requested_count": count, "timeout_sec": timeout, "duration_ms": int((time.time() - started) * 1000),
        "output_file": out, "output_format": "JSONL",
        "note": "Each record includes raw_b64 for later rewrite/replay and a decoded payload preview.",
    })
    return summary


def _reader_for(path):
    low = path.lower()
    if low.endswith(".pcapng"):
        return PcapNgReader(path)
    return PcapReader(path)


def mode_read(spec):
    inp = spec.get("input")
    if not inp or not os.path.exists(inp):
        raise FileNotFoundError("input capture not found: " + str(inp))
    out = spec.get("out") or os.path.splitext(inp)[0] + ".decoded.jsonl"
    analyzer = Analyzer(spec.get("rules") or [], int(spec.get("max_payload", 4096)))
    low = inp.lower()
    records = []
    if low.endswith(".jsonl") or low.endswith(".ndjson"):
        with open(inp, "r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except Exception:
                    continue
                if rec.get("type") in ("meta", "result") or not rec.get("summary"):
                    continue
                saved = analyzer.add_existing(rec)
                records.append(saved)
    else:
        reader = _reader_for(inp)
        try:
            for i, pkt in enumerate(reader):
                saved = analyzer.add_packet(pkt, i)
                records.append(saved)
        finally:
            try:
                reader.close()
            except Exception:
                pass
    _write_jsonl(out, records)
    summary = analyzer.summary()
    summary.update({
        "ok": True, "mode": "read", "input_file": inp, "output_file": out,
        "output_format": "JSONL", "sample_packets": records[:int(spec.get("sample", 8))],
    })
    return summary


def _bytes_from_fields(fields):
    if "load_hex" in fields:
        return bytes.fromhex(str(fields["load_hex"]).replace(" ", ""))
    if "load_text" in fields:
        return str(fields["load_text"]).encode("utf-8")
    if "load" in fields:
        value = fields["load"]
        return value if isinstance(value, (bytes, bytearray)) else str(value).encode("utf-8")
    return b""


def _build_from_layers(layers):
    pkt = None
    for row in layers or []:
        name = str(row.get("name") or row.get("layer") or "").strip()
        fields = dict(row.get("fields") or {})
        if not name:
            raise ValueError("layer name is required")
        if name == "Raw":
            layer = Raw(load=_bytes_from_fields(fields))
        else:
            cls = getattr(__import__("scapy.all", fromlist=[name]), name, None)
            if cls is None or not isinstance(cls, type):
                raise ValueError("unknown Scapy layer: " + name)
            if "load" in fields or "load_text" in fields or "load_hex" in fields:
                load = _bytes_from_fields(fields)
                for k in ("load", "load_text", "load_hex"):
                    fields.pop(k, None)
                layer = cls(**fields) / Raw(load=load)
            else:
                layer = cls(**fields)
        pkt = layer if pkt is None else pkt / layer
    if pkt is None:
        raise ValueError("layers is empty")
    return pkt


def _template_packet(spec):
    t = str(spec.get("template") or "").lower()
    f = dict(spec.get("fields") or {})
    dst = f.get("dst") or f.get("target") or "127.0.0.1"
    src = f.get("src")
    sport = int(f.get("sport") or f.get("sport_random") and 1024 or 40000)
    dport = int(f.get("dport") or 80)
    load = _bytes_from_fields(f) if any(k in f for k in ("load", "load_text", "load_hex")) else b""
    ip_kwargs = {"dst": dst}
    if src:
        ip_kwargs["src"] = src
    if f.get("ttl") is not None:
        ip_kwargs["ttl"] = int(f["ttl"])
    if f.get("id") is not None:
        ip_kwargs["id"] = int(f["id"])
    if t == "syn":
        return IP(**ip_kwargs) / TCP(sport=sport, dport=dport, flags=f.get("flags", "S"), seq=int(f.get("seq") or 0) & 0xffffffff or 12345)
    if t == "tcp":
        tcp = TCP(sport=sport, dport=dport, flags=f.get("flags", "PA"), seq=int(f.get("seq") or 1000), ack=int(f.get("ack") or 0))
        pkt = IP(**ip_kwargs) / tcp
        return pkt / Raw(load=load) if load else pkt
    if t == "udp":
        pkt = IP(**ip_kwargs) / UDP(sport=sport, dport=dport)
        return pkt / Raw(load=load) if load else pkt
    if t == "icmp":
        pkt = IP(**ip_kwargs) / ICMP()
        return pkt / Raw(load=load) if load else pkt
    if t == "arp":
        eth = Ether(dst=f.get("ether_dst", "ff:ff:ff:ff:ff:ff"))
        if f.get("ether_src"):
            eth.src = f["ether_src"]
        return eth / ARP(op=int(f.get("op", 1)), psrc=src or "0.0.0.0", pdst=dst)
    if t == "dns-query":
        qname = f.get("qname") or f.get("name") or "example.com"
        qtype = f.get("qtype") or "A"
        if isinstance(qtype, str) and qtype.isdigit():
            qtype = int(qtype)
        if f.get("ether_src") or f.get("ether_dst"):
            eth = Ether(src=f.get("ether_src"), dst=f.get("ether_dst") or "ff:ff:ff:ff:ff:ff")
            return eth / IP(**ip_kwargs) / UDP(sport=sport, dport=int(f.get("dport") or 53)) / DNS(rd=1, qd=DNSQR(qname=qname, qtype=qtype))
        return IP(**ip_kwargs) / UDP(sport=sport, dport=int(f.get("dport") or 53)) / DNS(rd=1, qd=DNSQR(qname=qname, qtype=qtype))
    if t == "http-request":
        host = f.get("host") or dst
        path = f.get("path") or "/"
        method = f.get("method") or "GET"
        headers = f.get("headers") or {"Host": host, "User-Agent": "Mozilla/5.0", "Connection": "close"}
        request = f.get("request")
        if not request:
            request = f"{method} {path} HTTP/1.1\r\n" + "".join(f"{k}: {v}\r\n" for k, v in headers.items()) + "\r\n"
        if isinstance(request, str):
            request = request.encode("utf-8")
        pkt = IP(**ip_kwargs) / TCP(sport=sport, dport=int(f.get("dport") or 80), flags="PA", seq=int(f.get("seq") or 1000), ack=int(f.get("ack") or 0))
        return pkt / Raw(load=request)
    raise ValueError("unknown packet template: " + t)


def mode_forge(spec):
    if spec.get("layers"):
        pkt = _build_from_layers(spec["layers"])
    elif spec.get("template"):
        pkt = _template_packet(spec)
    else:
        raise ValueError("provide layers or template")
    if spec.get("timestamp") is not None:
        pkt.time = float(spec["timestamp"])
    count = max(1, int(spec.get("count", 1)))
    inter = max(0.0, float(spec.get("inter_ms", 0)) / 1000.0)
    iface = spec.get("iface") or None
    send_mode = str(spec.get("send_mode") or "l3").lower()
    timeout = float(spec.get("timeout_sec", 2))
    answered = None
    if send_mode == "dry_run":
        pass
    elif send_mode == "l2":
        sendp(pkt, count=count, inter=inter, iface=iface, verbose=False)
    elif send_mode == "sr1":
        ans = sr1(pkt, timeout=timeout, iface=iface, verbose=False)
        answered = summarize_packet(ans, 0, include_raw=False) if ans is not None else None
    elif send_mode == "sr":
        ans, unans = sr(pkt, timeout=timeout, iface=iface, verbose=False)
        answered = {"answered": [summarize_packet(p, i, include_raw=False) for i, p in enumerate(ans)], "unanswered": len(unans)}
    else:
        send(pkt, count=count, inter=inter, iface=iface, verbose=False)
    out_pcap = spec.get("output_pcap")
    if out_pcap:
        os.makedirs(os.path.dirname(os.path.abspath(out_pcap)), exist_ok=True)
        wrpcap(out_pcap, [pkt])
    summary = summarize_packet(pkt, 0, int(spec.get("max_payload", 4096)), include_raw=False)
    src, dst, _proto, sport, dport = _extract_fields(pkt)
    return {
        "ok": True, "mode": "forge", "send_mode": send_mode, "count": count, "inter_ms": int(inter * 1000),
        "iface": str(iface or conf.iface), "packet": summary, "answered": answered,
        "output_pcap": out_pcap,
    }


def _read_packets_for_rewrite(path):
    low = path.lower()
    if low.endswith(".jsonl") or low.endswith(".ndjson"):
        return [pkt for pkt, _rec in _read_jsonl_packets(path)]
    return list(rdpcap(path))


def _iter_layers(pkt):
    layer = pkt
    while layer is not None and layer.__class__.__name__ != "NoPayload":
        yield layer
        layer = getattr(layer, "payload", None)


def _rewrite_layer_bytes(data: bytes, rule):
    if rule.get("find_hex") is not None:
        old = bytes.fromhex(str(rule["find_hex"]).replace(" ", ""))
        new = bytes.fromhex(str(rule.get("replace_hex", "")).replace(" ", ""))
        return data.replace(old, new), data != data.replace(old, new)
    old_text = str(rule.get("find", ""))
    new_text = str(rule.get("replace", ""))
    encoding = str(rule.get("encoding") or "utf-8")
    old = old_text.encode(encoding, "replace")
    new = new_text.encode(encoding, "replace")
    if str(rule.get("mode") or "literal").lower() == "regex":
        pattern = re.compile(old, re.S)
        modified, n = pattern.subn(new, data)
        return modified, n > 0
    modified = data.replace(old, new)
    return modified, modified != data


def _rewrite_packet(pkt, rules, counters):
    changed = False
    touched = set()
    for rule in rules:
        target_layer = str(rule.get("layer") or "Raw")
        field = str(rule.get("field") or ("load" if target_layer == "Raw" else ""))
        for layer in list(_iter_layers(pkt)):
            lname = layer.__class__.__name__
            if lname != target_layer:
                continue
            if lname == "Raw" or field in ("load", "bytes"):
                data = bytes(getattr(layer, "load", b""))
                new, did = _rewrite_layer_bytes(data, rule)
                if did:
                    layer.load = new
                    changed = True
                    touched.add(lname)
            elif field:
                old = getattr(layer, field, None)
                if old is None:
                    continue
                text = str(old)
                finder = str(rule.get("find", ""))
                repl = str(rule.get("replace", ""))
                if rule.get("mode") == "regex":
                    new_text, n = re.subn(str(rule.get("find", "")), repl, text)
                    did = n > 0
                else:
                    did = finder in text
                    new_text = text.replace(finder, repl) if did else text
                if did:
                    if isinstance(old, int):
                        setattr(layer, field, int(new_text, 0))
                    else:
                        setattr(layer, field, new_text)
                    changed = True
                    touched.add(lname)
    if changed:
        for layer in list(_iter_layers(pkt)):
            lname = layer.__class__.__name__
            if lname in ("IP", "TCP", "UDP", "ICMP"):
                try:
                    del layer.chksum
                except Exception:
                    pass
            if lname == "IP":
                try:
                    del layer.len
                except Exception:
                    pass
            if lname == "IPv6":
                try:
                    del layer.plen
                except Exception:
                    pass
            if lname == "UDP":
                try:
                    del layer.len
                except Exception:
                    pass
        # Force lazy checksum/length recalculation before serialization.
        try:
            bytes(pkt)
        except Exception:
            pass
        for name in touched:
            counters["touched_layers"][name] += 1
    return changed


def mode_rewrite(spec):
    inp = spec.get("input")
    if not inp or not os.path.exists(inp):
        raise FileNotFoundError("input capture not found: " + str(inp))
    out = spec.get("output_file") or os.path.splitext(inp)[0] + ".rewritten.pcap"
    rules = spec.get("rules") or []
    if not rules:
        raise ValueError("rules is required")
    packets = _read_packets_for_rewrite(inp)
    counters = {"touched_layers": Counter(), "modified_packets": 0}
    modified_packets = []
    for pkt in packets:
        before = bytes(pkt)
        if _rewrite_packet(pkt, rules, counters):
            counters["modified_packets"] += 1
            modified_packets.append(pkt)
        counters["packets_seen"] = counters.get("packets_seen", 0) + 1
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    if out.lower().endswith(".pcapng"):
        wrpcapng(out, modified_packets or packets)
    else:
        wrpcap(out, modified_packets or packets)
    resent = 0
    if spec.get("resend"):
        resend_packets = modified_packets if spec.get("only_modified", True) else packets
        for pkt in resend_packets:
            if pkt.haslayer(Ether) or spec.get("send_mode") == "l2":
                sendp(pkt, iface=spec.get("iface") or None, verbose=False)
            else:
                send(pkt, iface=spec.get("iface") or None, verbose=False)
            resent += 1
    return {
        "ok": True, "mode": "rewrite", "input_file": inp, "output_file": out,
        "packets_seen": counters.get("packets_seen", 0), "modified_packets": counters["modified_packets"],
        "touched_layers": dict(counters["touched_layers"]), "resent": resent,
        "note": "Checksums and IP/UDP length fields are cleared so Scapy recomputes them on serialization.",
    }


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "usage: packet_helper.py spec.json"}))
        return
    with open(sys.argv[1], "r", encoding="utf-8") as fh:
        spec = json.load(fh)
    mode = str(spec.get("mode") or "").lower()
    handlers = {
        "interfaces": mode_interfaces, "capture": mode_capture, "read": mode_read,
        "forge": mode_forge, "rewrite": mode_rewrite,
    }
    if mode not in handlers:
        print(json.dumps({"ok": False, "error": "unknown mode: " + mode}))
        return
    try:
        result = handlers[mode](spec)
    except Exception as exc:
        result = {"ok": False, "mode": mode, "error": str(exc), "traceback": traceback.format_exc()[-4000:]}
    print(json.dumps(result, ensure_ascii=False, default=str))


if __name__ == "__main__":
    main()
