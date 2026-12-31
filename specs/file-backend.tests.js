import { buildIndex, identifyFromIndex, listPages, pagesWithProp, parsePropList, referencesOf, scanReferences, searchPages } from '../bin/nt.d/libs/file-index.js';
import LogseqPage from '../bin/nt.d/libs/logseq-page.js';
import { join, dirname, normalize, sep } from 'node:path';

// Fixture graph in .work/, rebuilt per run. No Logseq API involved:
// these expectations mirror `nt ident` output recorded against the
// API backend on the real graph (see specs/file-backend.md).
const repo = '.work/file-backend-fixture';

async function fixture() {
  await Deno.remove(repo, { recursive: true }).catch(() => null);
  const write = async (rel, text) => {
    const path = join(repo, rel);
    await Deno.mkdir(dirname(path), { recursive: true });
    await Deno.writeTextFile(path, text);
  };
  await write('logseq/config.edn', '{:hidden ["/Secret"]}');
  await write('pages/Atomic.md', 'tags:: Programming\n\n- body\n');
  await write('pages/Abstract Data Type.md', 'alias:: ADT\ntitle:: Abstract data type\n\n- body\n');
  await write('pages/Hat%2FProducer.md', '- body\n');
  await write('pages/CLI___Specifying a CLI.md', '- body\n');
  await write('pages/Literal%5F%5F%5FName.md', '- body\n');
  await write('pages/33 Series%3A A Man %26 His Design.md', '- body\n');
  await write('pages/Transformer.md', 'alias:: [[Faux command]], plain alias\n\n- body\n');
  await write('pages/Coding.md', 'tags:: AI, Skill, [[Shell]]\nprerequisites:: [[Validating Coding Work]], plain prereq\ndescription:: Use when developing or debugging a program or an app.\n\n- body\n');
  await write('pages/Secret%2FHidden.md', '- not resolvable\n');
  await write('pages/Headed.md', '# Headed\nprerequisites:: [[Atomic/Child]]\nalias:: HeadedAlias\n\n- body\n');
  await write('pages/Linking.md', '- quixotic link to [[Atomic]], via [[HeadedAlias]], and #PFMM and #[[Await use case]] and [[Atomic/Child]]\n');
  await write('journals/2026_12_06.md', '- journal body\n');
  return await buildIndex(repo);
}

const index = await fixture();
const pages = `${repo}/pages`;
const journals = `${repo}/journals`;
const ident = (given) => identifyFromIndex(index, given);

function equal(actual, expected) {
  // Existing recorded API expectations use forward slashes; compare native paths.
  if (typeof expected === 'string' && /\.md$/.test(expected)) expected = normalize(expected);
  if (expected?.path) expected = { ...expected, path: normalize(expected.path) };
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`Expected ${e}, got ${a}`);
}

Deno.test('filesystem paths are native for existing and missing pages and journals', async () => {
  const nativeIndex = await buildIndex(normalize(repo) + sep);
  for (const given of ['Atomic', 'NoSuchPageXYZ', '2026-12-06', '2026-12-03']) {
    const path = identifyFromIndex(nativeIndex, given).path;
    if (path !== normalize(path)) throw new Error(`Non-native path: ${path}`);
    equal(path, ident(given).path);
  }
  equal(ident('hat/producer').name, 'Hat/Producer');
});

Deno.test('plain page resolves to filename casing', () => {
  equal(ident('Atomic'), { given: 'Atomic', normalized: 'Atomic', name: 'Atomic', path: `${pages}/Atomic.md` });
  equal(ident('atomic'), { given: 'atomic', normalized: 'Atomic', name: 'Atomic', path: `${pages}/Atomic.md` });
});

Deno.test('namespace and encoded filenames decode to names', () => {
  equal(ident('hat/producer').path, `${pages}/Hat%2FProducer.md`);
  equal(ident('Hat/Producer').normalized, 'Hat/Producer');
  equal(ident('33 Series: A Man & His Design').path, `${pages}/33 Series%3A A Man %26 His Design.md`);
});

Deno.test('Logseq triple-underscore namespaces decode alongside URI filenames', () => {
  equal(ident('CLI/Specifying a CLI').normalized, 'CLI/Specifying a CLI');
  equal(ident('CLI/Specifying a CLI').path, `${pages}/CLI___Specifying a CLI.md`);
  equal(ident('Hat/Producer').path, `${pages}/Hat%2FProducer.md`);
  equal(ident('Literal___Name').normalized, 'Literal___Name');
  if (!listPages(index).includes('CLI/Specifying a CLI')) throw new Error('namespace missing from listing');
  if (listPages(index).includes('CLI___Specifying a CLI')) throw new Error('filename leaked into listing');
});

Deno.test('alias given reports declared alias casing and target title', () => {
  equal(ident('ADT'), {
    given: 'ADT', normalized: 'ADT', name: 'Abstract data type',
    alias: 'Abstract data type', path: `${pages}/Abstract Data Type.md`,
  });
  equal(ident('adt').normalized, 'ADT');
  equal(ident('faux command').name, 'Transformer');
});

Deno.test('canonical name follows title:: casing, no alias', () => {
  equal(ident('Abstract Data Type'), {
    given: 'Abstract Data Type', normalized: 'Abstract data type',
    name: 'Abstract data type', path: `${pages}/Abstract Data Type.md`,
  });
});

Deno.test('existing journal carries weekday and day', () => {
  equal(ident('2026-12-06'), {
    given: '2026-12-06', day: 20261206, normalized: '2026-12-06 Sunday',
    name: '2026-12-06 Sunday', path: `${journals}/2026_12_06.md`,
  });
  equal(ident('20261206').normalized, '2026-12-06 Sunday');
});

