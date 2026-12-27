# File Backend Specification

## Mission

Most `nt` commands should work directly from the Logseq graph's Markdown
files, with no running Logseq app and no HTTP API. The API stays available
for the few operations that truly need Logseq's database or its block
mutation semantics.

Success looks like this: `nt about`, `nt page`, `nt prereq`, and prompt
expansion (`nt expand`, the Pi/OpenCode adapters) run in a bare terminal,
on a bare machine, whether or not Logseq is open, in Developer Mode, or
token-configured. Logseq becomes a place the Director visits to write,
not a server `nt` babysits.

## The bottleneck

`nt` carries no Electron of its own. Every graph command in
`bin/nt.d/note.js` POSTs to a running Logseq desktop app at
`LOGSEQ_ENDPOINT` (default `http://127.0.0.1:12315/api`, `tskLogseq`,
note.js:301). The dependency is concentrated, which is the good news.

Almost every graph command funnels through one function, `tskIdentify`
(note.js:280), and every step of it is an API call:

1. `tskNormalizedName` (note.js:205) — `logseq.Editor.getPage`, only to
   recover a page's original casing (or resolve a numeric page ID).
2. `aka()` (note.js:751) — alias lookup, which is `has(alias, …)`, which
   is the Datalog query `qryProps` (note.js:756).
3. `tskJournalDay` (note.js:211) — `logseq.Editor.getPage` again, to
   learn whether a name is a journal page.
4. `tskGetJournalPage` (note.js:268) — Datalog, when the input looks
   like a date but step 1 found nothing.
5. `getFilePath` (note.js:258) → `tskPath` (note.js:338) —
   `logseq.Editor.getPage` plus a Datalog pull of `:file/path`. Only
   after that fails does `getFilePath` fall back to constructing
   `${repo}/pages/${encode(name)}.md` itself.

Step 5's fallback gives the game away: the file answer was always
derivable. It sits behind API calls that must fail first — and when the
API is down, they fail in step 1, so the fallback is never reached.

Downstream, the same pattern repeats at smaller scale:

- `qryPrerequisites` (note.js:345) — Datalog for the `prerequisites::`
  property of one page.
- `tskGetPage` (note.js:635) — already reads the file directly when
  output is Markdown with no `--less`/`--only` filter (note.js:646);
  with a filter it calls `logseq.Editor.getPageBlocksTree` (note.js:658).
- `page --hierarchy` (note.js:669) — Datalog for every page's
  `original-name` and `description` property.
- `qryPage` (note.js:868) — Datalog pull of `properties-text-values`,
  backing `props`.
- `tskGetAllPages` (note.js:934), `search` (note.js:701),
  `qryBacklinks` (note.js:794), `qryProps` (note.js:756) — one API call
  each, backing `pages`, `search`, `backlinks`, `tags`/`has`/`alias`.

Evidence, reproduced with a dead endpoint
(`LOGSEQ_ENDPOINT=http://127.0.0.1:9/api`): `nt about Atomic` and
`nt page Atomic` die with `TypeError: Fetch failed` at note.js:309,
while `nt terms` answers normally. Nothing about those two commands
needs a database; they inherit the need from `identify()`.

### Why `about` needs exactly three primitives

The live `about` is `bin/nt.d/about.ps1` (the dispatcher in `bin/nt`
prefers `.ps1` over `note.js`, so the `about` registered at note.js:1430
is shadowed and out of scope). `Invoke-AboutRender` (about.ps1:46-63)
composes:

```
nt prereq | nt seen
nt seen | nt prereq | nt seen | nt page --less --hierarchy | nt tidy
  → nt shell          (stdin only, already free)
  → nt fprops --list  (stdin only, already free)
  → nt props tags description -r description --heading=2   (API-bound)
```

So `about` stands on `prereq`, `page`, and `props` — all three of which
are `identify()` plus one Datalog/blocks-tree call each. The render
cache (10-minute expiry, `libs/about-cache.ps1`) sometimes masks the
dependency with a warm hit; that is an accident, not a design. Parity
is therefore always measured cold (`--cache-bust`, dead endpoint).

### `about` does not linger

`about` is freed at Tier 2 — it does not wait for the Tier 3 index.
Ingredient by ingredient:

| `about` ingredient | API-bound today because of | Freed by |
|---|---|---|
| `nt prereq` (twice in the pipeline) | `identify()` + Datalog `qryPrerequisites` | Tier 1 index + `prerequisites::` from the preamble |
| `nt page --less` | `identify()` vetoes the file fast path, then `getPageBlocksTree` | Parse the file; run the existing `selectBlock` filters |
| `nt page --hierarchy` (default on in `about.ps1`) | All-pages Datalog pull for names + `description` | Filename index + `description::` preambles |
| `nt props tags description` (per generated section) | `identify()` + Datalog `qryPage` | Preamble parse |
| `nt shell`, `nt fprops`, `nt tidy`, `nt seen`, `.ntaboutrc` handling | — | Already stdin/files only |

`--hierarchy` is deliberately Tier 2, not Tier 3: it needs only names
and `description::` values, both already in hand. Deferring it would
keep `about` on the API by default. `nt expand` rides along free: it
is `nt terms` (stdin) into `nt about`.

Two content-level exceptions, neither of them `about` requiring the
API: a topic that exists only as a reference (no file) resolves under
the API backend and is not-found under the file backend; and the
`shell` section *executes* allowlisted `shell::` commands from page
bodies (`Write-ShellCommands`, `libs/shell-section.ps1`), so a page
whose `shell::` command itself calls `nt query` or `nt post` pulls in
the API by the content's own choice.

## Command inventory

`nt --help` lists 35 commands. Today, 20 require the API and 15 are
pure stdin/text filters. Of the 20, only a handful require it in
principle:

| Tier | Commands | Backend |
|---|---|---|
| Already free | `list day shell prop parse stringify seen exists links terms fprops sections clean dirty config` | — |
| 1. Freed by file-backed `identify()` | `name path write recipe page` (unfiltered Markdown), hidden `ident` | Filename index |
| 2. Freed by preamble/block parsing | `prereq props page` (filtered), `about expand export` (by composition) | Existing parser |
| 3. Freed by a whole-graph index | `pages tags has alias backlinks search section` | Index over all files; see caveats |
| 4. Stays on the API | `query post wipe`, hidden `update` | Logseq DB / block mutation |

After Tier 2, 25 of 35 help-visible commands run offline, including
every command in the `about`/`expand` path. The seven still lingering
at that point are exactly the Tier 3 list (`pages tags has alias
backlinks search section`) plus Tier 4. After Tier 3, 32 of 35 do.
The three that remain are the three that should: arbitrary Datalog
(`query`) and transactional block writes (`post`/`update`, `wipe`).

Undocumented `.ps1`-only subcommands (`blocked commented document
params sep separation swap tidy wikify`) are outside the 35: the pure
filters among them are already free, `separation` calls only `page`
and `terms` so it is freed with Tiers 1–2, and `swap` inherits
whatever pipeline its caller supplies.

### Tier 4, stated plainly

| Command | Why it stays | API methods retained |
|---|---|---|
| `query` (`q`) | Arbitrary Datalog/simple queries against Logseq's block schema; reimplementing that is the mldoc + DataScript extraction scoped out below | `logseq.DB.datascriptQuery`, `logseq.DB.q` (note.js:840) |
| `post` | `post.ps1` pipes through `blocked \| blocks \| update`; the update path checks existence, finds the properties block, and inserts transactionally (note.js:994). Its `--add` sub-path is already free text-rewriting, but the command as a whole is not | `Editor.getPage`, `Editor.getPageBlocksTree`, `Editor.insertBatchBlock`, `Editor.createPage` (note.js:1111) |
| `wipe` | Deletes block-by-block so Logseq maintains the block tree and `((uuid))` references stay consistent (note.js:383) | `Editor.getPage`, `Editor.getPageBlocksTree`, `Editor.removeBlock` |
| `update` (hidden) | `post`'s engine exposed directly; same function, same inserts | Same as `post` |

Tier 4 staying is a design decision, not a claim of impossibility: a
file append for `post` and a preamble-preserving rewrite for `wipe`
are conceivable (`write` already rewrites whole files freely), but
Logseq owns block trees and UUIDs, and hand edits risk dangling block
references elsewhere in the graph. Revisit only deliberately, behind
the same seam.

## Design: two implementations behind existing seams

No major refactor is needed because the seams already exist. The
functions above are the API surface; each gets a file-backed
implementation with the same signature and the same `Task` result shape.
Callers — including `about.ps1` and every other `.ps1` composition —
do not change. The dispatcher in `bin/nt` does not change. Command
registration in `note.js` does not change.

Three components, all new code in `bin/nt.d/libs/`:

### 1. Filename index

