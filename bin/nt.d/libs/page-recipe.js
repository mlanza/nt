// Accept Markdown headings and Logseq's heading blocks. Ignore fenced examples.
function headings(content) {
  const lines = content.split(/\r?\n/);
  const found = [];
  let fence = null;
  lines.forEach((line, index) => {
    const text = line.replace(/^\s*(?:-\s+)?/, '');
    const marker = text.match(/^(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      return;
    }
    if (fence) return;
    const match = text.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (match) found.push({ index, level: match[1].length, title: match[2].trim() });
  });
  return { lines, found };
}

function section(content, title, exact = false) {
  const { lines, found } = headings(content);
  const matches = found.filter(h => exact ? h.title === title : h.title.toLowerCase() === title.toLowerCase());
  if (matches.length !== 1) throw new Error(matches.length ? `Duplicate rationale heading: ${title}` : `Missing rationale heading: ${title}`);
  const start = matches[0];
  const end = found.find(h => h.index > start.index && h.level <= start.level)?.index ?? lines.length;
  const body = lines.slice(start.index + 1, end);
  const indent = Math.min(...body.filter(line => line.trim()).map(line => line.match(/^\s*/)[0].length));
  return body.map(line => line.slice(Number.isFinite(indent) ? indent : 0)).join('\n').trim();
}

function validateHarmony(content, todos) {
  section(content, 'Recipe');
  const rationale = section(content, 'Rationale');
  const titles = todos.map(todo => todo.replace(/^- TODO\s*/, ''));
  const { found } = headings(rationale);
  const level = Math.min(...found.map(h => h.level));
  const actual = found.filter(h => h.level === level).map(h => h.title);
  if (!titles.length) throw new Error('Recipe must contain at least one TODO.');
  for (const title of titles) {
    if (titles.filter(value => value === title).length !== 1) throw new Error(`Duplicate recipe TODO: ${title}`);
    const count = actual.filter(value => value === title).length;
    if (!count) throw new Error(`Missing rationale heading: ${title}`);
    if (count > 1) throw new Error(`Duplicate rationale heading: ${title}`);
  }
  const extra = actual.find(title => !titles.includes(title));
  if (extra !== undefined) throw new Error(`Extra rationale heading: ${extra}`);
  if (actual.some((title, i) => title !== titles[i])) throw new Error('Recipe and rationale headings must appear in the same order.');
}

export function selectRecipe(content, { step, rationale = false } = {}) {
  const todos = extractRecipe(content);
  validateHarmony(content, todos);
  if (step === undefined) return rationale ? section(content, 'Rationale').split('\n').filter((line, i, lines) => lines.length > 1 || line !== '') : todos;
  if (!Number.isInteger(step) || step < 1 || step > todos.length) throw new Error(`Invalid recipe step ${step}; expected 1-${todos.length}.`);
  const todo = todos[step - 1];
  if (!rationale) return [todo];
  const body = section(section(content, 'Rationale'), todo.replace(/^- TODO\s*/, ''), true);
  return body ? [todo, '', ...body.split('\n')] : [todo];
}

export function extractRecipe(content) {
  const result = [];
  let recipeLevel = null;
  let fence = null;
  for (const line of content.split(/\r?\n/)) {
    const text = line.replace(/^\s*(?:-\s+)?/, '');
    const marker = text.match(/^(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    const heading = text.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      if (recipeLevel !== null && level <= recipeLevel) recipeLevel = null;
      if (heading[2].trim().toLowerCase() === 'recipe') recipeLevel = level;
      continue;
    }
    if (recipeLevel !== null && /^TODO(?:\s|$)/.test(text)) result.push(`- ${text}`);
  }
  return result;
}
