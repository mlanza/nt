// Task presentation for `nt tasks` (see specs/tasks.md).
// Reuses the LogseqPage block tree (which already carries `marker` per
// block); adds: recursive task collection, content hashing (6 hex chars
// of SHA-256 over the task text, marker-state excluded), audience
// filtering (#Agent / #Human tags, `task-access::` page default), and
// @sha-annotated Markdown rendering.

export const MARKERS = Object.freeze(["TODO", "DOING", "DONE", "WAITING", "CANCELED", "NOW", "LATER"]);

const MARKER_RE = new RegExp(`^(${MARKERS.join('|')})\\s+`, 'i');
const BARE_MARKER_RE = new RegExp(`^(${MARKERS.join('|')})$`, 'i');
const PROPERTY_LINE = /^[^\s:]+::/; // hanging id::, collapsed::, public:: ...
const PRIORITY_LINE = /^\[#[^\]]\]\s*/; // [#A]/[#B]/[#C]: priority is state, like the marker

function normalizeLine(line) {
  return line.trim().replace(/\s+/g, ' ');
}

function stripMarker(text, marker) {
  return marker ? text.replace(new RegExp(`^${marker}\\s+`, 'i'), '').trim() : text;
}

export async function sha6(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('').slice(0, 6);
}

// Node: { marker, text, body[], rawFirst, children[], sha, audience }
async function toNode(block) {
  const lines = String(block.content || '').split('\n').map(l => l.trim()).filter(l => l);
  let rawFirst = lines.shift() || '';
  let marker = block.marker ? String(block.marker).trim().toUpperCase() : null;
  if (marker && !MARKERS.includes(marker)) marker = null;
  let text = rawFirst;
  if (marker) {
    text = text.replace(MARKER_RE, '');
  } else if (BARE_MARKER_RE.test(text)) { // "- TODO" with nothing after it
    marker = text.toUpperCase();
    text = '';
  }
  const body = lines.filter(l => !PROPERTY_LINE.test(l));
  const children = await Promise.all((block.children || []).map(toNode));
  const node = { marker, text: text.trim(), rawFirst, body, children };
  const prio = node.text.match(/^\[#[^\]]\]\s*/);
  node.priority = prio ? prio[0].slice(2, 3).toUpperCase() : null;
  node.audience = audienceOf(`${node.text} ${node.body.join(' ')}`);
  node.digest = digestOf(node);
  node.sha = await sha6(node.digest);
  return node;
}

// Task text, marker state excluded (own and descendants'), descendants
// included, property lines excluded, indentation and repeated
// whitespace irrelevant. Hashtags are content and stay in; leading
// priority markers ([#A]…) are state and come out.
//
// The function is literally the composition identity: a node's digest
// is its own content plus its children's digests, in order. And every
// task node leads its digest with the literal `TODO ` token, whatever
// its real marker — state-invariance is preserved (`TODO`…`LATER` all
// lead identically) while a task and an otherwise-identical note can
// never share an address (D17).
export function digestOf(node) {
  const own = [];
  const first = normalizeLine(node.text.replace(PRIORITY_LINE, ''));
  if (first && !PROPERTY_LINE.test(first)) own.push(first);
  for (const line of node.body) {
    const l = normalizeLine(line);
    if (l && !PROPERTY_LINE.test(l)) own.push(l);
  }
  const kids = node.children.map(digestOf).filter(d => d);
  const body = [...own, ...kids].join('\n');
  return node.marker ? `TODO ${body}` : body;
}

function bareMarker(text) {
  return BARE_MARKER_RE.test(text.trim()) ? text.trim().toUpperCase() : null;
}

function audienceOf(text) {
  const agent = /(?:^|\s)#(?:\[\[)?Agent(?:\]\])?(?:\s|$)/i.test(text);
  const human = /(?:^|\s)#(?:\[\[)?Human(?:\]\])?(?:\s|$)/i.test(text);
  if (agent && human) return null; // both → visible to both
  return agent ? 'agent' : human ? 'human' : null;
}

// Page default audience from a *-access property (human unless 'agent').
// `task-access::` governs the ledger view; `blocks-access::` the content view.
export function pageAudience(blocks, prop = 'task-access') {
  const props = (blocks.find(b => b.properties) || {}).properties || {};
  const value = props[prop];
  return normalizeLine(String(Array.isArray(value) ? value.join(' ') : value || '')).toLowerCase() === 'agent'
    ? 'agent' : 'human';
}

// Hash-collision guard: identical task text at several places is fine
// (same digest, same sha — they simply render more than once). What must
// never reach a caller is two *different* digests sharing one sha: an
// @handle that addresses two distinct tasks silently picks a lie.
export function findCollisions(nodes) {
  const bySha = new Map();
  for (const n of nodes) {
    const seen = bySha.get(n.sha) || [];
    if (!seen.some(d => d === n.digest)) seen.push(n.digest);
    bySha.set(n.sha, seen);
  }
  const collisions = [];
  for (const [sha, digests] of bySha) if (digests.length > 1) collisions.push({ sha, digests });
  return collisions;
}

export function assertNoCollisions(nodes) {
  const collisions = findCollisions(nodes);
  if (!collisions.length) return;
  const report = collisions.map(({ sha, digests }) =>
    `  @${sha}:\n${digests.map(d => `    "${d.split('\n')[0]}"`).join('\n')}`).join('\n');
  throw new Error(`hash collision — different tasks share one sha:\n${report}`);
}

// Top-level task collection: recurse through non-task blocks; every
// task block becomes one record carrying its whole subtree.
export async function collectTasks(blocks) {
  const tasks = [];
  const all = [];
  async function index(node) {
    all.push(node);
    for (const child of node.children) await index(child);
    return node;
  }
  async function walk(list) {
    for (const block of list || []) {
      if (block.preBlock && !block.marker) continue; // page header/props block
      const first = String(block.content || '').split('\n')[0]?.trim() || '';
      if (block.marker || BARE_MARKER_RE.test(first)) {
        tasks.push(await index(await toNode(block)));
      } else {
        await walk(block.children);
      }
    }
  }
  await walk(blocks);
  assertNoCollisions(all);
  return { tasks, all };
}

function renderNode(node, indent, { plain }) {
  const pad = ' '.repeat(indent);
  const lines = [];
  if (node.marker || node.text) {
    lines.push(stateLine(node, plain, isHeading(node) ? '' : `${pad}- `));
  }
  lines.push(...node.body.map(l => `${pad}  ${normalizeLine(l)}`));
  for (const child of node.children) lines.push(...renderNode(child, indent + 2, { plain }));
  return lines;
}

// @sha placement (specs/tasks.md "structure vs content"): the handle
// follows all state tokens (bullet, marker, priority) and precedes
// content; hashtags are content, so they stay in the tail. Every block
// is block-addressable and annotated, not just tasks. A heading has no
// structural lead (its `##` is content, D13), so the address comes
// first: `@3f2a1b ## What must be present`.
export function stateLine(node, plain, prefix = '') {
  let s = prefix;
  if (node.marker) s += `${node.marker} `;
  if (node.priority) s += `[#${node.priority}] `;
  if (!plain) s += `@${node.sha} `;
  s += node.text.replace(PRIORITY_LINE, '');
  return s.replace(/\s+$/, '');
}

export function isHeading(node) {
  return !node.marker && /^#{1,6}\s/.test(node.text);
}

export function renderTask(node, options = {}) {
  return renderNode(node, 0, options);
}

// One-line rendering (flat listings): the block alone, no subtree.
export function renderLine(node, { plain } = {}) {
  return stateLine(node, plain, isHeading(node) ? '' : '- ');
}

// Listing units one level under a scope: task children; non-task
// containers are walked through (their nested tasks are the level).
// The scope root itself is context, never an entry (that's `get`).
export function scopeUnits(node) {
  const out = [];
  (function walk(children) {
    for (const child of children) child.marker ? out.push(child) : walk(child.children);
  })(node.children);
  return out;
}

// Preorder task walk including self: the recursive level (--flat).
// Idempotent against already-flattened inputs (identity dedup).
export function flattenTasks(nodes) {
  const out = new Set();
  (function walk(list) {
    for (const n of list) { if (n.marker) out.add(n); walk(n.children); }
  })(nodes);
  return [...out];
}

// Same walk keeping every block (tasks included): the blocks --flat.
export function flattenNodes(nodes) {
  const out = new Set();
  (function walk(list) {
    for (const n of list) { if (n.text || n.marker) out.add(n); walk(n.children); }
  })(nodes);
  return [...out];
}

// visible(task) under audience; 'all' disables filtering
export function filterTasks(tasks, audience) {
  if (audience === 'all') return tasks;
  return tasks.filter(t => !t.audience || t.audience === audience);
}

function parseMarkerArg(value) {
  const upper = String(value || '').trim().toUpperCase();
  if (!MARKERS.includes(upper)) {
    throw new Error(`Unknown marker "${value}". Expected one of ${MARKERS.join(', ')} (use \`unset\` to remove a marker).`);
  }
  return upper;
}
export { parseMarkerArg };

// Priority values: Logseq's A/B/C, or "-" for none.
export function parsePriorityArg(value) {
  if (value === '-') return null;
  const upper = String(value || '').trim().toUpperCase();
  if (!['A', 'B', 'C'].includes(upper)) {
    throw new Error(`Unknown priority "${value}". Expected A, B, C, or "-" (no priority).`);
  }
  return upper;
}

// Resolve one task by @sha over all (incl. nested) nodes.
export function findBySha(all, shaArg) {
  const want = String(shaArg || '').replace(/^@/, '').toLowerCase();
  const hits = all.filter(n => n.sha === want);
  if (!hits.length) throw new Error(`No block @${want} on this page.`);
  if (hits.length > 1) {
    const list = hits.map(h => `  ${h.marker} ${h.text}`).join('\n');
    throw new Error(`Ambiguous @${want}; ${hits.length} tasks share it:\n${list}`);
  }
  return hits[0];
}

// General-view collection (`nt blocks`): every top-level content block is
// an entry — headings, plain bullets, tasks. The title line and the
// properties preamble are preBlock/header artifacts: never hashed,
// never addressed, never listed (specs/tasks.md, Address Layer).
export async function collectBlocks(blocks) {
  const entries = [];
  const all = [];
  async function index(node) {
    if (!all.includes(node)) all.push(node);
    for (const child of node.children) await index(child);
    return node;
  }
  for (const block of blocks) {
    if (block.preBlock) continue;
    if (!String(block.content || '').trim()) continue;
    entries.push(await index(await toNode(block)));
  }
  assertNoCollisions(all);
  return { entries, all };
}

export const TERMINI = Object.freeze(["DONE", "CANCELED"]);
// Only DONE claims completion, so only DONE is gated by subtree state;
// CANCELED is saying, not doing, and passes freely (open children ride).
export const needsForce = (marker) => marker === 'DONE';
// Only DONE claims completion, so only DONE is gated; CANCELED is
// saying, not doing, and passes freely (its open children ride).
export function openDescendants(node) {
  const open = [];
  (function walk(children) {
    for (const child of children || []) {
      if (child.marker && !TERMINI.includes(child.marker)) open.push(child);
      walk(child.children);
    }
  })(node.children);
  return open;
}

// --- file-level marker rewrite for `set` ---------------------------------

const MANNERS = Object.freeze(['append', 'prepend', 'before', 'after']);
export { MANNERS };

function indentOf(line) {
  return line.match(/^[\t ]*/)[0];
}

// Locate a block's bullet line by its parsed first line (trimmed, bullet
// stripped). Same uniqueness contract as rewriteMarker.
function locateBlock(lines, rawFirst) {
  const target = String(rawFirst || '').trim();
  const indices = [];
  lines.forEach((line, i) => {
    const bullet = line.trim().replace(/^[-*+]\s+/, '');
    if (bullet === target) indices.push(i);
  });
  if (!indices.length) throw new Error(`Task line not found in source file (page changed since listing?).`);
  if (indices.length > 1) throw new Error(`Ambiguous task line: ${indices.length} lines match in source; not rewriting.`);
  return indices[0];
}

// Last line (inclusive) of the block's extent: deeper-indented lines
// (children, hanging content, blank runs that lead to them).
function blockExtent(lines, start) {
  const base = indentOf(lines[start]).length;
  let end = start;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length && indentOf(lines[j]).length > base) { end = i; continue; }
      break;
    }
    if (indentOf(line).length > base) { end = i; continue; }
    break;
  }
  return end;
}

