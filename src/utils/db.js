'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createLogger } = require('./logger');

const log = createLogger('Database');

/**
 * Resolve the SQLite database file path.
 * Priority:
 *  1. DATABASE_PATH environment variable (if set)
 *  2. /data/dockedock.sqlite when /data is mounted and writable (Railway volume)
 *  3. ./data/dockedock.sqlite for local development
 */
function resolveDatabasePath(config) {
  if (config && config.databasePath) {
    return config.databasePath;
  }
  try {
    if (fs.existsSync('/data') && fs.statSync('/data').isDirectory()) {
      fs.accessSync('/data', fs.constants.W_OK);
      return '/data/dockedock.sqlite';
    }
  } catch {
    // /data exists but is not writable: fall through to local path.
  }
  return path.join(process.cwd(), 'data', 'dockedock.sqlite');
}

/**
 * Create a tiny in-memory store with the same shape as the SQLite store.
 * Used only if better-sqlite3 cannot be loaded, so the bot still starts and
 * logs a clear warning instead of crashing.
 */
function createMemoryStore() {
  const warnings = [];
  const settings = new Map();
  const trustedBots = new Map();
  const trustedInvites = new Map();
  const protectedResources = new Map();
  const tempBans = new Map();
  let warningSeq = 0;

  const pair = (guildId, value) => `${guildId}:${value}`;

  return {
    persistent: false,
    getSetting(guildId, key, fallback = null) {
      const row = settings.get(guildId);
      if (!row || !(key in row)) return fallback;
      return row[key];
    },
    setSetting(guildId, key, value) {
      const row = settings.get(guildId) || {};
      row[key] = value;
      settings.set(guildId, row);
    },
    deleteSetting(guildId, key) {
      const row = settings.get(guildId);
      if (row) delete row[key];
    },
    addWarning(guildId, userId, moderatorId, reason) {
      warningSeq += 1;
      const record = {
        id: warningSeq,
        guild_id: guildId,
        user_id: userId,
        moderator_id: moderatorId,
        reason,
        created_at: Date.now(),
      };
      warnings.push(record);
      return record;
    },
    getWarnings(guildId, userId) {
      return warnings.filter(w => w.guild_id === guildId && w.user_id === userId).sort((a, b) => a.id - b.id);
    },
    getWarning(guildId, userId, id) {
      return warnings.find(w => w.guild_id === guildId && w.user_id === userId && w.id === id) || null;
    },
    getWarningById(guildId, id) {
      return warnings.find(w => w.guild_id === guildId && w.id === id) || null;
    },
    removeWarning(guildId, id) {
      const index = warnings.findIndex(w => w.guild_id === guildId && w.id === id);
      if (index === -1) return false;
      warnings.splice(index, 1);
      return true;
    },
    clearWarnings(guildId, userId) {
      let count = 0;
      for (let i = warnings.length - 1; i >= 0; i -= 1) {
        if (warnings[i].guild_id === guildId && warnings[i].user_id === userId) {
          warnings.splice(i, 1);
          count += 1;
        }
      }
      return count;
    },
    addTrustedBot(guildId, botId, addedBy) {
      if (trustedBots.has(pair(guildId, botId))) return false;
      trustedBots.set(pair(guildId, botId), { guild_id: guildId, bot_id: botId, added_by: addedBy, created_at: Date.now() });
      return true;
    },
    removeTrustedBot(guildId, botId) {
      return trustedBots.delete(pair(guildId, botId));
    },
    isTrustedBot(guildId, botId) {
      return trustedBots.has(pair(guildId, botId));
    },
    listTrustedBots(guildId) {
      return [...trustedBots.values()].filter(r => r.guild_id === guildId);
    },
    addTrustedInvite(guildId, code, addedBy) {
      if (trustedInvites.has(pair(guildId, code))) return false;
      trustedInvites.set(pair(guildId, code), { guild_id: guildId, code, added_by: addedBy, created_at: Date.now() });
      return true;
    },
    removeTrustedInvite(guildId, code) {
      return trustedInvites.delete(pair(guildId, code));
    },
    isTrustedInvite(guildId, code) {
      return trustedInvites.has(pair(guildId, code));
    },
    listTrustedInvites(guildId) {
      return [...trustedInvites.values()].filter(r => r.guild_id === guildId);
    },
    addProtectedResource(guildId, type, resourceId, addedBy) {
      const key = `${guildId}:${type}:${resourceId}`;
      if (protectedResources.has(key)) return false;
      protectedResources.set(key, { guild_id: guildId, type, resource_id: resourceId, added_by: addedBy, created_at: Date.now() });
      return true;
    },
    removeProtectedResource(guildId, type, resourceId) {
      return protectedResources.delete(`${guildId}:${type}:${resourceId}`);
    },
    isProtectedResource(guildId, type, resourceId) {
      return protectedResources.has(`${guildId}:${type}:${resourceId}`);
    },
    listProtectedResources(guildId, type) {
      return [...protectedResources.values()].filter(r => r.guild_id === guildId && (!type || r.type === type));
    },
    addTempBan(guildId, userId, expiresAt, reason, moderatorId) {
      tempBans.set(`${guildId}:${userId}`, {
        guild_id: guildId,
        user_id: userId,
        expires_at: expiresAt,
        reason: reason || '',
        moderator_id: moderatorId || null,
        created_at: Date.now(),
      });
    },
    getTempBan(guildId, userId) {
      return tempBans.get(`${guildId}:${userId}`) || null;
    },
    removeTempBan(guildId, userId) {
      return tempBans.delete(`${guildId}:${userId}`);
    },
    listTempBans(guildId) {
      return [...tempBans.values()].filter(r => r.guild_id === guildId);
    },
    listAllTempBans() {
      return [...tempBans.values()];
    },
    close() {},
  };
}

