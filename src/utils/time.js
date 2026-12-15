'use strict';

/** Time formatting helpers used in cards and logs. */

function toMs(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

/** `<t:...:f>` full timestamp, with fallback text if missing. */
function fullTimestamp(value, fallback = 'Unknown') {
  const ms = toMs(value);
  if (ms === null) return fallback;
  return `<t:${Math.floor(ms / 1000)}:f>`;
}

/** `<t:...:R>` relative timestamp. */
function relativeTimestamp(value, fallback = 'Unknown') {
  const ms = toMs(value);
  if (ms === null) return fallback;
  return `<t:${Math.floor(ms / 1000)}:R>`;
}

/** ISO date string with UTC time, e.g. `2026-12-15 14:22 UTC`. */
function isoDate(value) {
  const ms = toMs(value);
  if (ms === null) return 'Unknown';
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** Human uptime from milliseconds. */
function formatUptime(ms) {
  let seconds = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(seconds / 86400);
  seconds -= days * 86400;
  const hours = Math.floor(seconds / 3600);
  seconds -= hours * 3600;
  const minutes = Math.floor(seconds / 60);
  seconds -= minutes * 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(' ');
}

/** Parse a UTC SQL-ish date for display. */
function formatRecordDate(unixMs) {
  return isoDate(unixMs);
}

module.exports = {
  toMs,
  fullTimestamp,
  relativeTimestamp,
  isoDate,
  formatUptime,
  formatRecordDate,
};