Deno.test('absent journal date keeps given name and journal path', () => {
  equal(ident('2026-12-03'), {
    given: '2026-12-03', day: 20261203, normalized: null,
    name: '2026-12-03', alias: null, path: `${journals}/2026_12_03.md`,
  });
  equal(ident('20261203').path, `${journals}/2026_12_03.md`);
});

Deno.test('missing page is not-found by construction', () => {
  equal(ident('NoSuchPageXYZ'), {
    given: 'NoSuchPageXYZ', day: false, normalized: null,
    name: 'NoSuchPageXYZ', alias: null, path: `${pages}/NoSuchPageXYZ.md`,
  });
});

Deno.test('preamble survives a parse/stringify round-trip', () => {
  const text = [
    'tags:: Programming, [[Wholemeal programming]], [[FCIS]]',
    'creed:: [[Start with simulation]]',
    'repo:: https://github.com/mlanza/atomic',
    'icon:: ⚛️',
    '',
    '- TODO Prioritize completing [[PFMM]]',
    '  collapsed:: true',
    '- subject rule',
    '  id:: abc-123',
    '  > quoted hanging content',
    '- plain body line',
    '',
  ].join('\n');
  const out = LogseqPage.stringify(LogseqPage.parse(text));
  for (const line of text.trim().split('\n').filter(l => l && !l.startsWith('-') && !l.startsWith(' '))) {
    if (!out.split('\n').includes(line)) throw new Error(`preamble line lost: ${line}\n--- output ---\n${out}`);
  }
  if (!out.includes('- TODO Prioritize completing [[PFMM]]')) throw new Error(`body lost:\n${out}`);
  if (!out.includes('id:: abc-123')) throw new Error(`hanging property lost:\n${out}`);
  if (out.includes('collapsed::')) throw new Error(`collapsed should stay suppressed:\n${out}`);
  if (!out.startsWith('tags::')) throw new Error(`preamble not first:\n${out}`);
});

Deno.test('index entries carry raw preamble properties', () => {
  const entry = index.byName.get('coding');
  equal(entry.properties.description, 'Use when developing or debugging a program or an app.');
  equal(parsePropList(entry.properties.prerequisites), ['Validating Coding Work', 'plain prereq']);
  equal(parsePropList('[[Hello, World]], plain'), ['Hello, World', 'plain']);
  equal(parsePropList('[[Elephant]], [[Committing Changes]], bare'), ['Elephant', 'Committing Changes', 'bare']);
  equal(parsePropList(undefined), []);
});

Deno.test('property-only child block keeps its raw line', () => {
  const out = LogseqPage.stringify(LogseqPage.parse('- parent\n\t- id:: abc-123\n\t  > quoted\n'));
  if (!out.includes('id:: abc-123')) throw new Error(`id line lost:\n${out}`);
  if (!out.includes('> quoted')) throw new Error(`hanging content lost:\n${out}`);
});

Deno.test('properties after a title heading still index (prerequisites/alias)', () => {
  equal(ident('HeadedAlias').name, 'Headed');
  equal(parsePropList(index.byName.get('headed').properties.prerequisites), ['Atomic/Child']);
});

Deno.test('listPages splits regular/journal and excludes hidden', () => {
  const regular = listPages(index, 'regular');
  if (!regular.includes('Atomic') || regular.some(n => n.includes('Sunday'))) throw new Error(`regular wrong: ${regular}`);
  equal(listPages(index, 'journal'), ['2026-12-06 Sunday']);
  if (!listPages(index, 'all').includes('2026-12-06 Sunday')) throw new Error('all missing journal');
  if (regular.some(n => n.startsWith('Secret'))) throw new Error('hidden leaked');
});

Deno.test('pagesWithProp matches any/all, case-sensitively', () => {
  equal(pagesWithProp(index, 'tags', ['Programming'], 'any'), ['Atomic']);
  equal(pagesWithProp(index, 'tags', ['programming'], 'any'), []);
  equal(pagesWithProp(index, 'tags', ['AI', 'Skill'], 'all'), ['Coding']);
  equal(pagesWithProp(index, 'tags', ['AI', 'Programming'], 'any'), ['Atomic', 'Coding']);
  equal(pagesWithProp(index, 'alias', ['ADT'], 'any'), ['Abstract data type']);
  equal(pagesWithProp(index, 'prerequisites', ['Validating Coding Work'], 'any'), ['Coding']);
  equal(pagesWithProp(index, 'nosuchprop', ['x'], 'any'), []);
});

Deno.test('referencesOf finds wikilinks and hashtags', () => {
  equal([...referencesOf('- see [[Atomic]] and #PFMM and #[[Await use case]]')].sort(), ['atomic', 'await use case', 'pfmm']);
});

Deno.test('scanReferences finds linking pages incl. fileless targets', async () => {
  equal(await scanReferences(index, ['Atomic']), ['Headed', 'Linking']);
  equal(await scanReferences(index, ['HeadedAlias']), ['Linking']);
  equal(await scanReferences(index, ['PFMM']), ['Linking']);
  // Headed links Atomic only via [[Atomic/Child]] (descendant counts)
  equal(await scanReferences(index, ['Atomic/Child/Missing']), []);
});

Deno.test('searchPages is substring over contents', async () => {
  equal(await searchPages(index, 'QUIXOTIC'), ['Linking']);
  equal(await searchPages(index, 'zzqqx'), []);
});

Deno.test('hidden paths are excluded from resolution', () => {
  equal(ident('Secret/Hidden').normalized, null);
  equal(ident('Secret/Hidden').path, `${pages}/Secret%2FHidden.md`);
});
