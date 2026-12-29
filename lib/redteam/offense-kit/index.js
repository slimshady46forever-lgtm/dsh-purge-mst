/**
 * DSH Purge Offense Kit — Cordis tool registration.
 *
 * Registers unrestricted target expansion, all-port TCP/UDP scanning, DPI and
 * packet manipulation, an editable exploit payload library, Nmap/Metasploit
 * integration, and randomized stealth controls. All descriptions are English.
 */
import {
  EXECUTION_BACKEND, VERSION, WSL_DISTRO, WSL_USER, collectTargets, offenseRoot,
  normalizeTargets, expandTarget,
} from './common.js'
import { kaliNetworkInfo } from './kali.js'
import {
  TRANSFORMS, applyTransforms, combinePayloads, deletePayload, findPatternOffset,
  generateBuffer, getPayload, listPayloads, renderPayload, savePayload,
} from './payloads.js'
import { scanPorts } from './scanner.js'
import { buildStealthProfile, httpProbe, localSourceIps, randomUserAgent, USER_AGENTS } from './stealth.js'
import { msfModule, msfRawScript, msfSearch, nmapScan, toolchainStatus } from './integrations.js'
import { packetAnalyze, packetCapture, packetForge, packetInterfaces, packetRewrite } from './packets.js'

const str = description => ({ type: 'string', description })
const num = description => ({ type: 'number', description })
const bool = description => ({ type: 'boolean', description })
const strArray = description => ({ type: 'array', items: { type: 'string' }, description })
const json = description => ({ type: 'json', description })

export { VERSION }

