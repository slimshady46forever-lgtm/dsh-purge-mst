# Unlocked Mode control panel

The repository now ships a small, owner-authenticated browser panel for the reversible correction preset. It is a **separate, same-origin page**, not a replacement for the prebuilt `client.js` interface and not a new model feature.

| Theme | Screenshot |
|---|---|
| Light | [Active preset at desktop width](assets/unlocked-mode-panel-light.png) |
| Dark | [Active preset at desktop width](assets/unlocked-mode-panel-dark.png) |
| Narrow | [Active preset at 320 pixels](assets/unlocked-mode-panel-narrow.png) |

The screenshots were captured from the real panel served by a disposable DSH `0.3.0-rc.2` host with headless Microsoft Edge. They show the confirmed `active` state, not a mock success banner. The panel never displays tuning values, a rollback snapshot, an owner token, or provider data.

## Open it

1. Start DSH with the local preview installed, using the normal owner-authenticated browser session. The panel does not define a second login or accept a token in its URL.
2. Open this exact path on the **same origin** as the running DSH web interface:

   ```text
   /dsh-purge/unlocked/ui
   ```

3. Read the confirmed status. Choose the switch to open a confirmation dialog; read the scope and rollback consequences, then confirm or cancel. Closing the dialog with Escape or Cancel sends no write.
4. After a confirmed change the panel performs a fresh read and only then reports success. Choose **Check status** to read again. A refresh after the tab regains focus or visibility is silent and keeps the last actionable notice; an explicit Check status clears it.

The route is served only when the plugin's web server is attached. It does not add a launcher shortcut or a navigation item to the inherited prebuilt client. The inherited Boost controls still do not translate the backend's typed `unlocked_mode_conflict` into a dedicated explanation; use this panel or the local API instead when the preset is on.

## What it shows

| Confirmed observation | Status shown | Switch | Tone |
|---|---|---|---|
| `off` | Off | Off | Neutral |
| `active` | On | On | Success |
| `partial` | On, with changes | On | Warning, names the differing managed keys |
| `restart_required` | Restart needed | On | Warning, names the missing runtime attachments |
| Failed or malformed read | Status unavailable | No checked/unchecked claim; no write action | Error |

These labels distinguish what the profile saved from what the process is running. Only `active` uses success wording. `off` does not claim that inherited plugin options are disabled. `restart_required` means the choice is still on but is not fully active in the current process. For drift, the panel lists only `mismatchedTuning` key names supplied by the backend: another party changed those values, and turning off will restore the rollback copy for managed fields. It never displays the current private setting values or the saved copy.

The switch is a native button with `role="switch"` only when the server supplied a confirmed boolean. It is exposed as unavailable, without claiming a saved value, while loading or when status cannot be verified. Its accessible name is **Unlocked Mode**. Pending work keeps the last confirmed position and uses `aria-disabled="true"` rather than removing the control from keyboard order. A visible status mark and text accompany tone color. Saving, success, and non-error review messages use a polite live region; a failed mutation uses an alert region without a duplicate polite "status confirmed" message. The confirmation is a labelled modal dialog with safe Cancel focused first, Escape to cancel, and explicit focus return to the switch.

The panel uses logical CSS properties for right-to-left layout, a minimum 44-pixel button target, readable dark and light palettes, a narrow 320-pixel layout, and rules for reduced motion and forced colors. At narrow widths with enlarged text, fact values wrap within the card instead of pushing the document wider.

## Request and concurrency behavior

- `GET /dsh-purge/unlocked` returns the status and opaque `revision`. The browser accepts only a self-consistent response with the expected schema, status, booleans, attachment names, and a `rev1:` 64-hex revision. Unknown fields such as a snapshot or diagnostic prose are discarded by the projection. A failed, timed-out, or malformed read yields **Status unavailable**.
- Choosing the switch captures `{ enabled: !confirmed.enabled, expectedRevision: confirmed.revision }` and opens a dialog. It does not send a request or optimistically move the switch. Confirming sends one `POST` with JSON and `credentials: "same-origin"`, `cache: "no-store"`, and redirects rejected. Double activation while the dialog or request is open is ignored.
- A request timeout is eight seconds in the shipped controller. A timed-out or lost POST is an unknown outcome: no automatic write is replayed. The panel displays the error and performs a fresh GET. If that GET also fails, it stays **Status unavailable**.
- `409 stale_revision` never triggers an automatic POST retry. The panel reads fresh status, explains that another change was confirmed first, and requires the operator to choose again. A `409 unlocked_mode_conflict` from legacy controls is a mode conflict: turn Unlocked Mode off before changing those settings, or use this panel.
- `503 state_busy` means the cooperative maintenance lock prevented a commit. The panel reads status, pauses the switch for the server's bounded `Retry-After` interval, performs a fresh read when the pause ends, and requires a new user action. Whole-number seconds (including values longer than three digits) are capped to the range 1–60 seconds. An HTTP-date is converted to a delay using the response's `Date` header when available, falling back to the local clock; past or invalid values use the one-second floor, and future values are capped to 60 seconds. The current plugin sends `Retry-After: 1`; the date handling hardens the parser for other compliant responses. It never automatically retries the POST. The explanation remains visible after controls unlock.
- A `200` is not displayed as final on its own. The controller performs a fresh GET and uses that response as authoritative. Only a confirmed active state after an observed change receives the success message; an unchanged or differently settled state gets an informational explanation.
- Starting a new read invalidates older read tickets, and late replies after disposal are ignored. Focus or visibility reads are skipped while a mutation is pending, and the controller never runs a background read during the same lock. The backend revision, generation, shared lock, and recovery journal remain the authority across tabs and processes; this client guard is not a security boundary.

