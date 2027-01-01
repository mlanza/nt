// `rm` removes one addressed block whole (subtree included); children
// refuse without --force (specs/tasks.md D10 placement/removal contract).
import { assert, assertEquals, assertStringIncludes } from '@std/assert';

const note = new URL('../bin/nt.d/note.js', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const decoder = new TextDecoder();

async function fixtureRepo(text) {
  const repo = await Deno.makeTempDir({ prefix: 'nt-rm-' });
  await Deno.mkdir(`${repo}/pages`, { recursive: true });
  await Deno.mkdir(`${repo}/journals`, { recursive: true });
  await Deno.writeTextFile(`${repo}/pages/rmtest.md`, text);
  return repo;
}

async function nt(repo, ...args) {
  const output = await new Deno.Command(Deno.execPath(), {
    args: ['run', '--allow-all', note, ...args],
    env: { LOGSEQ_REPO: repo, NT_BACKEND: 'file' },
    stdout: 'piped',
    stderr: 'piped',
  }).output();
  return { code: output.code, stdout: decoder.decode(output.stdout), stderr: decoder.decode(output.stderr) };
}

async function shaOf(repo, view, text) {
  const run = await nt(repo, view, 'rmtest', 'ls', '-f', 'json');
  assertEquals(run.code, 0, run.stdout + run.stderr);
  const hit = JSON.parse(run.stdout).find(n => n.text.includes(text));
  assert(hit, `no block matching "${text}" in ${run.stdout}`);
  return hit.sha;
}

const BASE = '# Rmtest\n\n- Parent\n\t- Kid one\n\t- Kid two\n\n- Leaf\n';

Deno.test('blocks rm drops a leaf without ceremony', async () => {
  const repo = await fixtureRepo(BASE);
  const sha = await shaOf(repo, 'blocks', 'Leaf');
  const run = await nt(repo, 'blocks', 'rmtest', 'rm', `@${sha}`);
  assertEquals(run.code, 0, run.stdout + run.stderr);
  const text = await Deno.readTextFile(`${repo}/pages/rmtest.md`);
  assert(!text.includes('- Leaf'), text);
  assert(text.includes('- Parent'), text);
});

Deno.test('blocks rm refuses children without --force and writes nothing', async () => {
  const repo = await fixtureRepo(BASE);
  const sha = await shaOf(repo, 'blocks', 'Parent');
  const run = await nt(repo, 'blocks', 'rmtest', 'rm', `@${sha}`);
  assertEquals(run.code, 1);
  assertStringIncludes(run.stdout, '--force');
  assertStringIncludes(run.stdout, '2 blocks');
  assertEquals(await Deno.readTextFile(`${repo}/pages/rmtest.md`), BASE);
});

Deno.test('blocks rm --force takes the whole subtree', async () => {
  const repo = await fixtureRepo(BASE);
  const sha = await shaOf(repo, 'blocks', 'Parent');
  const run = await nt(repo, 'blocks', 'rmtest', 'rm', `@${sha}`, '--force');
  assertEquals(run.code, 0, run.stdout + run.stderr);
  const text = await Deno.readTextFile(`${repo}/pages/rmtest.md`);
  assert(!text.includes('Parent') && !text.includes('Kid'), text);
  assert(text.includes('- Leaf'), text);
});

Deno.test('tasks rm removes a task with its marker line and needs --force for kids', async () => {
  const repo = await fixtureRepo('# Rmtest\n\n- TODO Work\n\t- TODO Sub\n\n- TODO Done\n');
  const work = await shaOf(repo, 'tasks', 'Work');
  const refused = await nt(repo, 'tasks', 'rmtest', 'rm', `@${work}`);
  assertEquals(refused.code, 1);
  assertStringIncludes(refused.stdout, '--force');
  const forced = await nt(repo, 'tasks', 'rmtest', 'rm', `@${work}`, '--force');
  assertEquals(forced.code, 0, forced.stdout + forced.stderr);
  const text = await Deno.readTextFile(`${repo}/pages/rmtest.md`);
  assert(!text.includes('Work') && !text.includes('Sub'), text);
  assert(text.includes('- TODO Done'), text);
});

Deno.test('rm usage and unknown sha refuse cleanly', async () => {
  const repo = await fixtureRepo(BASE);
  const noArg = await nt(repo, 'blocks', 'rmtest', 'rm');
  assertEquals(noArg.code, 1);
  assertStringIncludes(noArg.stdout, 'usage');
  const missing = await nt(repo, 'blocks', 'rmtest', 'rm', '@deadbee');
  assertEquals(missing.code, 1);
  assertStringIncludes(missing.stdout, 'No block');
});
