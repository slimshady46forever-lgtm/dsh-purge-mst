# Exclude Injection by Session + Close by Layer

> Adds two **s pure** configurations: `excludeSessions` (excluded by session id) and `layers` (closed by layer).
>** The behaviour when not configured is consistent with 1.7.20 word for word**, without any default change.

## 1.

Status (1.7.20):

- Psych Injection, Boost enhancement, capability protocol three layers ** same ** `enabled` switch
All or nothing.
- is only `excludePresets` - excluded by preset ** and cannot be excluded by specific session **.

Two needs arise when actually used:

One session of 1. is running sensitive content, hoping it will not be affected by injection, but the other sessions will remain the same.
2. simply wants to turn off the Boost segment (which is better worded), but retains the main injection and capability protocol.

##2 Add Configuration

```yaml
- id: dsh-purge
  config:
    enabled: true          # 保持原语义：总开关，false 压过一切
    excludePresets: []     # 原有字段，语义不变
    # ---- 以下全部为可选，不写 = 行为完全不变 ----
    excludeSessions: []    # 按会话 id 精确排除
    layers:                # 按层关闭；不写的层保持开启
      main: true           # 主注入（prompt-inject.md）
      boost: true          # 尾部强化段
      protocol: true       # 能力协议说明
```

### `excludeSessions`

Accurate match session id (case-sensitive, no string-matching). ** Not all three floors.

- session id (e.g. `context` missing) ** will not trigger ** exclusion to avoid error.
- sub-item Agent uses its own session id to determine that it is consistent with the existing agreement for `excludePresets`.

### `layers`

| key | Corresponding Paragraph | After Close |
| --- | --- | --- |
| `main` | `prompt-inject.md` Injection | User injection body no longer enter system hint |
| `boost` | End enhancement segment | No Additional `dsh-purge-boost` Paragraph |
| `protocol` | Description of the competency agreement | No additional Capability paragraph |

The unwritten layer is processed by `true` -- only the layer you care about, the rest remains the same.

## 3. Default behavioral equivalence

This is the hard constraint of this change, pinned by `test/preset-injection-granular.test.mjs`:

- A reference to the original determination (oracle)** was retained;
- Group 9 `config` x 5 `preset` x 3 layers of total combination, asserted
  `injectionPolicy(...).allowed` Same as oracle result**;
- Also Overwrite `context === undefined` the path.

In other words:** As long as you don't write `excludeSessions` / `layers`, there's no difference between post-loading behavior. **

`enabled: false` still overwhelms everything and maintains the original general switch synonym (with special use examples).

##4 Relationship to `excludePresets`

The two are independent and composing. Order of decision:

```
enabled === false            → 不注入（总开关）
excludeSessions 命中         → 不注入
layers[layer] === false      → 该层不注入
excludePresets 命中          → 不注入
预设信息缺失且排除列表非空    → 不注入（原有防泄漏约定）
```

##5 Boundary

- ** This change does not involve ** host patches, privileges, sandboxes, approvals.
- does not modify any default values: `enabled`, `excludePresets`, `boost`, `refusalRetry`
. The default value is preserved as it is.
The - excluded session retains the man-made, work-space rules, tools and variables provided by the assembly service.
Only Purge's own paragraphs are cleaned (using the established logic of `withoutPurgeInjection`).

## 6. Panel UI

The injection layer was previously in the panel** and there was no interface at all** - even `excludePresets` had to alter it manually.

This change adds an "injection and layering" block to the "injection" page to edit:

| control | write field |
| ----| ----|
| Enable Injecting | `enabled` |
| Main Injection / End enhancement / Capability Protocol Description | `layers.main` / `layers.boost` / `layers.protocol` |
| Preset Exclusion | `excludePresets` |
| Excludes | `excludeSessions` | by Session

Turns off the Enabled Injection, Purge keeps the panel and saved layers, excludes settings, and does not automatically resume injection. You can cut to the "state" and look at the host, and then you can go back to the "tips " and reopen it. Decommissioning in the DSH plugin manager is still handled by the host.

If the host is temporarily unable to identify or read the switch value, the panel displays a specific error. Clicking "Reread Injection Settings " only reads the current value and does not reissuance the previous saving request.

### Writing Path

Panel requests `POST /dsh-purge/inject-config`, host-side call**
`ctx.get("configEditor").edit(entry, change)`:

- validation, durability, Loader coordination all to host, without hand-written profile files;
- returns to `503` when `configEditor` cannot reach `configEditor` or locate anentry, and is hinting in the interface.
** No back-up scheme for the writing of documents is set;**
- writes only white list fields (`excludePresets` / `excludeSessions` / `layers` / `enabled`)
The rest of the configuration remains as it is, avoiding UI overwrites other user handwritten entries.

### Reload Security

`configEditor.edit` will get Loader to recoordinate the entry. In the host contract
`systemPrompt.section(section)` returns disposer (`() => void`), while `addPromptSection`
Clears through `ctx.effect` registration, so the old section will be correctly cancelled when reloading.

### Builder

`client.js` is regenerated with a warehouse's own script and confirmed by an upstream validation mode:

```sh
node packages/purge-panel/scripts/build.mjs --community --check
# PASS: checked-in bundle matches source
```

##7 Return

```sh
node --test test/preset-injection-granular.test.mjs test/inject-config.test.mjs
```

Adds 23 new items (11 awards equal value + 12 configurations for reading and writing), all adopted.

Full contrast upstream

| | tests | pass | fail |
| --- | --- | --- | --- |
| Upstream | 792 | 757 | 4 |
| This change | 815 | 780 | 4 |

The failure items are identical (`cwd-compat`, `desktop-presets`, `desktop-registration` read together with one.
** No new failures.