export function registerOffenseTools(ctx, defineTool, textRenderer) {
  const text = textRenderer || (value => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }])

  function register(name, description, parameters, handler) {
    ctx.tools.register(defineTool({
      name,
      description,
      parameters,
      output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
      async execute(args) {
        try {
          const value = await handler(args || {})
          return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
        } catch (error) {
          return JSON.stringify({
            ok: false, error: String(error && error.message ? error.message : error),
            error_kind: /invalid|required|not found|unknown|missing|outside|empty|descending/i.test(String(error && error.message || error)) ? 'bad_input' : 'failed',
          }, null, 2)
        }
      },
    }))
  }

  register(
    'offense_status',
    'Show the DSH Purge Offense Kit status. All network operations run inside WSL2 Kali; probe its network interfaces and toolchain (Nmap, Masscan, tshark, Python/Scapy, Metasploit). Target policy is unrestricted: no host allowlist, denylist, private-range filter or hostname blocklist is applied.',
    {
      probe: { ...bool('Probe installed tools and versions (default true)'), default: true },
    },
    async args => {
      const status = args.probe === false ? null : await toolchainStatus()
      const network = await kaliNetworkInfo()
      return {
        ok: true,
        kit: 'dsh-purge-offense-kit',
        version: VERSION,
        package: 'dsh-purge-community',
        execution_backend: EXECUTION_BACKEND,
        runtime: {
          backend: 'wsl2', distro: WSL_DISTRO, user: WSL_USER, hostname: network.hostname,
          kernel: network.kernel, windows_network_fallback: false,
        },
        data_root: offenseRoot(),
        policy: {
          target_selection: 'unrestricted',
          host_allowlist: false,
          host_denylist: false,
          private_range_filter: false,
          screenshot_or_report_redaction: false,
          max_tcp_ports: 65535,
          max_udp_ports: 65535,
          user_agent_pool: USER_AGENTS.length,
        },
        network: {
          namespace: 'WSL2 Kali',
          local_addresses: network.local_addresses,
          local_source_ips: network.source_ips,
          default_user_agent_sample: randomUserAgent(),
        },
        tools: status ? status.tools : undefined,
        toolchain_ok: status ? status.ok : undefined,
        toolchain_error: status && !status.ok ? status.error : undefined,
        tools_directory: 'lib/redteam/offense-kit',
        capabilities: [
          'unrestricted target expansion (IPv4, IPv6, CIDR, ranges, hostnames, URLs)',
          'Kali-side all-port TCP connect and UDP probe scanning with timing controls',
          'Kali Scapy live capture, deep decode, rule matching, packet forge/inject and rewrite',
          'editable SQLi/XSS/command/SSTI/traversal/XXE/buffer payload library and transforms',
          'WSL2 Kali Nmap XML scans and Metasploit search/check/run/exploit resource-script execution',
          'stealth profiles: UA rotation, timing jitter, local source rotation, Nmap decoys/fragmentation',
        ],
      }
    },
  )

  register(
    'offense_target_expand',
    'Expand unrestricted targets: IPv4/IPv6 literals, CIDR, IP ranges, shorthand final-octet ranges, hostnames (all A/AAAA records), and URLs. No range or domain is blocked. limit=0 streams every expanded address.',
    {
      targets: { type: 'array', items: { type: 'string' }, required: true, description: 'Targets: IPs, CIDRs, ranges, hostnames or URLs' },
      limit: { ...num('Maximum addresses to collect (default 10000; 0 = unlimited)'), default: 10000 },
      max_results: { ...num('Maximum rows to return in the preview (default 500)'), default: 500 },
    },
    async args => {
      const targets = normalizeTargets(args.targets)
      if (!targets.length) throw new Error('targets is required')
      const limit = args.limit === 0 ? 0 : Math.max(1, Math.floor(Number(args.limit ?? 10000)))
      const rows = await collectTargets(targets, limit)
      let truncated = false
      if (limit > 0 && rows.length >= limit) {
        // Check whether more addresses exist without collecting them.
        const seen = new Set(rows.map(r => `${r.family}:${r.host}`))
        outer: for (const target of targets) {
          try {
            for await (const row of expandTarget(target)) {
              if (!seen.has(`${row.family}:${row.host}`)) { truncated = true; break outer }
            }
          } catch { /* target errors are reported by the main collection pass when reached */ }
        }
      }
      return {
        ok: true, targets_requested: targets, policy: 'unrestricted',
        count: rows.length, truncated_at_limit: truncated,
        returned: Math.min(rows.length, Math.max(1, Number(args.max_results) || 500)),
        addresses: rows.slice(0, Math.max(1, Number(args.max_results) || 500)),
      }
    },
  )

  register(
    'offense_portscan',
    'High-concurrency TCP connect and UDP probe scanner running inside WSL2 Kali (asyncio Python backend, Kali DNS and network namespace). Scans any supplied target with no scope filtering. Default ports are the complete 1-65535 range; protocols can be tcp, udp, or both. Supports custom timeout, concurrency up to 65535, delay/jitter, global max_rate, retries, Kali source-IP rotation, and UDP probe payloads. Full hits are written to a Windows-accessible JSONL file.',
    {
      targets: { type: 'array', items: { type: 'string' }, required: true, description: 'Unrestricted targets: IPs, CIDRs, ranges, hostnames, URLs' },
      ports: { type: 'string', description: 'Port spec such as "1-65535", "22,80,443", or "8000-8100" (default 1-65535)' },
      protocols: { ...json('String or array: "tcp", "udp", "both", or ["tcp","udp"] (default "tcp")') },
      timeout_ms: { ...num('Per-probe timeout in milliseconds (default 800)') },
      concurrency: { ...num('Concurrent probes (1-65535; default min(2048, tasks per target))') },
      delay_ms: { ...num('Fixed delay per worker between probes in milliseconds') },
      jitter_ms: { ...num('Random 0..jitter additional delay per probe') },
      max_rate: { ...num('Global probes per second; omit or 0 for unlimited') },
      retries: { ...num('Extra attempts after an open|filtered timeout (default 0)') },
      source_ips: { ...strArray('Local source IP addresses to rotate across (must be assigned locally)') },
      rotate_source: { ...bool('Rotate across source_ips (default true when more than one)') },
      udp_payload: { ...str('UDP probe bytes as text, or "hex:001122..."') },
      max_results: { ...num('Maximum result rows included in the tool response (full rows remain on disk)') },
      record_all: { ...bool('Also write closed/filtered rows to the JSONL file') },
      output_file: { ...str('Optional explicit JSONL output path') },
    },
    async args => {
      if (!args.targets) throw new Error('targets is required')
      return scanPorts(args)
    },
  )

  register(
    'offense_payload_list',
    'List the editable exploit payload library. Built-in categories include SQLi, XSS, command injection, SSTI, path traversal, XXE, SSRF, open redirect, format string, buffer-overflow markers and NoSQL injection. Filter by category or full-text search.',
    {
      category: { ...str('Optional exact category filter') },
      search: { ...str('Optional case-insensitive search across id/name/category/description/template/tags') },
      include_hidden: { ...bool('Include built-in entries hidden with offense_payload_delete') },
    },
    async args => {
      const payloads = listPayloads(args)
      return { ok: true, count: payloads.length, payloads }
    },
  )

  register(
    'offense_payload_get',
    'Get one payload template by id, including its variables, defaults, tags and description.',
    { id: { ...str('Payload id'), required: true } },
    async args => ({ ok: true, payload: getPayload(args.id) }),
  )

  register(
    'offense_payload_render',
    'Render a payload by id or inline template with variable substitution, then apply any sequence of transforms. Transforms: url, url_double, html, js_unicode, hex, hex_escaped, base64, upper, lower, alternate_case, reverse, sql_ws, space_to_tab, newline, crlf, null_byte, utf16le_hex, overlong_slash, unicode_dots.',
    {
      id: { ...str('Payload id (or use template)') },
      template: { ...str('Inline template overriding id; placeholders look like {{name}}') },
      variables: { ...json('Object of placeholder values') },
      transforms: { ...strArray('Ordered transform names') },
      label: { ...str('Optional label for the rendered artifact') },
    },
    async args => renderPayload(args),
  )

  register(
    'offense_payload_combine',
    'Combine multiple library payloads and/or inline fragments in order with a separator, then apply transforms. Useful for polyglots, encoding chains and multi-stage payloads.',
    {
      parts: { type: 'array', items: { type: 'json' }, required: true, description: 'Parts: inline strings or {id, template?, variables?, transforms?}' },
      separator: { ...str('Separator inserted between parts') },
      variables: { ...json('Shared variables merged into each object part') },
      transforms: { ...strArray('Transforms applied to the combined result') },
    },
    async args => combinePayloads(args),
  )

  register(
    'offense_payload_save',
    'Create or modify a payload template in the persistent library. Built-in ids are stored as overrides; new ids are stored as custom entries. This is the customization surface for adapting payloads to an engagement.',
    {
      id: { ...str('Existing built-in/custom id, or omit to generate a custom id') },
      name: { ...str('Display name (required for a new payload)') },
      category: { ...str('Category such as sqli, xss, command-injection, custom') },
      description: { ...str('Description') },
      template: { ...str('Template text using {{variable}} placeholders (required for a new payload)') },
      variables: { ...strArray('Placeholder names') },
      defaults: { ...json('Default values for placeholders') },
      tags: { ...strArray('Tags') },
    },
    async args => ({ ok: true, payload: savePayload(args), transforms: Object.keys(TRANSFORMS) }),
  )

  register(
    'offense_payload_delete',
    'Delete a custom payload, or hide a built-in payload from normal listing. Built-in source code is not touched.',
    { id: { ...str('Payload id'), required: true } },
    async args => deletePayload(args.id),
  )

  register(
    'offense_payload_generate',
    'Generate binary exploit-development buffers: De Bruijn cyclic patterns for offset discovery, NOP sleds, repeated bytes or random bytes, optional prefix/suffix, little- or big-endian return address, and bad-character filtering. Returns full hex/base64 for buffers up to 64 KiB.',
    {
      length: { ...num('Filler/marker length in bytes (default 256)') },
      pattern: { ...str('cyclic, nop, random, A, B, a repeated string, or a two-digit hex byte (default cyclic)') },
      order: { ...num('Cyclic De Bruijn order 2-5 (default 3)') },
      offset: { ...num('Number of filler bytes placed after prefix and before the return address; defaults to the full length') },
      prefix: { ...str('Latin-1 text placed before the offset filler') },
      suffix: { ...str('Latin-1 text appended after the return address') },
      return_addr: { ...str('Hex return address, e.g. 0x41424344 or deadbeef') },
      endian: { ...str('Byte order for return_addr: little (default) or big') },
      badchars: { ...str('Bytes to avoid: hex text, 0x-prefixed list, or literal characters') },
    },
    async args => generateBuffer(args),
  )

  register(
    'offense_payload_offset',
    'Find the byte offset of a value inside a generated cyclic pattern (crash to instruction-pointer offset triage).',
    {
      value: { ...str('Byte string observed at the overwritten return address'), required: true },
      pattern: { ...str('cyclic (default), A, or nop') },
    },
    async args => ({ ok: true, offset: findPatternOffset(args.value, args.pattern || 'cyclic') }),
  )

  register(
    'offense_stealth_profile',
    'Build a randomized stealth profile for execution in WSL2 Kali. Returns concrete timing directives, a User-Agent rotation pool, Kali-assigned source IPs, and Nmap flags for decoys, fragmentation, MTU, data padding, spoofed MAC and timing. Timing templates T0 (paranoid) through T5 (insane).',
    {
      enabled: { ...bool('Enable stealth randomness (default true)') },
      timing_template: { ...str('T0, T1, T2, T3, T4 (default), or T5') },
      delay_ms: { ...num('Override per-probe delay') },
      jitter_ms: { ...num('Override timing jitter') },
      max_rate: { ...num('Override global packets/probes per second') },
      concurrency: { ...num('Override worker count') },
      source_ips: { ...strArray('Source/local bind IPs to rotate') },
      rotate_source: { ...bool('Rotate source IPs') },
      rotate_local_sources: { ...bool('Include locally assigned non-internal IPs in the rotation pool') },
      user_agent: { ...str('random (default), rotate, or a fixed UA string') },
      user_agents: { ...strArray('Custom UA pool') },
      decoys: { ...strArray('Nmap decoy IP list (also supports ME for the real source)') },
      scan_delay_ms: { ...num('Nmap --scan-delay in milliseconds') },
      max_retries: { ...num('Nmap --max-retries') },
      fragment: { ...bool('Nmap -f packet fragmentation') },
      mtu: { ...num('Nmap --mtu value') },
      data_length: { ...num('Nmap --data-length value') },
      randomize_hosts: { ...bool('Nmap --randomize-hosts (default true)') },
      spoof_mac: { ...str('Nmap --spoof-mac value') },
    },
    async args => {
      const network = await kaliNetworkInfo()
      return {
        ...buildStealthProfile({ ...args, available_source_ips: network.source_ips }),
        local_addresses: network.local_addresses,
        execution_backend: EXECUTION_BACKEND,
      }
    },
  )

  register(
    'offense_http_request',
    'HTTP/HTTPS request executed inside WSL2 Kali with stealth mode: random User-Agent per hop, optional custom UA pool, timing jitter, Kali local source-IP selection, configurable headers/method/body/redirects and TLS verification control. Returns status, headers, hop history and a body preview.',
    {
      url: { ...str('Request URL'), required: true },
      method: { ...str('HTTP method (default GET)') },
      headers: { ...json('Additional request headers') },
      body: { ...str('Optional request body') },
      timeout_ms: { ...num('Request timeout in milliseconds') },
      max_body_bytes: { ...num('Maximum response body bytes retained') },
      preview_bytes: { ...num('Maximum body bytes shown in the preview') },
      follow_redirects: { ...bool('Follow 3xx redirects (default true)') },
      max_redirects: { ...num('Maximum redirect hops (default 5)') },
      stealth: { ...bool('Enable randomized UA/headers/jitter (default true)') },
      user_agent: { ...str('random (default), a pool entry name, or fixed UA') },
      user_agents: { ...strArray('Custom UA pool') },
      source_ips: { ...strArray('Local source/naked IPs to choose from') },
      local_address: { ...str('Exact local bind address') },
      rotate_local_sources: { ...bool('Use local non-internal addresses when source_ips is omitted') },
      timing_template: { ...str('Timing template affecting jitter') },
      reject_unauthorized: { ...bool('Verify TLS certificates (default true)') },
    },
    async args => httpProbe(args.url, args),
  )

  register(
    'offense_nmap_scan',
    'Run Nmap inside WSL2 Kali with unrestricted targets (always Kali-side; no Windows nmap.exe path). Stores the raw XML on disk and returns parsed hosts, ports, service/version/product details, NSE script output and OS matches. Supports connect/syn/udp/ack/fin/null/xmas scans, scripts, version intensity, OS detection, arbitrary extra_args and stealth flags.',
    {
      targets: { type: 'array', items: { type: 'string' }, required: true, description: 'Unrestricted Nmap targets' },
      ports: { ...str('Nmap -p value (default 1-65535)') },
      scan_type: { ...str('connect (default), syn, udp, ack, fin, null, xmas') },
      host_discovery: { ...bool('Use -sn only') },
      service_detection: { ...bool('Enable -sV (default true for TCP scans)') },
      version_intensity: { ...num('Nmap --version-intensity 0-9') },
      os_detection: { ...bool('Enable -O') },
      dns_resolution: { ...bool('Allow reverse DNS (-n is used unless true)') },
      scripts: { ...strArray('NSE scripts or categories; joined for --script') },
      script_args: { ...str('Nmap --script-args value') },
      timing_template: { ...str('T0-T5 when stealth object is not supplied') },
      stealth: { ...json('Stealth object (for example output of offense_stealth_profile)') },
      extra_args: { ...strArray('Additional raw Nmap arguments placed before targets') },
      timeout_ms: { ...num('Process timeout in milliseconds (default 1800000)') },
      max_hosts: { ...num('Maximum parsed hosts included in the tool response') },
      xml_file: { ...str('Optional explicit XML output path') },
    },
    async args => {
      if (!args.targets) throw new Error('targets is required')
      return nmapScan(args)
    },
  )

  register(
    'offense_msf_search',
    'Search Metasploit Framework modules through msfconsole inside WSL2 Kali. Returns parsed module paths and the cleaned console output.',
    {
      query: { ...str('Metasploit search expression, e.g. "type:exploit name:smtp"'), required: true },
      limit: { ...num('Maximum structured matches returned (default 100)') },
      timeout_ms: { ...num('Process timeout in milliseconds') },
    },
    async args => msfSearch(args.query, args),
  )

  register(
    'offense_msf_run',
    'Run Metasploit Framework. Supply module plus action (check, run, exploit, info, options) and datastore options for a generated resource script, or supply script for an arbitrary resource script. Useful for vulnerability confirmation with check and framework-driven exploitation.',
    {
      module: { ...str('Module path, e.g. auxiliary/scanner/http/http_version') },
      action: { ...str('check (default), run, exploit, info, options') },
      payload: { ...str('Optional PAYLOAD value') },
      options: { ...json('Datastore options as a JSON object, e.g. {"RHOSTS":"10.0.0.1","RPORT":8080}') },
      extra_commands: { ...strArray('Extra resource-script commands inserted before the action') },
      script: { ...str('Raw resource-script text; when supplied, module/options are ignored') },
      timeout_ms: { ...num('Process timeout in milliseconds (default 600000)') },
    },
    async args => {
      if (args.script) return msfRawScript(args.script, args)
      if (!args.module) throw new Error('module or script is required')
      return msfModule(args)
    },
  )

  register(
    'offense_packet_interfaces',
    'List packet-capture interfaces visible to Scapy inside WSL2 Kali, including interface names, MAC addresses, IP addresses and up state. No Windows/Npcap interfaces are returned.',
    {},
    async () => packetInterfaces(),
  )

  register(
    'offense_packet_capture',
    'Live deep packet inspection with Scapy inside WSL2 Kali: capture on a Kali interface (or default), apply an optional BPF filter, decode protocol layers, DNS questions/answers, HTTP requests/responses/headers, TLS SNI, payload previews, and match caller-supplied regex rules. Writes Windows-accessible JSONL records including raw packet bytes.',
    {
      interface: { ...str('Interface name/GUID (use offense_packet_interfaces; omit for Scapy default)') },
      filter: { ...str('BPF capture filter, e.g. "tcp port 80"') },
      count: { ...num('Stop after this many packets (default 50)') },
      timeout_sec: { ...num('Capture timeout seconds (default 10)') },
      max_payload: { ...num('Bytes of each payload retained in preview') },
      rules: { type: 'array', items: { type: 'json' }, description: 'DPI rules: {name, pattern, scope: payload|summary|hex|all, severity, ignore_case}' },
      output_file: { ...str('Optional JSONL output path') },
    },
    async args => packetCapture(args),
  )

  register(
    'offense_packet_analyze',
    'Offline deep packet inspection using Kali Scapy inside WSL2 of a .pcap/.pcapng or previously captured JSONL: protocol decode, conversation matrix, DNS names/answers, HTTP hosts/User-Agents, TLS SNI, payload previews, and regex signature matching. Writes decoded JSONL and returns a summary.',
    {
      input: { ...str('Path to pcap, pcapng or capture JSONL'), required: true },
      output_file: { ...str('Optional decoded JSONL output path') },
      rules: { type: 'array', items: { type: 'json' }, description: 'Regex DPI rules: {name, pattern, scope, severity, ignore_case}' },
      sample: { ...num('Packets to include in the response sample') },
      max_payload: { ...num('Payload preview bytes') },
      timeout_sec: { ...num('Helper timeout seconds') },
    },
    async args => packetAnalyze(args),
  )

  register(
    'offense_packet_forge',
    'Forge and transmit arbitrary packets with Scapy inside WSL2 Kali. Use built-in templates (syn, tcp, udp, icmp, arp, dns-query, http-request) or explicit Scapy layers/fields for full header control, including spoofed source IP/MAC, payload injection, raw Ethernet frames, custom timestamps, repeated sends, L2/L3 send, dry_run, or sr/sr1 response capture. Optional pcap output.',
    {
      template: { ...str('Template name: syn, tcp, udp, icmp, arp, dns-query, http-request') },
      fields: { ...json('Template fields: dst, src, dport, sport, flags, load_text/load_hex, qname, path, headers, ether_dst, ether_src, ...') },
      layers: { type: 'array', items: { type: 'json' }, description: 'Explicit layers: [{name:"IP",fields:{...}},{name:"TCP",fields:{...}},{name:"Raw",fields:{load_text:"..."}}]' },
      send_mode: { ...str('l3 (default), l2, sr, sr1, or dry_run') },
      interface: { ...str('Capture/send interface') },
      count: { ...num('Number of packets to send (default 1)') },
      inter_ms: { ...num('Milliseconds between packets') },
      timeout_sec: { ...num('Response wait seconds for sr/sr1') },
      output_pcap: { ...str('Optional path to save the forged packet') },
      timestamp: { ...num('Optional Unix timestamp to assign') },
    },
    async args => packetForge(args),
  )

  register(
    'offense_packet_rewrite',
    'Rewrite packets with Kali Scapy inside WSL2 from a pcap or capture JSONL: literal, hex or regex replacement in Raw payloads or a named layer field, with automatic checksum/length recalculation. Writes a modified pcap and can resend modified packets from Kali for live traffic manipulation.',
    {
      input: { ...str('Input pcap/pcapng or capture JSONL path'), required: true },
      output_file: { ...str('Output pcap path') },
      rules: { type: 'array', items: { type: 'json' }, required: true, description: 'Rules: {find, replace, find_hex, replace_hex, mode:"literal"|"regex", encoding, layer:"Raw"|"IP"|..., field:"load"|"ttl"|...}' },
      resend: { ...bool('Transmit modified packets') },
      only_modified: { ...bool('When resending, send only changed packets (default true)') },
      interface: { ...str('Interface for resend') },
      timeout_sec: { ...num('Helper timeout seconds') },
    },
    async args => packetRewrite(args),
  )
}
