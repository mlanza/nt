import LogseqPage from '../bin/nt.d/libs/logseq-page.js';
import { assertNoCollisions, collectBlocks, collectTasks, digestOf, filterTasks, findCollisions, flattenNodes, flattenTasks, findBySha, isHeading, pageAudience, parseMarkerArg, parsePriorityArg, planAdd, planClear, planReplace, needsForce, openDescendants, renderLine, renderTask, rewriteMarker, rewritePriority, scopeUnits, sha6 } from '../bin/nt.d/libs/page-blocks.js';

const sample = [
  'task-access:: agent',
  '',
  '- TODO Parent one',
  '\t- note under parent',
  '\t- TODO Nested task',
  '- Just a bullet',
  '- TODO Human only #Human',
  '- DONE Shipped #Agent',
  '  id:: 1234-5678',
  '- ## Heading',
  '\t- TODO Under heading',
].join('\n');

async function ledger(text = sample) {
  const blocks = LogseqPage.parse(text);
  const { tasks, all } = await collectTasks(blocks);
  return { tasks, all, audience: pageAudience(blocks) };
}

Deno.test('collects tasks recursively; plain bullets are not tasks', async () => {
  const { tasks } = await ledger();
  const texts = tasks.map(t => t.text);
  if (JSON.stringify(texts) !== JSON.stringify([
    'Parent one', 'Human only #Human', 'Shipped #Agent', 'Under heading'
  ])) throw new Error(JSON.stringify(texts));
});

Deno.test('subtrees travel with their task; every block annotates (D12)', async () => {
  const { tasks } = await ledger();
  const lines = renderTask(tasks[0]);
  const note = tasks[0].children[0];
  const nested = tasks[0].children[1];
  if (JSON.stringify(lines) !== JSON.stringify([
    `- TODO @${tasks[0].sha} Parent one`,
    `  - @${note.sha} note under parent`,
    `  - TODO @${nested.sha} Nested task`
  ])) throw new Error(JSON.stringify(lines));
});

Deno.test('address parity: tasks and blocks compute identical shas over one page', async () => {
  const tree = LogseqPage.parse(sample);
  const { tasks } = await collectTasks(tree);
  const { entries, all } = await collectBlocks(tree);
  for (const t of tasks) {
    const match = all.find(n => n.sha === t.sha && n.text === t.text);
    if (!match) throw new Error(`task ${t.text} lost its address across views`);
  }
  // blocks is strictly more inclusive: the plain bullet is an entry there, not here
  if (tasks.some(t => t.text === 'Just a bullet')) throw new Error('tasks view too wide');
  if (!entries.some(e => e.text === 'Just a bullet')) throw new Error('blocks view too narrow');
  const headed = await collectBlocks(LogseqPage.parse('# P\nprop:: x\n\n- ## Section\n  - TODO deep task\n'));
  if (!headed.entries.some(e => isHeading(e))) throw new Error('heading entry missing');
  if (headed.entries.some(e => !e.text)) throw new Error('preamble/title leaked into entries');
  if (renderTask(headed.entries.find(isHeading))[0][0] !== '@') throw new Error('heading address must lead the line');
});

Deno.test('sha is stable across marker changes and indent, sensitive to content', async () => {
  const a = await ledger('- TODO Same text\n');
  const b = await ledger('- DONE Same text\n');
  const c = await ledger('    - CANCELED Same text\n');
  const p = await ledger('- TODO [#A] Same text\n');
  const pc = await ledger('- DOING [#C] Same text\n');
  const d = await ledger('- TODO Same text! #Agent\n');
  const sha = async l => (await l).tasks[0].sha;
  if (await sha(a) !== await sha(b) || await sha(a) !== await sha(c)) throw new Error('marker/indent leaked into sha');
  if (await sha(a) !== await sha(p) || await sha(a) !== await sha(pc)) throw new Error('priority leaked into sha');
  if (await sha(a) === await sha(d)) throw new Error('content change did not re-sha');
});

Deno.test('sha includes descendant text and tags but excludes property lines', async () => {
  const withNote = await ledger('- TODO Parent\n  - child note\n  id:: dead-beef\n');
  const noNote = await ledger('- TODO Parent\n  id:: dead-beef\n');
  if (withNote.tasks[0].sha === noNote.tasks[0].sha) throw new Error('property line hashed, child note not');
  const tag = await ledger('- TODO Parent #Agent\n');
  if (tag.tasks[0].sha === noNote.tasks[0].sha) throw new Error('tag excluded from sha');
});