// Plan a block content replacement (specs/tasks.md, `replace`). Only the
// block's OWN content span is rewritten: anchor line (structural tokens
// rebuilt verbatim around the new first line), hanging content lines
// (replaced by the payload's remaining lines), hanging property lines
// (preserved, re-emitted after the content), and children (untouched).
// Returns { text, node } where node is the post-replace synthetic block
// (digest/sha recomputable by the caller — sha6 is async) — or null
// when the plan changes nothing (caller refuses as no-op).
export function planReplace(fileText, node, payload) {
  const raw = String(payload ?? '').replace(/\r/g, '');
  const parts = raw.split('\n').map(normalizeLine).filter(l => l.length);
  if (!parts.length) throw new Error('replace needs new content (arg or stdin).');
  const [first, ...rest] = parts;
  if (MARKER_RE.test(first) || BARE_MARKER_RE.test(first)) {
    throw new Error('content cannot lead with a task marker — state moves through set.');
  }
  if (PRIORITY_LINE.test(first)) {
    throw new Error('content cannot lead with a priority token — it moves through priority.');
  }
  if (/^[-*+]\s/.test(first)) throw new Error('content cannot lead with a bullet.');

  const lines = fileText.split('\n');
  const i = locateBlock(lines, node.rawFirst);
  const anchor = lines[i].match(/^(\s*[-*+]\s+)(.*)$/);
  if (!anchor) throw new Error(`Matched line is not a bullet: ${lines[i]}`);
  const base = indentOf(lines[i]).length;
  const wasHeading = /^#{1,6}\s/.test(anchor[2].replace(MARKER_RE, ''));
  if (wasHeading && !/^#{1,6}\s/.test(first)) {
    throw new Error('a heading replaces whole: carry its ## sigil in the content (changing level: remove and add).');
  }
  if (!wasHeading && /^#{1,6}\s/.test(first)) {
    throw new Error('only heading blocks may carry a sigil in their content.');
  }

  // Walk the self span: deeper non-bullet lines (props/content) after
  // the anchor, stopping at the first child bullet, blank, or dedent.
  const props = [];
  const bodyIdx = [];
  let k = i + 1, hang = null;
  for (; k < lines.length; k++) {
    const l = lines[k];
    if (!l.trim()) break;
    if (/^\s*[-*+]\s/.test(l)) break;
    if (indentOf(l).length <= base) break;
    if (hang === null) hang = indentOf(l);
    if (PROPERTY_LINE.test(l.trim())) props.push(l);
    else bodyIdx.push(k);
  }
  if (hang === null) hang = indentOf(lines[i]) + '\t';

  const markerTok = node.marker ? `${node.marker} ` : '';
  const prioTok = node.priority ? `[#${node.priority}] ` : '';
  const newAnchor = wasHeading ? `${anchor[1]}${first}` : `${anchor[1]}${markerTok}${prioTok}${first}`;
  // props re-emit directly under the anchor (Logseq convention and the
  // layout real files use — keeps no-op replaces no-op and diffs minimal)
  const replacement = [newAnchor, ...props, ...rest.map(l => `${hang}${l}`)];
  lines.splice(i, k - i, ...replacement);
  const text = lines.join('\n');
  if (text === fileText) return null;

  const synthetic = { ...node, text: first, body: rest };
  return { text, node: synthetic };
}

