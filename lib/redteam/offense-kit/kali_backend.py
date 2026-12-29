#!/usr/bin/env python3
"""Offense Kit execution backend. Runs inside WSL2 Kali, never natively on Windows.

Modes: network, status, scan, http. A JSON spec is read from argv[2] except for
the argument-free network/status modes. Results are emitted as one JSON object.
"""
import asyncio
import errno
import http.client
import ipaddress
import json
import os
import platform
import random
import re
import resource
import shutil
import socket
import ssl
import subprocess
import sys
import time
import traceback
import urllib.parse
import uuid
from datetime import datetime, timezone


def utcnow():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def clamp_int(value, fallback, minimum=1, maximum=2**31 - 1):
    try:
        number = int(value)
    except (TypeError, ValueError):
        number = fallback
    return max(minimum, min(maximum, number))


def mode_network():
    import psutil

    stats = psutil.net_if_stats()
    rows = []
    for name, entries in psutil.net_if_addrs().items():
        mac = None
        for item in entries:
            if item.family == psutil.AF_LINK and item.address:
                mac = item.address.replace("-", ":").lower()
                break
        for item in entries:
            if item.family == socket.AF_INET:
                family = 4
            elif item.family == socket.AF_INET6:
                family = 6
            else:
                continue
            address = str(item.address).split("%")[0]
            prefix = str(item.netmask or "")
            cidr = None
            try:
                if family == 4:
                    cidr = str(ipaddress.ip_interface(f"{address}/{prefix}").network)
                else:
                    cidr = str(ipaddress.ip_interface(f"{address}/{prefix}").network)
            except ValueError:
                pass
            internal = name == "lo" or bool(getattr(item, "internal", False))
            virtual = name.startswith(("docker", "br-", "veth", "virbr", "tun", "tap")) or "@" in name
            rows.append({
                "interface": name,
                "address": address,
                "family": family,
                "internal": internal,
                "mac": mac,
                "netmask": prefix,
                "cidr": cidr,
                "up": bool(stats[name].isup) if name in stats else False,
                "virtual": virtual,
            })
    sources = [
        row["address"] for row in rows
        if row["up"] and not row["internal"] and not row["virtual"]
        and (row["family"] == 4 or not row["address"].lower().startswith("fe80:"))
    ]
    return {
        "ok": True,
        "backend": "wsl2",
        "hostname": socket.gethostname(),
        "kernel": platform.release(),
        "local_addresses": rows,
        "source_ips": sources,
    }


def _version(argv, timeout=15, env=None):
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, env=env)
        text = (proc.stdout + "\n" + proc.stderr).strip()
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        return proc.returncode == 0, (lines[0] if lines else ""), text
    except Exception as exc:
        return False, "", str(exc)


def mode_status():
    tools = []
    checks = [
        ("nmap", ["nmap", "--version"], 15),
        ("masscan", ["masscan", "--version"], 15),
        ("tshark", ["tshark", "--version"], 15),
        ("metasploit", ["msfconsole", "-v"], 45),
    ]
    for name, argv, timeout in checks:
        path = shutil.which(argv[0])
        if not path:
            tools.append({"name": name, "ok": False, "error": "not found in WSL2 Kali PATH"})
            continue
        env = dict(os.environ)
        env["MSF_NO_BANNER"] = "1"
        ok, first, text = _version([path] + argv[1:], timeout, env)
        # masscan prints its version correctly but exits with status 1.
        ok = ok or (name == "masscan" and "masscan version" in first.lower())
        row = {"name": name, "path": path, "ok": ok, "version": first}
        if not ok:
            row["error"] = text[-1000:]
        tools.append(row)
    try:
        import scapy
        tools.append({
            "name": "python-scapy", "path": sys.executable, "ok": True,
            "version": f"{platform.python_version()} / Scapy {scapy.__version__}",
        })
    except Exception as exc:
        tools.append({"name": "python-scapy", "path": sys.executable, "ok": False, "error": str(exc)})
    tools.append({"name": "python-asyncio", "path": sys.executable, "ok": True, "version": platform.python_version()})
    return {
        "ok": True,
        "backend": "wsl2",
        "distro": os.environ.get("WSL_DISTRO_NAME", "kali-linux"),
        "kernel": platform.release(),
        "python": platform.python_version(),
        "tools": tools,
    }


