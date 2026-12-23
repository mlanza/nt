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
  if (matches.length !== 1) {
    if (!matches.length && !exact && title.toLowerCase() === 'rationale') {
      throw new Error('Missing rationale heading: Rationale. This template page omits the Rationale section; add one matching heading per Recipe TODO, in the same order.');
    }
    throw new Error(matches.length ? `Duplicate rationale heading: ${title}` : `Missing rationale heading: ${title}`);
  }
  const start = matches[0];
  const end = found.find(h => h.index > start.index && h.level <= start.level)?.index ?? lines.length;
  const body = lines.slice(start.index + 1, end);
  const indent = Math.min(...body.filter(line => line.trim()).map(line => line.match(/^\s*/)[0].length));
  return body.map(line => line.slice(Number.isFinite(indent) ? indent : 0)).join('\n').trim();
}

function validateFlatRecipe(content) {
  const { lines, found } = headings(content);
  const start = found.find(h => h.title.toLowerCase() === 'recipe');
  const end = found.find(h => h.index > start.index && h.level <= start.level)?.index ?? lines.length;
  const baseIndent = lines[start.index].match(/^\s*/)[0].length;
  let fence = null;
  for (const line of lines.slice(start.index + 1, end)) {
    const text = line.replace(/^\s*(?:-\s+)?/, '');
    const marker = text.match(/^(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    if (/^\s*[-+*]\s+/.test(line) && line.match(/^\s*/)[0].length > baseIndent) {
      throw new Error('Recipe must be a flat list: nested list items are not allowed. Put guidance in Rationale and decompose tasks in the working copy.');
    }
    if (/^TODO(?:\s|$)/.test(text) && !/^\s*- TODO(?:\s|$)/.test(line)) {
      throw new Error('Recipe steps must be top-level TODO list items written as "- TODO ...".');
    }
  }
}

function validateHarmony(content, todos) {
  section(content, 'Recipe');
  validateFlatRecipe(content);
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

function extractOverview(content) {
  const { lines, found } = headings(content);
  const start = found.find(h => h.title.toLowerCase() === 'recipe').index;
  const preamble = lines.slice(0, start);
  while (preamble.length && (!preamble[0].trim() || /^[\w-]+::/.test(preamble[0]))) preamble.shift();
  return preamble.join('\n').trim();
}

export function selectRecipe(content, options = {}) {
  if (options.tasks === false && !options.overview && !options.rationale) {
    throw new Error('--no-tasks requires --overview or --rationale.');
  }
  const todos = extractRecipe(content);
  validateHarmony(content, todos);
  const selected = selectValidatedRecipe(content, todos, options);
  const overview = options.overview ? extractOverview(content) : '';
  return overview ? [...overview.split('\n'), ...(selected.length ? ['', ...selected] : [])] : selected;
}

function selectValidatedRecipe(content, todos, { step, rationale = false, tasks = true }) {
  if (step !== undefined && (!Number.isInteger(step) || step < 1 || step > todos.length)) {
    throw new Error(`Invalid recipe step ${step}; expected 1-${todos.length}.`);
  }
  const selected = tasks ? (step === undefined ? todos : [todos[step - 1]]) : [];
  if (!rationale) return selected;
  const full = section(content, 'Rationale');
  const body = step === undefined ? full : section(full, todos[step - 1].replace(/^- TODO\s*/, ''), true);
  return body ? [...selected, ...(selected.length ? [''] : []), ...body.split('\n')] : selected;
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
