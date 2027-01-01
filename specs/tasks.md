# Block Addresses: `nt blocks` / `nt tasks` Product Document

Deliverables: the block-address layer shared by two page views — `nt
blocks` (the general view: every content block — **built**) and `nt
tasks` (the ledger view: tasks and their state verbs — built). Same
page, same addresses, two projections. Both are faces of one addressing
core (`address()` in note.js, `libs/page-blocks.js`); `nt edit` (the
write face) is the coming addition — see **One-Way Doors** for
decisions worth locking before it lands.

Doc convention (per [[Keeping Product Documents]]): **Doctrine** and
**Address Layer** are the agreed model; **Current reality** is code as it
runs; **`nt tasks`** / **`nt blocks`** are the command surfaces;
**Decisions** record why; **Exploration** is not yet firm; the **TODO**
queue gets checked off as steps land.

## Guiding Doctrine

The goal of these abstractions is to make the **entire reading and
writing of pieces of a page deterministic and targetable**. The `@sha` is
an address. The commands form an orchestration layer — a mediator that
deterministically identifies *which line or span of text* (which may
span several lines) a caller means, so every verb (`ls`, `get`, `add`,
`set`, and eventually `edit`) lands on exactly that spot and nothing
else.

The unit of isolation is **the block**. Every page is a forest of
blocks; some blocks happen to be tasks. Edits never operate on "the
thing plus its children" as an undifferentiated lump — every block, task
or not, is individually addressable. This is why child bullets carry
their own shas in both views (D12), and why `nt blocks` is `nt tasks`
widened to every atom rather than a second idea: the page-level
abstraction comes first, and `tasks` is its state-filtered projection.

## Address Layer (shared by both commands)

### Structure vs Content (the split every rule follows)

- **Structure / state** — the bullet marker (`-`), the task marker
  (`TODO`, `DOING`, `DONE`, `WAITING`, `CANCELED`, `NOW`, `LATER`), the
  priority token (`[#A]`/`[#B]`/`[#C]`), and hanging property lines
  (`id::`, `collapsed::`…). None of it is sha content: changing state
  never moves an address.
- **Content** — everything else. Two inclusions people find surprising,
  both deliberate:
  - **Hashtags are content.** `#Donut`, `#Agent` ride inside the digest;
    retagging re-shas. (Tags are meaning, not bookkeeping.)
  - **The heading sigil is content.** A heading hashes as
    `"## What must be present"` — sigil and all — because `##` is not a
    bullet-style structural token in this model; it is what the heading
    *says*. Consequence for rendering: since structural tokens lead a
    line and the address follows them, and a heading has no structural
    lead, its address **precedes** the `##`: `@3f2a1 ## What must be
    present` (D13).
- **Never hashed, never addressed** — the page title line (`# Factory`)
  and the properties preamble. This layer mediates block *contents*, not
  page metadata (properties have their own commands: `nt props`, `prop`).

### Digest and sha

- `digest` of a block = its own content line(s), marker and priority
  stripped, plus **all descendant blocks likewise**, property lines
  dropped, each line whitespace-normalized, joined by `\n`, indent-free.
  Hashtags included (see above). **Every task node leads its digest with
  the literal token `TODO `** regardless of actual marker (D17): state
  stays irrelevant (TODO and DONE wordings hash identically) while a
  task and an otherwise-identical note can never collide, in either
  view. The lead is per-node: nested tasks carry theirs inside a
  parent's sum, so `task X under note` ≠ `note X under note` too.
- **The composition identity** (the rule, stated as the recursion it
  is): *a parent's digest is its own content plus the sum of its
  children's digests, in document order — minus the bits we don't sha
  on* (markers, priorities, property lines). The parent is not hashed
  from raw source text; it is the aggregate of its children's already
  stripped content, each descendant contributing exactly once. This is
  what makes subtree coverage uniform from tasks to headings, and it is
  unit-asserted (`digest is compositional`) so the blocks build cannot
  drift.
- `sha` = first **6 hex chars of SHA-256(digest)** (D17). Identity by content:
  two blocks with one digest share one address (fine — see collisions);
  state edits (`set`, `unset`, `priority`) never move an address, so a
  handle stays valid across the state churn it caused.
