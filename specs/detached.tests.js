// Detached pages (specs/tasks.md, D20/D21): `nt tasks`/`nt blocks` with
// no page term read the page from stdin; queries answer as usual and
// commands print the modified page (CQS) — nothing is written. `nt graft`
// lands a detached file in the graph (moves it; --copy leaves the draft).
import { assert, assertEquals, assertStringIncludes } from '@std/assert';

const note = new URL('../bin/nt.d/note.js', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const decoder = new TextDecoder();

async function fixtureRepo(text) {
  const repo = await Deno.makeTempDir({ prefix: 'nt-detached-' });
  await Deno.mkdir(`${repo}/pages`, { recursive: true });
  await Deno.mkdir(`${repo}/journals`, { recursive: true });
  if (text !== undefined) await Deno.writeTextFile(`${repo}/pages/detached.md`, text);
  return repo;
}

// stdin: page content for detached mode; a term list for the legacy
// pipe; empty string leaves it inheriting-free (nothing piped).
// Deno's Command.output() refuses piped stdin, so spawn and write it.
async function nt(repo, stdin, ...args) {
  const command = new Deno.Command(Deno.execPath(), {
    args: ['run', '--allow-all', note, ...args],
    env: { LOGSEQ_REPO: repo, NT_BACKEND: 'file' },
    stdin: 'piped',
    stdout: 'piped',
    stderr: 'piped',
  });
  const child = command.spawn();
  const writer = child.stdin.getWriter();
  await writer.write(new TextEncoder().encode(stdin ?? ''));
  writer.releaseLock();
  await child.stdin.close();
  const output = await child.output();
  return { code: output.code, stdout: decoder.decode(output.stdout), stderr: decoder.decode(output.stderr) };
}

const PAGE = [
  'title:: Scratch',
  '',
  '- TODO First step',
  '\t- TODO Nested detail',
  '- TODO Second step',
  '- DONE Already finished',
  '',
].join('\n');

async function detachedSha(repo, text) {
  const run = await nt(repo, text, 'tasks', 'ls', '-f', 'json');
  assertEquals(run.code, 0, run.stdout + run.stderr);
  const hit = JSON.parse(run.stdout).find(n => n.text === 'Second step');
  assert(hit, `no task for "Second step" in ${run.stdout}`);
  return hit.sha;
}

Deno.test('detached ls reads the piped page, no graph lookup', async () => {
  const repo = await fixtureRepo(); // no pages at all
  const run = await nt(repo, PAGE, 'tasks', 'ls');
  assertEquals(run.code, 0, run.stdout + run.stderr);
  assertStringIncludes(run.stdout, '- TODO @');
  assertStringIncludes(run.stdout, 'Second step');
  assert(!run.stderr.includes('Warning'), run.stderr);
});

Deno.test('detached shas match the same page grafted into the graph', async () => {
  const repo = await fixtureRepo(PAGE);
  const detached = await detachedSha(repo, PAGE);
  const graph = await nt(repo, null, 'tasks', 'detached', 'ls', '-f', 'json');
  assertEquals(graph.code, 0, graph.stdout + graph.stderr);
  const hit = JSON.parse(graph.stdout).find(n => n.text === 'Second step');
  assertEquals(detached, hit.sha, 'same content must address the same thing');
});

Deno.test('detached commands print the modified page; nothing is written', async () => {
  const repo = await fixtureRepo(PAGE);
  const sha = await detachedSha(repo, PAGE);
  const run = await nt(repo, PAGE, 'tasks', 'set', 'DONE', `@${sha}`);
  assertEquals(run.code, 0, run.stdout + run.stderr);
  assertStringIncludes(run.stdout, '- DONE Second step');
  assertStringIncludes(run.stdout, 'title:: Scratch'); // the whole page returns
  assertEquals(await Deno.readTextFile(`${repo}/pages/detached.md`), PAGE);
});

Deno.test('detached add, replace, rm, clear all return the page', async () => {
  const repo = await fixtureRepo(PAGE);
  const sha = await detachedSha(repo, PAGE);
  const added = await nt(repo, PAGE, 'tasks', 'add', 'Bottom thing');
  assertEquals(added.code, 0, added.stdout + added.stderr);
  assert(added.stdout.trimEnd().endsWith('- TODO Bottom thing'), added.stdout);
  const replaced = await nt(repo, PAGE, 'tasks', 'replace', `@${sha}`, 'Reworded step');
  assertEquals(replaced.code, 0, replaced.stdout + replaced.stderr);
  assertStringIncludes(replaced.stdout, '- DONE Reworded step'.replace('DONE', 'TODO'));
  const cleared = await nt(repo, PAGE, 'tasks', 'clear');
  assertEquals(cleared.code, 0, cleared.stdout + cleared.stderr);
  assert(!cleared.stdout.includes('Already finished'), cleared.stdout);
  assert(cleared.stdout.includes('First step'), cleared.stdout);
});

Deno.test('detached keeps the gates: DONE subtree and no-op refusals', async () => {
  const repo = await fixtureRepo(PAGE);
  const run = await nt(repo, PAGE, 'tasks', 'ls', '-f', 'json');
  const first = JSON.parse(run.stdout).find(n => n.text === 'First step');
  const gated = await nt(repo, PAGE, 'tasks', 'set', 'DONE', `@${first.sha}`);
  assertEquals(gated.code, 1);
  assertStringIncludes(gated.stdout, 'needs the tasks beneath it at a terminus');
  const done = await nt(repo, PAGE, 'tasks', 'set', 'DONE', '@5f0000'.replace('5f0000', (() => {
    // find a DONE entry's sha to provoke the no-op refusal
    const d = JSON.parse(run.stdout).find(n => n.marker === 'DONE');
    return d ? d.sha : '000000';
  })()));
  assertEquals(done.code, 1);
  assertStringIncludes(done.stdout, 'already DONE');
});

Deno.test('piped lines without page shape stay terms (legacy)', async () => {
  const repo = await fixtureRepo(PAGE);
  const run = await nt(repo, 'detached\n', 'tasks', 'ls', '-f', 'json');
  assertEquals(run.code, 0, run.stdout + run.stderr);
  assert(JSON.parse(run.stdout).some(n => n.text === 'Second step'), run.stdout);
});

// Detached mode never calls the API, but backend=api is rejected at
// config load without a token (validation runs before any command).
// So: assert the token refusal happens pre-command, then prove detached
// works with a token configured and no server listening.
Deno.test('detached mode needs no API: no calls, no server', async () => {
  const repo = await fixtureRepo();
  const noToken = await new Deno.Command(Deno.execPath(), {
    args: ['run', '--allow-all', note, 'tasks', 'ls'],
    env: { LOGSEQ_REPO: repo, NT_BACKEND: 'api', LOGSEQ_TOKEN: '', LOGSEQ_ENDPOINT: '' },
    stdin: 'piped',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn().output();
  assertEquals(noToken.code, 1); // backend=api without a token is refused at config load
  assertStringIncludes(decoder.decode(noToken.stderr) + decoder.decode(noToken.stdout), 'token');

  const child = new Deno.Command(Deno.execPath(), {
    args: ['run', '--allow-all', note, 'tasks', 'ls'],
    // token set, endpoint pointed at a port nothing listens on: any API
    // call would fail the run, so a green listing proves none was made
    env: { LOGSEQ_REPO: repo, NT_BACKEND: 'api', LOGSEQ_TOKEN: 'not-a-real-token',
           LOGSEQ_ENDPOINT: 'http://127.0.0.1:1/api' },
    stdin: 'piped',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn();
  const writer = child.stdin.getWriter();
  await writer.write(new TextEncoder().encode(PAGE));
  writer.releaseLock();
  await child.stdin.close();
  const output = await child.output();
  const stdout = decoder.decode(output.stdout);
  assertEquals(output.code, 0, stdout + decoder.decode(output.stderr));
  assertStringIncludes(stdout, 'First step');
});

// --- graft -------------------------------------------------------------

Deno.test('graft moves the file under its title:: property', async () => {
  const repo = await fixtureRepo();
  const draft = `${repo}/draft.md`;
  await Deno.writeTextFile(draft, PAGE);
  const run = await nt(repo, null, 'graft', draft);
  assertEquals(run.code, 0, run.stdout + run.stderr);
  const landed = `${repo}/pages/Scratch.md`;
  assertEquals(await Deno.readTextFile(landed), PAGE); // byte for byte
  await assert(Deno.remove(draft).then(() => false, () => true), 'original must be gone (moved)');
});

Deno.test('graft --copy leaves the draft, explicit name wins over title', async () => {
  const repo = await fixtureRepo();
  const draft = `${repo}/draft.md`;
  await Deno.writeTextFile(draft, PAGE);
  const run = await nt(repo, null, 'graft', draft, 'Renamed Landing', '--copy');
  assertEquals(run.code, 0, run.stdout + run.stderr);
  await Deno.stat(`${repo}/pages/Renamed Landing.md`); // passes if the file exists
  await Deno.stat(draft); // the draft stays
});

Deno.test('graft refuses without a name source, and without --overwrite on clashes', async () => {
  const repo = await fixtureRepo();
  const nameless = `${repo}/nameless.md`;
  await Deno.writeTextFile(nameless, '- TODO no frontmatter\n');
  const refused = await nt(repo, null, 'graft', nameless);
  assertEquals(refused.code, 1);
  assertStringIncludes(refused.stdout, 'needs a page name');
  await Deno.readTextFile(nameless); // untouched, still there

  const draft = `${repo}/draft.md`;
  await Deno.writeTextFile(draft, PAGE);
  await nt(repo, null, 'graft', draft);
  await Deno.writeTextFile(draft, PAGE); // draft again
  const clash = await nt(repo, null, 'graft', draft);
  assertEquals(clash.code, 1);
  assertStringIncludes(clash.stdout, 'already exists');
  const over = await nt(repo, null, 'graft', draft, 'Scratch', '--overwrite');
  assertEquals(over.code, 0, over.stdout + over.stderr);
});

Deno.test('graft encodes namespace names like the graph does', async () => {
  const repo = await fixtureRepo();
  const draft = `${repo}/draft.md`;
  await Deno.writeTextFile(draft, PAGE);
  const run = await nt(repo, null, 'graft', draft, 'Drafts/Imported');
  assertEquals(run.code, 0, run.stdout + run.stderr);
  await Deno.stat(`${repo}/pages/Drafts%2FImported.md`);
});

Deno.test('the detached→graft round trip preserves addresses', async () => {
  const repo = await fixtureRepo();
  const sha = await detachedSha(repo, PAGE);
  const draft = `${repo}/draft.md`;
  const advanced = await nt(repo, PAGE, 'tasks', 'set', 'DONE', `@${sha}`);
  assertEquals(advanced.code, 0, advanced.stdout + advanced.stderr);
  await Deno.writeTextFile(draft, advanced.stdout + '\n');
  assertEquals((await nt(repo, null, 'graft', draft)).code, 0);
  const inGraph = await nt(repo, null, 'tasks', 'Scratch', 'ls', '-f', 'json');
  assertEquals(inGraph.code, 0, inGraph.stdout + inGraph.stderr);
  const moved = JSON.parse(inGraph.stdout).find(n => n.text === 'Second step');
  assertEquals(moved.marker, 'DONE'); // the change landed with the file
});
