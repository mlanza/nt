// Filename index over a Logseq graph's Markdown files.
//
// Pure file access: no Logseq HTTP API, no app config beyond the repo
// directory. This backs the file backend's identify() (Tier 1 of
// specs/file-backend.md); preamble reads here are limited to the
// leading property lines (title::/alias::), never block content.

import { join, basename } from "./fs-path.js";

function decodeFilename(file) {
  // Graphs can contain both Logseq namespace filename styles: ___ and %2F.
  // Replace literal separators before URI decoding so encoded underscores
  // remain literal page-name characters.
  const base = file.replace(/\.md$/i, '').replaceAll('___', '/');
  try {
    return decodeURIComponent(base);
  } catch {
    return base;
  }
}

// Same encoding Logseq uses for page filenames (mirrors encode() in note.js).
function encodePathSegment(name) {
  return name
    ? encodeURIComponent(name)
        .replaceAll('%20', ' ')
        .replaceAll('%2C', ',')
        .replaceAll(/\./g, '%2E')
    : null;
}

function formatYYYYMMDD(day) {
  const s = String(day).padStart(8, '0');
  return `${s.slice(0, 4)}_${s.slice(4, 6)}_${s.slice(6, 8)}`;
}

function dashed(day) {
  const s = String(day).padStart(8, '0');
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

// Journal filenames in use: 2026_12_06.md, 20261206.md, 2026-12-06.md.
function journalDayOf(file) {
  const m = file.match(/^(\d{4})[-_]?(\d{2})[-_]?(\d{2})\.md$/i);
  return m ? parseInt(m[1] + m[2] + m[3], 10) : null;
}

// Logseq names journal pages "2026-12-06 Sunday" (weekday appended).
function journalOriginalName(day) {
  const s = String(day).padStart(8, '0');
  const date = new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
  const weekday = date.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${weekday}`;
}

// Leading `key:: value` lines only; stops at the first block line.
// A single leading `# Title` heading is skipped, matching the
// parser's header-property handling, so props after a title count.
// Returns a Map of lowercase key -> raw value (last wins, as in Logseq).
function parsePreamble(text) {
  const props = new Map();
  let seenContent = false;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!seenContent && trimmed.startsWith('# ')) { seenContent = true; continue; }
    seenContent = true;
    const m = trimmed.match(/^([A-Za-z0-9_-]+)::\s?(.*)$/);
    if (!m || trimmed.startsWith('- ')) break;
    props.set(m[1].toLowerCase(), m[2].trim());
  }
  return props;
}

// Property list values may be bare ("ADT"), wikified ("[[Faux command]]"),
// or a comma list mixing both ("[[Faux command]], plain"). Commas inside
// [[brackets]] belong to the name, not the separator.
function parsePropList(value) {
  if (!value) return [];
  const found = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && (value[i] === ' ' || value[i] === ',')) i++;
    if (i >= value.length) break;
    if (value.startsWith('[[', i)) {
      const end = value.indexOf(']]', i + 2);
      if (end === -1) break;
      found.push(value.slice(i + 2, end).trim());
      i = end + 2;
    } else {
      const end = value.indexOf(',', i);
      const name = value.slice(i, end === -1 ? value.length : end).trim();
      if (name) found.push(name.replace(/\[\]|^\[|\]$/g, '').trim());
      i = end === -1 ? value.length : end;
    }
  }
  return [...new Set(found.filter(Boolean))];
}

const parseAliases = parsePropList;

async function listMd(dir) {
  const files = [];
  let entries;
  try {
    entries = Deno.readDir(dir);
  } catch {
    return files;
  }
  for await (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory) {
      files.push(...await listMd(path));
    } else if (entry.isFile && /\.md$/i.test(entry.name)) {
      files.push(path);
    }
  }
  return files.sort();
}

// Paths under :hidden in logseq/config.edn are excluded from name
// resolution, matching what Logseq shows (e.g. "/projects").
async function readHiddenPaths(repo) {
  try {
    const text = await Deno.readTextFile(join(repo, 'logseq', 'config.edn'));
    const m = text.match(/:hidden\s*\[([^\]]*)\]/);
    if (!m) return [];
    return [...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1].replace(/^\/+/, '').toLowerCase());
  } catch {
    return [];
  }
}

function isHidden(name, hidden) {
  const lower = name.toLowerCase();
  return hidden.some(h => lower === h || lower.startsWith(`${h}/`));
}

async function buildIndex(repo) {
  const hidden = await readHiddenPaths(repo);
  const byName = new Map(); // lowercase name (or journal date forms) -> entry
  const byAlias = new Map(); // lowercase alias -> { entry, alias }
  const entries = [];

  const put = (key, entry) => {
    const k = key.toLowerCase();
    if (!byName.has(k)) byName.set(k, entry);
  };

  for (const path of await listMd(join(repo, 'pages'))) {
    const file = basename(path);
    const filenameName = decodeFilename(file);
    if (isHidden(filenameName, hidden)) continue;
    let preamble = new Map();
    try {
      preamble = parsePreamble(await Deno.readTextFile(path));
    } catch { /* unreadable file still indexes by filename */ }
    // Logseq's original-name follows title:: when present, else the filename.
    const originalName = preamble.get('title') || filenameName;
    const entry = {
      originalName,
      filenameName,
      path,
      journalDay: undefined,
      aliases: parseAliases(preamble.get('alias')),
      properties: Object.fromEntries(preamble),
    };
    entries.push(entry);
    put(filenameName, entry);
    put(originalName, entry);
    for (const alias of entry.aliases) {
      const k = alias.toLowerCase();
      if (!byAlias.has(k)) byAlias.set(k, { entry, alias });
    }
  }

  for (const path of await listMd(join(repo, 'journals'))) {
    const file = basename(path);
    const day = journalDayOf(file);
    if (day == null) continue;
    const entry = {
      originalName: journalOriginalName(day),
      filenameName: decodeFilename(file),
      path,
      journalDay: day,
      aliases: [],
      properties: {},
    };
    entries.push(entry);
    put(entry.originalName, entry);
    put(dashed(day), entry);
    put(String(day), entry);
    put(formatYYYYMMDD(day), entry);
  }

  return { byName, byAlias, entries, repo };
}

