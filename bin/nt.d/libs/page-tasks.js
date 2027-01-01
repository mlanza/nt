// Task presentation for `nt tasks` (see specs/tasks.md).
// Reuses the LogseqPage block tree (which already carries `marker` per
// block); adds: recursive task collection, content hashing (5 hex chars
// of SHA-256 over the task text, marker-state excluded), audience
// filtering (#Agent / #Human tags, `task-access::` page default), and
// @sha-annotated Markdown rendering.

export const MARKERS = Object.freeze(["TODO", "DOING", "DONE", "WAITING", "CANCELED", "NOW", "LATER"]);

const MARKER_RE = new RegExp(`^(${MARKERS.join('|')})\\s+`, 'i');
const BARE_MARKER_RE = new RegExp(`^(${MARKERS.join('|')})$`, 'i');
const PROPERTY_LINE = /^[^\s:]+::/; // hanging id::, collapsed::, public:: ...

function normalizeLine(line) {
  return line.trim().replace(/\s+/g, ' ');
}

function stripMarker(text, marker) {
  return marker ? text.replace(new RegExp(`^${marker}\\s+`, 'i'), '').trim() : text;
}

export async function sha5(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('').slice(0, 5);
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
  node.audience = audienceOf(`${node.text} ${node.body.join(' ')}`);
  node.digest = digestOf(node);
  node.sha = await sha5(node.digest);
  return node;
}

// Task text, marker state excluded (own and descendants'), descendants
// included, property lines excluded, indentation and repeated
// whitespace irrelevant. Hashtags are content and stay in.
export function digestOf(node) {
  const parts = [];
  (function walk(n) {
    parts.push(n.text, ...n.body);
    n.children.forEach(walk);
  })(node);
  return parts.map(normalizeLine).filter(p => p && !PROPERTY_LINE.test(p)).join('\n');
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

// Page default audience from `task-access::` (human unless 'agent').
export function pageAudience(blocks) {
  const props = (blocks.find(b => b.properties) || {}).properties || {};
  const value = props['task-access'] ?? props['task-access'];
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
  if (node.marker) {
    const head = `${pad}- ${node.marker}${plain ? '' : ` @${node.sha}`} ${node.text}`.replace(/\s+$/, '');
    lines.push(head);
  } else {
    if (node.text) lines.push(`${pad}- ${node.text}`);
  }
  lines.push(...node.body.map(l => `${pad}  ${normalizeLine(l)}`));
  for (const child of node.children) lines.push(...renderNode(child, indent + 2, { plain }));
  return lines;
}

export function renderTask(node, options = {}) {
  return renderNode(node, 0, options);
}

// One-line rendering (flat listings): the task alone, no subtree.
export function renderLine(node, { plain } = {}) {
  return `- ${node.marker}${plain ? '' : ` @${node.sha}`} ${node.text}`.replace(/\s+$/, '');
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

// Resolve one task by @sha over all (incl. nested) nodes.
export function findBySha(all, shaArg) {
  const want = String(shaArg || '').replace(/^@/, '').toLowerCase();
  const hits = all.filter(n => n.sha === want);
  if (!hits.length) throw new Error(`No task @${want} on this page.`);
  if (hits.length > 1) {
    const list = hits.map(h => `  ${h.marker} ${h.text}`).join('\n');
    throw new Error(`Ambiguous @${want}; ${hits.length} tasks share it:\n${list}`);
  }
  return hits[0];
}

// --- file-level marker rewrite for `set` ---------------------------------

// Rewrite the marker of the task line whose text matches node.rawFirst.
// Matching uses trimmed bullet lines; several matching lines that share
// the same digest are the collision case (caught earlier by findBySha).
export function rewriteMarker(fileText, node, newMarker) {
  const lines = fileText.split('\n');
  const target = node.rawFirst.trim();
  const indices = [];
  lines.forEach((line, i) => {
    const bullet = line.trim().replace(/^[-*+]\s+/, '');
    if (bullet === target) indices.push(i);
  });
  if (!indices.length) throw new Error(`Task line not found in source file (page changed since listing?).`);
  if (indices.length > 1) throw new Error(`Ambiguous task line: ${indices.length} lines match in source; not rewriting.`);
  const i = indices[0];
  const line = lines[i];
  const bullet = line.match(/^(\s*[-*+]\s+)(.*)$/);
  if (!bullet) throw new Error(`Matched line is not a bullet: ${line}`);
  const rest = bullet[2].replace(MARKER_RE, '').replace(BARE_MARKER_RE, '').trim();
  lines[i] = newMarker ? `${bullet[1]}${newMarker}${rest ? ` ${rest}` : ''}` : `${bullet[1]}${rest}`;
  return { text: lines.join('\n'), line: i + 1, old: line, newLine: lines[i] };
}