class SqliteStore {
  constructor(db) {
    this.db = db;
    this.persistent = true;
    this._migrate();
  }

  _migrate() {
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('busy_timeout = 5000');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        guild_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, key)
      );

      CREATE TABLE IF NOT EXISTS warnings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        moderator_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_warnings_guild_user ON warnings (guild_id, user_id);
      CREATE INDEX IF NOT EXISTS idx_warnings_guild_id ON warnings (guild_id, id);

      CREATE TABLE IF NOT EXISTS trusted_bots (
        guild_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        added_by TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, bot_id)
      );
      CREATE INDEX IF NOT EXISTS idx_trusted_bots_guild ON trusted_bots (guild_id);

      CREATE TABLE IF NOT EXISTS trusted_invites (
        guild_id TEXT NOT NULL,
        code TEXT NOT NULL,
        added_by TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, code)
      );

      CREATE TABLE IF NOT EXISTS protected_resources (
        guild_id TEXT NOT NULL,
        type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        added_by TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, type, resource_id)
      );
      CREATE INDEX IF NOT EXISTS idx_protected_guild_type ON protected_resources (guild_id, type);

      CREATE TABLE IF NOT EXISTS temp_bans (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        reason TEXT NOT NULL,
        moderator_id TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_temp_bans_expires ON temp_bans (expires_at);
    `);
  }

  getSetting(guildId, key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM settings WHERE guild_id = ? AND key = ?').get(guildId, key);
    if (!row) return fallback;
    try {
      return JSON.parse(row.value);
    } catch {
      return fallback;
    }
  }

  setSetting(guildId, key, value) {
    this.db
      .prepare(
        `INSERT INTO settings (guild_id, key, value, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(guild_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(guildId, key, JSON.stringify(value), Date.now());
  }

  deleteSetting(guildId, key) {
    this.db.prepare('DELETE FROM settings WHERE guild_id = ? AND key = ?').run(guildId, key);
  }

  addWarning(guildId, userId, moderatorId, reason) {
    const now = Date.now();
    const info = this.db
      .prepare('INSERT INTO warnings (guild_id, user_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(guildId, userId, moderatorId, reason, now);
    return { id: Number(info.lastInsertRowid), guild_id: guildId, user_id: userId, moderator_id: moderatorId, reason, created_at: now };
  }

  getWarnings(guildId, userId) {
    return this.db
      .prepare('SELECT * FROM warnings WHERE guild_id = ? AND user_id = ? ORDER BY id ASC')
      .all(guildId, userId);
  }

  getWarning(guildId, userId, id) {
    return (
      this.db
        .prepare('SELECT * FROM warnings WHERE guild_id = ? AND user_id = ? AND id = ?')
        .get(guildId, userId, id) || null
    );
  }

  getWarningById(guildId, id) {
    return this.db.prepare('SELECT * FROM warnings WHERE guild_id = ? AND id = ?').get(guildId, id) || null;
  }

  removeWarning(guildId, id) {
    const info = this.db.prepare('DELETE FROM warnings WHERE guild_id = ? AND id = ?').run(guildId, id);
    return info.changes > 0;
  }

  clearWarnings(guildId, userId) {
    const info = this.db.prepare('DELETE FROM warnings WHERE guild_id = ? AND user_id = ?').run(guildId, userId);
    return info.changes;
  }

  addTrustedBot(guildId, botId, addedBy) {
    const info = this.db
      .prepare('INSERT OR IGNORE INTO trusted_bots (guild_id, bot_id, added_by, created_at) VALUES (?, ?, ?, ?)')
      .run(guildId, botId, addedBy, Date.now());
    return info.changes > 0;
  }

  removeTrustedBot(guildId, botId) {
    const info = this.db.prepare('DELETE FROM trusted_bots WHERE guild_id = ? AND bot_id = ?').run(guildId, botId);
    return info.changes > 0;
  }

  isTrustedBot(guildId, botId) {
    const row = this.db.prepare('SELECT 1 AS found FROM trusted_bots WHERE guild_id = ? AND bot_id = ?').get(guildId, botId);
    return Boolean(row);
  }

  listTrustedBots(guildId) {
    return this.db.prepare('SELECT * FROM trusted_bots WHERE guild_id = ? ORDER BY created_at ASC').all(guildId);
  }

  addTrustedInvite(guildId, code, addedBy) {
    const info = this.db
      .prepare('INSERT OR IGNORE INTO trusted_invites (guild_id, code, added_by, created_at) VALUES (?, ?, ?, ?)')
      .run(guildId, code, addedBy, Date.now());
    return info.changes > 0;
  }

  removeTrustedInvite(guildId, code) {
    const info = this.db.prepare('DELETE FROM trusted_invites WHERE guild_id = ? AND code = ?').run(guildId, code);
    return info.changes > 0;
  }

  isTrustedInvite(guildId, code) {
    const row = this.db.prepare('SELECT 1 AS found FROM trusted_invites WHERE guild_id = ? AND code = ?').get(guildId, code);
    return Boolean(row);
  }

  listTrustedInvites(guildId) {
    return this.db.prepare('SELECT * FROM trusted_invites WHERE guild_id = ? ORDER BY created_at ASC').all(guildId);
  }

  addProtectedResource(guildId, type, resourceId, addedBy) {
    const info = this.db
      .prepare('INSERT OR IGNORE INTO protected_resources (guild_id, type, resource_id, added_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(guildId, type, resourceId, addedBy, Date.now());
    return info.changes > 0;
  }

  removeProtectedResource(guildId, type, resourceId) {
    const info = this.db
      .prepare('DELETE FROM protected_resources WHERE guild_id = ? AND type = ? AND resource_id = ?')
      .run(guildId, type, resourceId);
    return info.changes > 0;
  }

  isProtectedResource(guildId, type, resourceId) {
    const row = this.db
      .prepare('SELECT 1 AS found FROM protected_resources WHERE guild_id = ? AND type = ? AND resource_id = ?')
      .get(guildId, type, resourceId);
    return Boolean(row);
  }

  listProtectedResources(guildId, type) {
    if (type) {
      return this.db
        .prepare('SELECT * FROM protected_resources WHERE guild_id = ? AND type = ? ORDER BY created_at ASC')
        .all(guildId, type);
    }
    return this.db.prepare('SELECT * FROM protected_resources WHERE guild_id = ? ORDER BY created_at ASC').all(guildId);
  }

  addTempBan(guildId, userId, expiresAt, reason, moderatorId) {
    this.db
      .prepare(
        `INSERT INTO temp_bans (guild_id, user_id, expires_at, reason, moderator_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET
           expires_at = excluded.expires_at,
           reason = excluded.reason,
           moderator_id = excluded.moderator_id,
           created_at = excluded.created_at`,
      )
      .run(guildId, userId, expiresAt, reason || '', moderatorId || null, Date.now());
  }

  getTempBan(guildId, userId) {
    return this.db.prepare('SELECT * FROM temp_bans WHERE guild_id = ? AND user_id = ?').get(guildId, userId) || null;
  }

  removeTempBan(guildId, userId) {
    const info = this.db.prepare('DELETE FROM temp_bans WHERE guild_id = ? AND user_id = ?').run(guildId, userId);
    return info.changes > 0;
  }

  listTempBans(guildId) {
    return this.db.prepare('SELECT * FROM temp_bans WHERE guild_id = ? ORDER BY expires_at ASC').all(guildId);
  }

  listAllTempBans() {
    return this.db.prepare('SELECT * FROM temp_bans ORDER BY expires_at ASC').all();
  }

  close() {
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // ignore checkpoint issues on shutdown
    }
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }
}

let store = null;

function initDatabase(config) {
  if (store) return store;

  const dbPath = resolveDatabasePath(config);
  try {
    // eslint-disable-next-line global-require
    const Database = require('better-sqlite3');
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new Database(dbPath, { timeout: 5000 });
    store = new SqliteStore(db);
    log.info('SQLite database ready', { path: dbPath });
    return store;
  } catch (error) {
    log.error('SQLite unavailable, falling back to in-memory storage (data will not persist)', error);
    store = createMemoryStore();
    return store;
  }
}

function getDatabase() {
  if (!store) {
    throw new Error('Database has not been initialised. Call initDatabase() first.');
  }
  return store;
}

function closeDatabase() {
  if (!store) return;
  try {
    store.close();
    log.info('Database connection closed');
  } catch (error) {
    log.warn('Failed to close database cleanly', error);
  }
  store = null;
}

/**
 * Run a database operation defensively. Database outages or write failures
 * must never crash the bot; callers get the fallback value instead.
 */
function safeDb(operation, fallback = null) {
  try {
    return operation(getDatabase());
  } catch (error) {
    log.error('Database operation failed', error);
    return fallback;
  }
}

// --------------------------------------------------------------- convenience wrappers

function addTrustedBot(guildId, botId, addedBy) {
  return safeDb(db => db.addTrustedBot(guildId, botId, addedBy), false);
}

function removeTrustedBot(guildId, botId) {
  return safeDb(db => db.removeTrustedBot(guildId, botId), false);
}

function isTrustedBot(guildId, botId) {
  return safeDb(db => db.isTrustedBot(guildId, botId), false);
}

function listTrustedBots(guildId) {
  return safeDb(db => db.listTrustedBots(guildId), []);
}

function addTrustedInvite(guildId, code, addedBy) {
  return safeDb(db => db.addTrustedInvite(guildId, code, addedBy), false);
}

function removeTrustedInvite(guildId, code) {
  return safeDb(db => db.removeTrustedInvite(guildId, code), false);
}

function isTrustedInvite(guildId, code) {
  return safeDb(db => db.isTrustedInvite(guildId, code), false);
}

function listTrustedInvites(guildId) {
  return safeDb(db => db.listTrustedInvites(guildId), []);
}

function addProtectedResource(guildId, type, resourceId, addedBy) {
  return safeDb(db => db.addProtectedResource(guildId, type, resourceId, addedBy), false);
}

function removeProtectedResource(guildId, type, resourceId) {
  return safeDb(db => db.removeProtectedResource(guildId, type, resourceId), false);
}

function isProtectedResource(guildId, type, resourceId) {
  return safeDb(db => db.isProtectedResource(guildId, type, resourceId), false);
}

function listProtectedResources(guildId, type) {
  return safeDb(db => db.listProtectedResources(guildId, type), []);
}

function addWarning(guildId, userId, moderatorId, reason) {
  const fallback = { id: -1, guild_id: guildId, user_id: userId, moderator_id: moderatorId, reason, created_at: Date.now() };
  return safeDb(db => db.addWarning(guildId, userId, moderatorId, reason), fallback);
}

function getWarnings(guildId, userId) {
  return safeDb(db => db.getWarnings(guildId, userId), []);
}

function getWarning(guildId, userId, id) {
  return safeDb(db => db.getWarning(guildId, userId, id), null);
}

function getWarningById(guildId, id) {
  return safeDb(db => db.getWarningById(guildId, id), null);
}

function removeWarning(guildId, id) {
  return safeDb(db => db.removeWarning(guildId, id), false);
}

function clearWarnings(guildId, userId) {
  return safeDb(db => db.clearWarnings(guildId, userId), 0);
}

function addTempBan(guildId, userId, expiresAt, reason, moderatorId) {
  return safeDb(
    db => {
      db.addTempBan(guildId, userId, expiresAt, reason, moderatorId);
      return true;
    },
    false,
  );
}

function getTempBan(guildId, userId) {
  return safeDb(db => db.getTempBan(guildId, userId), null);
}

function removeTempBan(guildId, userId) {
  return safeDb(db => db.removeTempBan(guildId, userId), false);
}

function listTempBans(guildId) {
  return safeDb(db => db.listTempBans(guildId), []);
}

function listAllTempBans() {
  return safeDb(db => db.listAllTempBans(), []);
}

module.exports = {
  initDatabase,
  getDatabase,
  closeDatabase,
  safeDb,
  resolveDatabasePath,
  createMemoryStore,
  addTrustedBot,
  removeTrustedBot,
  isTrustedBot,
  listTrustedBots,
  addTrustedInvite,
  removeTrustedInvite,
  isTrustedInvite,
  listTrustedInvites,
  addProtectedResource,
  removeProtectedResource,
  isProtectedResource,
  listProtectedResources,
  addWarning,
  getWarnings,
  getWarning,
  getWarningById,
  removeWarning,
  clearWarnings,
  addTempBan,
  getTempBan,
  removeTempBan,
  listTempBans,
  listAllTempBans,
};