// File-backed counterpart of tskIdentify (note.js), with the same
// result shape { given, day, normalized, name, alias, path } and the
// API backend's observable quirks:
// - existing journal: normalized carries the weekday, day is YYYYMMDD
// - date-like but absent: normalized null, name = given, journal path
// - absent regular page: day false, name = given, constructed path
// - alias given: normalized = declared alias casing, alias = target page
function identifyFromIndex(index, given) {
  const { repo } = index;
  const journal = given.match(/(\d{4})-?(\d{2})-?(\d{2})(?!\d)/);
  const entry = index.byName.get(given.toLowerCase()) ?? null;
  const aliasHit = entry ? null : index.byAlias.get(given.toLowerCase()) ?? null;

  const normalized = entry ? entry.originalName
    : aliasHit ? aliasHit.alias
    : null;
  const alias = normalized
    ? (index.byAlias.get(normalized.toLowerCase())?.entry.originalName ?? undefined)
    : null;
  const name = alias || normalized || given;
  const found = entry ?? aliasHit?.entry ?? null;
  const day = journal
    ? parseInt(journal[1] + journal[2] + journal[3], 10)
    : found ? found.journalDay
    : false;

  let path;
  if (found) {
    path = found.path;
  } else if (day) {
    path = join(repo, 'journals', `${formatYYYYMMDD(day)}.md`);
  } else {
    path = join(repo, 'pages', `${encodePathSegment(name.trim())}.md`);
  }

  return { given, day, normalized, name, alias, path };
}

// Tier 3 listings. Order is index order (sorted file paths); the API
// backend's Datalog order carries no meaning consumers rely on
// (compositions sort). Fileless DB-only pages are absent by design.
function listPages(index, type = 'regular') {
  const entries = type === 'regular' ? index.entries.filter(e => e.journalDay === undefined)
    : type === 'journal' ? index.entries.filter(e => e.journalDay !== undefined)
    : index.entries;
  return entries.map(e => e.originalName);
}

// Pages whose preamble property `prop` contains any/all of `vals`.
// Matching is exact and case-sensitive, as in the Datalog contains?
// over normalized property values; candidates are the raw value plus
// its list tokens (wikilinks unbracketed).
function pagesWithProp(index, prop, vals, mode = 'any') {
  const key = prop.toLowerCase();
  const hits = (entry) => {
    const raw = entry.properties?.[key];
    if (raw === undefined) return false;
    const candidates = new Set([raw, ...parsePropList(raw)]);
    return mode === 'any' ? vals.some(v => candidates.has(v)) : vals.every(v => candidates.has(v));
  };
  return index.entries.filter(hits).map(e => e.originalName);
}

// Direct references in page text: [[Name]], #[[Name]], #Tag.
// A text scan at page granularity stands in for Logseq's
// :block/path-refs (which also inherits refs from ancestor blocks;
// at page level that lands on the same page).
function referencesOf(text) {
  const refs = new Set();
  for (const m of text.matchAll(/\[\[([^\]]+)\]\]|#([A-Za-z0-9_-]+)/g)) {
    refs.add((m[1] ?? m[2]).trim().toLowerCase());
  }
  return refs;
}

async function scanReferences(index, targetNames) {
  const targets = [...new Set(targetNames.filter(Boolean).map(n => n.toLowerCase()))];
  const names = [];
  for (const entry of index.entries) {
    let text;
    try { text = await Deno.readTextFile(entry.path); } catch { continue; }
    const refs = referencesOf(text);
    // Exact match, or a namespace descendant ([[Atomic/Way]] also
    // links Atomic, mirroring Logseq's :block/path-refs ancestors).
    const hit = targets.some(t => refs.has(t) || [...refs].some(r => r.startsWith(`${t}/`)));
    if (targets.length && hit) names.push(entry.originalName);
  }
  return names;
}

// Substring search over page contents (documented behavior change
// from the API's fuzzy/full-text search; see spec).
async function searchPages(index, term) {
  const needle = term.toLowerCase();
  const names = [];
  for (const entry of index.entries) {
    let text;
    try { text = await Deno.readTextFile(entry.path); } catch { continue; }
    if (text.toLowerCase().includes(needle)) names.push(entry.originalName);
  }
  return names;
}

export { buildIndex, identifyFromIndex, journalDayOf, journalOriginalName, listPages, pagesWithProp, parseAliases, parsePreamble, parsePropList, referencesOf, scanReferences, searchPages };
