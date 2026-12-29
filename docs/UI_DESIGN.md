# Settings control design for a future Unlocked Mode switch

> **Status:** design proposal for the inherited client. The prebuilt `client.js` in this private preview does not render this card. The fork now ships a separate owner-authenticated [control panel](UNLOCKED_MODE_UI.md) instead; its scoped browser evidence does not certify this proposed embedded layout or a manual assistive-technology audit. Integrating this card into the inherited client and explaining backend conflicts in its tuning editors remain open.

Claude Duet produced an accessibility-focused draft in a scoped chat on 2026-12-29 from a written brief. It did not inspect this repository or run the application. The maintainer adapted the draft to the actual owner API described in [Unlocked Mode](UNLOCKED_MODE.md), rejected assumptions that do not hold here, and added the backend conflict contract in [the operator runbook](OPERATOR_RUNBOOK.md). The draft is not a substitute for implementation review or user testing.

## Information hierarchy

Render title, persisted status, switch, one-line consequence, optional action, and details in that order. Status always includes text and a shape or icon, not color alone. Distinguish the saved choice (`enabled`) from what is effective (`status`, `layers`) and from what is merely attached (`attached`).

| Backend observation | Label | Switch reflects | Tone | Available action |
|---|---|---|---|---|
| `status: "off"` | Off | `enabled: false` | Neutral | Turn on, with the snapshot explanation |
| `status: "active"` | On | `enabled: true` | Success | Turn off |
| `status: "partial"` | On, with changes | `enabled: true` | Warning | Review changed names; reapply the preset or turn off and restore |
| `status: "restart_required"` | Restart needed | `enabled: true` | Warning, never success | Explain which attachments are missing; restart DSH cleanly |
| GET failed, malformed response, or unknown status | Status unavailable | Do not claim either saved value | Error | Check again |

Only `active` may use success styling or wording such as “in effect.” `restart_required` means the preset is saved but is not fully running. `partial` means some managed tuning values differ; show `mismatchedTuning` key names only, never values or the rollback snapshot. `attached.budget` being true does not mean corrections are armed when both effective correction layers are off.

Turning off in a healthy running process is dynamic; do not invent a restart requirement for `off`. If a request fails or times out, the UI does not know the resulting state and must not guess Off or show success.

## Copy baseline

Use the host's translation mechanism if one is available. Keep named settings truthful to this preset.

| Place | Copy |
|---|---|
| Title | Unlocked Mode |
| Explanation | Applies a saved correction preset to this profile only. |
| Off | Off. Inherited plugin settings still apply. |
| Active | On. The preset is active in this process. |
| Partial | On, with changes. Some managed settings differ from the preset: {names}. |
| Restart required | Restart needed. The preset is saved but not fully active. |
| Unavailable | Status unavailable. We can't confirm whether the preset is on. |
| Saving | Saving… |
| Failed mutation | Couldn't confirm the change. Check the current status before trying again. |
| Not allowed | You don't have permission to change this. |
| Conflict from a legacy control | Unlocked Mode is on. Turn it off before changing these settings. |

**Turn-on confirmation:** “Save a rollback copy of the managed settings and apply the preset? Turning Unlocked Mode off restores that copy. Other settings are not saved or restored.”

**Turn-off with drift:** warn that turning off restores the rollback snapshot and discards post-activation edits to the listed managed keys. Explain that it does not disable inherited features outside that snapshot.

Do not promise that the preset makes a particular model answer in a particular way, avoids provider-side controls, or changes model weights.

## Accessibility and interaction