# ---------------------------------------------------------------------------
# Port scanner: asyncio TCP connect + connected UDP probes inside Kali.
# ---------------------------------------------------------------------------

def normalize_targets(value):
    raw = value if isinstance(value, list) else [value]
    out = []
    for item in raw:
        if item is None:
            continue
        for piece in re.split(r"[\s,]+", str(item)):
            token = piece.strip()
            if token:
                out.append(token)
    return out


def parse_ports(spec):
    if spec is None:
        spec = "1-65535"
    parts = spec if isinstance(spec, list) else str(spec).split(",")
    ports = set()
    for raw in parts:
        token = str(raw).strip()
        if not token:
            continue
        match = re.fullmatch(r"(\d+)\s*-\s*(\d+)", token)
        if match:
            a, b = int(match.group(1)), int(match.group(2))
            if a > b:
                a, b = b, a
            if a < 1 or b > 65535:
                raise ValueError(f"Port range outside 1-65535: {token}")
            ports.update(range(a, b + 1))
            continue
        if not re.fullmatch(r"\d+", token):
            raise ValueError(f"Invalid port specification: {token}")
        port = int(token)
        if port < 1 or port > 65535:
            raise ValueError(f"Port outside 1-65535: {token}")
        ports.add(port)
    if not ports:
        raise ValueError("No ports selected")
    return sorted(ports)


def normalize_protocols(value):
    raw = value if isinstance(value, list) else str(value or "tcp").split(",")
    out = []
    for item in raw:
        token = str(item).strip().lower()
        if not token:
            continue
        if token in ("both", "all"):
            for proto in ("tcp", "udp"):
                if proto not in out:
                    out.append(proto)
        elif token in ("tcp", "udp"):
            if token not in out:
                out.append(token)
        else:
            raise ValueError(f"Unsupported protocol: {item} (use tcp, udp, or both)")
    return out or ["tcp"]


def _strip_url(target):
    if not re.match(r"^[a-z][a-z0-9+.-]*://", target, re.I):
        return target
    parts = urllib.parse.urlsplit(target)
    host = parts.hostname
    if not host:
        raise ValueError(f"Invalid target URL: {target}")
    return host


def expand_target(target):
    original = str(target).strip()
    clean = _strip_url(original)
    if not clean:
        return
    if "/" in clean:
        try:
            network = ipaddress.ip_network(clean, strict=False)
        except ValueError as exc:
            raise ValueError(f"Invalid CIDR {original}: {exc}")
        for number in range(int(network.network_address), int(network.broadcast_address) + 1):
            address = ipaddress.ip_address(number)
            yield {"host": str(address), "family": address.version, "source": original, "kind": "cidr"}

        return
    if "-" in clean:
        variants = [(clean[:clean.index("-")], clean[clean.index("-") + 1:])]
        for index, char in enumerate(clean):
            if char == "-" and index != clean.index("-"):
                variants.append((clean[:index], clean[index + 1:]))
        for left, right_raw in variants:
            try:
                first = ipaddress.ip_address(left)
            except ValueError:
                continue
            right = right_raw
            if first.version == 4:
                try:
                    ipaddress.IPv4Address(left)
                    if re.fullmatch(r"\d{1,3}", right):
                        right = left[:left.rfind(".") + 1] + right
                    last = ipaddress.IPv4Address(right)
                except ValueError:
                    continue
                if first.version == last.version:
                    for number in range(int(first), int(last) + 1):
                        address = ipaddress.IPv4Address(number)
                        yield {"host": str(address), "family": 4, "source": original, "kind": "range"}
                    return
            else:
                try:
                    last = ipaddress.IPv6Address(right)
                except ValueError:
                    continue
                for number in range(int(first), int(last) + 1):
                    address = ipaddress.IPv6Address(number)
                    yield {"host": str(address), "family": 6, "source": original, "kind": "range"}
                return
    try:
        literal = ipaddress.ip_address(clean)
    except ValueError:
        literal = None
    if literal is not None:
        yield {"host": str(literal), "family": literal.version, "source": original, "kind": "ip"}
        return
    try:
        infos = socket.getaddrinfo(clean, None, socket.AF_UNSPEC, socket.SOCK_STREAM)
    except OSError as exc:
        raise ValueError(f"DNS resolution failed for {original}: {exc}")
    seen = set()
    for family, _socktype, _proto, _canonname, sockaddr in infos:
        address = sockaddr[0].split("%")[0]
        version = 6 if family == socket.AF_INET6 else 4 if family == socket.AF_INET else None
        if version is None or address in seen:
            continue
        seen.add(address)
        yield {"host": address, "family": version, "source": original, "kind": "hostname", "name": clean}


