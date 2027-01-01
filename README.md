# Note

**Note** is a command line tool for managing text content — skills, commands, prompts, rules, knowledge, whatever the flavor — in a local [Logseq](https://logseq.com) repo.  Unlike MCP, CLIs are ephemeral, composeable and available to humans 🧔🏼 and agents 🤖 alike.

<p align="center">
  <img src="./images/logo.png" style="width: 300px; max-width: 100%;" />
</p>

Your local-first commonplace book 📖 is memory scaffolding, a near perfect spot for accessing and keeping the information and instructions an agent needs to thrive — all in an ubiquitous language of your making.  How better to align with and teach an agent your craft than by sharing your second 🧠 with it.

> **Term** — a page reference (what Logseq calls a page reference; the same idea as a wikilink), used here as shorthand for any name that references a page.

nt keeps that knowledge modular and portable. Each Logseq page becomes a reusable chunk of instruction, a term you can drop into a prompt, and a reminder of how you prefer to work. The tool mediates between you and your agent, transmits that craft without surprises.

I built it to minimize ceremony, to compose, and to mind the Unix philosophy.  That’s why subcommands frequently take the primary operand directly or receive it via stdin.

<details>
  <summary><code>nt --help</code></summary>

```console
Usage:   nt
Version: 1.0.0-beta

Description:

  A general-purpose tool for interacting with Logseq content.

   Term is shorthand for page name. A page named "Coding" is referenced as [[Coding]] or #Coding.

   📨 = supply primary argument directly or pipe them in
   📥 = pipeline-only operations

Options:

  -h, --help     - Show this help.
  -V, --version  - Show the version number for this program.

Commands:

  pages                                   - List pages (--touch: newest modified first)
  page, p         [name|datestamp]        - Get content for a term 📨
  tasks           [name] [op] [args...]   - Present a page's tasks as a ledger (@sha ls/get/set/unset/priority/add/clear) 📨
  blocks          [name] [op] [args...]   - Address every block on a page (@sha ls/get/add) 📨
  post            [name] [content]        - Sends content to page or, if omitted, to today's journal entry 📥
  write           <name>                  - Write page from stdin
  wipe            [name]                  - Wipe content, but not properties, from a page
  export          <name>                  - Export page content to destination
  tags, t         [tags...]               - List pages with all the given tags 📨
  has, h          [prop] [vals...]        - List pages having a given prop with value(s) 📨
  prereq          [name]                  - Recursively list prerequisite terms 📨
  path            [name]                  - The path to the page file 📨
  props           [name] [properties...]  - Get properties for a term 📨
  search, s       [term]                  - Search pages 📨
  name, n         [id|name]               - Normalize a term from a page ID or case-insensitive reference. 📨
  alias           [alias]                 - Resolve a term from an alias 📨
  backlinks, b    [name]                  - List pages that reference a given term 📨
  query, q        <query> [args...]       - Run query supplying args (default: Datalog) 📨
  list, l         [item...]               - List items
  day, d          [offset]                - Find date from offset 📨
  shell                                   - Extract allowlisted commands from shell:: properties on stdin; does not execute
                                            them
  about, a        [name...]               - Retrieves content for terms and their prerequisites; supplied terms are included
                                            by default
  expand                                  - Expands [[terms]] in a prompt, ignoring fenced code blocks 📨
  prop            📥                      - Rewrite page properties
  parse           📥                      - Convert flat markdown to structured blocks
  stringify, str  📥                      - Convert structured blocks back to markdown
  seen            📥                      - Filters to seen lines
  exists          📥                      - Filters paths for existing files
  links           📥                      - Extracts links from content
  terms           📥                      - Extracts terms from [[...]] references in content
  fprops          <properties...>         - Filter property lines from piped content
  section         [tag]                   - Render descriptions of stdin terms, or include a tag page and list its tagged
                                            pages
  sections        📥                      - Filter content by Markdown section names
  clean           [rules...]              - UTF-8 stdin to cleaned stdout; optional rule names; diagnostics on stderr; see
                                            nt clean --help
  dirty           [rules...]              - UTF-8 stdin check: exit 0 clean, 1 suspect, 2 failure; optional rule names; see
                                            nt dirty --help
  config                                  - Show configuration
```

</details>

## Conjuring and Composing Context

You gain a suite of commands for retrieving and reusing carefully-crafted context:

```zsh
nt page Atomic
```

Those commands make your ubiquitous language — the concepts, rules, workflows, and skills you’re always refining — portable.  Your context travels with you *wherever you are*, whether in Pi, OpenCode, Gemini, or Claude Code.  Conjure it into conversations.

Slip terms into prompts and, once prompt expansion is installed, the Pi adapter expands them automatically.  Try this:

```md
You are [[Coding]] a Sokoban game using [[Atomic]].
```

The adapter pulls in the Coding page, the Atomic page, and the prerequisites of both — recursively.  That turns Logseq into a first-class, local-first retrieval system you can control.

> 💡 As a rule of thumb, I name skills using gerunds — sometimes a single word like Coding or Debugging, other times a more specific gerund phrase like Writing Documentation or Planning Releases. I treat skills as recurring activities or modes of work: practices worth refining and reusing.

**Prerequisites** are the backbone, a lightweight form of inheritance.  Concepts build on other concepts, recursively pulling in the necessary context.  Prompting, in turn, becomes an act of composition: combining modular pieces of language, craft, and instruction deliberately.

Unlike some [RAG](https://en.wikipedia.org/wiki/Retrieval-augmented_generation) systems, things are kept transparent and predictable.  You’re not guessing what system prompt or retrieval process an agent is using.  You’re designing pages and their connections so that in every chat context combines in predictable ways.  You decide exactly what enters the conversation.

You engineer the blocks, define their prerequisites, so that when you type a prompt it expands into the instructions you meant to give.  This feels powerful, like uttering an incantation.  Thus the word: **conjure**.

## Getting Started

Install it in a preferred location:

```zsh
git clone https://github.com/mlanza/nt.git ~/.local/share/nt
```

Set `nt` on path in your profile:

```zsh
export PATH="$HOME/.local/share/nt/bin:$PATH"
```

Set these env vars:

* **LOGSEQ_REPO** - path to the Logseq repo
* **LOGSEQ_ENDPOINT** - HTTP API endpoint (default is http://127.0.0.1:12315/api)
* **LOGSEQ_TOKEN** / **LOGSEQ_API_SERVER_TOKEN** - a token you configured for the HTTP API (required up front only under `NT_BACKEND=api`; under `auto` only when a Tier 4 command runs; see Backend below)
* **NT_BACKEND** - `auto` (default), `api`, or `file`; see Backend below
* **NOTE_CONFIG** - path to optional config (e.g., `~/.config/nt/config.toml`)

The config file, in addition to providing an alternate means to setting `repo`, `endpoint`, and `token`, is useful for [content filtering](#content-filtering).

```toml
# config.toml
[logseq]
repo = '~/Documents/notes' # on Windows: 'D:\notes'
endpoint = 'http://127.0.0.1:12315/api'
token = 'mellon'
```

### Backend: `NT_BACKEND`

`NT_BACKEND` selects where `nt` gets its answers from. The environment variable wins over a `backend` key under `[logseq]` in the config file; unset means `api`.

```zsh
export NT_BACKEND=file   # or: backend = 'file' under [logseq] in config.toml
```

* **`api`** - every graph command talks HTTP to a running Logseq app at `LOGSEQ_ENDPOINT`. `nt`'s original behavior, still selectable explicitly; a token is required up front.
* **`file`** - no Logseq app, no HTTP API, and no token required. `nt` reads the graph's Markdown files directly under `LOGSEQ_REPO` (filename index plus preamble/block parsing). Freed commands include `name`, `path`, `ident`, `write`, `recipe`, `tasks`, `blocks`, `page` (any filter, including `--hierarchy`), `prereq`, `props`, `pages`, `tags`, `has`, `alias`, `backlinks`, `search`, and by composition `about`, `expand`, and `section`. The only commands not file-backed are those that inherently need Logseq's database or block mutations (`query`, `post`, `wipe`, hidden `update`); under `file` they fail fast with a guidance line.
* **`auto`** (default) - file backend for everything file-backed, API for Tier 4 (`query`/`post`/`wipe`/`update`). No token is required unless a Tier 4 command actually runs; then the missing token is reported as guidance rather than a fetch failure. There is still no silent fallback: a page missing from the files is not-found, never a surprise API call.

There is **no silent cross-backend fallback** under `file` (or for file-backed commands under `auto`): a page the file index cannot find is reported not-found rather than quietly waking the API. Two accepted consequences: pages that exist only as references in Logseq (no file on disk) do not resolve, and the file parser handles the Markdown subset this graph uses (embeds, block refs, and macros may differ from API output; Org-mode graphs should stay on `api`).

Ensure `pwsh` and `deno` are installed.

For the `api` backend, run Logseq in Developer Mode.  Flip it on under `Settings > Advanced`.  Then enable the local HTTP API via the button in the upper right. You must [set up a token](https://wiki.jamesravey.me/books/software-misc/page/logseq-http-api).  This setup and tooling transforms Logseq into a lightweight MCP server.  (Under the default `auto`/`file` backends, read workflows such as `nt about`/`nt expand` need none of this; Logseq is only visited to write or query.)

For UTF-8 inspection and cleanup with `nt dirty` and `nt clean`, see
[Text hygiene](docs/text-hygiene.md).

## Going Deeper

Think of Logseq as the local-first hub where you compose engineered chunks — pages, prerequisites, filters, skill descriptors. `nt` provides the plumbing that lets you drop the right term into a prompt and expect the context you engineered to arrive. Prompt expansion is the lever that delivers that.

### Prompt Expansion

Install the feature, and every term you drop into a prompt expands into the pages you engineered, their prerequisites, and the prerequisites of those prerequisites. The result is predictable.

#### Pi (π)

Point the agent at your `nt` installation:

```zsh
pi install ~/.local/share/nt/adapters/pi/nt.js
```

Use `/raw <prompt>` to send the prompt unchanged, without nt processing—even
when it contains terms. Prompts with no `[[...]]` pattern also bypass nt
entirely. Escaped and fenced links still pass through nt's existing handling
unless you use `/raw`.

#### OpenCode

OpenCode V2 loads a local plugin directory from `opencode.json(c)`. The plugin
is location-scoped: it is active wherever its config registers it. To mirror
the Pi experience in every folder, register it globally in
`~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/Users/you/.local/share/nt/adapters/opencode/plugin"
  ]
}
```

A project can also register it alone in that project's own `opencode.json(c)`,
with options:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/Users/you/.local/share/nt/adapters/opencode/plugin",
      "options": {
        "terms": ["What"],
        "bootstrap": true,
        "timeout": 10
      }
    }
  ]
}
```

Use an absolute path, or a path relative to the config file. Global and project
registrations of the same package dedupe cleanly. Note that in v2.5.1 plugin
options reach the server part only; the TUI part reads environment variables
(`NTABOUT_TIMEOUT`, `NTABOUT_NO_BOOTSTRAP`). The package has two
parts that load together: the server plugin (prompt expansion, `terms` tool,
`/raw`, and the headless bootstrap fallback) and a TUI plugin that starts with
the terminal UI itself. The TUI creates no session until the first prompt is
submitted, so the TUI part preloads `nt about` at startup — its result and any
load errors are on screen before you type anything — and attaches the context
when the session appears. The adapter mirrors the Pi extension:

- The TUI part runs `nt about --seeded wide --rcfiles` at startup and keeps a
  one-line status above the composer (and in the home footer), for example:
  `nt: preloaded 4 notebook pages — You, Director, Committing Changes (+1
  more) (38.2 KB).` On failure the line names the error and a toast shows it
  immediately — before prompt entry.
- A new top-level session is preloaded with the startup result. It is stored as
  a passive `nt-about` instruction entry, so it appears
  as `<context>` on the first model call without queuing a message or asking the
  model to react to it.
- A one-line synthetic notice is placed above the first prompt, naming the pages
  that were loaded. It does not start a model turn.
- Every admitted prompt containing `[[...]]` is rewritten through `nt expand`.
- The `terms` tool runs `nt about --seeded wide <terms> --rcfiles` against the
  external notebook.
- `/raw <prompt>` re-admits the prompt with an `ntRaw` marker so expansion is
  skipped.

Continued and resumed sessions are not seeded, and child/subagent sessions are
never seeded.

Design rationale — why the package has two parts, what the platform will not
allow, and which claims are proven versus pending — lives in
[`opencode-nt.md`](opencode-nt.md).

Plugin options:

| Option | Default | Meaning |
| --- | --- | --- |
| `terms` | none | Terms to prepend, as a JSON array or a JSON-encoded string. Forwarded as `--terms`, matching Pi. |
| `bootstrap` | `true` | Set to `false` to skip the `nt about` preload. `NTABOUT_NO_BOOTSTRAP=1` does the same. |
| `timeout` | `10` | Seconds before bootstrap is aborted. `NTABOUT_TIMEOUT` takes precedence when set. |
| `expand` | `true` | Set to `false` to disable prompt expansion while keeping bootstrap and `terms`. |
| `graceMs` | `600` | How long the server part waits for the TUI part's preload before running its own (headless fallback). |

The adapter also honors `[cache] location = "dotfile"` from `config.toml` (or
`NOTE_CONFIG`) by adding `--dotfile` to both bootstrap and `terms` invocations.

#### Folder-specific context with `.ntaboutrc`

A **term** is my shorthand for a Logseq page reference. Drop a `.ntaboutrc`
file into a folder to name the terms an agent should know when working there,
one per line:

```text
Director
Coding
Committing Changes
```

These are page names, without `[[...]]` wrappers. This is a cheap way to attach
centrally maintained instructions to a project: the file names the pages;
Logseq holds their content and prerequisite relationships.

The Pi adapter automatically seeds a new session with `nt about` context based
on its working directory. It gathers terms from that directory's `.ntaboutrc`,
then walks upward through every parent directory to the filesystem root, and
also includes your home-directory `.ntaboutrc`. Files are combined from nearest
to farthest, with the home file last if it was not already visited. Blank lines
are ignored; duplicate terms keep their first occurrence.

For example, a repository's `.ntaboutrc` can name **Coding**, while a subfolder's file adds a more specialized page. Start Pi in the subfolder and both terms are expanded, along with their recursive prerequisites. A home-directory file can supply your usual baseline across projects.

For a manual preview, run this from the folder you intend to work in:

```sh
nt about --rcfiles
```

Plain `nt about Topic` uses the supplied terms only; add `--rcfiles` or `-rc` to include folder configuration. The Pi adapter supplies this flag for you.
If you use another agent, build an adapter for it too: gather its session context through `nt about` rather than reimplementing page expansion or copying Logseq instructions into each project.

Optionally, pass a JSON array to prepend terms for a launch:

```sh
pi --terms '["What","Not"]'
```

CLI terms come first; duplicates are removed, keeping the first occurrence. `--no-ntabout` disables preloading, including later new sessions. Returning to a session with an existing `nt-about-bootstrap` message does not repeat the preload. If that message is absent, the adapter supplies baseline context regardless of the session-start reason or original `-c` / `--continue` launch flags, so later `/new` and `/baton` sessions can receive fresh context.

The Pi adapter waits for this preload before the first model request, including when a subagent launcher submits a task during startup. It does not trigger an additional turn. See the [adapter's startup-ordering notes](adapters/pi/nt.md).

#### Term inclusion in PowerShell

`bin/nt.d/about.ps1` owns all term sourcing and expansion:

- Positional and pipeline terms are always included.
- `--rcfiles` / `-rc` includes terms from `.ntaboutrc` files.
- `--seeded [wide|list|omit|only]` controls whether the consolidated, deduplicated
seed terms are shown ahead of the content they produce. Seeding answers
*where did these terms come from?* — the display prints the incoming terms
first, then a `↓↓↓` boundary (*this produces that*), then everything the terms
produced. The boundary belongs to seeded display and nothing else; unseeded
calls and appended prompt context never show it.
  - `wide` (default for a bare `--seeded`) uses one space-separated line, quoting terms containing whitespace
  - `list` prints one term per line
  - `omit` hides the seeded terms and shows only the expanded content
  - `only` prints just the seeded terms and touches nothing else
- `--omit shell --omit see-also` to skip sections by their property keys.

The nt adapter passes `--seeded wide` and `--rcfiles`, and forwards `--terms`. It includes an `nt about` in a new session (provided it could source terms).  That section signals the outcome  with `✅` or `❌` and includes the output immediately after.

### Configuring context addendums

These are the sections I use in my `config.toml`:

```toml
[sections]
skills = "Skills"
see-also = "See Also"
shell = "Shell"
```

Each key names a page property; its value supplies the English section title.
`nt about` appends these sections to the expanded page content **in the order
listed**: Skills, See Also, then Shell. Only configured sections are generated;
without `[sections]`, there are no addendums. Empty sections are left out.

For `skills`, `see-also`, and any other reference property you configure, the
handling is the same: collect the referenced pages and list each under its own
subheading, with its `description` and tags when available. A referenced page
must have a **`description` property** to appear. Those descriptions make the
addendums useful menus of context the agent may choose to load, rather than
expanding every related page immediately.

`shell` is special: its title comes from this same configuration, but its
content comes from running allowlisted commands, not from listing page
descriptions. See [Shell commands can supply context](#shell-commands-can-supply-context)
for the property syntax, allowlist, and execution behavior.

For example, a page might declare:

```md
skills:: Browsing
see-also:: [[Architecture]]
shell:: `browser --help`
```

With descriptions on the referenced pages and that command allowlisted, the
addendums might look like this (illustrative descriptions and abbreviated help):

```md
---
# Skills

## Browsing
description:: Browser use.

---
# See Also

## Architecture
description:: Guidance for structuring an application.

---
# Shell (1)

$ `browser --help`

Usage: browser ...
```

Use keys, not display titles, to suppress addendums:
`nt about Topic --omit shell --omit see-also` leaves the Skills menu available
without running shell commands or listing related pages.

### Shell commands can supply context

`nt shell` extracts commands from `shell` properties in page content supplied
on stdin. Put each command in backticks; commas are a readable way to separate
multiple commands, though the backticks—not the commas—define each entry:

```md
shell:: `save --help`, `browser --help`
```

It emits only allowlisted commands, one per line, removing identical duplicates
and keeping their first occurrence. **It does not yet execute them.** For example,
my **Committing Changes** page shells `save --help`:

```sh
nt page "Committing Changes" | nt shell
# Output: save --help
```

#### Blessing which commands may safely run

The allowlist is JSON in `.shellrc`. `nt shell` combines rules from your home
directory and the current working directory; without matching rules, those commands are dropped from the stream. Here is a subset of my own `.shellrc`:

```json
{
  "allow": [
    ["nt"],
    ["save", "--help"],
    ["you"],
    ["browser", "--help"]
  ]
}
```

Each rule is a **literal token prefix**, not a shell glob. `["save", "--help"]`
allows `save --help` and additional literal arguments after that prefix, but
not `save` on its own. `["nt"]` allows that command with literal arguments. This permits programs to participate in context generation.

Commands must be direct calls with literal arguments. Chains, pipelines, redirections, variables, and nested shell expressions are rejected. Denied commands produce warnings on stderr; `nt shell --silent` suppresses those warnings.

That restriction applies to the command written in `shell::`, not to the
implementation of a trusted command. You can wrap a pipeline—such as the
`nt fprops ... | nt section ...` examples under [Progressive Disclosure](#progressive-disclosure)—
in a custom script or CLI, then allowlist its direct invocation. For example,
a custom `developer-skills` command could run:

```powershell
nt page Developer | nt fprops skills --list | nt section --title Skills --no-page
```

The page's `shell::` property would invoke only the wrapper command:

```md
shell:: `developer-skills`
```

In `.shellrc`, add `["developer-skills"]` to the existing top-level `allow`
array. For example, retaining the rules shown above:

```json
{
  "allow": [
    ["nt"],
    ["save", "--help"],
    ["you"],
    ["browser", "--help"],
    ["developer-skills"]
  ]
}
```

The JSON belongs in `.shellrc`, not in the page.

This lets trusted pipelines participate in context generation without allowing
arbitrary pipelines in page properties. Review the wrapper's behavior before
allowlisting it; the allowlist does not inspect or sandbox its implementation.

#### Dynamic context from Logseq

The main feature is **context assembled from centrally maintained Logseq pages**, not a collection of CLI help dumps. `nt about` expands a topic and its prerequisites recursively, bringing the relevant instructions into a prompt. Update the source pages in Logseq rather than copying the same instructions into every project or agent configuration.

Shell integration adds live information to that context. After expanding the pages, `nt about` uses `nt shell` to collect allowed commands, then runs them separately to generate context for the **Shell** section. Use `--omit shell` to skip this.

For example, my **Committing Changes** page depends on **Ensuring Reversibility**; both declare `shell` `save --help`. Expanding the first page brings in both sets of instructions, but runs the shared help command only once:

```sh
nt about "Committing Changes"
```

My **Browsing** page similarly declares `shell` `browser --help`. Top-level CLI help is a useful application: the agent gets the centrally maintained instructions plus the installed tool's current usage, without embedding a stale copy of its help in Logseq. Other trusted, read-only commands can provide
live context too.

### Caching generated context

`nt about` caches its complete rendered output, including shelled results. The default expiry is 30m, even without a config file or `[cache]` settings. Override it in your config:

```toml
[cache]
expire = "15m"
location = "temp"
```

Supported duration units are `ms`, `s`, `m`, `h`, and `d`.

Under `location` `temp` the cache lives in the system temporary directory under `ntabout`.  Under `dotfile` it will be kept in the `cwd` as `.ntabout`. This is useful for keeping the latest copy in the repo.

To clear the cache:

```sh
nt about "Committing Changes" --cache-bust
```

### Generating `AGENTS.md`

I now use [rcfiles](#folder-specific-context-with-ntaboutrc) to for centrally maintained context. I write `AGENTS.md` only for context I want tied
exclusively to the repository and made available to the public.

See [Generating AGENTS.md](docs/generating-agents-md.md) for the earlier
generated-context approach.

### Progressive Disclosure

Want to show the agent capabilities at its disposal? Create a Logseq page called `Skill`, define pages, tag them `Skill`, and add a `description` property.

Once you have a handful in place, list them with:

```zsh
nt section Skill --title Skills
```

`nt section` can also render an explicit list of page names supplied on stdin.
Use `nt fprops --list` to extract one property's comma-separated references:

```sh
# Skills referenced by Developer
nt page Developer | nt fprops skills --list | nt section --title Skills --no-page

# Related pages referenced by Developer
nt page Developer | nt fprops see-also --list | nt section --title "See Also" --no-page

# All pages tagged Skill, without the introductory Skill page
nt section Skill --title Skills --no-page

# The Hat page followed by a catalog of roles
nt section Hat --title Roles
```

Tag mode gathers every page with that tag and includes the same-named page
unless `--no-page` is supplied. Stdin mode renders only the supplied references;
it does not gather a tag catalog or prepend an introductory page. Both modes
sort and deduplicate names, give each page its own subheading, and require a
`description` property. Empty reference lists produce no section.

To see what a specific skill brings, look at its properties:

```zsh
nt props Coding
```

```md
# Coding
tags:: AI, Skill, [[Command Line]], [[Atomic Way]]
prerequisites:: [[Designing for Validation]], [[Keeping a Notepad]], [[Ensuring Reversibility]], [[Delivering in Baby Steps]], [[Core Docs]]
description:: Use when developing or debugging a program or an app.
```

The `description` cues an agent into the contexts in which a skill becomes useful.  By handing an agent a skill for accessing Logseq content via `nt`, it decides when to read up and employ needed skills.

I also track comma-separated `skills` and `see-also` properties on pages:

```md
skills:: Coding, Browsing
see-also:: [[Atomic]], [[Architecture]]
```

`nt about` presents available references in separate **Skills** and **See Also** sections. Each referenced page gets its own subheading with its description, rather than having its full content expanded immediately. The agent gets a small menu of relevant context and decides when to retrieve a page with `nt about` or the adapter's terms tool.

This differs from `prerequisites`, which expand automatically. Prerequisites supply required background; skills and related pages offer context to pull when needed.

The configured `skills` and `see-also` properties are collected the same way;
**See Also** no longer gathers unrelated terms from elsewhere in the page.
See [Configuring context addendums](#configuring-context-addendums) for titles,
ordering, and the required `description` property. Use `--omit skills` or
`--omit see-also` to suppress those menus.

### Role pages, or “hats”

Eventually, you'll have more skills than make sense to list in a single menu.  Roles are the next level up from individual skills lists. You can list them instead

```bash
nt section Hat --title Roles
```

Rather than selecting
every wanted skill individually, I compose roles—the “hats” an agent wears,
such as **Developer**, **Writer**, or **App Architect**—and ask for a combination
that fits the work. Several related roles make a multi-faceted agent.

A role is an ordinary Logseq page. I use `tags:: Hat` so
`nt section Hat --title Roles` can list those pages as a catalog of roles to
request, preceded by the **Hat** page. Add `--no-page` for the catalog alone.
You can use
any tag you like; `Hat` is my catalog convention, not a requirement of `nt about`.

```md
# Developer
tags:: Hat
prerequisites:: [[Coding]], [[Validating Coding Work]]
skills:: Browsing
```

A role page's `prerequisites` name the skill pages that should be loaded whenever
the agent wears that hat. Its optional `skills` list offers additional,
as-yet-unloaded skills: `nt about` lists their names and descriptions so the
agent can decide when to pull them. The page itself describes the role and how
those skills fit together.

Combine hats by asking for their terms together:

```sh
nt about Developer Writer
```

This composes both role pages and their recursive prerequisites, while keeping
optional skills available through progressive disclosure. The catalog stays
broad; each role provides a focused entry point.

### Prerequisites

Prerequisites are how you engineer context once and rely on it everywhere. Every page that needs supporting concepts links to them with a `prerequisites` property, so when `nt about` or prompt expansion runs, the required layers arrive automatically. No guessing what background the agent needs; you define it once and prompt expansion conjures it for every session.

The `nt expand` command provides in the shell what the adapter provides in Pi:

```zsh
nt expand "You are [[Coding]] a Sokoban game using [[Atomic]]."
```

You can also supply one or more `--skill` flags, and `nt` crafts a prompt like `You are [[Extracting Wisdom]] and [[Taking Notes]].`

```zsh
nt expand --skill "Extracting Wisdom" --skill "Taking Notes"
```

The command recognizes terms. If it merely listed pages it’d call:

```zsh
nt list Coding Atomic | nt page
```

You’d only get the two pages. But `nt about` goes farther:

```zsh
nt list Coding Atomic | nt about
```

It recursively expands each page’s prerequisites.  That’s the linchpin to delivering engineered context.

### Content Filtering

The default way to read a page is `nt page`:
```zsh
nt page Atomic
```

My Logseq repo mixes [PKM](https://en.wikipedia.org/wiki/Personal_knowledge_management) notes with [GTD](https://en.wikipedia.org/wiki/Getting_Things_Done) tasks, links, and project instructions. Not every block should reach an agent. It’s not about secrecy; it’s about not confusing it with context it was never meant to see.

`nt` filters at the block level. A filtered block brings its children along. If a block is on your no-go list, so is everything it nests.

Here are a couple quick tweaks:

```zsh
nt page Atomic --less '^(TODO|DOING|DONE|LATER|NOW|CANCELED|WAITING)'
```

```zsh
nt page Atomic --only '^(TODO|DOING|DONE|LATER|NOW|CANCELED|WAITING)'
```

Stacking filters by hand gets old fast. Define filter tables in your config. The default table is `agent`, so I set it up like this:

```toml
[agent]
props = "^[^\\s:]+::"
tasks = "^(TODO|DOING|DONE|LATER|NOW|CANCELED|WAITING)"
links = "^\\s*(?:https?:\\/\\/\\S+|\\[[^\\]\\r\\n]+\\]\\(\\s*https?:\\/\\/[^\\s)]+(?:\\s+\"[^\"\\r\\n]*\")?\\s*\\))\\s*$"
```

Then I can throw my keys at it:
```zsh
nt page Atomic --less tasks
```
or
```zsh
nt page Atomic --only tasks
```

Or combine them:
```zsh
nt page Atomic --less tasks --less links
```

The CLI’s own help examples already expect these definitions.

Need the human view?
```zsh
nt page Atomic --only
```
Need only the agent-friendly version?
```zsh
nt page Atomic --less
```

`about` uses those filters too, so every hand-off stays clean.

These flags make the audience explicit:
```zsh
nt page Atomic --human # i.e., only
nt page Atomic --agent # i.e., less
```

Need a different vibe? Define another filter table and point `--filter` to it:
```zsh
nt page Atomic --only --filter=public
nt page Atomic --less --filter=public
```

### Querying

Logseq's superpower is its [DataScript](https://github.com/tonsky/datascript) spine. `nt query` (`nt q`) puts Datalog inside reach so you can build whatever queries or custom commands you like. The ability to define and use custom queries is one reason I still prefer Logseq over similar apps.

```zsh
nt q '[:find (pull ?p [*]) :where [?p :block/original-name "$1"]]' Atomic
```

Datalog remains the default; query syntax is never auto-detected. To run a [Logseq simple query](https://docs.logseq.com/#/page/queries), pass `-s` or `--simple` explicitly:

```zsh
nt q --simple '(page Family)' --json
nt q -s '(page-tags Family)' --json
nt q --simple '(and [[Family]])' --json
```

Simple mode uses `logseq.DB.q`; the default uses `logseq.DB.datascriptQuery`. Simple results are arrays of page/block objects, not Datalog rows. `--limit` limits top-level results and `--json` preserves their structure.

Drop named queries into your config to call them by name (also supported in simple mode, with the same `$1`, `$2`, … substitution):

```toml
[query]
page = '[:find (pull ?p [*]) :where [?p :block/original-name "$1"]]'
```

```zsh
nt q page Atomic
```

Add as many as you need:

```toml
between = """
[:find (pull ?b [*])
  :in $ ?start ?end
  :where
  [?b :block/content ?blockcontent]
  [?b :block/page ?page]
  [?page :block/name ?name]
  [?b :block/scheduled ?scheduled]
  [(>= ?scheduled ?start)]
  [(<= ?scheduled ?end)]]
"""
```

```zsh
nt q between 20260501 20260601
```

These calls return JSON.

Any hiccups probably come from the HTTP API implementation, not `nt`. When you need to see what the API accepts, hit it with `curl`. If, for example, you get

```zsh
Error: Missing rules var '%' in :in
```

it usually means the syntax you’re using is too advanced for this endpoint.

Need help writing queries? Start with this builder: [https://adxsoft.github.io/logseqadvancedquerybuilder/](https://adxsoft.github.io/logseqadvancedquerybuilder/)

## License
[MIT](./LICENSE.md)
