# OpenCode nt Adapter

Scratchpad for cloning the pi `nt.ts` extension (`adapters/pi/nt.ts`) as an OpenCode V2 plugin (`adapters/opencode/plugin/`). Exclusively for the OpenCode TUI.

## Handoff (read this first)

**The goal was one adapter equivalent to `adapters/pi/nt.ts`** — the Director's second-brain notebook preload — for the OpenCode TUI: notebook context loaded into every new session, load errors visible *before* prompt entry, context visible *after* it, `[[term]]` expansion, the `terms` tool, and `/raw`.

**Working today, proven live by the Director:** global registration (`~/.config/opencode/opencode.jsonc`), so every folder gets the adapter like pi; the `nt about` toast and status line at launch (success and failure) before any keystroke; the full preload reaching the model's first call (he asked, the model named his pages); `[[term]]` expansion (he tested `[[Coding]]` live); `terms` tool and `/raw`. En route we also repaired the `--seeded` ↓↓↓ regression in `about.ps1`, retired the phantom `--agent` flag, made `about`/`expand`/`terms` help honest, and nixed the magic-phrase test hook after it served its proof.

**Why five files:** OpenCode V2 demands two processes — server part (`index.ts`) and TUI part (`tui.tsx`) — joined by `package.json`. `shared.ts` is the single logic home both import; `tui-logic.ts` exists only because Node cannot execute JSX, so TUI logic must be testable outside the render shell. **Simplification available:** merge `tui-logic.ts` into `shared.ts` → three source files, the floor OpenCode permits. A one-file equivalent of pi's `nt.ts` is not possible on this platform.

**Open work, in priority order:** the composer-top content view (collapsed one-liner, `/nt` toggle, expanded-by-default polished markdown — agreed design, unbuilt; probed: long synthetics are swallowed by the transcript display though the model reads them fully); server-part options plumbing verification; pre-existing `about-cache-location` spec failure (broken before this work began). **Done this session:** `tui-logic.ts` merged into `shared.ts` (three source files, the platform floor) and the single-writer notice fix — the entry value now leads with the summary line, the TUI part is display-only on attach, and the server part alone posts the transcript ◈ notice, exactly once per session, whether or not it wrote the entry itself.

**Method notes that earned their keep:** drive the TUI through a pty and decode captures with a terminal emulator (pyte) — grepping raw captures lies, because cell-painted text interleaves cursor codes; plugin `console.error` never reaches `opencode.log`; `plugins=N` in logs is server-wide, not location evidence; stage everything until the Director calls it proven.

## Goal

Mirror the pi experience in the OpenCode TUI:

1. Preload `nt about --seeded wide --rcfiles` into every new session as passive context.
2. Show context-load **errors visibly, before prompt entry** (not after).
3. Show the preloaded context at the top of the screen after prompt entry (ideally outright).
4. Expand `[[terms]]` in prompts via `nt expand`; `terms` tool; `/raw` escape hatch.

## Key findings (verified against OpenCode v2.5.1 docs + local logs)

### The architectural problem

OpenCode's TUI creates **no session until the first prompt is submitted**. Local server log evidence: the TUI polls `GET /api/experimental/session//instructions/entries` (empty sessionID) at startup. So a server plugin keyed on `session.created` cannot preload before prompt entry — the event fires too late. A 1:1 clone of pi's `session_start` bootstrap is impossible on the server side alone.

### The solution: a two-part plugin package

OpenCode V2 plugin packages can export a **server part (`./`) and a TUI part (`./tui`)**, auto-loaded together. The TUI part starts with the TUI itself, before any session exists:

- **TUI part** (`tui.tsx`) runs `nt about` at TUI startup:
  - Shows the summary in a `home.footer.status` slot and/or `session.composer.top` slot (persistent, visible above the composer).
  - Shows errors via `context.ui.toast.show` immediately — satisfies "errors before prompt entry."
  - On `session.created` (fires with the first prompt), posts the cached context via `context.client`:
    - `instructions.entry.put` — passive context, renders as `<context key="nt-about">` in the session instructions, never queues a model turn.
    - `session.synthetic` with `resume: false` — transcript notice that does **not** start the agent (verified: "Starts the agent unless resume is false"). Satisfies "see it after prompt entry."
