const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {resolve} = require('node:path');
function run(command, text, rules = []) {
  const r = spawnSync('pwsh', ['-NoProfile', '-File', resolve(__dirname, `../bin/nt.d/${command}.ps1`), ...rules], {input: text});
  if (r.error) throw r.error;
  return {code: r.status, text: r.stdout.toString('utf8'), stderr: r.stderr.toString('utf8')};
}
const cases = [
  ['bom', '\uFEFFhello\uFEFF', 'hello'],
  ['zero-width', 'a\u200Bb', 'ab'],
  ['non-joiner', 'a\u200Cb\u200D', 'ab\u200D'],
  ['joiner', 'a\u200Cb\u200D', 'a\u200Cb'],
  ['nul', 'a\u0000b\u0000', 'ab'],
  ['nbsp', 'a\u00A0b', 'a b'],
  ['line-endings', 'a\r\nb\nc\r\n', 'a\r\nb\r\nc\r\n'],
  ['line-endings', 'a\rb', 'a\nb'],
  ['format', 'a\u202Eb', 'ab'],
  ['backslash-wraps', 'a\\\n  b\n\nc', 'a b\n\nc'],
];
for (const [rule, original, expected] of cases) {
  assert.equal(run('dirty', original, [rule]).code, 1, rule);
  const cleaned = run('clean', original, [rule]);
  assert.equal(cleaned.code, 0, cleaned.stderr);
  assert.equal(cleaned.text, expected, rule);
  assert.equal(run('dirty', cleaned.text, [rule]).code, 0, rule);
  assert.equal(run('clean', cleaned.text, [rule]).text, expected, `idempotence: ${rule}`);
}
for (const text of ['', 'é 中文 😀\n', 'a\r\nb\r\n', 'a\\\nb', 'a\u202Eb']) {
  assert.equal(run('dirty', text).code, 0);
  assert.equal(run('clean', text).text, text, 'preserve clean/default opt-in content');
}
assert.equal(run('dirty', '\u00A0', ['bom']).code, 0, 'only selected rule');
assert.equal(run('clean', '\u00A0', ['bom']).text, '\u00A0');
for (const cmd of ['dirty', 'clean']) {
  const bad = run(cmd, 'hello', ['unknown']);
  assert.equal(bad.code, 2);
  assert.equal(bad.text, '');
  assert.equal(run(cmd, Buffer.from([0xff])).code, 2, 'reject malformed UTF-8');
}
console.log('Text hygiene tests passed.');
