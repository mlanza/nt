// File modification times, not commit dates: unsaved-to-Git edits count too.
export function formatAge(seconds) {
  if (seconds === null) return 'never';
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

export function parsePageLimit(value = Infinity) {
  if (value === Infinity || value === 'none') return { count: Infinity, seconds: null };
  const text = String(value);
  if (/^\d+$/.test(text) && Number.isSafeInteger(Number(text))) {
    return { count: Number(text), seconds: null };
  }
  const duration = text.match(/^(\d+)(mo|s|m|h|d|w)$/);
  if (duration) {
    const seconds = Number(duration[1]) * { s: 1, m: 60, h: 3600, d: 86400, w: 604800, mo: 2592000 }[duration[2]];
    if (Number.isSafeInteger(seconds)) return { count: Infinity, seconds };
  }
  throw new Error('--limit must be a nonnegative entry count, none, or a duration such as 1d or 5h (units: s, m, h, d, w, mo).');
}

export async function touchedPages(index, { type = 'regular', limit = Infinity } = {}, now = new Date()) {
  const { count, seconds } = parsePageLimit(limit);
  const entries = index.entries.filter(entry => type === 'regular' ? entry.journalDay === undefined
    : type === 'journal' ? entry.journalDay !== undefined : true);
  const reports = await Promise.all(entries.map(async entry => {
    const { mtime } = await Deno.stat(entry.path);
    const ageSeconds = mtime === null ? null : Math.max(0, Math.floor((now - mtime) / 1000));
    return { name: entry.originalName, lastModified: mtime?.toISOString() ?? null, ageSeconds, age: formatAge(ageSeconds) };
  }));
  reports.sort((a, b) => (b.lastModified === null ? -Infinity : Date.parse(b.lastModified))
    - (a.lastModified === null ? -Infinity : Date.parse(a.lastModified)) || a.name.localeCompare(b.name));
  return reports.filter(report => seconds === null || (report.lastModified !== null
    && Date.parse(report.lastModified) >= now.getTime() - seconds * 1000)).slice(0, count);
}

export function renderTouchedPages(reports, { date = false } = {}) {
  if (!reports.length) return 'No pages found.';
  const nameWidth = Math.min(40, Math.max(4, ...reports.map(r => r.name.length)));
  const labels = reports.map(r => date ? r.lastModified ? r.lastModified.slice(0, 16).replace('T', ' ') : 'never' : r.age);
  const ageWidth = Math.max(4, ...labels.map(label => label.length));
  const rankWidth = String(reports.length).length;
  const lines = reports.map((report, index) => {
    const name = report.name.length > nameWidth ? `…${report.name.slice(-nameWidth + 1)}` : report.name;
    return `${String(index + 1).padStart(rankWidth)}  ${name.padEnd(nameWidth)}  ${labels[index].padEnd(ageWidth)}`;
  });
  lines.push('', `${reports.length} page${reports.length === 1 ? '' : 's'}`);
  return lines.join('\n');
}
