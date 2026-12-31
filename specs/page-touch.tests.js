import { touchedPages, renderTouchedPages, formatAge, parsePageLimit } from '../bin/nt.d/libs/page-touch.js';
import { buildIndex } from '../bin/nt.d/libs/file-index.js';
import { assertEquals, assert } from '@std/assert';

Deno.test('touch sorts filesystem modifications before limiting and respects page type', async () => {
  const repo = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${repo}/pages`);
    await Deno.mkdir(`${repo}/journals`);
    const write = async (path, date, text = '- body') => {
      await Deno.writeTextFile(`${repo}/${path}`, text);
      await Deno.utime(`${repo}/${path}`, new Date(date), new Date(date));
    };
    await write('pages/A.md', '2026-01-01T00:00:00Z');
    await write('pages/Z.md', '2026-01-03T00:00:00Z', 'title:: Newest');
    await write('pages/B.md', '2026-01-01T00:00:00Z');
    await write('journals/2026_01_04.md', '2026-01-04T00:00:00Z');
    const index = await buildIndex(repo);
    const now = new Date('2026-01-05T00:00:00Z');
    const reports = await touchedPages(index, {}, now);
    assertEquals(reports.map(r => r.name), ['Newest', 'A', 'B']);
    assertEquals(reports[0].age, '2d ago');
    assertEquals(reports[0].lastModified, '2026-01-03T00:00:00.000Z');
    assertEquals((await touchedPages(index, {limit: 1}, now)).map(r => r.name), ['Newest']);
    assertEquals((await touchedPages(index, {type: 'all', limit: 1}, now))[0].name, '2026-01-04 Sunday');
    assertEquals((await touchedPages(index, {type: 'journal'}, now)).length, 1);
    assertEquals(await touchedPages(index, {limit: 0}, now), []);
    assertEquals((await touchedPages(index, {limit: '2d'}, now)).map(r => r.name), ['Newest']);
    assertEquals(await touchedPages(index, {limit: '5h'}, now), []);
    assertEquals((await touchedPages(index, {type: 'all', limit: '1d'}, now)).length, 1);
  } finally {
    await Deno.remove(repo, {recursive: true});
  }
});

Deno.test('touch columns align across ranks, long names, and differing ages', () => {
  const reports = Array.from({length: 12}, (_, i) => ({name: i === 1 ? 'Long namespace/'.repeat(5) : `Page ${i}`, age: i % 2 ? 'just now' : '12mo ago'}));
  const lines = renderTouchedPages(reports).split('\n');
  for (const line of lines.slice(0, 12)) {
    assertEquals(line.indexOf('  ', 2), 2);
    assert(['just now', '12mo ago'].includes(line.slice(46).trim()));
    assertEquals(line.length, 54);
  }
  assert(lines[1].includes('…'));
  assertEquals(lines.at(-1), '12 pages');
  assertEquals(renderTouchedPages([]), 'No pages found.');
});

Deno.test('date view uses aligned UTC dates instead of relative ages', () => {
  const reports = [
    {name: 'Short', lastModified: '2026-01-03T23:59:00.000Z', age: 'just now'},
    {name: 'Longer name', lastModified: '2025-12-31T00:00:00.000Z', age: '3d ago'},
    {name: 'Unknown', lastModified: null, age: 'never'},
  ];
  const lines = renderTouchedPages(reports, {date: true}).split('\n');
  assertEquals(lines[0], '1  Short        2026-01-03 23:59');
  assertEquals(lines[1], '2  Longer name  2025-12-31 00:00');
  assertEquals(lines[2], '3  Unknown      never           ');
  assertEquals(lines[0].length, lines[2].length);
  assert(!lines[0].includes('just now'));
  assert(renderTouchedPages(reports).includes('just now'));
});

Deno.test('page limits accept counts and time units, rejecting malformed input', () => {
  assertEquals(parsePageLimit('20'), {count: 20, seconds: null});
  assertEquals(parsePageLimit('none'), {count: Infinity, seconds: null});
  for (const [unit, seconds] of [['s', 1], ['m', 60], ['h', 3600], ['d', 86400], ['w', 604800], ['mo', 2592000]]) {
    assertEquals(parsePageLimit(`1${unit}`), {count: Infinity, seconds});
  }
  for (const value of ['-1', '1.5d', '1x', '']) {
    let failed = false;
    try { parsePageLimit(value); } catch { failed = true; }
    assert(failed, `Expected rejection for ${value}`);
  }
});

Deno.test('compact ages match repo touch', () => {
  assertEquals([null, 0, 60, 3600, 86400, 30 * 86400, 365 * 86400].map(formatAge),
    ['never', 'just now', '1m ago', '1h ago', '1d ago', '1mo ago', '1y ago']);
});