Deno.test('audience: page default, tag override, untagged and dual-tag visible to both', async () => {
  const { tasks, audience } = await ledger();
  if (audience !== 'agent') throw new Error('task-access:: default not read');
  const agentView = filterTasks(tasks, 'agent').map(t => t.text);
  const humanView = filterTasks(tasks, 'human').map(t => t.text);
  const bothView = filterTasks(tasks, 'all').length;
  if (!agentView.includes('Parent one') || agentView.includes('Human only #Human')) throw new Error(JSON.stringify(agentView));
  if (!humanView.includes('Parent one') || humanView.includes('Shipped #Agent')) throw new Error(JSON.stringify(humanView));
  if (bothView !== 4) throw new Error(String(bothView));
  const dual = await ledger('- - TODO Both #Agent #Human\n'.slice(2));
  if (filterTasks(dual.tasks, 'agent').length !== 1 || filterTasks(dual.tasks, 'human').length !== 1) throw new Error('dual tag');
});

Deno.test('human is the default page orientation', async () => {
  if ((await ledger('- TODO plain page\n')).audience !== 'human') throw new Error('default');
});

Deno.test('get resolves nested task shas; missing and ambiguous collide loudly', async () => {
  const { all } = await ledger();
  const nested = all.find(t => t.text === 'Nested task');
  if (findBySha(all, `@${nested.sha}`) !== nested) throw new Error('nested sha address');
  try { findBySha(all, '@ffffff'); throw new Error('expected miss'); }
  catch (error) { if (!/No block @ffffff/.test(error.message)) throw error; }
  const dup = await ledger('- TODO twin\n- TODO twin\n');
  try { findBySha(dup.all, `@${dup.all[0].sha}`); throw new Error('expected ambiguity'); }
  catch (error) { if (!/Ambiguous/.test(error.message)) throw error; }
});

Deno.test('parseMarkerArg validates the seven states; minus is not a marker', () => {
  for (const m of ['TODO', 'DOING', 'DONE', 'WAITING', 'CANCELED', 'NOW', 'LATER']) {
    if (parseMarkerArg(m.toLowerCase()) !== m) throw new Error(m);
  }
  for (const bad of ['-', 'none', 'FIXME', '', undefined]) {
    try { parseMarkerArg(bad); throw new Error('expected throw'); }
    catch (error) { if (!/Unknown marker/.test(error.message)) throw error; }
  }
});

Deno.test('scoped and flat listing units: level filter, sub-hierarchy, recursion', async () => {
  const source = [
    '- TODO Parent',
    '  - a plain note',
    '  - DOING Child one',
    '    - TODO Grandchild',
    '  - TODO Child two',
    '- DONE Other top',
  ].join('\n');
  const { tasks, all } = await ledger(source);
  const parent = tasks[0];
  // one level in: the two children (not the grandchild, not the note)
  if (scopeUnits(parent).map(t => t.text).join('|') !== 'Child one|Child two') throw new Error('scopeUnits');
  // flat: preorder through every level, bullets skipped
  if (flattenTasks(parent.children).map(t => t.text).join('|') !== 'Child one|Grandchild|Child two') throw new Error('flattenTasks');
  // flat reaches every task on the page incl. nested (all is the register)
  const taskNodes = new Set(flattenTasks(tasks));
  if (taskNodes.size !== all.filter(n => n.marker).length) throw new Error('flat page count');
  // idempotent on already-flattened input (no double listing)
  if (flattenTasks(all.filter(n => n.marker)).length !== taskNodes.size) throw new Error('flatten dedup');
  // one-line rendering keeps marker, sha, no subtree
  const child = scopeUnits(parent)[0];
  if (renderLine(child) !== `- DOING @${child.sha} Child one`) throw new Error(renderLine(child));
  if (renderLine(child, { plain: true }) !== '- DOING Child one') throw new Error('plain line');
});

