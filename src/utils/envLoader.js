'use strict';

/**
 * Minimal, dependency-free .env loader.
 *
 * - Only used for local development. On Railway variables are injected by the
 *   platform and this is a no-op when no .env file exists.
 * - Never overrides variables that are already set in the environment.
 * - Supports KEY=value, quoted values, comments and optional "export " prefix.
 */

const fs = require('node:fs');
const path = require('node:path');

function parseEnvLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
  const eq = withoutExport.indexOf('=');
  if (eq <= 0) return null;
  const key = withoutExport.slice(0, eq).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return null;
  let value = withoutExport.slice(eq + 1).trim();
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    value = value.slice(1, -1);
  } else {
    // Strip trailing inline comments for unquoted values.
    const hash = value.indexOf(' #');
    if (hash >= 0) value = value.slice(0, hash).trim();
  }
  return { key, value };
}

function loadEnvFile(filePath = path.join(process.cwd(), '.env')) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return { loaded: false, keys: [] };
  }
  const keys = [];
  for (const line of raw.split(/\r?\n/)) {
    const parsed = parseEnvLine(line);
    if (!parsed) continue;
    if (process.env[parsed.key] === undefined || process.env[parsed.key] === '') {
      process.env[parsed.key] = parsed.value;
      keys.push(parsed.key);
    }
  }
  return { loaded: true, keys };
}

module.exports = { loadEnvFile, parseEnvLine };