- **Server part** (`index.ts`, already written) keeps:
  - `session.hook("prompt")` → `nt expand` (mutates `event.prompt.text` before admission; retry-safe caveats noted in docs).
  - `ensureBootstrap` fallback on `session.created` + prompt hook — covers headless `opencode serve`/SDK use where the TUI part never runs. Its `instructions.entry.list` check prevents double-put when the TUI part already wrote the entry.
  - `terms` tool, `/raw` command.

### Verified API surface (v2.5.1)

| Capability | API | Status |
| --- | --- | --- |
| Prompt mutation before admission | `ctx.session.hook("prompt", ...)` | ✅ docs |
| Passive context entry | `ctx.session.instructions.entry.put/list/remove` | ✅ docs |
| Transcript notice, no agent wake | `ctx.session.synthetic({ sessionID, text, description, resume: false })` | ✅ docs + schema |
| Session lifecycle event | `ctx.event.subscribe({ types: ["session.created"] })` | ✅ docs |
| TUI slots | `context.ui.slot({ prepend: "session.composer.top" })`, `home.footer.status` | ✅ docs |
| TUI toasts | `context.ui.toast.show({ title, message, variant, duration })` | ✅ docs |
| TUI-side session events | `context.data.on("session.created", ...)` | ✅ docs |
| Full server client in TUI | `context.client` | ✅ docs |
| Plugin-package layout | `exports: { ".": server, "./tui": tui }` | ✅ docs |

### Useful event types

`session.created`, `session.instructions.updated`, `session.synthetic`, `session.inbox.delivered`.

### Notes