Deno.test('planAdd places by manner: page append/prepend, child, sibling, indent reuse', () => {
  const base = '# Page\nprop:: x\n\n- TODO First\n\t- TODO Kid\n\n- TODO Second\n';
  const parent = { rawFirst: 'TODO First' };
  let r = planAdd(base, null, 'append', 'New bottom');
  if (r.text !== '# Page\nprop:: x\n\n- TODO First\n\t- TODO Kid\n\n- TODO Second\n- TODO New bottom\n') throw new Error(r.text);
  r = planAdd(base, null, 'prepend', 'New top');
  if (r.text !== '# Page\nprop:: x\n\n- TODO New top\n- TODO First\n\t- TODO Kid\n\n- TODO Second\n') throw new Error(r.text);
  r = planAdd(base, parent, 'prepend', 'First kid');
  if (!r.text.includes('- TODO First\n\t- TODO First kid\n\t- TODO Kid')) throw new Error(r.text);
  r = planAdd(base, parent, 'append', 'Last kid');
  if (!r.text.includes('\t- TODO Kid\n\t- TODO Last kid\n')) throw new Error(r.text);
  r = planAdd(base, parent, 'after', 'Next door');
  // sibling lands directly after the block's extent; the blank run that
  // followed keeps separating the NEXT block, not the new sibling
  if (!r.text.includes('\t- TODO Kid\n- TODO Next door\n\n- TODO Second')) throw new Error(r.text);
  r = planAdd(base, parent, 'before', 'Prev door');
  if (!r.text.includes('\n- TODO Prev door\n- TODO First')) throw new Error(r.text);
  // no-children block: default tab child unit
  r = planAdd(base, { rawFirst: 'TODO Second' }, 'append', 'Only kid');
  if (!r.text.endsWith('\t- TODO Only kid\n')) throw new Error(r.text);
  // page append skips the trailing blank run; lands as a new top-level block
  r = planAdd('# Page\n\n- a\n\n\n', null, 'append', 'b', '- ');
  if (r.text !== '# Page\n\n- a\n- b\n\n\n') throw new Error(r.text);
  // refusals
  try { planAdd(base, null, 'before', 'x'); throw new Error('expected page-manner refusal'); }
  catch (error) { if (!/Page-level add/.test(error.message)) throw error; }
  try { planAdd(base, parent, 'sideways', 'x'); throw new Error('expected manner refusal'); }
  catch (error) { if (!/Unknown manner/.test(error.message)) throw error; }
  try { planAdd(base, parent, 'append', '  '); throw new Error('expected empty refusal'); }
  catch (error) { if (!/needs a task summary/.test(error.message)) throw error; }
});

Deno.test('planClear drops whole DONE/CANCELED blocks, blanks included', () => {
  const base = [
    '- TODO Keep me',
    '- DONE Finished',
    '  id:: dead-beef',
    '	- TODO Its child rides out',
    '',
    '- CANCELED Dropped #Agent',
    '- TODO Keep me too',
  ].join('\n') + '\n';
  const nodes = [{ rawFirst: 'DONE Finished' }, { rawFirst: 'CANCELED Dropped #Agent' }];
  const { text, count } = planClear(base, nodes);
  if (count !== 2) throw new Error(String(count));
  if (text !== '- TODO Keep me\n- TODO Keep me too\n') throw new Error(JSON.stringify(text));
  try { planClear('- TODO x\n', []); throw new Error('unreachable'); } catch { /* empty list is caller-checked */ }
});

Deno.test('priority: parsed onto nodes, excluded from nothing else, rewritten canonically', async () => {
  const { tasks } = await ledger('- TODO [#A] P task\n- TODO No prio\n- [#B] Not even a task\n');
  if (tasks[0].priority !== 'A') throw new Error(JSON.stringify(tasks.map(t => t.priority)));
  if (tasks[1].priority !== null) throw new Error('false priority read');
  const base = '- TODO [#B] Develop thing\n- DOING Fresh\n';
  let r = rewritePriority(base, { marker: 'TODO', rawFirst: 'TODO [#B] Develop thing' }, 'A');
  if (r.newLine !== '- TODO [#A] Develop thing') throw new Error(r.newLine);
  r = rewritePriority(base, { marker: 'TODO', rawFirst: 'TODO [#B] Develop thing' }, null);
  if (r.newLine !== '- TODO Develop thing') throw new Error(r.newLine);
  r = rewritePriority(base, { marker: 'DOING', rawFirst: 'DOING Fresh' }, 'C');
  if (r.newLine !== '- DOING [#C] Fresh') throw new Error(r.newLine);
  // sha untouched by priority state
  const a = await ledger('- TODO [#A] Same\n');
  const none = await ledger('- TODO Same\n');
  if (a.tasks[0].sha !== none.tasks[0].sha) throw new Error('priority leaked sha');
});

Deno.test('parsePriorityArg: A|B|C or -, strict otherwise', () => {
  if (parsePriorityArg('b') !== 'B' || parsePriorityArg('-') !== null) throw new Error('accepted');
  for (const bad of ['D', '#A', '', 'AB']) {
    try { parsePriorityArg(bad); throw new Error('expected throw'); }
    catch (error) { if (!/Unknown priority/.test(error.message)) throw error; }
  }
});

