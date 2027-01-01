# `nt tasks` Product Document

Deliverable: a new subcommand, `nt tasks`, that presents only the tasks on a
page — filtered by audience, addressable by stable short hashes.

Doc convention (per [[Keeping Product Documents]]): **Current reality** is how
things are today; **Specification** is the agreed design; **Decisions** record
why; **Exploration** holds what is not yet firm; the **TODO** list is the
working queue and gets checked off as steps land.

## Mission

`nt recipe` extracts flat TODOs from a *template* page — a copy-me blueprint.
`nt tasks` is different: it reads any page as a *live task ledger*. It collects
every Logseq task block (all marker states), renders them almost verbatim as
Markdown, tags each with a 5-character content hash (`@dfhed`), and lets you
act on that hash to inspect or change one task without hunting for it:

```
nt tasks "Factory"                    # list, human audience by default
nt tasks "Factory" --agent            # list, agent audience
nt tasks "Factory" ls TODO DOING      # filter the listed level by state
nt tasks "Factory" --flat             # every task, any depth, one line each
nt tasks "Factory" ls @dfhed TODO     # list TODOs inside a sub-hierarchy
nt tasks "Factory" get @dfhed         # one task with its subtasks
nt tasks "Factory" set DOING @dfhed   # rewrite the marker in the source
nt tasks "Factory" set DONE @ab12 @cd34  # batch: all-or-nothing
nt tasks "Factory" unset @dfhed       # remove the marker (plain bullet)
```

Nothing but tasks is printed. No page header, no properties, no prose bullets,
no headings.

## Current reality (code we already have)

**Status: implemented.** `libs/page-tasks.js` + the `tasks` command in
`note.js`; `specs/page-tasks.tests.js` covers the pure layers (11 tests);
full suite 71/71 (`deno test --allow-net --allow-read --allow-env
--allow-write --allow-run specs/*.tests.js`). `set` round-trips on
Factory leave zero file drift. Everything below "we already have"
predates the command and remains the substrate it reuses.


All facts below verified on this repo at HEAD `6b2fb4d` (file backend,
`backend = 'file'` in `~/.config/nt/config.toml`).

- **Dispatcher** (`bin/nt`): resolves `nt <sub>` to `bin/nt.d/<sub>.ps1|.js|.sh`
  if present, else falls back to `note.js <sub> ...rest`. Subcommands like
  `page` and `recipe` are `Command`s defined inside `note.js`.
- **`note.js` main** (note.js:1753-1758) globally rewrites argv:
  `--agent → --less`, `--human → --only` before parsing. This is a
  *filter-table* alias for `page`, not an audience concept. It collides with
  the `--agent` we need for `tasks` (see Decision D3).
- **Structure layer** (`libs/logseq-page.js`):
  - `LogseqPage.parse(text)` → block tree. Each block: `{ content, children,
    properties }`, plus `marker` when the line starts with one of the seven
    Logseq markers, `collapsed`, and `preBlock`/`preambleLines` for the
    page-property block.
  - Marker states (from `extractMarker`, logseq-page.js:175-176):
    **TODO, DOING, DONE, WAITING, CANCELED, NOW, LATER** (case-insensitive
    match, upper-cased on output). These are the complete set — priority
    markers like `[#A]` are *not* markers; they stay inline in content.
  - **Quirk Q1:** `createBlock` destructures `{ marker, cleanContent }` but
    `extractMarker` returns `{ marker, content }`, so the destructure misses
    and `block.content` **retains the leading marker word** (e.g. content is
    `"TODO Find the answer…"` with `marker: "TODO"`). Confirmed via
    `nt page Factory --json`. Rendering must strip the leading marker before
    re-emitting `- TODO @sha …`, or we double it.
  - **Quirk Q2:** hanging property lines (`id:: …`, `collapsed:: true`) are
    appended into the owning block's `content` as extra lines
    (addPropertyToCurrentBlock, logseq-page.js). So content is multi-line and
    property-bearing; hashing must exclude those lines.
  - `LogseqPage.selects(options, config)` + `stringify/selectBlocks` implement
    the `--less`/`--only` regex filtering against the config filter tables
    (`[agent]`/`[public]`, e.g. `tasks = "^(TODO|DOING|DONE|LATER|NOW|CANCELED|WAITING)"`).
  - `Stringifier` renders the tree back to Logseq-flavored Markdown
    (2-space indent, `- ` bullets, properties as hanging lines).
- **Content fetch** (`tskGetPage`, note.js:687): the one funnel. File backend:
  `exists(path)` → `LogseqPage.parse(readTextFile)` → stringify/select.
  API backend: `logseq.Editor.getPageBlocksTree` (same block shape).
  `tskNamed`/`identify` resolve aliases and journal datestamps.