Walk `${LOGSEQ_REPO}/pages` and `${LOGSEQ_REPO}/journals` once per
invocation (941 pages / 65 journals today; a full scan is well under
a second, and an mtime-keyed cache can come later if it ever matters).
For each file, derive the page name by URL-decoding the basename
without `.md` (`Abstraction%2FCollection.md` → `Abstraction/Collection`,
`33 Series%3A A Man %26 His Design.md` → `33 Series: A Man & His Design`).
Index by lowercase name → `{ originalName, path, journalDay? }`, where
`journalDay` comes from matching the journal filename against the
date formats in use. This replaces steps 1, 3, 4, and 5 of
`tskIdentify`, and the `aka()` alias check (step 2) reads `alias::`
from the found page's preamble instead of running Datalog.

Honor the graph's own expectations: paths under `:hidden` in
`logseq/config.edn` (e.g. `/projects`) are excluded from `pages`
listing and from name resolution, matching what Logseq shows.

### 2. Preamble and block parsing

Reuse `libs/logseq-page.js`. Its `Parser` already produces the block
shape the rest of `nt` consumes (`content`, `properties`, `children`,
`marker`), with page properties as a leading block — the same shape
`getPageBlocksTree` returns, minus `uuid`. Verified against
`Atomic.md`: parse → stringify round-trips the body faithfully.

One known gap must be closed first: stringify currently drops the
preamble-properties block (a round-trip of `Atomic.md` loses
`tags::`/`creed::`/`repo::`). `about` needs those lines in its body —
its `shell` and `fprops` sections extract from them — so preamble
emission is step one of this tier, with a round-trip test. This is on
`about`'s critical path: without it, `about` would run offline but
silently lose its generated sections, which is worse than failing,
because nothing would say so.

With that fixed: `prereq` reads `prerequisites::` from the preamble
instead of `qryPrerequisites`; `props` reads the preamble instead of
`qryPage`; filtered `page` parses the file and runs the existing
`selectBlock` filters instead of fetching a blocks tree; `--hierarchy`
reads names and `description::` values from the filename index and
preambles instead of its all-pages Datalog pull.

### 3. Whole-graph index (Tier 3, optional follow-on)

One pass over all pages collecting, per page: preamble properties,
every `[[ref]]` and `#tag`, and alias declarations. That single index
backs `pages`, `tags`, `has`, `alias`, and `backlinks`.

### Backend selection and errors

Add one setting, off by default-behavior changes: `NT_BACKEND=file|api`
environment variable, overridable by a `backend` key under `[logseq]`
in the config file. Resolution rules:

- `file`: Tier 1–3 commands never fetch. Tier 4 commands fail fast
  with a guidance error naming the command and the missing endpoint —
  not a raw `Fetch failed` stack.
- `api` (and unset, for now): today's behavior, byte for byte.
- `auto` (the eventual default once parity tests pass): file backend
  for Tiers 1–3, API for Tier 4. There is no silent cross-backend
  fallback on a miss; a page the file index cannot find is reported
  not-found by the file backend, full stop. Silent fallback would
  resurrect the dependency exactly when the user is trying to avoid it.

## Tasks