Deno.test('digest is compositional: parent = TODO lead + own content + children digests', async () => {
  const { tasks } = await ledger('- TODO Parent line\n  - note body\n  - DOING [#A] Kid\n    - TODO Grandkid\n  - Second kid\n  id:: skip-me\n');
  const p = tasks[0];
  if (p.body.length) throw new Error('expected no direct body lines');
  const own = [p.text].filter(Boolean).join('\n');
  const kids = p.children.map(c => digestOf(c)).filter(Boolean);
  if (digestOf(p) !== `TODO ${[own, ...kids].join('\n')}`) throw new Error(JSON.stringify(digestOf(p)));
  // nested task leads too; nested note does not
  const kid = p.children.find(c => c.text.includes('Kid'));
  if (!digestOf(kid).startsWith('TODO ')) throw new Error('nested task lost its lead');
  const note = p.children.find(c => c.text === 'note body');
  if (digestOf(note).startsWith('TODO ')) throw new Error('note gained a lead');
  // the identity must survive the un-sha'd bits: kid's DOING [#A] is invisible inside the parent sum
  const swapped = await ledger('- TODO Parent line\n  - note body\n  - DONE [#C] Kid\n    - TODO Grandkid\n  - Second kid\n  id:: skip-me\n');
  if (swapped.tasks[0].sha !== p.sha) throw new Error('state bled through the composition');
});

Deno.test('planReplace: own span only, structure rebuilt, props and children survive, new sha recomputes', async () => {
  const source = [
    '- TODO [#B] Develop thing',
    '  collapsed:: true',
    '  old hanging line',
    '  more old prose',
    '\t- child task @keepme',
    '- next root',
  ].join('\n');
  const { all } = await collectBlocks(LogseqPage.parse(source));
  const node = all.find(n => n.marker === 'TODO');
  const plan = planReplace(source, node, 'Develop thing v2\nsecond new line');
  if (plan === null) throw new Error('expected change');
  const want = [
    '- TODO [#B] Develop thing v2',
    '  collapsed:: true',
    '  second new line',
    '\t- child task @keepme',
    '- next root',
  ].join('\n');
  if (plan.text !== want) throw new Error(JSON.stringify(plan.text));
  const newSha = await sha6(digestOf(plan.node));
  if (newSha === node.sha) throw new Error('sha must move with content');
  if (digestOf(plan.node) !== `TODO Develop thing v2\nsecond new line\nchild task @keepme`) throw new Error(digestOf(plan.node));
  // no-op refusal: only when the whole own-content is byte-identical
  if (planReplace(source, node, 'Develop thing\nold hanging line\nmore old prose') !== null) throw new Error('full-content identical must plan to null');
  if (planReplace(source, node, 'Develop thing') === null) throw new Error('dropping hanging lines IS a change');
  // structural leads refused
  for (const bad of ['TODO sneaky', '[#A] sneaky', '- bullet sneaky']) {
    try { planReplace(source, node, bad); throw new Error('expected refusal'); }
    catch (error) { if (!/cannot lead/.test(error.message)) throw error; }
  }
});

