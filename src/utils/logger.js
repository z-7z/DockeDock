'use strict';

/**
 * Structured console logging suitable for Railway log streams.
 * Never pass tokens, API keys or raw environment values to these helpers.
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

function currentLevel() {
  const raw = (process.env.LOG_LEVEL || 'info').toLowerCase();
  return LEVELS[raw] ?? LEVELS.info;
}

function safeMeta(meta) {
  if (meta === undefined || meta === null) return '';
  if (meta instanceof Error) {
    return ` ${JSON.stringify({ name: meta.name, message: meta.message, code: meta.code ?? null })}`;
  }
  try {
    const seen = new WeakSet();
    const json = JSON.stringify(meta, (key, value) => {
      if (/token|api[-_]?key|secret|password|authorization/i.test(key)) return '[redacted]';
      if (typeof value === 'object' && value !== null) {
        if (seen.has(value)) return '[circular]';
        seen.add(value);
      }
      if (typeof value === 'bigint') return value.toString();
      return value;
    });
    return ` ${json}`;
  } catch {
    return '';
  }
}

function write(level, scope, message, meta) {
  if (LEVELS[level] < currentLevel()) return;
  const line = `[${new Date().toISOString()}] ${level.toUpperCase()} [${scope}] ${message}${safeMeta(meta)}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

function createLogger(scope) {
  return {
    debug: (message, meta) => write('debug', scope, message, meta),
    info: (message, meta) => write('info', scope, message, meta),
    warn: (message, meta) => write('warn', scope, message, meta),
    error: (message, meta) => write('error', scope, message, meta),
  };
}

const root = createLogger('DockeDock');

module.exports = {
  createLogger,
  logInfo: root.info,
  logWarn: root.warn,
  logError: root.error,
  logDebug: root.debug,
};