def parse_udp_probe(value):
    if value is None or value == "":
        return b""
    text = str(value)
    if text.lower().startswith("hex:"):
        return bytes.fromhex(re.sub(r"\s+", "", text[4:]))
    return text.encode("utf-8")


def _errcode(exc):
    if isinstance(exc, OSError) and exc.errno:
        return errno.errorcode.get(exc.errno, f"ERRNO_{exc.errno}")
    return exc.__class__.__name__


async def _tcp_probe(loop, host, family, port, timeout_s, local_address):
    started = time.monotonic()
    sock = socket.socket(socket.AF_INET6 if family == 6 else socket.AF_INET, socket.SOCK_STREAM)
    sock.setblocking(False)
    status, code = "error", None
    try:
        if local_address:
            sock.bind((local_address, 0, 0, 0) if family == 6 else (local_address, 0))
        await asyncio.wait_for(loop.sock_connect(sock, (host, port, 0, 0) if family == 6 else (host, port)), timeout_s)
        status, code = "open", None
    except asyncio.TimeoutError:
        status, code = "open|filtered", "timeout"
    except OSError as exc:
        code = _errcode(exc)
        if exc.errno == errno.ECONNREFUSED:
            status = "closed"
        elif exc.errno in (errno.ETIMEDOUT, errno.EHOSTUNREACH, errno.ENETUNREACH):
            status = "open|filtered"
        else:
            status = "filtered"
    finally:
        try:
            sock.close()
        except OSError:
            pass
    return {"status": status, "latency_ms": int((time.monotonic() - started) * 1000), "error": code}


async def _udp_probe(loop, host, family, port, timeout_s, local_address, payload):
    started = time.monotonic()
    deadline = started + timeout_s
    sock = socket.socket(socket.AF_INET6 if family == 6 else socket.AF_INET, socket.SOCK_DGRAM)
    sock.setblocking(False)
    status, code = "error", None
    try:
        if local_address:
            sock.bind((local_address, 0, 0, 0) if family == 6 else (local_address, 0))
        target = (host, port, 0, 0) if family == 6 else (host, port)
        await asyncio.wait_for(loop.sock_connect(sock, target), timeout_s)
        await asyncio.wait_for(loop.sock_sendall(sock, payload), max(0.001, deadline - time.monotonic()))
        await asyncio.wait_for(loop.sock_recv(sock, 65535), max(0.001, deadline - time.monotonic()))
        status, code = "open", None
    except asyncio.TimeoutError:
        status, code = "open|filtered", "timeout"
    except OSError as exc:
        code = _errcode(exc)
        if exc.errno == errno.ECONNREFUSED:
            status = "closed"
        elif exc.errno in (errno.ETIMEDOUT, errno.EHOSTUNREACH, errno.ENETUNREACH):
            status = "open|filtered"
        else:
            status = "filtered"
    finally:
        try:
            sock.close()
        except OSError:
            pass
    return {"status": status, "latency_ms": int((time.monotonic() - started) * 1000), "error": code}


