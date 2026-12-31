/** Compact age: "just now", "5m ago", "3h ago", "9d ago", "4mo ago", "2y ago".
 *  "just now" means fewer than 2 minutes (120 seconds). */
export function formatAge(seconds) {
  if (seconds === null) return 'never';
  if (seconds < 120) return 'just now';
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
