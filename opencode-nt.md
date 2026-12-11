# OpenCode nt Adapter

Scratchpad for cloning the pi `nt.ts` extension (`adapters/pi/nt.ts`) as an OpenCode V2 plugin (`adapters/opencode/plugin/`). Exclusively for the OpenCode TUI.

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
6. `bogus/bogus` model silently falls back to a default model — sessions still exercise fully.

**Verdict: the plan succeeds in OpenCode TUI.** The pi clone decomposes into a server part (context + expand + tools) and a TUI part (early visible preload), which is OpenCode's intended two-part plugin shape.

## TODOs

- DONE [#A] Probe: confirm `session.created` fires at first prompt submit in the TUI, not at startup
- DONE [#A] Probe: confirm TUI renders the synthetic notice visibly in the transcript
- DONE [#A] Probe: confirm TUI-part startup display works with no session (toast rendered)
- TODO [#A] Write TUI part `adapters/opencode/plugin/tui.tsx` (startup `nt about`, toast on error, footer/composer-top slot summary, entry+synthetic on session.created)
- TODO [#B] Keep synthetic summary to one line (transcript display truncates)
- TODO [#B] Wire `package.json` exports (`.` + `./tui`) and update README install docs
- TODO [#B] Dedupe bootstrap runs between TUI and server parts (entry-list check timing/race)
- TODO [#C] Explore richer display: full bootstrap content in a `session.panel` contribution (`/nt` command opens it)
