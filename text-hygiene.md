# Text hygiene

`nt dirty [rule ...]` and `nt clean [rule ...]` read UTF-8 stdin. `dirty` writes diagnostics to stderr only (exit 0 clean, 1 suspect, 2 error). `clean` writes transformed UTF-8 text to stdout and reports each change on stderr (exit 0 success, 2 error). Neither writes files or makes backups.

Run `nt dirty --help` or `nt clean --help` for the shared rule list and warnings. With no names, the default rules run; supplying names selects only those rules, in that order. For example:

```sh
nt page Coding | nt dirty
nt page Coding | nt clean bom nbsp | nt dirty bom nbsp
nt page Coding | nt clean bom | nt clean nbsp
```

Each facet has a pure detector (`Find`: text → count) and fix (`Fix`: text → new text). The shared catalog supplies help and diagnostics for both commands; the command scripts handle input and output. Named facets compose in the supplied order. A clean verdict applies only to the selected facets.

| Facet | Purpose / fix | Default |
|---|---|---|
| `bom` | Remove U+FEFF encoding signatures, including embedded artifacts | Yes |
| `zero-width` | Remove U+200B invisible word-break opportunities | Yes |
| `non-joiner` | Remove U+200C, which prevents character joining | Yes |
| `joiner` | Remove U+200D, which joins characters or emoji | Yes |
| `nul` | Remove U+0000 binary padding/artifacts | Yes |
| `nbsp` | Replace U+00A0 with an ordinary space; retain word boundaries | Yes |
| `line-endings` | Repair mixed endings/bare CR; preserve dominant CRLF/LF, ties → LF | Yes |
| `format` | Remove other Unicode format controls, excluding characters covered above | No |
| `backslash-wraps` | Replace a backslash + line break + horizontal indentation with a space | No |

**Zero-width spaces, non-joiners, and joiners can be intentional in languages or emoji; inspect changes before writing back.** U+FEFF also has a legacy word-joining use. Other format controls and backslash wraps are opt-in because they may alter meaningful text, Markdown hard breaks, or code. Bare CR becomes a newline, not a deletion. Uniform CRLF and already-clean text are preserved. Strict UTF-8 decoding rejects malformed bytes rather than guessing Windows-1252; damage from upstream decoding cannot be recovered.

These are text filters, not a Logseq database repair tool. They cannot inspect original file encoding after another reader has decoded it, fix terminal display settings, or repair database blocks with leading newlines. Those still need separate diagnosis/API repair.