- **`recipe`** (note.js:765, `libs/page-recipe.js`): operates on `tskGetPage(x,
  {format:'md'})` *string* output with its own line-scanner — it predates the
  structured tree. `nt tasks` should use the tree (richer: markers are already
  parsed per block) rather than copy recipe's scanner. Reuse rule honored:
  parse/select/render layers all already exist; `tasks` only adds
  collect-by-marker, hashing, and audience filtering.
- **Page properties** are available on the preamble block
  (`preambleLines` / `properties`), so reading `task-access::` is free once the
  tree is parsed. No page in Notes currently sets `task-access::`; the default
  is human. No tag-precedence code exists yet either.
- **No `tasks` command exists** in any form today (`grep -rn "nt tasks"` clean).
  There is no `set`-style marker mutation anywhere in the file backend;
  `page`/`post`/`wipe` write via API only.

## Specification

### Invocation

```
nt tasks [term] [ls [marker...]] [get @sha] [set @sha <marker>] [flags]
```

- `term` is the primary operand and is pipeable (📨) like the rest of nt.
- `--agent` — present to an agent (audience filter). `--human` — present to a
  human. `--all` — no audience filtering at all. Flags are mutually
  exclusive; `--agent` wins if combined with `--human` (agent callers always
  pass `--agent`; a caller who also wants human-visible content uses `--all`).
- `--plain` — render tasks verbatim with no `@sha` annotations.
- **Exit/output contract**: success exits 0; `set` is **silent** on success
  (the exit code is the receipt). Any problem exits 1 and states the issue
  on **stdout**, prefixed `nt tasks:` — agent callers reliably see it.
- **No-op refusal**: `set M @sha ...` where a task already carries `M` is an
  error (1), not a silent success — a caller expecting a state change
  learns it did not happen; in a batch it aborts the whole call before any
  write. Note: after `unset @sha` the task leaves the ledger (a non-task
  has no sha), so restoring it by sha is impossible until it carries a
  marker again.
- Subforms (positional, after the term):
  - *(none)* — full listing of visible tasks.
  - `ls [@scope] [MARKER...]` — listing restricted to the given marker
    states (e.g. `ls TODO DOING`); bare `ls` = all states. The filter
    applies to the **listed level only** — a `TODO` listing still renders
    a parent's `DOING` subtask inside its subtree; it never lists or hides
    subtasks by their own state. An `@scope` sha selects a sub-hierarchy:
    entries are the tasks *inside* it (the scope root anchors the listing
    and is never itself an entry — that is what `get @sha` is). With
    `--flat` the listed level becomes *every* task in scope, one line per
    task, no subtrees, no duplicates. `--flat` is applied **after**
    scoping (D9).
  - `get @sha` — print exactly one task (with its subtree); exit non-zero if
    the sha is absent from the page. Audience filtering still applies.
  - `set MARKER @sha [@sha ...]` — set the marker of one or more tasks.
    Marker leads, then one or more shas; `MARKER` is one of the seven
    states — no sentinel values. Application is **all-or-nothing**:
    any unknown/ambiguous sha, or any task already at the target marker,
    rejects the whole call (exit 1) and writes nothing.
  - `unset @sha [@sha ...]` — remove the marker, turning the task line
    back into a plain bullet. Same batch/all-or-nothing contract as
    `set`; same silent success.

### Layer 1 — Collect (structured, recursive)

1. `tskNamed(term)` → `tskGetPage(name, {})` to obtain the **block tree**
   (not the md string; pass no `--less/--only`, do not invent a second filter
   path).
2. Walk the tree recursively. A block is a **task** iff it has a `marker`.
   - A task's payload = its own content + *all* descendant blocks verbatim
     (subtasks, plain bullets, hanging lines alike). Descendants travel with
     their parent task; a task nested under a non-task bullet/heading is
     still collected (the heading is not printed — see Rendering).
   - Non-task top-level bullets are dropped entirely.

### Layer 2 — Visibility (audience)

- Task tags: `#Agent` and/or `#Human` in the task's own text (descendants
  included). Both tags → both audiences.
- Page default: `task-access:: agent` sets the **presentation audience**
  used when neither `--agent` nor `--human` is passed; **human** otherwise
  (property absent or any other value).
- Precedence: tag overrides audience; no tag → visible to both audiences.
- `--all` bypasses this layer completely. `get` honors audience; `set`
  deliberately does not — you must be able to advance work the other
  side queued.

### Layer 3 — Hash

- `sha = first 5 hex chars of SHA-256(digest_text)`, where `digest_text` is:
  every content line of the task subtree — own first line (leading marker
  stripped, Q1), hanging non-property lines, and all descendant lines
  likewise (descendant markers stripped too) — **hashtags kept** (they are
  content), hanging property lines (`id::`/`collapsed::` style, Q2)
  excluded, each line whitespace-normalized, joined by `\n`, **no indent**
  (nesting depth must not change the hash).