- Use a native button with `role="switch"`, `aria-checked="true|false"`, and an accessible name matching the visible title. Do not use `mixed`; drift is status text, not a third checked state.
- Associate the explanation and status through `aria-describedby`. Space and Enter operate the switch, Tab reaches it, and focus remains clearly visible.
- While a transition is pending, mark the switch `aria-disabled="true"` and ignore additional presses without removing it from the focus order. Set `aria-busy="true"` on the status area. Do not move the switch optimistically; render the server-confirmed state.
- Announce saving and the final result once in a polite status region. Reserve an alert role for a failed mutation. Background status checks that change nothing should not interrupt a screen reader.
- For confirmation dialogs, use a labelled modal, move focus to the safe action, trap focus, close on Escape, and restore focus to the switch when the dialog closes. If focus was on a control that becomes hidden in Unavailable state, move it to Check again.
- Keep at least a 44 by 44 CSS-pixel hit target. Verify text contrast, keyboard access, 200% text scaling, a narrow 320-pixel layout, forced colors, and right-to-left layout. Honor `prefers-reduced-motion` by removing sliding/spinning animation while keeping textual progress.

## Race and failure rules

1. Serialize mutations in the client with a lock acquired before the first `await`. Read `GET /dsh-purge/unlocked` and capture its `revision` before enabling the control. Send the explicit target and observed precondition `{ "enabled": true | false, "expectedRevision": "<captured revision>" }`, never a toggle. A missing revision, failed GET, or malformed response makes the control Unavailable; do not invent or reuse a token.
2. Maintain a rising request sequence. Starting a mutation invalidates earlier GETs; abort them where possible and ignore late replies even if abort is unsupported.
3. Do not run a background status refresh during a mutation. Run a fresh GET after it settles and render from that authoritative read. A POST response alone may be staler than a later operation in another tab.
4. After a timeout, treat the outcome as unknown. Do not automatically retry the old POST; GET the status first. If that check fails, show Unavailable. A `409 stale_revision` means this request did not commit against the observed state: re-read, compare the new status and `revision` with the operator's intent, and require a fresh confirmation rather than replaying automatically. A `503 state_busy` response means no commit occurred; keep the control disabled, respect `Retry-After`, and read current status before retrying with its revision. A successful `200` contains the new revision and `changed`, but a later fresh GET is still authoritative for what the interface displays.
5. Refresh on focus or when the settings page becomes visible again, discard replies after unmount or profile change, and ignore any response referring to a different profile.
6. Keep the existing strict backend rejection of legacy tuning edits while Unlocked Mode is on. A future client should display the typed `unlocked_mode_conflict` explanation instead of presenting a generic server failure. Do not work around it by editing state files.

The owner API provides optimistic concurrency at the plugin boundary: each `revision` authorizes at most one committed transition from the observed state, and a persisted generation prevents an older token from becoming valid again after a round trip. The plugin's cooperative maintenance lock also serializes matching transitions and supported tuning writers for the same resolved profile, including separate cooperating processes. It does not make direct filesystem edits, unsupported external writers, or profiles reaching shared files through different symlink paths transactional. A stale-response guard in one tab is not a substitute for sending the precondition and handling `409`/`503`. Do not show “Saved” for a typed rejection or claim that a lost response proves which client committed.

## Acceptance checklist for the implementation

- [ ] Every status above renders the correct label, tone, switch state, and action; unavailable and restart-required never look successful.
- [ ] Double activation, or Space followed by Enter, dispatches one POST.
- [ ] Two clients that read the same revision can produce at most one success; the stale client sees a conflict, refreshes, and does not replay automatically.
- [ ] A busy response makes no optimistic change and retries only after a fresh read; a lost response leads to a status check, not a second blind write.
- [ ] A slow GET started before a mutation cannot overwrite the newer state.
- [ ] A timeout causes no automatic second POST and leads to a status check.
- [ ] Focus survives pending state and returns after each dialog.
- [ ] The switch exposes name, role, and checked state and result announcements occur once.
- [ ] Drift lists key names without values and turning off warns before restoring.
- [ ] Turning off restores managed settings and leaves unrelated settings and inherited plugin options untouched.
- [ ] Legacy Boost controls explain the `409` conflict while the mode is on.
- [ ] 200% text, 320-pixel width, keyboard-only navigation, forced colors, and reduced motion are checked.
- [ ] No test or demo uses a real daily profile, model key, session token, or private transcript.

Avoid optimistic success, green “Saved” while a restart is pending, guessed Off on failed GET, color-only status, transient-only error toasts, automatic POST retries, or wording that the preset restores all settings or changes model weights.