- **Cascade consequence**: because digests include descendants, editing
  a child re-shas every ancestor up the tree. Accepted tradeoff for the
  tasks ledger (the parent presentation is the unit its handle names);
  inherited unchanged by blocks (D12: *every* block gets its own handle
  at its own level, so the cascade never orphan-loses an edit target —
  the child itself is addressable too).

### Collisions (two cases, identical in both commands)

- *True hash collision* — different digests, one sha: **the whole
  rendering throws** (`nt …: hash collision — different tasks share one
  sha:` + texts, exit 1). Checked after collection, before any output
  (`assertNoCollisions`, called by the collector). A page in this state
  is unaddressable by design: with 20 bits the trigger is pathological,
  and when it fires the caller must know, not guess.
- *Same address, same content* — twins (identical task text in two
  places; `[#A] X` and `X`; a task and its unmarked twin): **fine**, all
  render. `get`/`set`/`add-targeting` on the shared sha error loudly and
  list the candidates; nothing silently takes the first.

### Placement / render

The `@sha` renders **after every structural token and before the first
content word** — the handle belongs to the boundary zone between state
and content:

```console
- TODO [#B] @99d8e Develop [[Factory]] for the [[Atomic Way]]   task: marker, priority, then address
- @a3086 Workflows or general flexibility                        plain bullet: address after the bullet
- [#A] @f1e2d Continually mind and build… #Reminder #AI          priority without marker still leads content
@3f2a1 ## What must be present                                   heading: ## is content; address precedes it
```

This ordering is what makes a future `edit` mechanical: the address
pins the block, everything after it *is* the content span, and the
structural tokens are rewritten verbatim around the new content.
`--plain` omits all addresses (verbatim render, Q1-guarded so
`- TODO TODO …` never appears).

### Visibility and the clipping principle

- Audiences: **agent** or **human**. Per-page default:
  `blocks-access:: agent` (content view) and `task-access:: agent`
  (ledger view) — independent properties, each defaulting to **human**.
  Per-block override: `#Agent` / `#Human` hashtags on that block's own
  content (descendants count); both tags → visible to both; no tags →
  visible to both. `--agent` / `--human` select the presenting
  audience; `--all` disables filtering. Mutating/state ops
  (`set/unset/priority/add-targeting`) bypass audience — you must be
  able to act on work the other side queued; `get` honors it.
- **The clipping principle**: listings always show the **full
  hierarchy**; clipping happens *only* where a filter is at play, and a
  filter bites on **listed entries**, never mid-subtree. Consequence: a
  filtered-out entry takes its whole subtree with it (visibility
  inheritance) — an unfiltered child inside a filtered parent cannot be
  shown without breaking the tree. **`--flat` is the escape hatch**: it
  dissolves the hierarchy *before* filtering, so every block is judged
  on its own tags and inheritance problems cannot arise. Consistently
  the rule for *both* commands (D14).
