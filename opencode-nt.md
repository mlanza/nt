# OpenCode nt Adapter

Component spec for the OpenCode TUI counterpart of the pi extension (`adapters/pi/nt.ts`), implemented as an OpenCode V2 plugin package at `adapters/opencode/plugin/`. Install and config snippets live in the README; this file records what the thing *is*, what is still *open*, and how it was *proven* — in that order.

The delineation is deliberate:

- **Sections 1–7 are decided.** Implemented behaviour and verified platform facts. Read as reality.
- **Section 8 is proposed.** Open work, in priority order, in the shape [[Tasking]] prescribes.
- **Appendices are history.** Work narrative and superseded diagnostics, kept for provenance only. Nothing in an appendix overrides a section.

## 1. What it is

Mirrors the pi experience in the OpenCode TUI:

1. Preloads `nt about --seeded wide --rcfiles` into every new session as passive context.
2. Reports context-load failures visibly **before** prompt entry.
3. Shows a one-line preload summary on screen **after** prompt entry (see §4 for the display ceiling).
4. Expands `[[terms]]` in prompts via `nt expand`, exposes the `terms` tool, and provides `/raw` as an escape hatch.

Goals 1, 2, and 4 are met in full. Goal 3 is met as a one-line summary; showing the *full* notebook text on screen is blocked by the platform and remains open in §8.

## 2. Behaviour contract (decided)

### Preload timing

The TUI creates no session until the first prompt is submitted, so the preload has two halves:

- **TUI part** runs `nt about` at TUI startup, before any session exists. The result is cached in-process.
- **On `session.created`** (fires with the first prompt) the TUI part writes the cached output as an instruction entry under key `nt-about`.
- **Server part** is the fallback for headless runs (`opencode serve`, SDK) where the TUI part never loads. It grace-waits (default 600 ms, polling every 100 ms) for the TUI part's entry, then writes its own only if none exists.

An entry put during `session.created` does reach the model's **first** call; this was proven, not assumed (§Appendix A, item 4).

### Display

- `home.footer.status` (append) and `session.composer.top` (prepend) both show the same live status line, driven by a Solid signal, so the line is present pre-prompt and stays current afterward.
- The summary line reads `nt: preloaded N notebook pages — A, B, C +N more (38.2 KB).` — three names, an overflow count, and a size (`B` under 1 KB, else one decimal in `KB`). Failures read `nt: notebook context unavailable — <reason>: <first stderr line>`.
- The preload spans a new top-level session only. Continued and resumed sessions are not seeded, and child/subagent sessions are never seeded.
- Load outcomes (success and failure alike) also arrive as a toast, so a failure is visible before the Director types anything.

### One writer for the ◈ notice

The entry value leads with the summary line. The TUI part puts the entry and does nothing else. The server part alone posts the transcript ◈ notice, exactly once per session, deriving its text from the entry's first line when the TUI won the race. This is what ended the four-notice census (three tabs plus one server straggler); do not add a second notice writer.

### Term expansion, `terms`, `/raw`

- Server-side `session.hook("prompt")` rewrites `event.prompt.text` through `nt expand` before admission. Retry-safe caveats are in the OpenCode docs.
- The `terms` tool is backed by `nt about` and truncates output before returning it.
- `/raw <prompt>` sets an admission marker that opts the prompt out of expansion.

### Registration

Global registration at `~/.config/opencode/opencode.jsonc`, pointing at the adapter by absolute path. Per-folder registration is location-scoped by design, which proved wrong by intent — the Director opens tabs across many folders and expects the notebook everywhere. Double registration (global plus repo-local) dedupes to exactly one status line.

## 3. Architecture

OpenCode V2 requires two processes for this job, joined by a plugin package:

| File | Role |
| --- | --- |
| `index.ts` | Server part: bootstrap fallback, prompt hook expansion, `terms` tool, `/raw`, and the sole ◈ notice writer |
| `tui.tsx` | TUI part: render shell only — startup `nt about`, slots, toast, entry put on `session.created` |
| `shared.ts` | All logic both parts import; deliberately JSX-free so it is testable under Node |
| `package.json` | `exports: { ".": "./index.ts", "./tui": "./tui.tsx" }` |

