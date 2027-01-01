import LogseqPage from '../bin/nt.d/libs/logseq-page.js';
import { assertNoCollisions, collectTasks, filterTasks, findCollisions, flattenTasks, findBySha, pageAudience, parseMarkerArg, renderLine, renderTask, rewriteMarker, scopeUnits } from '../bin/nt.d/libs/page-tasks.js';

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

Deno.test('subtrees travel with their task (nested bullets and tasks)', async () => {
  const { tasks } = await ledger();
  const lines = renderTask(tasks[0]);
  if (JSON.stringify(lines) !== JSON.stringify([
    `- TODO @${tasks[0].sha} Parent one`,
    `  - note under parent`,
    `  - TODO @${tasks[0].children[1].sha} Nested task`
  ])) throw new Error(JSON.stringify(lines));
});

Deno.test('sha is stable across marker changes and indent, sensitive to content', async () => {
  const a = await ledger('- TODO Same text\n');
  const b = await ledger('- DONE Same text\n');
  const c = await ledger('    - CANCELED Same text\n');
  const d = await ledger('- TODO Same text! #Agent\n');
  const sha = async l => (await l).tasks[0].sha;
  if (await sha(a) !== await sha(b) || await sha(a) !== await sha(c)) throw new Error('marker/indent leaked into sha');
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
  try { findBySha(all, '@fffff'); throw new Error('expected miss'); }
  catch (error) { if (!/No task @fffff/.test(error.message)) throw error; }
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

Deno.test('duplicate tasks render fine; only different-content-same-sha collides', async () => {
  const dup = await ledger('- TODO twin\n- TODO twin\n');
  if (dup.tasks.length !== 2) throw new Error('identical twins should both list');
  assertNoCollisions(dup.all); // must not throw
  const fake = [
    { sha: 'abcde', digest: 'first thing' },
    { sha: 'abcde', digest: 'second thing' },
    { sha: 'fghij', digest: 'ok' },
    { sha: 'fghij', digest: 'ok' },
  ];
  const hits = findCollisions(fake);
  if (hits.length !== 1 || hits[0].sha !== 'abcde') throw new Error(JSON.stringify(hits));
  try { assertNoCollisions(fake); throw new Error('expected throw'); }
  catch (error) { if (!/hash collision.*@abcde/s.test(error.message)) throw error; }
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