async def _scan(spec):
    targets = normalize_targets(spec.get("targets"))
    if not targets:
        raise ValueError("At least one target is required")
    ports = parse_ports(spec.get("ports", "1-65535"))
    protocols = normalize_protocols(spec.get("protocols", "tcp"))
    timeout_ms = clamp_int(spec.get("timeout_ms"), 800, 1, 3600000)
    total_hint = len(ports) * len(protocols)
    concurrency = clamp_int(spec.get("concurrency"), min(2048, max(1, total_hint)), 1, 65535)
    delay_ms = clamp_int(spec.get("delay_ms"), 0, 0, 3600000)
    jitter_ms = clamp_int(spec.get("jitter_ms"), 0, 0, 3600000)
    max_rate = float(spec.get("max_rate") or 0)
    if max_rate < 0:
        max_rate = 0
    retries = clamp_int(spec.get("retries"), 0, 0, 20)
    max_results = clamp_int(spec.get("max_results"), 2000, 1, 2000000)
    record_all = bool(spec.get("record_all"))
    source_ips = [str(v) for v in spec.get("source_ips", []) if v]
    rotate_source = spec.get("rotate_source", True) is not False and len(source_ips) > 1
    probe_payload = parse_udp_probe(spec.get("udp_payload", spec.get("udp_probe")))
    output = str(spec["output_file"])
    os.makedirs(os.path.dirname(os.path.abspath(output)), exist_ok=True)
    scan_id = str(spec.get("scan_id") or ("portscan-" + uuid.uuid4().hex[:10]))
    started_at = time.monotonic()
    started_iso = now_iso()
    loop = asyncio.get_running_loop()
    try:
        soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
        wanted = min(hard, max(soft, concurrency + 256, 4096)) if hard > 0 else max(soft, concurrency + 256)
        if wanted > soft:
            resource.setrlimit(resource.RLIMIT_NOFILE, (wanted, hard))
        soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
    except Exception:
        soft, hard = None, None
    counts = {"completed": 0, "open": 0, "open_filtered": 0, "closed": 0, "filtered": 0, "error": 0,
              "by_protocol": {"tcp": 0, "udp": 0}}
    open_rows = []
    target_errors = []
    next_rate_slot = 0.0
    rate_lock = asyncio.Lock()
    source_cursor = 0
    started_count = time.monotonic()

    async def rate_wait():
        nonlocal next_rate_slot
        if not max_rate:
            return
        interval = 1000.0 / max_rate
        async with rate_lock:
            now = time.monotonic() * 1000.0
            slot = max(now, next_rate_slot)
            next_rate_slot = slot + interval
        wait = slot - time.monotonic() * 1000.0
        if wait > 0:
            await asyncio.sleep(wait / 1000.0)

    def task_generator():
        seen_hosts = set()
        for target in targets:
            try:
                for row in expand_target(target):
                    key = f"{row['family']}:{row['host']}"
                    if key in seen_hosts:
                        continue
                    seen_hosts.add(key)
                    for protocol in protocols:
                        for port in ports:
                            yield {"host": row["host"], "family": row["family"], "name": row.get("name"),
                                   "source": row["source"], "protocol": protocol, "port": port}
            except Exception as exc:
                target_errors.append({"target": target, "error": str(exc)})

    with open(output, "a", encoding="utf-8", buffering=1) as stream:
        stream.write(json.dumps({
            "type": "meta", "kit": "dsh-purge-offense-kit", "scan_id": scan_id, "started_at": started_iso,
            "backend": "wsl2", "targets": targets, "ports": "1-65535" if len(ports) == 65535 else ports,
            "protocols": protocols, "timeout_ms": timeout_ms, "concurrency": concurrency,
            "delay_ms": delay_ms, "jitter_ms": jitter_ms, "max_rate": max_rate, "retries": retries,
        }, separators=(",", ":")) + "\n")
        generator = task_generator()

        async def worker(worker_index):
            nonlocal source_cursor
            fixed_source = source_ips[worker_index % len(source_ips)] if source_ips and not rotate_source else None
            while True:
                task = next(generator, None)
                if task is None:
                    return
                await rate_wait()
                if delay_ms > 0 or jitter_ms > 0:
                    await asyncio.sleep((delay_ms + (random.randrange(jitter_ms + 1) if jitter_ms > 0 else 0)) / 1000.0)
                if rotate_source:
                    local_address = source_ips[source_cursor % len(source_ips)]
                    source_cursor += 1
                else:
                    local_address = fixed_source
                attempts = 0
                while True:
                    attempts += 1
                    if task["protocol"] == "tcp":
                        result = await _tcp_probe(loop, task["host"], task["family"], task["port"], timeout_ms / 1000.0, local_address)
                    else:
                        result = await _udp_probe(loop, task["host"], task["family"], task["port"], timeout_ms / 1000.0, local_address, probe_payload)
                    if result["status"] != "open|filtered" or attempts > retries:
                        break
                counts["completed"] += 1
                counts["by_protocol"][task["protocol"]] = counts["by_protocol"].get(task["protocol"], 0) + 1
                if result["status"] == "open":
                    counts["open"] += 1
                elif result["status"] == "open|filtered":
                    counts["open_filtered"] += 1
                elif result["status"] == "closed":
                    counts["closed"] += 1
                elif result["status"] == "filtered":
                    counts["filtered"] += 1
                else:
                    counts["error"] += 1
                interesting = result["status"] in ("open", "open|filtered")
                if interesting or record_all:
                    row = {
                        "type": "result", "protocol": task["protocol"], "host": task["host"], "port": task["port"],
                        "hostname": task.get("name"), "target": task["source"], "status": result["status"],
                        "latency_ms": result["latency_ms"], "error": result["error"], "attempts": attempts,
                        "local_address": local_address or None, "timestamp": now_iso(),
                    }
                    stream.write(json.dumps(row, separators=(",", ":")) + "\n")
                    if interesting:
                        open_rows.append(row)

        await asyncio.gather(*(worker(index) for index in range(concurrency)))
    duration_ms = int((time.monotonic() - started_count) * 1000)
    return {
        "ok": True, "execution_backend": "wsl2", "scan_id": scan_id, "started_at": started_iso,
        "duration_ms": duration_ms, "targets_requested": targets,
        "ports_scanned": "1-65535" if len(ports) == 65535 else ports, "port_count": len(ports),
        "protocols": protocols,
        "settings": {"timeout_ms": timeout_ms, "concurrency": concurrency, "delay_ms": delay_ms,
                     "jitter_ms": jitter_ms, "max_rate": max_rate or None, "retries": retries,
                     "source_ips": source_ips, "rotate_source": rotate_source, "nofile_limit": soft},
        "counts": counts, "target_errors": target_errors, "results_file": output,
        "results_file_format": "JSONL", "returned_rows": min(len(open_rows), max_results),
        "open_or_open_filtered_count": len(open_rows), "results": open_rows[:max_results],
        "bytes_written": os.path.getsize(output),
        "note": "Executed inside WSL2 Kali. TCP open = completed connect. TCP open|filtered = timeout/no verdict. UDP open = response received; UDP open|filtered = no response; retry or use a protocol-specific probe. Full interesting rows are in results_file.",
    }