Three source files is the floor the platform permits. A one-file equivalent of pi's `nt.ts` is not possible here: the server cannot know about a session before prompt entry, and Node cannot execute JSX.

First-prompt sequence, as observed: `session.created` → entry put → synthetic/notice → prompt hook → `instructions.updated`.

## 4. Platform constraints (verified, not negotiable)

- **No session at startup.** Server-side `session.created` cannot satisfy "errors before prompt entry."
- **The transcript truncates long text.** Multi-line synthetic content is unreadable on screen even though the model receives all of it. Hence one-line summaries; full text rides invisibly in the entry.
- **The composer is ~75 columns.** Longer status lines wrap and look broken.
- **`instructions.entry` updates are announced at the next step boundary** without queuing a model turn — which is exactly what makes the preload passive.
- **Synthetic notices need `resume: false`**, or they start the agent.
- **`plugins=N` in server logs is server-wide**, not evidence about a launch folder's plugins.
- **Window size is irrelevant.** Slots render at 24x80.
- **Plugin `console.error` never reaches `opencode.log`.** Logs are not a debugging channel for plugin code.
- **The server caches plugin setups per location**, so behavioural probing of options requires a fresh server.
- **Windows:** `Bun.spawn` cannot honour the `nt` shim shebang; both parts shell out through `deno run ... bin/nt` instead.

## 5. Configuration

Reach has been proven for env vars in both parts. `opencode.jsonc` plugin options are confirmed absent from the TUI part in v2.5.1; the README's claim that they reach the server part is the intended route, not yet demonstrated — see §8.

| Knob | Form | Effect |
| --- | --- | --- |
| `NTABOUT_NO_BOOTSTRAP` | env | Disable bootstrap in both parts |
| `--no-ntabout` | CLI flag | Same, for the TUI part |
| `NTABOUT_TIMEOUT` | env, seconds | `nt about` timeout; default 10 s; exit code 124 on expiry |
| `timeout` | plugin option | Same timeout, consulted when the env var is absent |
| `graceMs` | plugin option | Server-part grace-wait for the TUI part's entry; default 600 ms |
| `bootstrap` / `ntabout` | plugin options | `false` disables bootstrap |
| `expand` | plugin option | `false` disables prompt expansion |
| `terms` | plugin option | Alternative command for the `terms` tool |

Protocol constants to keep in step: instruction entry key `nt-about`, timeout exit code `124`, grace poll interval 100 ms.

Config-derived behaviour: `[cache] location = "dotfile"` in `config.toml` (or `NOTE_CONFIG`) adds `--dotfile` to both the bootstrap and `terms` invocations.

## 6. Verified API surface (OpenCode v2.5.1)

| Capability | API | Status |
| --- | --- | --- |
| Prompt mutation before admission | `ctx.session.hook("prompt", ...)` | docs; mocked tests; exercised live via `[[Coding]]` expansion |
| Passive context entry | `ctx.session.instructions.entry.put/list/remove` | docs; proven live |
| Transcript notice, no agent wake | `ctx.session.synthetic({ sessionID, text, description, resume: false })` | docs + schema; proven live |
| Session lifecycle event | `ctx.event.subscribe({ types: ["session.created"] })` | docs; proven live |
| TUI slots | `context.ui.slot({ prepend: "session.composer.top" })`, `home.footer.status` | docs; proven live |
| TUI toasts | `context.ui.toast.show({ title, message, variant, duration })` | docs; proven live |
| TUI-side session events | `context.data.on("session.created", ...)` | docs; proven live |
| Full server client in TUI | `context.client` | docs; introspected live |
| Plugin-package layout | `exports: { ".": server, "./tui": tui }` | docs; proven live |
| Solid reactivity in slots | `createSignal` from `solid-js` | proven live |

Useful event types not yet used: `session.instructions.updated`, `session.synthetic`, `session.inbox.delivered`.

## 7. Tests

