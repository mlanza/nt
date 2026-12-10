import { assertEquals, assertStringIncludes } from '@std/assert';

Deno.test('query routes explicitly and preserves templates, arguments and result shapes', async () => {
  const cwd = await Deno.makeTempDir({ prefix: 'nt-query-' });
  const requests = [];
  const objects = [{ name: 'Family', properties: { tags: ['Family'] } }, { content: '[[Family]]', children: [] }];
  const rows = objects.map(object => [object]);
  const server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, async request => {
    const payload = await request.json();
    requests.push(payload);
    return Response.json(payload.method === 'logseq.DB.q' ? objects : rows);
  });
  const cli = new URL('../bin/nt.d/note.js', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
  await Deno.writeTextFile(`${cwd}/config.toml`, '[query]\nfamily = "(page $1)"\n');
  async function run(args) {
    const output = await new Deno.Command(Deno.execPath(), {
      args: ['run', '--allow-all', cli, ...args], cwd,
      env: { NOTE_CONFIG: `${cwd}/config.toml`, LOGSEQ_ENDPOINT: `http://127.0.0.1:${server.addr.port}/api`, LOGSEQ_API_SERVER_TOKEN: 'test-token', LOGSEQ_REPO: cwd },
      stdout: 'piped', stderr: 'piped',
    }).output();
    return { code: output.code, stdout: new TextDecoder().decode(output.stdout), stderr: new TextDecoder().decode(output.stderr) };
  }
  try {
    for (const [flags, expression] of [[['--simple'], '(page Family)'], [['-s'], '(page-tags Family)'], [['--simple'], '(and [[Family]])']]) {
      const result = await run(['q', ...flags, expression, '--json']);
      assertEquals(result.code, 0, result.stderr);
      assertEquals(JSON.parse(result.stdout), objects);
      assertEquals(requests.at(-1), { method: 'logseq.DB.q', args: [expression] });
    }
    let result = await run(['query', '--simple', 'family', 'Family', '--limit', '1', '--json']);
    assertEquals(result.code, 0, result.stderr);
    assertEquals(JSON.parse(result.stdout), objects.slice(0, 1));
    assertEquals(requests.at(-1), { method: 'logseq.DB.q', args: ['(page Family)'] });
    for (const flags of [[], ['--simple']]) {
      result = await run(['q', ...flags, '(page Family)', 'extra', '--json']);
      assertEquals(result.code, 0, result.stderr);
      assertEquals(requests.at(-1), { method: flags.length ? 'logseq.DB.q' : 'logseq.DB.datascriptQuery', args: ['(page Family)', 'extra'] });
      assertEquals(JSON.parse(result.stdout), flags.length ? objects : rows);
    }
    result = await run(['q', 'family', 'Family', '--json']);
    assertEquals(result.code, 0, result.stderr);
    assertEquals(requests.at(-1), { method: 'logseq.DB.datascriptQuery', args: ['(page Family)'] });
    const count = requests.length;
    result = await run(['q', '--simple', 'family', '--json']);
    assertStringIncludes(result.stderr + result.stdout, 'Supply placeholders');
    assertEquals(requests.length, count);
    result = await run(['q', '--help']);
    assertStringIncludes(result.stdout, '--simple');
  } finally {
    await server.shutdown();
    await Deno.remove(cwd, { recursive: true });
  }
});
