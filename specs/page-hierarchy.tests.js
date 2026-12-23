import { renderHierarchy } from '../bin/nt.d/libs/page-hierarchy.js';

Deno.test('descriptions follow references, while absent or blank descriptions add no suffix', () => {
  equal(renderHierarchy('Templates', ['Templates/A', 'Templates/B'], {
    templates: 'Reusable recipes', 'templates/a': 'Build software', 'templates/b': '  '
  }), '**Hierarchy**\n- [[Templates]]: Reusable recipes\n  - [[Templates/A]]: Build software\n  - [[Templates/B]]');
});

Deno.test('multiline descriptions stay on the hierarchy entry line', () => {
  equal(renderHierarchy('Templates/A', [], { 'templates/a': ' First\n second ' }),
    '**Hierarchy**\n- [[Templates]]\n  - [[Templates/A]]: First second');
});

function equal(actual, expected) {
  if (actual !== expected) throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

Deno.test('standalone pages have no hierarchy', () => {
  equal(renderHierarchy('Templates', ['Templates', 'Other']), '');
});

Deno.test('descendants are nested, sorted and namespace boundaries respected', () => {
  equal(renderHierarchy('Templates', ['Templates/Z', 'Templates/A/Deep', 'TemplatesExtra/X']),
    '**Hierarchy**\n- [[Templates]]\n  - [[Templates/A]]\n    - [[Templates/A/Deep]]\n  - [[Templates/Z]]');
});

Deno.test('child context includes ancestors but excludes siblings', () => {
  equal(renderHierarchy('Templates/A', ['Templates/B', 'Templates/A/Deep']),
    '**Hierarchy**\n- [[Templates]]\n  - [[Templates/A]]\n    - [[Templates/A/Deep]]');
});

Deno.test('namespace matching is case insensitive and references retain names', () => {
  equal(renderHierarchy('Templates', ['Templates', 'templates/Coding Workflow']),
    '**Hierarchy**\n- [[Templates]]\n  - [[templates/Coding Workflow]]');
});