- `specs/opencode-plugin.tests.mjs` — mocks the plugin context and covers option logic and shared helpers. Passes. It does not validate real TUI behaviour; only a pty drive does that.
- The `about.ps1` suite (`about-*`, `section`, `shell-*`, `text-hygiene`) — covers the CLI the plugin shells out to. All pass except the known `about-cache-location` failure tracked in §8.

## 8. TODOs

- TODO [#A] Composer-top content view: collapsed one-liner, `/nt` toggle, expanded-by-default polished markdown (design agreed with the Director)
- TODO [#B] Verify whether `opencode.jsonc` plugin options reach the server part in a live run (TUI side confirmed absent in v2.5.1; env vars reach both)
- TODO [#B] Fix pre-existing `about-cache-location.tests.ps1` failure (broken before this work; still reproduces — `Test-AboutCacheFresh` cannot find the `.ntabout` path `Get-AboutCachePath` handed it)
- TODO [#C] Explore richer display: full bootstrap content in a `session.panel` contribution (`/nt` command opens it)
- TODO [#C] Consider refreshing the preload on `/new` sessions instead of reusing the TUI-lifetime cache

## Appendix A. Verification log (history)

How each load-bearing assumption was established. Kept because it says *why* the design is shaped this way, not because it is still running.

1. **TUI part runs at startup, before any session** — setup log plus a toast on the home screen. ✅
2. **`session.created` fires at first prompt submission** — log timestamps matched the Enter press to the millisecond. ✅ This is the finding the whole two-part design rests on.
3. **Synthetic notices render in the transcript, truncated** — visible directly above the first user message, long text swallowed. ✅
4. **An entry put during `session.created` reaches the first model call** — the model quoted the probe entry verbatim in its first reply, with no race against admission. ✅
5. **JSX slots render in a local `.tsx` plugin** — both slots visible pre-prompt. The first grep missed them because ANSI cursor escapes interleave *inside* rendered strings. ✅
6. **The generated client mirrors server ctx** — confirmed by introspecting the live client. ✅
7. **The real command works, not just hardcoded strings** — `nt about --seeded wide --rcfiles` inside the TUI process: exit 0, 3888 bytes, ~1.25 s; the composer-top line updated live before Enter was pressed, and on the first prompt the entry put and notice both landed. ✅ At the time the line read `nt: preloaded 4 pages — You, Director, Committing Changes, Ensuring Reversibility (3888 B)`; the shipped format differs (see §2).
8. **The Director's live pass** — the line appeared pre-prompt and the model named his notebook pages on his first prompt. ✅

Method notes that earned their keep:

- Drive the TUI through a pty and decode captures with a terminal emulator (pyte). Grepping raw captures lies: cell-painted text interleaves cursor codes *between words*, which produced several false "it is not rendering" readings.
- `bogus/bogus` as a model silently falls back to a default, so sessions still exercise fully.
- Stage everything until the Director calls it proven.

**Diagnosis worth remembering:** the famous "nothing" was a workflow mismatch, not a defect — the plugin was registered only in this repo's `opencode.jsonc`, and he opens tabs in other folders. Reproducing his symptom meant launching from a folder without that config; the fix was global registration.

## Appendix B. Superseded attempts (history)

Retired, recorded so they are not resurrected:

- **Magic-phrase test hook** (`NT_MAGIC_PHRASE`, `PINEAPPLE-CHESS-CLUB-7c3f9a`) — proved the entry reached the model, then was nixed in commit `4110ddf`. Future pipeline checks ask the model to name the preloaded pages instead.
- **Display-first diagnostic** — a forced `NT TEST` banner and toast in both slots, used to distinguish "TUI part not loading" from "subprocess failing" on the Director's machine. Purpose served; production display restored.
- **Four-notice census** — three tabs plus one server straggler each posting a ◈ notice. Fixed by the single-writer rule in §2; the entries-then-notice duplication it replaced is gone.
- **`tui-logic.ts` as a fourth file** — merged into `shared.ts`; the spec imports `shared.mjs` directly.
- **Phantom `--agent` flag** — retired from `about`.
