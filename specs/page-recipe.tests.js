import { extractRecipe, selectRecipe } from '../bin/nt.d/libs/page-recipe.js';

const sample = '- ## Recipe\n- TODO First\n- TODO Second\n- ## Rationale\n  - ### First\n    - First guidance\n  - ### Second\n    - Second guidance\n- ## Other\n- Excluded';
function selected(options, expected, content = sample) {
  const actual = selectRecipe(content, options);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(JSON.stringify(actual));
}
function fails(options, pattern, content = sample) {
  try { selectRecipe(content, options); } catch (error) {
    if (pattern.test(error.message)) return;
    throw error;
  }
  throw new Error('Expected failure');
}
Deno.test('every mode validates the entire pair', () => {
  const broken = sample.replace('### Second', '### Wrong');
  for (const options of [{}, { rationale: true }, { step: 1 }, { step: 1, rationale: true }]) {
    fails(options, /Missing rationale heading: Second/, broken);
  }
});
Deno.test('extra, reordered and duplicate recipe entries fail', () => {
  fails({}, /Extra rationale heading/, sample.replace('- ## Other', '  - ### Extra\n    - Extra guidance\n- ## Other'));
  fails({}, /same order/, sample.replace('- TODO First\n- TODO Second', '- TODO Second\n- TODO First'));
  fails({}, /Duplicate recipe TODO/, sample.replace('- TODO Second', '- TODO First'));
});
Deno.test('missing recipe and empty recipe fail', () => {
  fails({}, /Missing rationale heading: Recipe/, '## Rationale\n### First\n- Guidance');
  fails({}, /at least one TODO/, '## Recipe\n## Rationale');
});
Deno.test('deeper rationale headings are supporting detail, not extra steps', () => {
  selected({ step: 1, rationale: true }, ['- TODO First', '', '- First guidance', '- #### Detail', '  - More'], sample.replace('    - First guidance', '    - First guidance\n    - #### Detail\n      - More'));
});
Deno.test('select one TODO without rationale', () => selected({ step: 2 }, ['- TODO Second']));
Deno.test('select matching rationale and include the TODO', () => selected({ step: 2, rationale: true }, ['- TODO Second', '', '- Second guidance']));
Deno.test('full rationale excludes surrounding sections', () => selected({ rationale: true }, ['- ### First', '  - First guidance', '- ### Second', '  - Second guidance']));
Deno.test('invalid steps fail clearly', () => {
  for (const step of [0, -1, 3, 1.5]) fails({ step }, /Invalid recipe step/);
});
Deno.test('missing and duplicate rationale fail clearly', () => {
  fails({ rationale: true }, /Missing rationale heading/, '- ## Recipe\n- TODO First');
  fails({ step: 1, rationale: true }, /Missing rationale heading: First/, sample.replace('### First', '### Almost First'));
  fails({ step: 1, rationale: true }, /Duplicate rationale heading: First/, sample.replace('### Second', '### First'));
});
Deno.test('fenced headings do not match rationale', () => {
  fails({ step: 1, rationale: true }, /Missing rationale heading: First/, sample.replace('  - ### First', '  - ```\n  - ### First\n  - ```'));
});
function equal(content, expected) {
  const actual = extractRecipe(content);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(JSON.stringify(actual));
}
Deno.test('Logseq recipe excludes introduction and rationale TODOs', () => {
  equal('- TODO Intro\n- ## Recipe\n- TODO First\n- TODO Second\n- ## Rationale\n- TODO Elsewhere', ['- TODO First', '- TODO Second']);
});
Deno.test('Markdown headings, subheadings, and nested TODOs', () => {
  equal('## Recipe\r\n- TODO First\r\n### Details\r\n  - TODO Nested\r\n- DONE Finished\r\n## Other\r\n- TODO Other', ['- TODO First', '- TODO Nested']);
});
Deno.test('fenced examples do not contribute tasks or headings', () => {
  equal('- ## Recipe\n- ```md\n- TODO Example\n- ## Other\n- ```\n- TODO Real', ['- TODO Real']);
});
Deno.test('missing and empty recipe yield no output', () => {
  equal('- TODO Not a recipe', []);
  equal('## Recipe\nText only\n## Other\n- TODO Other', []);
});
Deno.test('heading matching is exact and case insensitive', () => {
  equal('## Recipe notes\n- TODO No\n## recipe\n- TODO Yes', ['- TODO Yes']);
});