Deno.test('planReplace: headings replace whole including their sigil; non-headings may not adopt one', async () => {
  const source = '- ## Section title\n\t- section kid\n';
  const { all } = await collectBlocks(LogseqPage.parse(source));
  const h = all.find(n => isHeading(n));
  let r = planReplace(source, h, '## Renamed Section');
  if (r.text !== '- ## Renamed Section\n\t- section kid\n') throw new Error(r.text);
  try { planReplace(source, h, 'no sigil now'); throw new Error('expected refusal'); }
  catch (error) { if (!/carry its ## sigil/.test(error.message)) throw error; }
  const plain = '- ## H\n- just a note\n';
  const n = (await collectBlocks(LogseqPage.parse(plain))).all.find(x => x.text === 'just a note');
  try { planReplace(plain, n, '## usurping sigil'); throw new Error('expected refusal'); }
  catch (error) { if (!/only heading blocks/.test(error.message)) throw error; }
});


Deno.test('collapsed:: lines are structure, not sha content', async () => {
  const withCollapse = await collectBlocks(LogseqPage.parse('- TODO Integrate loop\n  collapsed:: true\n\t- a child\n'));
  const without = await collectBlocks(LogseqPage.parse('- TODO Integrate loop\n\t- a child\n'));
  const a = withCollapse.all.find(n => n.marker);
  const b = without.all.find(n => n.marker);
  if (a.sha !== b.sha) throw new Error(`collapsed bled into the digest: ${a.sha} vs ${b.sha}`);
  if (digestOf(a).includes('collapsed')) throw new Error('collapsed token present in digest text');
});

Deno.test('state transitions: only DONE is gated; descendants counted recursively through containers', () => {
  const mk = (marker, text, children = []) => ({ marker, text, children, sha: 'x'.repeat(6) });
  const tree = mk('TODO', 'parent', [
    mk(null, '', [mk('DOING', 'deep open one')]),
    mk('DONE', 'finished sibling'),
    mk('CANCELED', 'abandoned sibling', [mk('LATER', 'abandoned open child')]),
  ]);
  const open = openDescendants(tree).map(n => n.text);
  // deep open under a plain container counts; CANCELED parent does NOT excuse its open child
  // (the gate asks: is everything beneath at a terminus — an open grandkid says no)
  if (JSON.stringify(open) !== JSON.stringify(['deep open one', 'abandoned open child'])) throw new Error(JSON.stringify(open));
  if (!needsForce('DONE') || needsForce('CANCELED') || needsForce('DOING')) throw new Error('force rule');
  const closed = mk('TODO', 'parent', [mk('DONE', 'a', [mk('CANCELED', 'b')])]);
  if (openDescendants(closed).length) throw new Error('clean subtree flagged');
});

Deno.test('a task and an otherwise-identical note never share an address (D17)', async () => {
  const { all } = await collectBlocks(LogseqPage.parse('- TODO Twin\n- Twin\n- DONE Twin\n'));
  const shas = all.map(n => n.sha);
  if (new Set(shas).size !== 2) throw new Error(JSON.stringify(shas)); // task|task|note -> task lead dedups TODO/DONE, note separate
  const task = all.find(n => n.marker === 'TODO');
  const done = all.find(n => n.marker === 'DONE');
  const note = all.find(n => !n.marker);
  if (task.sha !== done.sha) throw new Error('marker state split a task address');
  if (note.sha === task.sha) throw new Error('note collided with identically worded task');
});

Deno.test('duplicate tasks render fine; only different-content-same-sha collides', async () => {
  const dup = await ledger('- TODO twin\n- TODO twin\n');
  if (dup.tasks.length !== 2) throw new Error('identical twins should both list');
  assertNoCollisions(dup.all); // must not throw
  const fake = [
    { sha: 'abcdef', digest: 'first thing' },
    { sha: 'abcdef', digest: 'second thing' },
    { sha: '987654', digest: 'ok' },
    { sha: '987654', digest: 'ok' },
  ];
  const hits = findCollisions(fake);
  if (hits.length !== 1 || hits[0].sha !== 'abcdef') throw new Error(JSON.stringify(hits));
  try { assertNoCollisions(fake); throw new Error('expected throw'); }
  catch (error) { if (!/hash collision.*@abcdef/s.test(error.message)) throw error; }
});

Deno.test('rewriteMarker edits only the target line and preserves structure', () => {
  const source = sample;
  const node = { rawFirst: 'TODO Parent one', text: 'Parent one' };
  const { text, line, old, newLine } = rewriteMarker(source, node, 'DONE');
  if (line !== 3) throw new Error(String(line));
  if (old !== '- TODO Parent one' || newLine !== '- DONE Parent one') throw new Error(`${old} -> ${newLine}`);
  if (text.split('\n').length !== source.split('\n').length) throw new Error('lines lost');
  if (text.includes('- TODO Parent one')) throw new Error('marker not replaced');
});

Deno.test('rewriteMarker clears markers and keeps priority/inline tags', () => {
  const source = '- TODO [#B] Keep priority #Donut\n';
  const node = { rawFirst: 'TODO [#B] Keep priority #Donut' };
  const { text } = rewriteMarker(source, node, null);
  if (text !== '- [#B] Keep priority #Donut\n') throw new Error(text);
});

Deno.test('rewriteMarker refuses ambiguous or absent lines', () => {
  const source = '- TODO twin\n- TODO twin\n';
  const node = { rawFirst: 'TODO twin' };
  try { rewriteMarker(source, node, 'DONE'); throw new Error('expected ambiguity'); }
  catch (error) { if (!/Ambiguous task line/.test(error.message)) throw error; }
  try { rewriteMarker('- other\n', { rawFirst: 'TODO gone' }, 'DONE'); throw new Error('expected miss'); }
  catch (error) { if (!/not found in source/.test(error.message)) throw error; }
});
