# Generating `AGENTS.md`

I now use `.ntaboutrc` files (rcfiles) to select centrally maintained Logseq context for agent sessions. I manually write `AGENTS.md` only for context I want tied exclusively to the repository and made available to the public.

## Earlier generated-context approach

The following preserves the earlier approach for reference; it is not my current workflow.

You don’t have to write an epic `AGENTS.md`. If your Logseq pages are modular, conjure context when an activity comes up. I keep my `AGENTS.md` to the essentials:

```md
# Agent Instructions
prerequisites:: [[Ubiquitous Language]], [[Director]]
Your chief aim is aligning yourself with and serving the [[Director]].  It helps to understand his values and methodology.  Recognizing and looking up the [[Ubiquitous Language]] by which he communicates aids this.
```

I refresh it now and then so I don’t have to repeat the basics:

```zsh
nt about "Agent Instructions" | nt document --para | cat -s
```

The ubiquitous language I mention are the terms and phrases in my catalog of Logseq pages. The page about **Ubiquitous Language**, for instance, links to a prerequisite skill that tells the agent how to navigate terms using `nt`.

While I code routinely, I don’t mention **Coding** inside `AGENTS.md`.  When it’s time to code, the mere mention of the word — like the one in the intro — conjures context tailor-made to the activity:

```md
# Coding
tags:: AI, Skill, [[Command Line]], [[Atomic Way]]
prerequisites:: [[Designing for Validation]], [[Keeping a Notepad]], [[Ensuring Reversibility]], [[Delivering in Baby Steps]], [[Core Docs]]
description:: Use when developing or debugging a program or an app.
You are [[Keeping a Notepad]] and [[Ensuring Reversibility]] while [[Delivering in Baby Steps]].
```

Each piece of that prompt links to some recursively-expanded skill or context.  **Ensuring Reversibility** explains using `git` as a safety net for all filesystem changes.

Forget tracking skills in the filesystem the way most agent runtimes prescribe.  Logseq subsumes skills, commands and most other jobs since everything agents do, more or less, relies on putting the right context in front of them at the right time.