// Plan an `add` insertion; returns { text, line } without touching the
// file. node == null means page scope (the page is the parent). prefix
// decides what kind of line appears: tasks add '- TODO ' (default),
// blocks add a plain '- '.
export function planAdd(fileText, node, manner, taskText, prefix = '- TODO ') {
  const summary = String(taskText || '').replace(/\s+/g, ' ').trim();
  if (!summary) throw new Error('add needs a task summary.');
  if (!MANNERS.includes(manner)) throw new Error(`Unknown manner "${manner}". Expected ${MANNERS.join(', ')}.`);
  const lines = fileText.split('\n');
  let at, indent;
  if (!node) {
    indent = '';
    if (manner === 'append') {
      // page-level append (the default, D10): a new top-level block after
      // the last line of content, trailing blank run excluded.
      at = lines.length;
      while (at > 0 && !lines[at - 1].trim()) at--;
    } else {
      if (manner !== 'prepend') throw new Error('Page-level add is prepend or append; before/after need a @sha parent.');
      at = lines.length;
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (!l.trim()) continue;
        const bare = l.trim();
        if (i === 0 && bare.startsWith('# ')) continue; // page header
        if (/^[^\s:]+::/.test(bare) && !bare.startsWith('-')) continue; // properties
        if (indentOf(l) === '' && (/^[-*+]\s/.test(bare) || /^#{2,6}\s/.test(bare))) { at = i; break; }
      }
    }
  } else {
    const i = locateBlock(lines, node.rawFirst);
    const e = blockExtent(lines, i);
    const own = indentOf(lines[i]);
    if (manner === 'before') { at = i; indent = own; }
    else if (manner === 'after') { at = e + 1; indent = own; }
    else {
      indent = own + '\t'; // child unit: reuse an existing child's indent when present
      for (let c = i + 1; c <= e; c++) {
        if (lines[c].trim()) { indent = indentOf(lines[c]); break; }
      }
      at = manner === 'prepend' ? i + 1 : e + 1;
    }
  }
  lines.splice(at, 0, `${indent}${prefix}${summary}`);
  return { text: lines.join('\n'), line: at + 1 };
}

// Plan a `clear`: drop every given root task's whole block (incl.
// trailing blank run). All targets validated before any removal;
// overlapping/absent ranges refuse. Returns { text, count }.
export function planClear(fileText, nodes) {
  const lines = fileText.split('\n');
  const ranges = nodes.map(n => {
    const start = locateBlock(lines, n.rawFirst);
    let end = blockExtent(lines, start);
    while (end + 1 < lines.length && !lines[end + 1].trim()) end++; // consume trailing blanks
    return { start, end };
  });
  ranges.sort((a, b) => a.start - b.start);
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i].start <= ranges[i - 1].end) throw new Error('Overlapping task blocks; refusing to clear.');
  }
  for (let r = ranges.length - 1; r >= 0; r--) lines.splice(ranges[r].start, ranges[r].end - ranges[r].start + 1);
  return { text: lines.join('\n'), count: ranges.length };
}