- The marker is deliberately excluded: `set @sha DOING` must not invalidate
  `@sha`. Subtask text *is* included: editing a subtask re-sha's the parent.
  Accepted tradeoff (the parent presentation is the unit the hash names).
- Collisions, two cases:
  - *True hash collision* — different digests producing one sha: **the
    whole rendering throws** (`nt tasks: hash collision — different tasks
    share one sha:` + the offending texts, exit 1). Checked over every
    collected node after collection, before any output. A page in this
    state is unaddressable by design; with 20 bits the trigger is
    pathological, and when it fires the caller must know, not guess.
  - *Exact duplicates* — the same task text in two places: same digest,
    same sha, **fine**; both render. `get`/`set` on the shared sha still
    error loudly and list the colliding lines (addressing cannot pick
    which copy); do not silently take the first.

### Layer 4 — Render

- Markdown bullets, document order, one indent level (`2` spaces) per tree
  depth *relative to the task root* (each listed task starts at column 0;
  headings and non-task ancestors do not add indentation).
- Non-plain: immediately after the marker, before the description:
  `- TODO @dfhed Refine [[Partitioning by hat]]`.
  Subtasks get their own shas only when they are themselves tasks… they are
  rendered inside the parent's subtree with `- @sha` too, so `get` can address
  nested tasks — but the *listing* deduplicates: a nested task appears only
  inside its parent. (Exploration E4 revisits whether nested shas print.)
- `--plain` (and hanging content generally): emit lines as stored, with the
  leading-marker de-dup for Q1 so `- TODO TODO …` never appears.
- `DONE`/`CANCELED` tasks are listed by default (the ledger shows history);
  `ls TODO` is how you hide them.
- **`--flat`**: renders each listed task as exactly one line
  (`- MARKER @sha text`), preorder, deduplicated. Page scope: every task
  at any depth (nested tasks surface even under audience-hidden parents,
  since visibility is judged per task). With `ls @scope`, every task
  inside the scope. Applied after scoping, before marker filtering of
  the (now recursive) level.

### Layer 5 — `set` / `unset` (the mutating forms)

- File backend: locate the block's first content line in the source file by
  re-parsing and matching the computed sha, then textually replace the
  marker word on that line (`set M`) or remove it (`unset`).
  **Silent on success** (exit 0 is the receipt). A write happens only when
  the marker actually changes: `set M @sha` on a task already at `M`
  rejects (exit 1, stdout note) — same-state is treated as a caller error,
  so idempotency bugs surface instead of masquerading as success. Batches
  validate every sha first, rewrite all lines in memory, and write the
  file once (all-or-nothing).
- API backend: `logseq.Editor.updateBlock` is the eventual path; **out of
  scope for v1** — both refuse with guidance when `NT_BACKEND=api`.

## Decisions

- **D1 — Extend `note.js`, don't add `bin/nt.d/tasks.js`.** The command needs
  `tskNamed`, `tskGetPage`, `config`, `identify`, the `Task` plumbing, and the
  help registry that only exist in `note.js`. A standalone script would fork
  all of that. Cost: see D3.
- **D2 — Use the block tree, not recipe's line scanner.** The tree already
  carries `marker` per block (all seven states, incl. `DONE`/`CANCELED`, which
  recipe would reject as non-flat anyway). "Collect recursively as structured
  content" is exactly what the tree gives us; no new parse layer.
- **D3 — Audience flags win the `--agent` name; the global argv rewrite must
  become command-aware.** note.js:1753 maps `--agent/--human → --less/--only`
  for *every* command. The rewrite is skipped when the subcommand is `tasks`
  (and `tasks` defines its own `--agent/--human/--all` audience options).
  Alternatives considered: `--for-agent` (breaks the CLI convention the
  Director wants: "agents always pass --agent"); separate `nt.d/tasks.js`
  (rejected by D1). The legacy meaning survives untouched for `page` etc.
- **D4 — 5 hex chars of SHA-256.** Short, `@`-prefixable, collision-space
  adequate per page; the Layer 3 collision policy above. Not Logseq `id::` UUIDs:
  those require editing every task line in the graph to adopt, and they are
  *identity by fiat* — a sha is *identity by content*, which is what makes
  `set` on a marker (state) stable.
- **D5 — `set` is file-backend-only in v1.** This repo's config is
  `backend = 'file'`; a precise line-level text rewrite is trivial on the
  Markdown and needs the API's block ids otherwise. Refuse-with-guidance
  beats a half-implementation.
