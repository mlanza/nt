# Pi notebook adapter

[nt.ts](nt.ts) supplies prompt expansion, `/raw`, the `terms` tool, and notebook context for new sessions. See the [setup and rcfile documentation](../../README.md#pi-π).

## Startup ordering

The adapter shares one bootstrap promise per session between `session_start` and `before_agent_start`. The latter waits for notebook expansion before the first model request, even when a CLI extension submits its task before this adapter's startup handler runs.

An existing `nt-about-bootstrap` message on the active branch prevents another preload. Returning to a seeded session therefore does not repeat `nt about`, including on reload, resume, fork, or a `--continue` launch. If the message is absent, the adapter supplies baseline context regardless of the session-start reason or original process flags. In particular, `/new` and `/baton` can bootstrap fresh context even when the process originally launched with `-c` / `--continue`; launcher-first ordering shares the same work rather than caching a skipped startup. `--no-ntabout` remains an explicit process-wide opt-out, including later new sessions.

The bootstrap uses `pi.sendMessage(..., { triggerTurn: false })`. While Pi prepares a run, this queues the context for persistence before the initial prompt rather than steering it into a later turn. The visible `nt-about-bootstrap` message remains in model context and renders when the session is restored.

## Duplicate-row investigation

The Pi tool installed through `pi-yum/subagent.js` launches keep-mode workers through `subagent/.pi/extensions/subagent/index.ts`, which loads `startup-prompt.ts` using `--extension`. This differs from the CLI launcher in `subagent/launch.ts`. The startup extension calls `pi.sendUserMessage()` during `session_start`, allowing run preparation to overlap notebook expansion.

Before the ordering fix, a worker's first request lacked its notebook preload. When asked whether the “You” page was in context, the worker called `terms` for that page. Both the tool result and the later preload rendered as `[nt about]`, producing identical rows. Session inspection confirmed one bootstrap entry plus one `terms` result—not two bootstrap entries or two renders of the same component.

Verification used the actual keep-mode subagent tool with Pi 1.10.0 and the same riddle/configuration prompt that reproduced the duplicate. Waiting for startup fixed the ordering and prevented redundant lookups in two runs, but another worker still chose to verify “You” through `terms`. Ordering alone therefore did not guarantee a single page display.

The `terms` tool now compares successful lookup output against bootstrap messages on the active branch. An exact match returns a short reference to the earlier context and renders `[nt] Already in startup context: <terms>`, instead of repeating the notebook page. Different output, changed notebook content, errors, and other sessions are not suppressed. A real keep-mode worker was explicitly instructed to call `terms ["You"]` despite the preload: its persisted result had `reusedBootstrap: true`, and the transcript showed one `[nt about]` preload plus the brief reuse acknowledgment. No launcher changes or OpenCode changes were needed.

## Tests

Run `node --test specs/pi-terms.tests.mjs specs/pi-input.tests.mjs` from the repository root. Tests cover both startup orderings with delayed expansion (including a replacement runtime under continued-launch argv), one execution shared by both hooks, non-triggering delivery, new-session isolation, restored-context duplicate guards, missing baseline across session-start reasons, explicit opt-out, exact-match lookup reuse, different-content and error handling, and existing prompt-expansion behavior. These adapter tests do not claim to resolve effective-model-context projection, cache freshness, or failed-bootstrap-marker policy.

After the tested patch was applied, the Director live-tested `/reload` followed by `/baton` and reported “That worked.” This is Director-reported live validation, separate from the mocked adapter regression tests; it is not a captured first-request payload or an independent cache/visibility investigation.