# ---------------------------------------------------------------------------
# HTTP/HTTPS probe: runs in Kali so DNS, TLS, opens and local binds use Kali.
# ---------------------------------------------------------------------------

def _http_once(url, spec, user_agent, local_address):
    started = time.monotonic()
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"Unsupported URL protocol or host: {url}")
    target = parsed.path or "/"
    if parsed.query:
        target += "?" + parsed.query
    timeout = clamp_int(spec.get("timeout_ms"), 20000, 1, 3600000) / 1000.0
    headers = {
        "User-Agent": user_agent,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": str(spec.get("accept_language") or "en-US,en;q=0.9"),
        "Accept-Encoding": "identity",
        "Connection": "close",
    }
    if spec.get("stealth", True) is not False and not any(k.lower() == "cache-control" for k in spec.get("headers", {})):
        headers["Cache-Control"] = "no-cache"
    if spec.get("stealth", True) is not False and spec.get("randomize_headers", True) is not False:
        if "Sec-CH-UA-Mobile" not in headers and "Chrome/" in user_agent:
            headers["Sec-CH-UA-Mobile"] = "?0"
        if "Upgrade-Insecure-Requests" not in headers:
            headers["Upgrade-Insecure-Requests"] = "1"
    for key, value in (spec.get("headers") or {}).items():
        for old in list(headers):
            if old.lower() == str(key).lower():
                del headers[old]
        headers[str(key)] = str(value)
    connection_class = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
    kwargs = {"timeout": timeout}
    if parsed.scheme == "https":
        kwargs["context"] = ssl.create_default_context() if spec.get("reject_unauthorized", True) is not False else ssl._create_unverified_context()
    if local_address:
        kwargs["source_address"] = (local_address, 0)
    connection = connection_class(parsed.hostname, parsed.port, **kwargs)
    limit = clamp_int(spec.get("max_body_bytes"), 1024 * 1024, 1, 1024 * 1024 * 1024)
    body = spec.get("body")
    payload = None if body is None else str(body).encode("utf-8")
    try:
        connection.request(str(spec.get("method") or "GET").upper(), target, body=payload, headers=headers)
        response = connection.getresponse()
        chunks = []
        total = 0
        stored = 0
        while True:
            chunk = response.read(65536)
            if not chunk:
                break
            total += len(chunk)
            if stored < limit:
                chunks.append(chunk)
                stored += len(chunk)
        raw = b"".join(chunks)[:limit]
        response_headers = {}
        for key, value in response.getheaders():
            low = key.lower()
            if low in response_headers:
                response_headers[low] = f"{response_headers[low]}, {value}"
            else:
                response_headers[low] = value
        return {
            "status": response.status, "status_message": response.reason, "headers": response_headers,
            "body": raw.decode("utf-8", "replace"), "body_truncated": total > limit, "body_length": total,
            "latency_ms": int((time.monotonic() - started) * 1000),
        }
    finally:
        try:
            connection.close()
        except Exception:
            pass