- DONE [#B] File-backed filtered `page` (parse + existing selectBlock filters)
- DONE [#B] File-backed `--hierarchy` from the index and description preambles
- DONE [#B] Verify `nt about` cold with dead endpoint vs API output
- DOING [#B] Checkpoint Step 4 as a single-purpose save
- TODO File-backed `prereq` and `props` from the preamble
- TODO File-backed filtered `page` and `--hierarchy` from the index
- TODO Whole-graph index for `pages tags has alias backlinks search section`
- TODO Flip the default backend to `auto` and update README Getting Started

## Work plan, in baby steps

Each step lands behind `NT_BACKEND`, leaves `api` behavior untouched,
and is verified by diffing file-backend output against API-backend
output on a fixed corpus before the next step starts. Parity corpus:
`Atomic`, `Coding`, `Soul`, `Hat/Producer` (namespace), `ADT` (alias
for `Abstract Data Type`), a journal date (`2026-12-03` and the
compact `20261203`), a missing term, and a term with no prerequisites.

1. **Filename index + file-backed `identify()`.** Verify: `name`,
   `path`, `ident` produce identical output on the corpus with the
   endpoint dead. This alone frees `write` (which only ever used
   `identify()` before writing the file itself) and unfiltered `page`.
2. **Preamble round-trip fix** in `logseq-page.js`, with a test in
   `specs/` alongside `page-hierarchy.tests.js`.
3. **File-backed `prereq` and `props`.** Verify `--seeded`/plain
   `about` section extraction (`shell`, generated sections) against
   API output.
4. **File-backed filtered `page`** (parse + existing filters) and
   **`--hierarchy`** from the index. Verify: full `nt about` output
   matches the API backend on the corpus, endpoint dead, cache cold
   (`--cache-bust`).
5. **Whole-graph index** for `pages tags has alias backlinks search`,
   accepting the caveats below. `search` becomes substring over page
   contents — documented as a behavior change, not smuggled in.
6. **Flip the default to `auto`**, update README ("Getting Started"
   no longer requires Developer Mode + token for read workflows),
   and keep `api` selectable forever for Tier 4.

Tests: add `specs/file-backend.tests.js` in the style of
`specs/query.tests.js` — invoke the built functions with the backend
forced to `file` against a fixture graph in `.work/`, assert outputs,
and assert that no fetch is attempted (dead endpoint as the fixture).

## Semantic differences accepted, stated plainly

- **Fileless pages vanish.** Pages Logseq knows only as references
  (tag pages with no file, namespace parents) exist in the API's
  `getAllPages` but not on disk. The file backend cannot list what
  was never written. `name` still resolves a referenced name to
  itself via the given string, as `identify()` does today when
  `getPage` returns nothing.
- **`properties-text-values` vs. preamble text.** Logseq normalizes
  property values (arrays, wikified refs); the file backend returns
  what the file says. For page properties — the only thing `props`
  is used for — these agree on well-formed graphs. Block-level
  properties are invisible to the file backend; `has`/`tags` have
  only ever been consumed at page granularity here.
- **`search` and `backlinks` are approximations.** Logseq search is
  fuzzy/full-text over blocks; `backlinks` uses `:block/path-refs`,
  which includes refs inherited from ancestors and namespace/tag
  refs. The file versions are substring and direct-reference scans.
  Good enough for navigation; not identical. Say so in `--help`.
- **Bare `prerequisites::` scalars.** A bracketed list (`[[A]], [[B]]`)
  is the norm and behaves identically on both backends. A bare scalar
  (`prerequisites:: Skill`) differs: Logseq returns it as a plain
  string and the API traversal iterates it character by character
  (`S`, `k`, `i`, `l` — where `l` even resolves via alias to an
  unrelated page). The file backend treats it as one page name, which
  is the author's intent.
- **Parser fidelity.** `logseq-page.js` handles the Markdown subset
  this graph uses. Embeds (`![[…]]`), block refs (`((uuid))`),
  macros (`{{…}}`), and Org-mode graphs are out of scope for the
  file backend; if they bite, the upgrade path is `mldoc` (Logseq's
  own parser, npm `mldoc`) behind the same seam — a parser swap, not
  a refactor. Org graphs stay on the API backend.
- **Freshness.** The file backend reads files as they are now.
  Logseq open with unsaved state is not a thing in the file-based
  graph — Logseq writes through to disk — but a page renamed inside
  Logseq while a long-lived `nt` process runs would stale an
  in-memory index. `nt` is ephemeral (one index per invocation);
  this is a non-issue until a daemon exists.

## Non-goals

- No Datalog reimplementation. `query` stays API-only. (A future
  mldoc + DataScript extraction could change this; it is a separate
  spec.)
- No write-path changes. `post`, `update`, `wipe` keep using
  `insertBatchBlock`/`removeBlock`/`createPage`; Logseq owns block
  trees and UUIDs.
- No changes to `about.ps1`, the `bin/nt` dispatcher, adapters, or
  command surface. Compositions keep composing.
- No headless Logseq, no Electron, no new runtime dependency. The
  file backend is Deno + the parser already vendored in `libs/`.

## Definition of done

With `LOGSEQ_ENDPOINT` pointing at a dead port, the about cache cold,
and Logseq not running:

- `nt about <term>…`, `nt expand`, `nt page` (any filter),
  `nt prereq`, `nt props`, `nt name`, `nt path`, `nt write`,
  `nt recipe`, `nt export` produce output identical to the API
  backend on the parity corpus.
- `nt pages`, `nt tags`, `nt has`, `nt alias`, `nt backlinks`,
  `nt search`, `nt section` work from the file index, with their
  documented caveats.
- `nt query`, `nt post`, `nt wipe` (and hidden `nt update`) fail
  with one clear guidance line ("requires the Logseq HTTP API; …")
  and a nonzero exit — never a fetch stack trace.
- With the API up and `NT_BACKEND=api`, every command behaves
  exactly as it does today.

When that matrix holds, Developer Mode and the token become
write-and-query-only concerns, and the common case — an agent
conjuring context through `nt about` — needs nothing but the files.
