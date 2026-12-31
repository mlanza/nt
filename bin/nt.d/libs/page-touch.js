// File modification times, not commit dates: unsaved-to-Git edits count too.
import { formatAge } from './time-ago.js';
export { formatAge } from './time-ago.js';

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

/** Best-effort last commit timestamp for a single file, falling back to Deno.stat mtime. */
async function fileCommittedDate(repo, filePath) {
  const result = await new Deno.Command('git', {
    args: ['log', '-1', '--format=%cI', '--', filePath],
    cwd: repo,
    stdout: 'piped',
    stderr: 'piped',
  }).output();
  if (result.code !== 0) return null;
  const text = new TextDecoder().decode(result.stdout).trim();
  return text || null;
}

export async function touchedPages(index, { type = 'regular', limit = Infinity, committed = false } = {}, now = new Date()) {
  const { count, seconds } = parsePageLimit(limit);
  const entries = index.entries.filter(entry => type === 'regular' ? entry.journalDay === undefined
    : type === 'journal' ? entry.journalDay !== undefined : true);
  const repo = index.repo;
  const reports = await Promise.all(entries.map(async entry => {
    let lastModified;
    if (committed) {
      lastModified = await fileCommittedDate(repo, entry.path);
    } else {
      const { mtime } = await Deno.stat(entry.path);
      lastModified = mtime?.toISOString() ?? null;
    }
    const ageSeconds = lastModified === null ? null : Math.max(0, Math.floor((now - Date.parse(lastModified)) / 1000));
    return { name: entry.originalName, lastModified, ageSeconds, age: formatAge(ageSeconds) };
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
