// Namespace context: ancestors and descendants, but not siblings.
export function renderHierarchy(name, names, descriptions = {}, dense = false) {
  const parts = name.split('/');
  const ancestors = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
  const descendants = names.filter(value => value.toLowerCase().startsWith(`${name.toLowerCase()}/`));
  if (ancestors.length === 1 && !descendants.length) return '';
  const nodes = new Map();
  for (const value of [...ancestors, ...descendants]) {
    const segments = value.split('/');
    for (let i = 1; i <= segments.length; i++) {
      const path = segments.slice(0, i).join('/');
      if (!nodes.has(path.toLowerCase())) nodes.set(path.toLowerCase(), path);
    }
  }
  const ordered = [...nodes.values()].sort((a, b) => a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0);
  const leaves = ordered.filter(value => !ordered.some(other => other.toLowerCase().startsWith(`${value.toLowerCase()}/`)));
  return '**Hierarchy**\n' + leaves.map(value => {
    const description = descriptions[value.toLowerCase()];
    const suffix = typeof description === 'string' && description.trim()
      ? `: ${description.trim().replace(/\s*\r?\n\s*/g, ' ')}` : '';
    const reference = dense ? `[[${value}]]` : value.split('/').map(segment => `[[${segment}]]`).join(' / ');
    return `- ${reference}${suffix}`;
  }).join('\n');
}
