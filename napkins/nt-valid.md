# `nt valid` — is this page a page?

The extension lies. `.md` says markdown; Logseq wants a specific dialect
of it, and a file can be perfectly readable markdown and still not be a
page the graph can hold: hanging content with no block to hang from,
indents that claim a parent that isn't there, a property line in the
middle of the prose, a task marker where the parser won't find one.

So the check is shape, not syntax. `nt valid` answers one question about
a candidate page: *does this parse into the block tree the addressing
layer assumes?*

## Shape

```console
nt valid "Factory"                 # page in the graph
nt valid < drafts/plan.md          # detached page on stdin
nt page "Factory" | nt valid       # same question, mid-pipeline
```

Silent and exit 0 when the page is a page. Exit 1 with the list on
stdout when it isn't — same contract `nt tasks`/`nt blocks` keep:
success says nothing, problems speak where agents are listening.

```console
$ nt valid < drafts/plan.md
nt valid: 3 problems
  line 7: content without a block to hang from
  line 12: indented under nothing
  line 31: property line after content started
$ echo $?
1
```

## Why it exists at all

Detached pages are the reason. Now that `nt tasks`/`nt blocks` accept a
page on stdin, content can be written anywhere — a scratch file, a repo
folder, a template that drifted — and then landed with `nt graft`. A
grafted page that isn't shaped right doesn't fail loudly; it parses
into a tree nobody recognises, and the shas come out wrong.

So the pair is: `nt valid` before `nt graft`, or `nt graft` calling the
same validator and refusing to move a page the graph can't read. The
check belongs to the graft path either way — the separate command is so
a caller can ask the question without wanting the move.

## What "valid" has to mean

The parser today is forgiving to the point of silence, and a live
check confirmed the round-trip catches what a rule list would need to
enumerate. Fed a deliberately bad page, `LogseqPage.parse` +
`stringify` diverges on every defect:

- `orphan hanging text` before any block — a `console.error` warning
  today; the round-trip loses the line entirely (dropped = defect).
- Two-space `  - weird two-space bullet` — re-emitted flat (a child the
  file pretended wasn't).
- `id:: stray` at column zero after content — re-emitted indented
  under the task (the graph reads it as the block's property; the file
  said otherwise).
- Double-tab `		- deep orphan` — normalized one level up.

So validity is partly a spec we would have to settle, not just a flag
we would flip:

- **Droppable lines are defects.** A line the parser has nowhere to put
  is a lie about the page's shape. Report the line number and the
  reason.
- **Round-trip is the honest test.** Parse, re-stringify, compare. Where
  it diverges, the file said something the tree didn't keep — the smoke
  check above shows it catches dangling text, false nesting, and stray
  property placement. Cheap to build on the existing `LogseqPage` pair,
  and it catches the cases a hand-written rule list forgets; the rules
  then become *explanations* of a diff hunk, not the detector itself.
- **Addressability is a stricter tier.** A page can parse and still be
  unaddressable: two blocks sharing one digest under different content
  (hash collision), a marker written where the parser won't read one.
  `nt valid` reports what it finds; a `--strict` could demand a page the
  address layer can fully handle.
- **Properties belong up top.** The preamble is the graph's convention;
  property syntax scattered through content is a smell worth at least a
  warning.

## Open questions

- Does `valid` need the graph at all? Detached shape-checking is
  self-contained; a page in the graph adds name, path and alias
  collisions to the answer. Two tiers, or does one command blur them?
- Is the round-trip diff the primary mechanism (rules as explanation of
  hunks) or one check among many? The smoke test leans primary.
- What is the error vocabulary? `line 7: content without a block to
  hang from` is fine prose, but agents will key on it; a small fixed
  set of named defects may serve better than sentences.
- `--fix`? Several defects are mechanical (indent under nothing, a
  stray property line). Repairing a page is a different job from
  judging it, and `replace` already owns targeted edits — but a page
  that is wrong in six places is six calls.

## Where it lands

Nothing is built. The first version is the defect list: which shapes the
current parser mangles, what each one should say, and whether
round-trip diffing is strong enough to be the backbone rather than a
check. `nt graft` is the natural first caller.