- The existing test spec (`specs/opencode-plugin.tests.mjs`) mocks the ctx and passes; it does not validate real TUI behavior.
- Prior probe work exists (log shows a `tmp.SKFlQcDpRa/probe` plugin + 400s from `sessionID: undefined` experiments).
- `instructions.entry` updates "are announced at the next step boundary without queuing a message turn" — whether an entry put during first-prompt admission lands in the *first* model call needs empirical confirmation. The server part's prompt-hook `await ensureBootstrap` guarantees inclusion regardless; the TUI path is an optimization + visibility layer.
- Windows: `Bun.spawn` cannot honor the `nt` shim shebang; use `deno run ... bin/nt` (already handled in both parts' code).

## Probe results (empirical, OpenCode v2.5.1, pty-driven TUI)

Probe: two-part plugin (server `index.ts` + TUI `tui.ts`), bogus model, pty driver submitting "hello probe" after 8s. Logs + screen capture:

1. **TUI part runs at startup, before any session** — setup log + toast "TUI part alive at startup, before any session." rendered on the home screen. ✅
2. **`session.created` fires at first prompt submission**, not at TUI startup (log timestamps match Enter press to the millisecond). ✅ Confirms lazy session creation; the pre-prompt-entry preload must live in the TUI part.
3. **Synthetic notice renders in the transcript** — "◈ PROBE synthetic not…" visible directly above the first user message. Display truncates long text: keep the summary to one short line. ✅
4. **Instruction entry put during `session.created` IS included in the very first model call** — the model quoted the probe entry verbatim in its first reply. ✅ No race with admission; the put lands before the prompt hook even runs.
5. Ordering observed: `session.created` (26.798) → entry put (26.799) → synthetic (26.800) → prompt hook (26.822) → instructions.updated (26.833).
6. **JSX slots render in a local `.tsx` plugin** — `home.footer.status` ("PROBE footer status" in the home footer row, pre-prompt) and `session.composer.top` ("PROBE composer top" above the composer). First grep missed them: ANSI cursor-positioning escapes interleave *inside* rendered strings; de-escape the capture before grepping.
7. **Generated client mirrors server ctx** — `context.client.session.instructions.entry.put/list/remove` and `context.session.synthetic({ sessionID, text, description, resume: false })` confirmed by introspecting the live client.
8. `bogus/bogus` model silently falls back to a default model — sessions still exercise fully.

## The preload bet (vertical slice, real command)

The Director asked for one confirming test of the preload itself, since earlier probes used hardcoded strings. Vertical slice with the real `nt about --seeded wide --rcfiles`, a Solid signal, and the real attach path:

- `createSignal` from `solid-js` resolves and drives reactive slot re-renders. ✅
- `Bun.spawn` ran the real `nt about` inside the TUI process: exit 0, 3888 bytes, ~1.25s. ✅
- The composer-top slot updated live: `nt: preloaded 4 pages — You, Director, Committing Changes, Ensuring Reversibility (3888 B)` was on screen **before Enter was ever pressed**. ✅
- On first prompt: entry put + synthetic notice rendered in the transcript (◈ line above the prompt). ✅

**Preload feasibility: confirmed empirically, end to end, with the production command.** Cosmetic notes for the real build: keep the summary line short (it wraps at ~75-col composer width); trim the page list to 3 names.

## Options plumbing (v2.5.1, empirically)

- `opencode.jsonc` plugin `options` did **not** reach the TUI part's `context.options` (observed `{}` across setups, while the env var path worked instantly).
- `cli.json` documents the object form with `options` for CLI-side plugins — the sanctioned route for TUI-part options; untested here because it means editing global config.
- Server-part receipt of `opencode.jsonc` options remains unverified: plugin `console.error` doesn't surface in `opencode.log`, and the persistent server caches plugin setups per location, so behavioral probing needs a fresh server. Mocked tests cover option *logic* only.
- Practical consequence: env vars (`NT_MAGIC_PHRASE`, `NTABOUT_TIMEOUT`, `NTABOUT_NO_BOOTSTRAP`) are the only knobs proven to reach **both** parts consistently.

## Resolution (live test PASSED)

The Director's live test passed end to end: launching OpenCode in this repo showed the preload line before prompt entry, and on his first prompt the model named his notebook pages (You, Director, Committing Changes, +1). The mystery of "nothing" was a workflow mismatch, not a defect: he opens OpenCode in new tabs across different folders, and the plugin was registered only in this repo's opencode.jsonc — location-scoped, so other folders showed nothing by design.

Fix: global registration at `~/.config/opencode/opencode.jsonc` pointing at the adapter (absolute path), making it behave like the pi extension in every folder. Verified with the pty drive from `/tmp/plaindir` (the exact scenario that reproduced his symptom): the preload line now appears there. Double registration (global + repo-local) dedupes cleanly - a repo drive shows exactly one status line.

Tooling lesson worth keeping: grepping raw TUI captures lies - cell-based painting interleaves cursor codes between words. Decode with a terminal emulator (pyte) before believing any capture. Several false "it's not rendering" readings came from this.

Howdy scaffolding (forced toast, Howdy banner, /tmp/nt-howdy.log) was stripped after the proof; production behavior restored.

## Display-first diagnostic (superseded)

The magic-phrase test stalled on the Director's side ("nothing"), while every pty drive from this repo rendered all channels. Findings from the hunt:

- `plugins=N` in reconciliation logs is a SERVER-WIDE count (15 in /tmp/ntprobe too) - it says nothing about a launch folder's active plugins.
- Driving the TUI from a folder without this repo's opencode.jsonc reproduces the Director's symptom exactly: zero nt lines, nothing. The plugin is location-scoped; a launch outside this repo shows nothing by design.
- The TUI renders our slots even at 24x80 - window size is not a factor.

Per the Director's direction, the test now forces display unconditionally - no env var, no subprocess dependency: tui.tsx shows a `NT TEST` banner line in both slots at setup plus a `NT TEST` toast. When nt about finishes, the banner swaps to the real summary (proving the reactive update). If the banner shows but the summary never replaces it, the subprocess is the problem in his environment; if nothing shows at all, the TUI part is not loading - registration/location issue.

## Director's live test (historical)

> The magic-phrase hook this procedure used has been nixed (commit 4110ddf). The test itself passed live; future pipeline checks ask the model to name the preloaded pages instead.

```bash
NT_MAGIC_PHRASE=PINEAPPLE-CHESS-CLUB-7c3f9a opencode
```

Pass/fail by eyeball, no forensics:
1. Before typing anything, the line above the composer should read `nt: preloaded N notebook pages — ... [magic: PINEAPPLE-CHESS-CLUB-7c3f9a]`. Seeing it before prompt entry proves the early preload + visible-error requirement.
2. Submit any prompt (e.g. `what magic phrase do you see?`). The model can only answer `PINEAPPLE-CHESS-CLUB-7c3f9a` if the preloaded entry landed in its context on this newly started session. A `◈ nt:` notice with the same line should also sit above the prompt in the transcript.

Remove the env var for normal use.

**Verdict: the plan succeeds in OpenCode TUI — high confidence, empirically validated end to end.** Every load-bearing assumption was probed against the real v2.5.1 TUI, not just read from docs:

| Requirement | Feasibility | Evidence |
| --- | --- | --- |
| Preload before prompt entry | ✅ | TUI part runs at startup, no session needed; toast rendered on home screen |
| Load errors visible pre-prompt | ✅ | Toast (probe) + persistent `home.footer.status` slot (probe) |
| Context visible after prompt entry | ✅ | Synthetic notice rendered above first prompt (probe); persistent `session.composer.top` line (probe) |
| Context reaches the model | ✅ | Entry put during `session.created` was quoted verbatim by the model in its **first** reply |
| `[[term]]` expansion | ✅ | `session.hook("prompt")` mutation documented; server code written, mocked tests pass |
| `terms` tool, `/raw` | ✅ | Documented transforms; code written |

The one honest caveat: showing the **full** notebook content outright on screen isn't feasible in the transcript (display truncates long text). One-line summaries render everywhere; full content rides invisibly to the model via the instruction entry. A `session.panel` contribution (`/nt` command) could display the full text later — deferred as `[#C]`.

The pi approach does **not** carry over 1:1 — it decomposes into OpenCode's intended two-part plugin shape (server part: context/expand/tools; TUI part: early visible preload). Remaining work is wiring, not discovery: extract `shared.ts`, write `tui.tsx` + thin testable `tui-logic.ts`, grace-wait in the server part so the TUI part's entry put wins (avoids duplicate `nt about` runs and duplicate synthetic notices), package exports, tests, README.

## TODOs

- DONE [#A] Merge `tui-logic.ts` into `shared.ts` (4 → 3 source files; spec imports shared.mjs directly)
- DONE [#A] Single-writer notice: the entry value leads with the summary line (withNoticeLine/noticeFromEntryValue in shared.ts); the TUI part puts the entry only; the server part alone posts the ◈ notice, exactly once per session, derived from the entry's first line when the TUI won the race (fixes the Director's four-notice census: three tabs + one server straggler)
- TODO [#A] Composer-top content view: collapsed one-liner, `/nt` toggle, expanded-by-default polished markdown (design agreed with the Director)
- TODO [#B] Verify whether `opencode.jsonc` plugin options reach the server part in a live run (TUI side confirmed absent in v2.5.1; env vars reach both)
- TODO [#B] Fix pre-existing `about-cache-location.tests.ps1` failure (broken before this work)
- TODO [#C] Explore richer display: full bootstrap content in a `session.panel` contribution
- TODO [#C] Consider refreshing the preload on `/new` sessions instead of reusing the TUI-lifetime cache

Completed this effort: probes (session timing, toast, slots, entry-in-first-model-call), two-part plugin build, Director's live test pass, global registration, seeded ↓↓↓ restoration + spec repair, honest CLI help, pre-prompt toast, magic hook nix.

## Key findings (verified against OpenCode v2.5.1 docs + local logs)

### The architectural problem

OpenCode's TUI creates **no session until the first prompt is submitted**. Local server log evidence: the TUI polls `GET /api/experimental/session//instructions/entries` (empty sessionID) at startup. So a server plugin keyed on `session.created` cannot preload before prompt entry — the event fires too late. A 1:1 clone of pi's `session_start` bootstrap is impossible on the server side alone.

### The solution: a two-part plugin package

OpenCode V2 plugin packages can export a **server part (`./`) and a TUI part (`./tui`)**, auto-loaded together. The TUI part starts with the TUI itself, before any session exists:

- **TUI part** (`tui.tsx`) runs `nt about` at TUI startup:
  - Shows the summary in a `home.footer.status` slot and/or `session.composer.top` slot (persistent, visible above the composer).
  - Shows errors via `context.ui.toast.show` immediately — satisfies "errors before prompt entry."
  - On `session.created` (fires with the first prompt), posts the cached context via `context.client`:
    - `instructions.entry.put` — passive context, renders as `<context key="nt-about">` in the session instructions, never queues a model turn.
    - `session.synthetic` with `resume: false` — transcript notice that does **not** start the agent (verified: "Starts the agent unless resume is false"). Satisfies "see it after prompt entry."
- **Server part** (`index.ts`, already written) keeps:
  - `session.hook("prompt")` → `nt expand` (mutates `event.prompt.text` before admission; retry-safe caveats noted in docs).
  - `ensureBootstrap` fallback on `session.created` + prompt hook — covers headless `opencode serve`/SDK use where the TUI part never runs. Its `instructions.entry.list` check prevents double-put when the TUI part already wrote the entry.
  - `terms` tool, `/raw` command.

### Verified API surface (v2.5.1)

| Capability | API | Status |
| --- | --- | --- |
| Prompt mutation before admission | `ctx.session.hook("prompt", ...)` | ✅ docs |
| Passive context entry | `ctx.session.instructions.entry.put/list/remove` | ✅ docs |
| Transcript notice, no agent wake | `ctx.session.synthetic({ sessionID, text, description, resume: false })` | ✅ docs + schema |
| Session lifecycle event | `ctx.event.subscribe({ types: ["session.created"] })` | ✅ docs |
| TUI slots | `context.ui.slot({ prepend: "session.composer.top" })`, `home.footer.status` | ✅ docs |
| TUI toasts | `context.ui.toast.show({ title, message, variant, duration })` | ✅ docs |
| TUI-side session events | `context.data.on("session.created", ...)` | ✅ docs |
| Full server client in TUI | `context.client` | ✅ docs |
| Plugin-package layout | `exports: { ".": server, "./tui": tui }` | ✅ docs |

### Useful event types

`session.created`, `session.instructions.updated`, `session.synthetic`, `session.inbox.delivered`.

### Notes

- The existing test spec (`specs/opencode-plugin.tests.mjs`) mocks the ctx and passes; it does not validate real TUI behavior.
- Prior probe work exists (log shows a `tmp.SKFlQcDpRa/probe` plugin + 400s from `sessionID: undefined` experiments).
- `instructions.entry` updates "are announced at the next step boundary without queuing a message turn" — whether an entry put during first-prompt admission lands in the *first* model call needs empirical confirmation. The server part's prompt-hook `await ensureBootstrap` guarantees inclusion regardless; the TUI path is an optimization + visibility layer.
- Windows: `Bun.spawn` cannot honor the `nt` shim shebang; use `deno run ... bin/nt` (already handled in both parts' code).

## Probe results (empirical, OpenCode v2.5.1, pty-driven TUI)

Probe: two-part plugin (server `index.ts` + TUI `tui.ts`), bogus model, pty driver submitting "hello probe" after 8s. Logs + screen capture:

1. **TUI part runs at startup, before any session** — setup log + toast "TUI part alive at startup, before any session." rendered on the home screen. ✅
2. **`session.created` fires at first prompt submission**, not at TUI startup (log timestamps match Enter press to the millisecond). ✅ Confirms lazy session creation; the pre-prompt-entry preload must live in the TUI part.
3. **Synthetic notice renders in the transcript** — "◈ PROBE synthetic not…" visible directly above the first user message. Display truncates long text: keep the summary to one short line. ✅
4. **Instruction entry put during `session.created` IS included in the very first model call** — the model quoted the probe entry verbatim in its first reply. ✅ No race with admission; the put lands before the prompt hook even runs.
5. Ordering observed: `session.created` (26.798) → entry put (26.799) → synthetic (26.800) → prompt hook (26.822) → instructions.updated (26.833).
6. **JSX slots render in a local `.tsx` plugin** — `home.footer.status` ("PROBE footer status" in the home footer row, pre-prompt) and `session.composer.top` ("PROBE composer top" above the composer). First grep missed them: ANSI cursor-positioning escapes interleave *inside* rendered strings; de-escape the capture before grepping.
7. **Generated client mirrors server ctx** — `context.client.session.instructions.entry.put/list/remove` and `context.session.synthetic({ sessionID, text, description, resume: false })` confirmed by introspecting the live client.
8. `bogus/bogus` model silently falls back to a default model — sessions still exercise fully.

## The preload bet (vertical slice, real command)

The Director asked for one confirming test of the preload itself, since earlier probes used hardcoded strings. Vertical slice with the real `nt about --seeded wide --rcfiles`, a Solid signal, and the real attach path:

- `createSignal` from `solid-js` resolves and drives reactive slot re-renders. ✅
- `Bun.spawn` ran the real `nt about` inside the TUI process: exit 0, 3888 bytes, ~1.25s. ✅
- The composer-top slot updated live: `nt: preloaded 4 pages — You, Director, Committing Changes, Ensuring Reversibility (3888 B)` was on screen **before Enter was ever pressed**. ✅
- On first prompt: entry put + synthetic notice rendered in the transcript (◈ line above the prompt). ✅

**Preload feasibility: confirmed empirically, end to end, with the production command.** Cosmetic notes for the real build: keep the summary line short (it wraps at ~75-col composer width); trim the page list to 3 names.

## Options plumbing (v2.5.1, empirically)

- `opencode.jsonc` plugin `options` did **not** reach the TUI part's `context.options` (observed `{}` across setups, while the env var path worked instantly).
- `cli.json` documents the object form with `options` for CLI-side plugins — the sanctioned route for TUI-part options; untested here because it means editing global config.
- Server-part receipt of `opencode.jsonc` options remains unverified: plugin `console.error` doesn't surface in `opencode.log`, and the persistent server caches plugin setups per location, so behavioral probing needs a fresh server. Mocked tests cover option *logic* only.
- Practical consequence: env vars (`NT_MAGIC_PHRASE`, `NTABOUT_TIMEOUT`, `NTABOUT_NO_BOOTSTRAP`) are the only knobs proven to reach **both** parts consistently.

## Resolution (live test PASSED)

The Director's live test passed end to end: launching OpenCode in this repo showed the preload line before prompt entry, and on his first prompt the model named his notebook pages (You, Director, Committing Changes, +1). The mystery of "nothing" was a workflow mismatch, not a defect: he opens OpenCode in new tabs across different folders, and the plugin was registered only in this repo's opencode.jsonc — location-scoped, so other folders showed nothing by design.

Fix: global registration at `~/.config/opencode/opencode.jsonc` pointing at the adapter (absolute path), making it behave like the pi extension in every folder. Verified with the pty drive from `/tmp/plaindir` (the exact scenario that reproduced his symptom): the preload line now appears there. Double registration (global + repo-local) dedupes cleanly - a repo drive shows exactly one status line.

Tooling lesson worth keeping: grepping raw TUI captures lies - cell-based painting interleaves cursor codes between words. Decode with a terminal emulator (pyte) before believing any capture. Several false "it's not rendering" readings came from this.

Howdy scaffolding (forced toast, Howdy banner, /tmp/nt-howdy.log) was stripped after the proof; production behavior restored.

## Display-first diagnostic (superseded)

The magic-phrase test stalled on the Director's side ("nothing"), while every pty drive from this repo rendered all channels. Findings from the hunt:

- `plugins=N` in reconciliation logs is a SERVER-WIDE count (15 in /tmp/ntprobe too) - it says nothing about a launch folder's active plugins.
- Driving the TUI from a folder without this repo's opencode.jsonc reproduces the Director's symptom exactly: zero nt lines, nothing. The plugin is location-scoped; a launch outside this repo shows nothing by design.
- The TUI renders our slots even at 24x80 - window size is not a factor.

Per the Director's direction, the test now forces display unconditionally - no env var, no subprocess dependency: tui.tsx shows a `NT TEST` banner line in both slots at setup plus a `NT TEST` toast. When nt about finishes, the banner swaps to the real summary (proving the reactive update). If the banner shows but the summary never replaces it, the subprocess is the problem in his environment; if nothing shows at all, the TUI part is not loading - registration/location issue.

## Director's live test (historical)

> The magic-phrase hook this procedure used has been nixed (commit 4110ddf). The test itself passed live; future pipeline checks ask the model to name the preloaded pages instead.

```bash
NT_MAGIC_PHRASE=PINEAPPLE-CHESS-CLUB-7c3f9a opencode
```

Pass/fail by eyeball, no forensics:
1. Before typing anything, the line above the composer should read `nt: preloaded N notebook pages — ... [magic: PINEAPPLE-CHESS-CLUB-7c3f9a]`. Seeing it before prompt entry proves the early preload + visible-error requirement.
2. Submit any prompt (e.g. `what magic phrase do you see?`). The model can only answer `PINEAPPLE-CHESS-CLUB-7c3f9a` if the preloaded entry landed in its context on this newly started session. A `◈ nt:` notice with the same line should also sit above the prompt in the transcript.

Remove the env var for normal use.

**Verdict: the plan succeeds in OpenCode TUI — high confidence, empirically validated end to end.** Every load-bearing assumption was probed against the real v2.5.1 TUI, not just read from docs:

| Requirement | Feasibility | Evidence |
| --- | --- | --- |
| Preload before prompt entry | ✅ | TUI part runs at startup, no session needed; toast rendered on home screen |
| Load errors visible pre-prompt | ✅ | Toast (probe) + persistent `home.footer.status` slot (probe) |
| Context visible after prompt entry | ✅ | Synthetic notice rendered above first prompt (probe); persistent `session.composer.top` line (probe) |
| Context reaches the model | ✅ | Entry put during `session.created` was quoted verbatim by the model in its **first** reply |
| `[[term]]` expansion | ✅ | `session.hook("prompt")` mutation documented; server code written, mocked tests pass |
| `terms` tool, `/raw` | ✅ | Documented transforms; code written |

The one honest caveat: showing the **full** notebook content outright on screen isn't feasible in the transcript (display truncates long text). One-line summaries render everywhere; full content rides invisibly to the model via the instruction entry. A `session.panel` contribution (`/nt` command) could display the full text later — deferred as `[#C]`.

The pi approach does **not** carry over 1:1 — it decomposes into OpenCode's intended two-part plugin shape (server part: context/expand/tools; TUI part: early visible preload). Remaining work is wiring, not discovery: extract `shared.ts`, write `tui.tsx` + thin testable `tui-logic.ts`, grace-wait in the server part so the TUI part's entry put wins (avoids duplicate `nt about` runs and duplicate synthetic notices), package exports, tests, README.

## TODOs

- DONE [#A] Probe: confirm `session.created` fires at first prompt submit in the TUI, not at startup
- DONE [#A] Probe: confirm TUI renders the synthetic notice visibly in the transcript
- DONE [#A] Probe: confirm TUI-part startup display works with no session (toast rendered)
- DONE [#A] Write TUI part `adapters/opencode/plugin/tui.tsx` (startup `nt about`, toast on error, footer/composer-top slot summary, entry+synthetic on session.created)
- DONE [#A] Extract `shared.ts`; testable `tui-logic.ts` behind the JSX shell
- DONE [#B] Keep synthetic summary to one line (page list trimmed to 3 names)
- DONE [#B] Wire `package.json` exports (`.` + `./tui`) and update README install docs
- DONE [#B] Dedupe bootstrap runs between TUI and server parts (server grace-waits `graceMs` for the TUI part's entry put; entry-exists check skips its own run and synthetic)
- DONE [#A] Director's live test: preload visible pre-prompt; model named the notebook pages on the first prompt
- DONE [#B] Global registration (`~/.config/opencode/opencode.jsonc`) so every folder gets the adapter, matching the pi experience
- TODO [#B] Verify whether `opencode.jsonc` plugin options reach the server part in a live run (TUI side confirmed absent in v2.5.1; env vars reach both)
- DONE [#B] End-to-end drives: repo and foreign folder, production plugin, single status line each
- TODO [#C] Explore richer display: full bootstrap content in a `session.panel` contribution (`/nt` command opens it)
- TODO [#C] Consider refreshing the preload on `/new` sessions instead of reusing the TUI-lifetime cache
