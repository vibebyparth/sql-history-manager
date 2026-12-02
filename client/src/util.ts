export const fmt = (iso: string): string => {
  const d = new Date(iso);
  return isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

export const fmtRelative = (iso: string): string => {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const sec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  const mo = Math.floor(day / 30);
  if (mo < 12) return `${mo}mo ago`;
  const yr = Math.floor(day / 365);
  return `${yr}y ago`;
};

export const localDateKey = (iso: string): string => {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return 'unknown';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

export const fmtDateGroup = (key: string): string => {
  if (key === 'unknown') return 'Unknown date';
  const [y, m, day] = key.split('-').map(Number);
  const d = new Date(y, m - 1, day);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((today.getTime() - d.getTime()) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  });
};

export const typeIcon = (t: string): string =>
  ({ PROCEDURE: 'P', TABLE: 'T', VIEW: 'V', FUNCTION: 'F', TRIGGER: 'G' } as Record<string, string>)[t] ?? '?';

export const typeLabel = (t: string): string =>
  ({
    PROCEDURE: 'Stored Procedure',
    TABLE: 'Table',
    VIEW: 'View',
    FUNCTION: 'Function',
    TRIGGER: 'Trigger',
  } as Record<string, string>)[t] ?? t;

export const eventClass = (e: string): string =>
  e === 'BASELINE'
    ? 'base'
    : e.startsWith('CREATE')
    ? 'create'
    : e.startsWith('DROP')
    ? 'drop'
    : 'alter';

export const downloadSql = (filename: string, content: string): void => {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};