- **D6 — Silent success, stdout errors, no-op refusal.** Side-effecting
  ops exit 0 and print nothing on success; problems exit 1 and say so on
  *stdout* (agents read stdout). Setting the same state rejects rather
  than no-op'ing: a caller that believes it advanced a task must be told
  when it did not. Batch `set` inherits this: one bad target voids the
  batch. Implemented in the `tasks()` handler in `note.js`.
- **D7 — `set MARKER @sha...` (marker-first, variadic).** Matches how the
  other nt forms read (verb, then operands) and makes multi-task updates
  one invocation — one parse, one write, one atomicity boundary.
- **D7b — `unset` is its own verb; `-` is not a marker.** An early draft
  overloaded `set -` to clear markers. Rejected: `-` as a positional
  operand reads as a flag, "set" promising no state is a linguistic
  trap, and the ledger's states stay exactly the seven Logseq markers.
  `set` assigns; `unset` removes; both share the batch/atomic/silent
  contract.
- **D8 — Render-time hash-collision assertion** (`assertNoCollisions` in
  `page-tasks.js`, called by `collectTasks`). Duplicate content is
  identity, not collision; only same-sha-different-digest aborts, and it
  aborts everything because a corrupted sha space makes `get`/`set` lies.
  Unit-tested with doctored nodes (`findCollisions`).
- **D9 — Order of listing operations: scope → flatten → filter.** An
  `ls @sha [MARKER...]` first selects the sub-hierarchy, then `--flat`
  (if given) expands the listed level to every task inside it, then the
  marker filter runs against that level. Flattening before scoping would
  lose the tree needed to scope; filtering before flattening would apply
  the filter to the wrong level. The scope root is context, not an entry
  (`get @sha` already reports it).

## Exploration (not yet firm)

- **E1 — `#Agent`/`#Human` on non-task lines as section modifiers.** A heading
  or bullet tagged `#Agent` could scope everything under it. Untouched by v1:
  tags are read only on a task's own line.
- **E2 — Writing back with shas.** `nt page X | nt tasks … set` pipelines,
  `--json` output shape for the machine-consumer story (subagent queues), and
  whether `ls` should accept a `+OPEN` shortcut (`TODO DOING NOW LATER`).
- **E3 — Journal pages and `nt day` sweeps:** `seq 0 -7 | nt day | nt tasks
  --agent` as the morning queue. Should be free once `term` is pipeable; needs
  a cross-page sha namespace decision (shas are per page today).
- **E4 — Nested-task sha noise in listings** (they do print, per Layer 4;
  revisit if ledgers get dense — an `--outer-shas`-style flag or indent
  gating).
- **E5 — `set` concurrency**: mtime guard against clobbering edits Logseq made
  between list and set.
- **E6 — Q1 cleanup**: fix or preserve the `createBlock` destructure miss
  (`cleanContent` vs `content`)? Fixing it changes `page --json` output for
  everyone. The tasks layer defends against both shapes; a separate decision.

## TODO (implementation queue)

- [x] `note.js`: register `command('tasks')` with `term`, `[ls …]`, `get`,
      `set`, `--agent/--human/--all`, `--plain`, `--format json` passthrough
      (D1/D3); extend the argv rewrite to skip `tasks`.
- [x] `libs/page-tasks.js`: `collectTasks(blocks)` → structured task records
      `{ marker, digest, lines, children, sha, visibility tags }` (D2).
- [x] sha function (Layer 3) + unit cases: marker-invariant, indent-invariant,
      property-lines-excluded, subtask-sensitive.
- [x] Collision assertion at render time (D8): true collisions abort;
      exact duplicates list fine and still refuse get/set addressing.
- [x] Audience filter (Layer 2) incl. `task-access::` read from preamble
      properties; tag parsing (bare `#Agent` and `#[[Agent]]` forms both
      handled).
- [x] Renderer (Layer 4) with `@sha` injection and Q1 guard.
- [x] `set`/`unset` file-backend rewrite (Layer 5), collision + not-found
      errors, silent success, no-op refusal (D6/D7b).
- [x] `specs/page-tasks.tests.js` in house style (cf. `page-recipe.tests.js`),
      including nested bullets, `[#A]`, collapsed, id lines, mixed markers.
- [ ] Q1 defense deepening: `- TODO` bare-marker blocks hash equal to an
      empty-parent + same-text child collision; rare, watch in dogfooding.
- [x] README help block + `--help` examples.
- [ ] Tag the Factory page with a `task-access:: agent` test case in Notes
      (Director's call).
- [ ] Live check: `nt tasks Factory`, `… --agent`, `… ls TODO DOING`,
      `get`/`set` round-trip that leaves `git diff` minimal.
- [ ] After Director review, release staging with `save --agent` (see
      [[Committing Changes]]: staged work is never committed without the
      Director's explicit post-review save).
