import { assertEquals, assertStringIncludes } from '@std/assert';

const cli = new URL('../bin/nt', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function shell(cwd, input, silent = false) {
  const child = new Deno.Command(Deno.execPath(), {
    args: ['run', '--allow-all', cli, 'shell', ...(silent ? ['--silent'] : [])],
    cwd,
    stdin: 'piped',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn();
  const writer = child.stdin.getWriter();
  await writer.write(encoder.encode(input));
  await writer.close();
  const output = await child.output();
  return { code: output.code, stdout: decoder.decode(output.stdout), stderr: decoder.decode(output.stderr) };
}

Deno.test('nt shell --silent suppresses diagnostics without changing filtering or status', async () => {
  const cwd = await Deno.makeTempDir({ prefix: 'nt-shell-silent-' });
  try {
    await Deno.writeTextFile(`${cwd}/.shellrc`, JSON.stringify({ allow: [['nt-silent-test-allowed']] }));
    const input = 'shell:: `nt-silent-test-allowed hello` `nt-silent-test-denied` `nt-silent-test-allowed; whoami`\n';
    const normal = await shell(cwd, input);
    const silent = await shell(cwd, input, true);
    assertEquals(normal.code, 0);
    assertEquals(silent.code, 0);
    assertEquals(normal.stdout.trim(), 'nt-silent-test-allowed hello');
    assertEquals(silent.stdout, normal.stdout);
    assertStringIncludes(normal.stderr, 'ignored command not allowed by .shellrc: nt-silent-test-denied');
    assertStringIncludes(normal.stderr, 'ignored command not allowed by .shellrc: nt-silent-test-allowed; whoami');
    assertEquals(silent.stderr, '');

    for (const config of ['{bad', '{"allow":[["nt-silent-test-allowed"],null]}']) {
      await Deno.writeTextFile(`${cwd}/.shellrc`, config);
      const normal = await shell(cwd, input);
      const silent = await shell(cwd, input, true);
      assertEquals(normal.code, 0);
      assertEquals(silent.code, 0);
      assertEquals(normal.stdout, '');
      assertEquals(silent.stdout, normal.stdout);
      assertStringIncludes(normal.stderr, 'Invalid shell allowlist');
      assertStringIncludes(normal.stderr, 'ignored command not allowed');
      assertEquals(silent.stderr, '');
    }
  } finally {
    await Deno.remove(cwd, { recursive: true });
  }
});
