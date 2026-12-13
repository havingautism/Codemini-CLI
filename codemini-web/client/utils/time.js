import { getLocale } from '../i18n/index.js';

export function formatDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return '';
  const sec = value > 0 ? Math.max(0.1, value / 1000) : 0;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const remain = Math.floor(sec % 60);
  return `${min}m ${remain}s`;
}

export function formatTimestamp(date) {
  const d = typeof date === 'string' ? new Date(date) : date;
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  const locale = getLocale() === 'zh' ? 'zh-CN' : 'en-US';
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (isToday) return time;
  return d.toLocaleDateString(locale, { month: 'short', day: 'numeric' }) + ' ' + time;
}