- Operation order (both commands): **scope → flatten → filter** (D9).
  `ls @sha` first selects the sub-hierarchy (the scope root anchors the
  listing and is never itself an entry — that is `get`'s job); `--flat`
  then expands the listed level to everything in scope; marker/state
  filters then apply to that level.

### Atomic write contract (every mutating verb)

- Success: **silent**, exit 0 — the exit code is the receipt.
- Any problem: exit 1, stated on **stdout**, prefixed `nt <cmd>:` —
  agents read stdout.
- **All-or-nothing**: all sha addressing, state validation, and in-tree
  rewrite planning happen in memory; the file is written once, or not at
  all.
- **No-op refusal**: a write that would change nothing (`set M` on a
  task already at `M`, `priority A` on an `[#A]` block, `clear` with
  nothing finished) rejects with exit 1. A caller that believes it
  advanced state learns immediately whether it did.
- v1 mutations are **file-backend only** (D5): locate the block's first
  line by matching its parsed `rawFirst` against bullet lines (unique or
  refuse), splice lines, write. `NT_BACKEND=api` refuses with guidance.

## Current reality (code as it runs)

Verified on this branch (`dev-tasks`); file backend
(`~/.config/nt/config.toml`). 19 unit tests in
`specs/page-blocks.tests.js`; full suite 79/79.

- `bin/nt` dispatches `nt <sub>` to `bin/nt.d/<sub>.*` else `note.js <sub>`;
  `tasks` lives in `note.js` (D1). note.js's argv rewrite maps
  `--agent/--human → --less/--only` for legacy commands; it is
  command-aware and skips `tasks` (and will skip `blocks`) (D3).
- `libs/logseq-page.js` provides the block tree (`parse`) with per-block
  `marker`; quirk **Q1**: `createBlock`'s destructure miss leaves the
  marker word *inside* `content` (the address layer defends: strip on
  digest, canonical rebuild on write); quirk **Q2**: hanging `id::` /
  `collapsed::` lines ride in block content (excluded from digests and
  render).
- `libs/page-blocks.js` is the addressing core: `toNode` computes
  marker, priority, audience, digest, and sha for **every** node;
  `collectTasks`/`collectBlocks` are the two entry projections over one
  register; renderers, planners (`planAdd`/`planClear`), and rewriters
  (`rewriteMarker`/`rewritePriority`) are view-agnostic. note.js hosts
  a single `address(view)` factory parameterized by `ADDRESS_VIEWS`
  (collect fn, access property, verb list, add prefix + noun, flatten
  walker, scope walker) — `tasks` and `blocks` are two table rows, not
  two implementations (D16).
- Ops built — `tasks`: `ls [@scope] [MARKER...]`, `get`, `set`, `unset`,
  `priority`, `add`, `clear`; `blocks`: `ls [@scope]`, `get`, `add`.
  Both: `--flat`, `--plain`, `--agent/--human/--all`, `-f json`; the
  legacy argv rewrite skips both commands (D3).

## `nt tasks` — the ledger view (built)

Lists **entries = task blocks not nested under another task**, each
rendered with its full subtree; every block in view carries its own
address. Nothing but tasks prints: no title, preamble, headings, or
free-floating bullets (a top-level plain bullet is not an entry; a task
*under* a plain bullet is).

```console
nt tasks "Factory"                          # list (page-default audience)
nt tasks "Factory" --agent                  # agent audience
nt tasks "Factory" --all ls TODO DOING      # no audience filter; open entries only (level-scoped)
nt tasks "Factory" --flat                   # every block in task subtrees, one line each…
nt tasks "Factory" ls TODO --flat           # …then filtered at every depth
nt tasks "Factory" ls @a7a22                # one level inside a task's sub-hierarchy
nt tasks "Factory" get @dfhed               # one task + subtree (audience-honoring)
nt tasks "Factory" set DONE @dfhed          # state verbs, batch, marker-first
nt tasks "Factory" set DONE @ab12 @cd34     # all-or-nothing
nt tasks "Factory" unset @dfhed             # marker → plain bullet
nt tasks "Factory" priority B @dfhed        # [#B]; "-" clears; sha survives the edit
nt tasks "Factory" add "New work" @dfhed append     # child (also: prepend|before|after; default prepend)
nt tasks "Factory" add "Top thing"          # page-level default prepend
nt tasks "Factory" clear                    # drop DONE/CANCELED entries + subtrees
```

Task-specific notes atop the shared layer:

- `add` creates `- TODO …` (ledger entries arrive open). Manner requires
  `@sha` except the default prepend (page as parent).
- `clear` is entry-scoped (nested finished lines are content of kept
  parents and stay) and state-scoped (ignores audience).
- The ledger hides page structure: headings/sections are not printed.
  When a task's *location* matters, that is the `blocks` view's job.

## `nt blocks` — the general view (built)

The same layer over **every content block**. The page as a forest:
title/preamble excluded; headings, bullets, tasks alike — each one
listed, hashed, addressed, and `add`-targetable at block granularity.
The verb table simply omits the state verbs — no bespoke refusals
(D11): `nt blocks … set/clear/…` produces the standard unknown-operation
line, and `ls TODO` an unexpected-argument line.

Surface (verb table deliberately small; unsupported forms simply aren't
there — the standard `unknown operation` error, no bespoke refusals):

```console
nt blocks "Factory"                         # top-level blocks, full subtrees, default audience
nt blocks "Factory" --agent                 # blocks-access:: + #Agent/#Human rules
nt blocks "Factory" ls @3f2a1               # one level inside a heading's section (any block scopes)
nt blocks "Factory" ls @a7a22 --flat        # every block under a task, one line each
nt blocks "Factory" get @a3086              # any block, task or not, with its subtree
nt blocks "Factory" add "Detail" @a3086 after    # sibling of a plain child block
nt blocks "Factory" add "Item" @3f2a1 append     # bullet under a heading (section edit!)
nt blocks Factory clear                     # not supported: clear is ledger semantics
```

Rules specific to the general view:

- **Entries = top-level content blocks** (heading or bullet, task or
  not), rendered with full recursive subtrees. `--flat`: every block at
  any depth, one line each, preorder, deduped — and, per the clipping
  principle, immune to visibility inheritance.
- **Digest**: every block hashes its content + descendants (tasks keep
  the state-stripping rule; plain blocks have no state tokens except
  priority, which is likewise excluded; property lines likewise
  dropped; heading text hashed *with* its `##`).
- **`add`** splices plain bullets (`- text`); use `nt tasks add` for
  TODOs. Same manner grammar, same defaults, same atomicity.
- **Audience**: `blocks-access::` page default; tag rules identical to
  Layer 2 (headings and plain bullets can be `#Agent`-scoped, hiding a
  whole section from the other audience — `--flat` to defeat
  inheritance).
- Task-state verbs (`set/unset/priority/clear`) are **absent**, not
  error-handled: `nt blocks Factory set DONE @x` → `unknown operation
  "set"; expected ls, get, or add.` (D11: no bespoke guidance; the two
  commands share help and the user knows which one they invoked.)

## Decisions

- **D1 — Commands extend `note.js`.** Shared `tskNamed`/`tskGetPage`/
  `identify`/`Task` plumbing and the help registry.
- **D2 — Build on the block tree, not line scanners.** Markers,
  children, and properties are already parsed per block; the address
  layer is pure traversal.
- **D3 — `--agent/--human` belong to the address layer as audience
  flags.** The legacy `--less/--only` aliasing in note.js is
  command-aware and skips `tasks` (and `blocks`).
- **D4 — 5 hex chars of SHA-256.** Short, `@`-prefixable, per-page
  collision space ample; *identity by content*, which is what keeps
  handles stable across state edits. Not `id::` UUIDs (identity by
  fiat, graph-wide adoption cost).
- **D5 — Mutations are file-backend-only in v1**; refuse-with-guidance
  under `api` rather than half-build `updateBlock`.
- **D6 — Silent success, stdout errors, no-op refusal** (see Atomic
  write contract).
- **D7 — `set MARKER @sha...` marker-first, variadic**: verb reads
  verb→operands like the rest of nt; one parse, one write, one atomicity
  boundary per batch.
- **D7b — `unset` is its own verb; `-` is not a marker.** `set -` reads
  as a flag and says "set no-state". `priority -` survives as a value
  slot ("priority: none") because it's the operand's own grammar.
- **D8 — Render-time collision assertion**; duplicates are identity,
  true collisions abort everything.
- **D9 — Priority excluded from digests** (tasks *and* blocks): state,
  not text; re-prioritizing never orphans a handle. `priority` is the
  mutation that provably cannot move an address.
- **D10 — `add`/`clear` placement contract**: default prepend; page
  parent when no `@sha`; `clear` entry- and state-scoped; placement
  addressing uses the unfiltered register.
- **D11 — `blocks` supports `ls/get/add` only.** Absent verbs, not
  refused ones: no cross-command error poetry.
- **D12 — Every block is annotated and addressable in both views**,
  including plain bullets inside task subtrees. Blocks are the unit;
  tasks never get to be the only citizens.
- **D13 — `##` is content; addresses lead heading lines.** Structural
  tokens precede the address; the sigil is not structural.
- **D14 — Clipping only at filter-time, entries-only, `--flat` as the
  inheritance escape hatch** — identical semantics in both commands.
- **D15 — `specs/blocks.md` → `specs/blocks-concept.md`** (done): the
  old Blockifier payload spec would otherwise shadow the command name.
- **D16 — One addressing core, two table rows.** `address(view)` +
  `ADDRESS_VIEWS` replaced duplicated handlers: grammar parsing, sha /
  collision / audience resolution, ls scope→flatten→filter ordering,
  add/plan, get/record shape, and the atomic write contract exist once.
  `nt edit` will be a third row (plus its own planner), not a third
  implementation.
- **D17 — 6-hex shas, and the `TODO ` digest lead.** Door 1 closed at
  six characters (≈ 16.7M): a 1000-block page's true-collision odds
  drop from ~20% to ~3%, still human-typeable as `@dfhed1`. Every task
  node leads its digest with the literal `TODO ` so tasks and
  identically worded notes are different things forever — state
  invariance (`set` can't move an address) survives because the lead
  token is fixed, not the marker. Consequence: this rule changed all
  shas (accepted pre-circulation; doors 1–2 close cheaply only *now*).

## Exploration (not yet firm)

- **E1 — `edit` subcommand** (Director-flagged, name settled): deterministic
  content writes by address — `nt blocks Factory edit @a3086 "new content"`
  (and `nt tasks edit …` via the same row), multi-line content spans,
  structural tokens rewritten around. The placement rules above are
  designed for it; line-range planning (`blockExtent`) already exists.
  Identity consequence to design around: editing content re-shas the
  block itself and every ancestor — the handle used is consumed by
  success (identity is the content).
- **E2 — Machine output**: `-f json` shapes for blocks; sha-keyed
  subagent queues; cross-page sha namespacing for journal sweeps
  (`seq 0 -7 | nt day | nt tasks --agent`).
- **E3 — `page --heading`/property surfaces via the same layer** (e.g.
  later `nt props set` addressing through the same contract).
- **E4 — Nested sha density in long subtrees** — D12 made every line
  addressable; if listings get noisy, consider `--outer-shas`.
- **E5 — Write concurrency**: mtime guard between listing and mutation.
- **E6 — Q1 root fix**: repair `createBlock`'s destructure (changes
  `page --json` for everyone; the address layer already defends both).

## One-way doors (decide before `edit` ships)

These become expensive or impossible to revisit once addresses circulate
in pages, queues, docs, and commit messages:

1. ~~**sha width (5 hex)**~~ — **closed by D17: six chars.**
2. **Digest-rule freeze.** Every future tweak to what is/isn't hashed
   (the `##`-is-content call, tag inclusion, the parent-sum identity)
   silently re-keys all prior citations. The rules are coherent now;
   `edit` will *write* the digested content — lock the contract before
   the first handle round-trips through an edit.
3. **Never write annotations into the graph.** `@sha` is display and
   addressing, not content: `edit`/`add` must never splice a handle
   token into a line, and pasted rendered listings must be treated as
   quotes, not source. If handles leak into text, the digest counts
   them (they're content), and quoted-vs-stored identity starts
   colliding. Needs to be a stated norm now, maybe a digest-normalizer
   question later.
4. **Concurrent editing with the Logseq app.** File-backend writes
   assume the file on disk is the truth at write time. If Logseq
   desktop has the page open, its own autosave can clobber an `edit`
   (bigger spans ⇒ worse than a marker flip) or serve stale renders.
   Cheap guard (mtime check before write, refuse on drift) is trivial
   today, awkward to retrofit into caller trust later.
5. **`edit` handle-consumption** (follows from 2): success moves the
   address (content changed). Silent-exit-0 + re-list works, but whether
   `edit` returns the new handle (breaking silence) is a surface choice
   best made before scripts start depending on either.

## TODO

Built (tasks) — kept for the record:

- [x] Address core in `libs/page-tasks.js`: nodes with marker/priority/
      audience/digest/sha; collect, filter, render, `findCollisions`,
      `assertNoCollisions`, `planAdd`, `planClear`, `rewriteMarker`,
      `rewritePriority`, `parseMarkerArg`, `parsePriorityArg`,
      `pageAudience`.
- [x] `tasks` command: `ls` (level-scoped, `@scope`, `--flat`), `get`,
      `set`/`unset`/`priority`/`add`/`clear` with the atomic contract;
      audience flags; command-aware argv rewrite; README + help.
- [x] D12/D13 rendering: child-block shas everywhere, `@sha` after
      priority, headings-lead rule defined for the blocks view.

Built (blocks) — the general view:

- [x] `collectBlocks` + `blocks` verb table (`ls [@scope]`, `get`,
      `add`), `blocks-access::`, heading-line rendering, page-level
      plain prepend default.
- [x] Shared `address(view)` core (D16): both commands are `ADDRESS_VIEWS`
      rows; `libs/page-tasks.js` renamed `libs/page-blocks.js`;
      `specs/page-tasks.tests.js` → `page-blocks.tests.js`.
- [x] Parity + cascade proofs: same task → same sha in both views
      (unit + live); `add` re-sha's ancestors exactly as designed.

Pending (follow-ons):

- [ ] Live dogfood pass on a working page (queues via `ls @sha`,
      section appends), watching for placement edge cases.
- [ ] E1 `edit` design pass — answer the one-way doors first.
- [ ] E5 mtime guard (door 4).