def mode_http(spec):
    url = str(spec.get("url") or "")
    pool = [str(v) for v in spec.get("user_agents", []) if v]
    source_pool = [str(v) for v in spec.get("source_pool", []) if v]
    max_redirects = max(0, int(spec.get("max_redirects", 5)))
    history = []
    current = url
    final_result = None
    final_ua = None
    final_local = None
    jitter_ms = max(0, int(spec.get("jitter_ms") or 0))
    for hop in range(max_redirects + 1):
        fixed = spec.get("user_agent")
        user_agent = fixed if fixed and fixed not in ("random", "rotate") else (random.choice(pool) if pool else "Mozilla/5.0")
        local_address = spec.get("local_address") or (random.choice(source_pool) if source_pool else None)
        if spec.get("stealth", True) is not False and jitter_ms > 0:
            wait = random.randrange(min(jitter_ms, 1000) + 1)
            if wait:
                time.sleep(wait / 1000.0)
        try:
            result = _http_once(current, spec, user_agent, local_address)
        except Exception as exc:
            return {
                "ok": False, "execution_backend": "wsl2", "requested_url": url, "current_url": current,
                "hops": history, "chosen_user_agent": user_agent, "chosen_local_address": local_address,
                "error": str(exc), "error_code": errno.errorcode.get(getattr(exc, "errno", None), exc.__class__.__name__),
            }
        location = result["headers"].get("location")
        history.append({"url": current, "status": result["status"], "location": location, "latency_ms": result["latency_ms"],
                        "user_agent": user_agent, "local_address": local_address})
        final_ua, final_local = user_agent, local_address
        if spec.get("follow_redirects", True) is not False and location and 300 <= result["status"] < 400 and hop < max_redirects:
            current = urllib.parse.urljoin(current, location)
            continue
        final_result = result
        break
    if final_result is None:
        return {"ok": False, "execution_backend": "wsl2", "requested_url": url, "error": "Redirect limit reached", "hops": history}
    preview_limit = clamp_int(spec.get("preview_bytes"), 65536, 1, 1024 * 1024 * 1024)
    return {
        "ok": True, "execution_backend": "wsl2", "requested_url": url, "final_url": current,
        "status": final_result["status"], "status_message": final_result["status_message"], "headers": final_result["headers"],
        "body_preview": final_result["body"][:preview_limit], "body_preview_truncated": len(final_result["body"]) > preview_limit,
        "body_length": final_result["body_length"], "latency_ms": final_result["latency_ms"], "hops": history,
        "chosen_user_agent": final_ua, "chosen_local_address": final_local,
        "stealth": {"enabled": spec.get("stealth", True) is not False, "user_agent_rotated": len(history) > 0,
                    "local_source_pool": source_pool, "timing_template": spec.get("timing_template") or "T4"},
    }


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "usage: kali_backend.py network|status|scan|http [spec.json]"}))
        return 2
    mode = sys.argv[1]
    spec = {}
    if len(sys.argv) >= 3:
        with open(sys.argv[2], "r", encoding="utf-8") as handle:
            spec = json.load(handle)
    if mode == "network":
        result = mode_network()
    elif mode == "status":
        result = mode_status()
    elif mode == "scan":
        result = asyncio.run(_scan(spec))
    elif mode == "http":
        result = mode_http(spec)
    else:
        raise ValueError(f"unknown mode: {mode}")
    print(json.dumps(result, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc), "traceback_tail": traceback.format_exc()[-4000:]}))
        sys.exit(1)