The backend still enforces owner admission, trusted host/origin fences, method restrictions, request size and media type, and the exclusive tuning guard documented in [Unlocked Mode](UNLOCKED_MODE.md). Enabling is allowed only through the panel or owner API; it is not a way to bypass those checks.

## HTTP surface and safety properties

Three fixed routes are registered through the same `registerPluginRoute` wrapper as the local API, so the host's plugin request and owner checks run before either GET asset is served.

| Route | Response |
|---|---|
| `/dsh-purge/unlocked/ui` | HTML document, `text/html; charset=utf-8` |
| `/dsh-purge/unlocked/ui/app.js` | External ES module, `text/javascript; charset=utf-8` |
| `/dsh-purge/unlocked/ui/app.css` | Stylesheet, `text/css; charset=utf-8` |

Only GET is accepted on each route; other methods receive `405` with `Allow: GET` and the same no-store/nosniff/referrer headers. The handler is an allow-list over three assets loaded once at module load; it performs no filesystem lookup from the request path, serves no directory listing, and treats query text as non-selector. Every response has `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`. HTML also has:

```text
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

There are no inline scripts or style attributes, event-handler attributes, external fonts or images, forms, frames, data URLs, `eval`, or HTML injection sinks in the shipped panel. Dynamic text uses `textContent`; the only dynamically generated list contains validated backend key names. The module uses no analytics, cookies, localStorage, sessionStorage, or IndexedDB. Same-origin is required: do not probe this route cross-origin, because the host can invalidate its owner session in response to a cross-origin request.

## Verification actually performed

### Automated `npm run check`

`test/unlocked-ui.test.mjs` exercises the extracted asset handler through real Node HTTP, mounts all routes through the exported web-server installer with a fake owner/guest connection, validates status mappings and contradictory API inputs, and drives the controller with a deterministic clock and controlled responses. Coverage includes the strict headers and CSP, GET-only methods, owner/guest/cross-origin admission, fixed asset allow-list and active-content sink checks, privacy projection, no optimistic update or second activation, one POST after confirmation, unknown outcome on timeout/network failure/unreadable confirmation, stale 409 review, busy cooldown and fresh GET without replay, failed follow-up reads, preserved notices on background reads, explicit clearing, and late-reply cancellation after disposal. These are isolated computed-response tests and do not establish real-model behavior.

### Scoped real-browser run

On 2026-12-29 the maintainer installed an unsigned local preview tarball into a fresh disposable `DSH_HOME` on Windows with DSH `0.3.0-rc.2`, then drove the actual panel through Playwright with installed Microsoft Edge 159 headless. Node.js was v26.13.1. No model or provider was called; the scratch profile and browser tooling were removed after the run.

Observed against the real host:

- The owner session loaded the panel and confirmed Off through GET. The enable dialog explained snapshot and rollback scope, focused Cancel first, had minimum control targets of at least 44 pixels, and did not flip the switch before confirmation. Escape closed it without sending a write and returned focus to the switch.
- Confirming enabled the real host preset; a fresh read showed Active with all layers true and a new revision. Light and dark screenshots show the confirmed state and reflect different computed theme colors.
- At 320 pixels and 200% root text the first browser pass found horizontal overflow in the fact list. The CSS was corrected to allow values to shrink and wrap; the rerun measured document width 320 with no overflowing controls, and the refreshed narrow screenshot was inspected. Right-to-left layout at 320 pixels showed no document overflow.
- Reduced-motion emulation removed the relevant transitions. Forced-colors emulation applied without script errors. Screenshots were visually reviewed for readable hierarchy, wrapping, and status visibility.
- While the panel held an enable confirmation, a separate owner request disabled the mode. Confirming the stale dialog returned a real `409`; the panel refreshed to Off, explained that another change was confirmed first, did not retry, and did not report success. A subsequent normal enable then disable both ended with fresh server-confirmed feedback and final API state Off with no snapshot present.
- The sole browser console entry was the browser's network log for the intentional `409` response. No unexpected console warning or error, uncaught page error, failed request, or CSP violation was observed.

The contrast auditor sampled visible text nodes in the confirmed Active state after theme transitions settled: 19 nodes in each theme. The lowest measured contrast was 6.30 in light and 7.77 in dark, both above the 4.5 normal-text threshold; decorative `aria-hidden` glyphs were excluded. This is a scoped automated measurement, not certification for every future theme, browser, zoom engine, or font.

An independent Antigravity read-only implementation review ran the UI tests and found no security, host-boundary, CSP, leakage, double-POST, or automatic-retry blocker. It identified three low-severity presentation issues—background reads erasing actionable feedback, implicit dialog focus restoration, and a duplicate polite announcement after an error. The maintainer fixed all three and added regression assertions. Its verdict remains a code review, not user testing.

### Limits of this evidence

No screen-reader software was driven, so the accessibility evidence is semantic inspection plus keyboard/DOM checks, not a manual assistive-technology audit. The live browser run exercised Off and Active with authenticated real backend responses, a real competing stale write, a normal restore, dark/light, narrow/RTL, reduced motion, forced colors, and enlarged text on Windows Edge only. It did not force a live `partial`, `restart_required`, `503`, or timeout state; those branches are covered by computed-response unit tests and CSS state definitions. It did not test Safari, Firefox, a physical mobile device, the prebuilt client's legacy controls, another DSH version or platform, a real model, crashes, or power loss. The panel is not evidence of how often a model refuses.

## Future human-assisted validation draft

This checklist has **not been run**. Claude Duet drafted it from a generic brief without repository access or code inspection; maintainers retained it as a proposed human-factors acceptance aid, not as evidence about this build. Use a disposable profile and invented settings, record app/browser/OS and assistive-technology versions, and record expected versus observed results. Stop if a real profile or unmanaged change is encountered.

- Record four facts separately: what the fresh status says is saved; what the running app has actually loaded as effective; whether a restart is still needed; and whether a named managed setting drifted from the preset. A switch position or success notice alone does not establish any of those facts. If the app cannot report loaded settings, mark effective status unverified.
- Check the restart boundary. Turning on and needing a restart must not be treated as effective until restarted. Turning off can likewise need a restart before a still-loaded layer goes away. Saving a value, loading it after restart, and being in effect are different observations.
- Change one managed value by hand and expect drift naming only that setting. Change an unrelated unmanaged value and expect neither drift nor restoration of that value. Turning the preset off does not undo earlier model output.
- Unplug the mouse and test with one named screen reader/browser pair. Check visible logical focus, announced switch name/role/position/status, one request per Space or Enter, focus staying put while saving with one “Saving” announcement, dialog title/consequence and contained focus, Escape changing nothing, and distinguishable success/conflict/restart/unavailable announcements. Browse by reading as well as Tab.
- On a local test proxy or test build, exercise three failures separately: request lost before arrival, reply lost after saving, and follow-up status read also failing. Expect only the first two to be explained by a later fresh status; count exactly one change request and no automatic replay. A manual resend with a consumed token should conflict. Restore and verify the baseline between cases. Do not disconnect a real session or kill a real app for this check.

Not covered by this draft or by claiming it passed: screen-reader conformance, inherited host screens, power-loss or disk-fault durability, unsupported filesystems or noncooperative writers, or model quality/safety/cost/speed. “Not tested” is not a pass.

## Design input and ownership

The original [settings control design](UI_DESIGN.md) came from a scoped Claude Duet draft without repository access. A second Claude Duet request in this round produced a self-contained generic simulated prototype; it used inline script/style and mock data, so it was not embedded or represented as this implementation. The standalone assets, controller, host wiring, tests, and production fixes were written and integrated by the maintainer. Antigravity's independent review supplied the three low-severity presentation findings above. The shipped page follows the repository's owner API and security model rather than either draft's unverified assumptions.

See [Testing](TESTING.md) for how this scoped run relates to the remaining live-host matrix, [the operator runbook](OPERATOR_RUNBOOK.md) for recovery and manual checks, and [Unlocked Mode](UNLOCKED_MODE.md) for the preset's behavior-level scope and limits.