// Rewrite the marker of the task line whose text matches node.rawFirst.
// Matching uses trimmed bullet lines; several matching lines that share
// the same digest are the collision case (caught earlier by findBySha).
// Set or clear the priority token of a task line. The line is rebuilt
// canonically (marker then [#X] then text); a preexisting weird order
// like "[#A] TODO x" is normalized. Priority lives outside the digest,
// so the sha is untouched by this edit.
export function rewritePriority(fileText, node, priority) {
  const lines = fileText.split('\n');
  const i = locateBlock(lines, node.rawFirst);
  const line = lines[i];
  const bullet = line.match(/^(\s*[-*+]\s+)(.*)$/);
  if (!bullet) throw new Error(`Matched line is not a bullet: ${line}`);
  let rest = bullet[2]
    .replace(MARKER_RE, '')
    .replace(BARE_MARKER_RE, '')
    .replace(PRIORITY_LINE, '')
    .trim();
  const markerPart = node.marker ? `${node.marker} ` : '';
  const prioPart = priority ? `[#${priority}] ` : '';
  lines[i] = `${bullet[1]}${markerPart}${prioPart}${rest}`.replace(/\s+$/, '');
  return { text: lines.join('\n'), line: i + 1, old: line, newLine: lines[i] };
}

export function rewriteMarker(fileText, node, newMarker) {
  const lines = fileText.split('\n');
  const i = locateBlock(lines, node.rawFirst);
  const line = lines[i];
  const bullet = line.match(/^(\s*[-*+]\s+)(.*)$/);
  if (!bullet) throw new Error(`Matched line is not a bullet: ${line}`);
  const rest = bullet[2].replace(MARKER_RE, '').replace(BARE_MARKER_RE, '').trim();
  lines[i] = newMarker ? `${bullet[1]}${newMarker}${rest ? ` ${rest}` : ''}` : `${bullet[1]}${rest}`;
  return { text: lines.join('\n'), line: i + 1, old: line, newLine: lines[i] };
}
