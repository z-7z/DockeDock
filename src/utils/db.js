'use strict';

// How many trap-log rows are kept per guild (the newest ones).
const TRAP_LOG_KEEP = 100;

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
  const trapStats = new Map();
  const trapLog = []; // { id, guildId, userId, username, action, detail, createdAt }
  const fastStats = new Map(); // `${guildId}:${userId}` -> score row
  const tickets = new Map(); // ticket id -> ticket row
  const ticketParticipants = new Map(); // `${ticketId}:${userId}` -> participant row
  let ticketSeq = 0;
  let trapLogSeq = 0;
  let warningSeq = 0;
  // v1.9: giveaways, polls and reminders.
  const giveaways = new Map(); // id -> row
  let giveawaySeq = 0;
  const giveawayEntries = new Map(); // `${giveawayId}:${userId}` -> row
  const polls = new Map(); // id -> row
  let pollSeq = 0;
  const pollVotes = new Map(); // `${pollId}:${userId}` -> row
  const reminders = new Map(); // id -> row
  let reminderSeq = 0;
  // v2.0: partnerships between the bot owner's server and partner servers.
  const partners = new Map(); // id -> row
  let partnerSeq = 0;

  const pair = (guildId, value) => `${guildId}:${value}`;

  return {
    persistent: false,
    dbPath: null,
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
    getTrapStats(guildId) {
      const row = trapStats.get(guildId) || {};
      return {
        guild_id: guildId,
        bans: Number(row.bans) || 0,
        kicks: Number(row.kicks) || 0,
        messages: Number(row.messages) || 0,
        failed: Number(row.failed) || 0,
        updated_at: Number(row.updated_at) || 0,
      };
    },
    bumpTrapStats(guildId, deltas = {}) {
      const current = this.getTrapStats(guildId);
      const next = {
        guild_id: guildId,
        bans: current.bans + (Number(deltas.bans) || 0),
        kicks: current.kicks + (Number(deltas.kicks) || 0),
        messages: current.messages + (Number(deltas.messages) || 0),
        failed: current.failed + (Number(deltas.failed) || 0),
        updated_at: Date.now(),
      };
      trapStats.set(guildId, next);
      return next;
    },
    resetTrapStats(guildId) {
      trapStats.delete(guildId);
    },
    addTrapLog(guildId, entry = {}) {
      trapLogSeq += 1;
      const row = {
        id: trapLogSeq,
        guild_id: guildId,
        user_id: entry.userId ? String(entry.userId) : null,
        username: entry.username ? String(entry.username).slice(0, 100) : null,
        action: String(entry.action || 'unknown').slice(0, 32),
        detail: entry.detail ? String(entry.detail).slice(0, 300) : null,
        created_at: Number(entry.createdAt) || Date.now(),
      };
      trapLog.push(row);
      // Keep the in-memory log bounded (mirrors the SQLite prune).
      const forGuild = trapLog.filter(item => item.guild_id === guildId);
      if (forGuild.length > TRAP_LOG_KEEP) {
        const drop = new Set(forGuild.slice(0, forGuild.length - TRAP_LOG_KEEP).map(item => item.id));
        for (let i = trapLog.length - 1; i >= 0; i -= 1) {
          if (drop.has(trapLog[i].id)) trapLog.splice(i, 1);
        }
      }
      return row;
    },
    listTrapLog(guildId, limit = 5) {
      return trapLog
        .filter(item => item.guild_id === guildId)
        .sort((a, b) => b.created_at - a.created_at || b.id - a.id)
        .slice(0, Math.max(1, Number(limit) || 5));
    },
    clearTrapLog(guildId) {
      for (let i = trapLog.length - 1; i >= 0; i -= 1) {
        if (trapLog[i].guild_id === guildId) trapLog.splice(i, 1);
      }
    },
    recordFastWin(guildId, userId, username, reactionMs) {
      const key = pair(guildId, userId);
      const current = fastStats.get(key) || {
        guild_id: guildId, user_id: String(userId), username: '', wins: 0,
        best_ms: null, total_ms: 0, last_played: 0,
      };
      const ms = Math.max(0, Math.floor(Number(reactionMs) || 0));
      const row = {
        ...current,
        username: String(username || 'Unknown').slice(0, 100),
        wins: current.wins + 1,
        best_ms: current.best_ms === null ? ms : Math.min(current.best_ms, ms),
        total_ms: current.total_ms + ms,
        last_played: Date.now(),
      };
      fastStats.set(key, row);
      return row;
    },
    getFastScore(guildId, userId) {
      return fastStats.get(pair(guildId, userId)) || null;
    },
    listFastScores(guildId, limit = 10) {
      return [...fastStats.values()]
        .filter(row => row.guild_id === guildId)
        .sort((a, b) => b.wins - a.wins || a.best_ms - b.best_ms)
        .slice(0, Math.max(1, Number(limit) || 10));
    },
    createTicket(guildId, entry = {}) {
      ticketSeq += 1;
      const now = Date.now();
      const row = {
        id: ticketSeq, guild_id: String(guildId), channel_id: entry.channelId ? String(entry.channelId) : null,
        opener_id: String(entry.openerId), opener_name: String(entry.openerName || 'Unknown').slice(0, 100),
        subject: String(entry.subject || '').slice(0, 100), details: String(entry.details || '').slice(0, 2000),
        category_key: String(entry.categoryKey || 'other'), status: String(entry.status || 'creating'),
        claimed_by: null, close_reason: null, created_at: now, closed_at: null,
        last_activity_at: now, updated_at: now,
      };
      tickets.set(row.id, row);
      return row;
    },
    getTicket(guildId, id) {
      const row = tickets.get(Number(id));
      return row?.guild_id === String(guildId) ? row : null;
    },
    getTicketByChannel(guildId, channelId) {
      return [...tickets.values()].find(row => row.guild_id === String(guildId) && row.channel_id === String(channelId)) || null;
    },
    updateTicket(guildId, id, patch = {}) {
      const row = this.getTicket(guildId, id);
      if (!row) return null;
      const columns = {
        channelId: 'channel_id', openerName: 'opener_name', subject: 'subject', details: 'details', categoryKey: 'category_key',
        status: 'status', claimedBy: 'claimed_by', closeReason: 'close_reason', closedAt: 'closed_at', lastActivityAt: 'last_activity_at',
      };
      for (const [key, value] of Object.entries(patch)) if (columns[key]) row[columns[key]] = value;
      row.updated_at = Date.now();
      return row;
    },
    countOpenTickets(guildId, openerId) {
      return [...tickets.values()].filter(row => row.guild_id === String(guildId) && row.opener_id === String(openerId) && ['open', 'creating'].includes(row.status)).length;
    },
    listTickets(guildId, status = null, limit = 25) {
      return [...tickets.values()].filter(row => row.guild_id === String(guildId) && (!status || row.status === status))
        .sort((a, b) => b.created_at - a.created_at).slice(0, Math.max(1, Number(limit) || 25));
    },
    touchTicket(guildId, channelId, at = Date.now()) {
      const row = this.getTicketByChannel(guildId, channelId);
      if (!row || row.status !== 'open') return false;
      row.last_activity_at = Number(at) || Date.now();
      row.updated_at = row.last_activity_at;
      return true;
    },
    addTicketParticipant(guildId, ticketId, userId, addedBy) {
      if (!this.getTicket(guildId, ticketId)) return false;
      const key = `${ticketId}:${userId}`;
      ticketParticipants.set(key, { ticket_id: Number(ticketId), user_id: String(userId), added_by: String(addedBy), created_at: Date.now() });
      return true;
    },
    removeTicketParticipant(guildId, ticketId, userId) {
      if (!this.getTicket(guildId, ticketId)) return false;
      return ticketParticipants.delete(`${ticketId}:${userId}`);
    },
    listTicketParticipants(guildId, ticketId) {
      if (!this.getTicket(guildId, ticketId)) return [];
      return [...ticketParticipants.values()].filter(row => row.ticket_id === Number(ticketId));
    },

    // ------------------------------------------------ v1.9 giveaways
    createGiveaway(guildId, entry = {}) {
      giveawaySeq += 1;
      const id = Number(entry.id) || giveawaySeq;
      const row = {
        id,
        guild_id: guildId,
        channel_id: entry.channelId ? String(entry.channelId) : null,
        message_id: entry.messageId ? String(entry.messageId) : null,
        host_id: entry.hostId ? String(entry.hostId) : null,
        prize: String(entry.prize || '').slice(0, 200),
        winners: Math.max(1, Math.min(50, Number(entry.winners) || 1)),
        ends_at: Number(entry.endsAt) || 0,
        required_role: entry.requiredRole ? String(entry.requiredRole) : null,
        required_days: Math.max(0, Number(entry.requiredDays) || 0),
        status: String(entry.status || 'active'),
        created_at: Number(entry.createdAt) || Date.now(),
        ended_at: entry.endedAt ? Number(entry.endedAt) : null,
        winner_ids: Array.isArray(entry.winnerIds) ? entry.winnerIds.map(String) : [],
      };
      giveaways.set(id, row);
      return row;
    },
    getGiveaway(id) {
      return giveaways.get(Number(id)) || null;
    },
    updateGiveaway(id, patch = {}) {
      const row = giveaways.get(Number(id));
      if (!row) return null;
      Object.assign(row, patch);
      return row;
    },
    listGiveaways(guildId, status = null) {
      return [...giveaways.values()].filter(
        row => row.guild_id === guildId && (!status || row.status === status),
      );
    },
    listAllActiveGiveaways() {
      return [...giveaways.values()].filter(row => row.status === 'active');
    },
    addGiveawayEntry(giveawayId, userId, username) {
      const key = `${giveawayId}:${userId}`;
      if (giveawayEntries.has(key)) return false;
      giveawayEntries.set(key, {
        giveaway_id: Number(giveawayId),
        user_id: String(userId),
        username: username ? String(username).slice(0, 100) : null,
        created_at: Date.now(),
      });
      return true;
    },
    removeGiveawayEntry(giveawayId, userId) {
      return giveawayEntries.delete(`${giveawayId}:${userId}`);
    },
    hasGiveawayEntry(giveawayId, userId) {
      return giveawayEntries.has(`${giveawayId}:${userId}`);
    },
    listGiveawayEntries(giveawayId) {
      return [...giveawayEntries.values()].filter(row => row.giveaway_id === Number(giveawayId));
    },
    countGiveawayEntries(giveawayId) {
      return [...giveawayEntries.values()].filter(row => row.giveaway_id === Number(giveawayId)).length;
    },

    // --------------------------------------------------- v1.9 polls
    createPoll(guildId, entry = {}) {
      pollSeq += 1;
      const id = Number(entry.id) || pollSeq;
      const row = {
        id,
        guild_id: guildId,
        channel_id: entry.channelId ? String(entry.channelId) : null,
        message_id: entry.messageId ? String(entry.messageId) : null,
        host_id: entry.hostId ? String(entry.hostId) : null,
        question: String(entry.question || '').slice(0, 200),
        options: Array.isArray(entry.options) ? entry.options.map(opt => String(opt).slice(0, 100)) : [],
        multi: Boolean(entry.multi),
        status: String(entry.status || 'open'),
        created_at: Number(entry.createdAt) || Date.now(),
        closed_at: entry.closedAt ? Number(entry.closedAt) : null,
      };
      polls.set(id, row);
      return row;
    },
    getPoll(id) {
      return polls.get(Number(id)) || null;
    },
    updatePoll(id, patch = {}) {
      const row = polls.get(Number(id));
      if (!row) return null;
      Object.assign(row, patch);
      return row;
    },
    listPolls(guildId, status = null) {
      return [...polls.values()]
        .filter(row => row.guild_id === guildId && (!status || row.status === status))
        .sort((a, b) => b.created_at - a.created_at);
    },
    setPollVote(pollId, userId, optionIndex) {
      const key = `${pollId}:${userId}`;
      pollVotes.set(key, {
        poll_id: Number(pollId),
        user_id: String(userId),
        option_index: Number(optionIndex),
        created_at: Date.now(),
      });
      return true;
    },
    clearPollVote(pollId, userId) {
      return pollVotes.delete(`${pollId}:${userId}`);
    },
    getPollVote(pollId, userId) {
      return pollVotes.get(`${pollId}:${userId}`) || null;
    },
    listPollVotes(pollId) {
      return [...pollVotes.values()].filter(row => row.poll_id === Number(pollId));
    },

    // ------------------------------------------------ v1.9 reminders
    createReminder(guildId, entry = {}) {
      reminderSeq += 1;
      const id = Number(entry.id) || reminderSeq;
      const row = {
        id,
        guild_id: guildId,
        channel_id: entry.channelId ? String(entry.channelId) : null,
        user_id: entry.userId ? String(entry.userId) : null,
        text: String(entry.text || '').slice(0, 400),
        remind_at: Number(entry.remindAt) || 0,
        status: String(entry.status || 'pending'),
        created_at: Number(entry.createdAt) || Date.now(),
        sent_at: entry.sentAt ? Number(entry.sentAt) : null,
      };
      reminders.set(id, row);
      return row;
    },
    getReminder(id) {
      return reminders.get(Number(id)) || null;
    },
    updateReminder(id, patch = {}) {
      const row = reminders.get(Number(id));
      if (!row) return null;
      Object.assign(row, patch);
      return row;
    },
    listReminders(guildId, userId = null) {
      return [...reminders.values()]
        .filter(row => row.guild_id === guildId && row.status === 'pending' && (!userId || row.user_id === String(userId)))
        .sort((a, b) => a.remind_at - b.remind_at);
    },
    listAllPendingReminders() {
      return [...reminders.values()].filter(row => row.status === 'pending').sort((a, b) => a.remind_at - b.remind_at);
    },
    cancelReminder(guildId, userId, id) {
      const row = reminders.get(Number(id));
      if (!row || row.guild_id !== guildId || row.user_id !== String(userId) || row.status !== 'pending') return false;
      row.status = 'cancelled';
      return true;
    },

    // ------------------------------------------------ v2.0 partnerships
    createPartner(ownerGuildId, entry = {}) {
      partnerSeq += 1;
      const id = Number(entry.id) || partnerSeq;
      const row = {
        id,
        owner_guild_id: ownerGuildId,
        partner_guild_id: String(entry.partnerGuildId || ''),
        partner_name: String(entry.partnerName || 'Partner Server').slice(0, 100),
        invite_url: entry.inviteUrl ? String(entry.inviteUrl).slice(0, 200) : null,
        channel_id: entry.channelId ? String(entry.channelId) : null,
        message_id: entry.messageId ? String(entry.messageId) : null,
        status: String(entry.status || 'active'),
        created_at: Number(entry.createdAt) || Date.now(),
        ended_at: entry.endedAt ? Number(entry.endedAt) : null,
        created_by: entry.createdBy ? String(entry.createdBy) : null,
      };
      partners.set(id, row);
      return row;
    },
    getPartner(id) {
      return partners.get(Number(id)) || null;
    },
    findPartner(ownerGuildId, partnerGuildId) {
      return (
        [...partners.values()].find(
          row => row.owner_guild_id === ownerGuildId && row.partner_guild_id === String(partnerGuildId) && row.status === 'active',
        ) || null
      );
    },
    updatePartner(id, patch = {}) {
      const row = partners.get(Number(id));
      if (!row) return null;
      Object.assign(row, patch);
      return row;
    },
    listPartners(ownerGuildId, status = null) {
      return [...partners.values()]
        .filter(row => row.owner_guild_id === ownerGuildId && (!status || row.status === status))
        .sort((a, b) => b.created_at - a.created_at);
    },
    removePartner(id) {
      return partners.delete(Number(id));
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

      CREATE TABLE IF NOT EXISTS trap_stats (
        guild_id TEXT PRIMARY KEY,
        bans INTEGER NOT NULL DEFAULT 0,
        kicks INTEGER NOT NULL DEFAULT 0,
        messages INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS trap_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        user_id TEXT,
        username TEXT,
        action TEXT NOT NULL,
        detail TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_trap_log_guild ON trap_log (guild_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS fast_scores (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        username TEXT NOT NULL,
        wins INTEGER NOT NULL DEFAULT 0,
        best_ms INTEGER,
        total_ms INTEGER NOT NULL DEFAULT 0,
        last_played INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_fast_scores_guild ON fast_scores (guild_id, wins DESC, best_ms ASC);

      CREATE TABLE IF NOT EXISTS tickets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT UNIQUE,
        opener_id TEXT NOT NULL,
        opener_name TEXT NOT NULL,
        subject TEXT NOT NULL,
        details TEXT NOT NULL,
        category_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'creating',
        claimed_by TEXT,
        close_reason TEXT,
        created_at INTEGER NOT NULL,
        closed_at INTEGER,
        last_activity_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tickets_guild_status ON tickets (guild_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_tickets_guild_opener ON tickets (guild_id, opener_id, status);

      CREATE TABLE IF NOT EXISTS ticket_participants (
        ticket_id INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        added_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (ticket_id, user_id),
        FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS giveaways (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT,
        message_id TEXT,
        host_id TEXT,
        prize TEXT NOT NULL,
        winners INTEGER NOT NULL DEFAULT 1,
        ends_at INTEGER NOT NULL,
        required_role TEXT,
        required_days INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        ended_at INTEGER,
        winner_ids TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX IF NOT EXISTS idx_giveaways_status ON giveaways (status, ends_at);
      CREATE INDEX IF NOT EXISTS idx_giveaways_guild ON giveaways (guild_id, status);

      CREATE TABLE IF NOT EXISTS giveaway_entries (
        giveaway_id INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        username TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (giveaway_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS polls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT,
        message_id TEXT,
        host_id TEXT,
        question TEXT NOT NULL,
        options TEXT NOT NULL DEFAULT '[]',
        multi INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'open',
        created_at INTEGER NOT NULL,
        closed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_polls_guild ON polls (guild_id, status);

      CREATE TABLE IF NOT EXISTS poll_votes (
        poll_id INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        option_index INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (poll_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT,
        user_id TEXT NOT NULL,
        text TEXT NOT NULL,
        remind_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL,
        sent_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders (status, remind_at);

      CREATE TABLE IF NOT EXISTS partners (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_guild_id TEXT NOT NULL,
        partner_guild_id TEXT NOT NULL,
        partner_name TEXT NOT NULL,
        invite_url TEXT,
        channel_id TEXT,
        message_id TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        ended_at INTEGER,
        created_by TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_partners_owner ON partners (owner_guild_id, status);
      CREATE INDEX IF NOT EXISTS idx_partners_partner ON partners (partner_guild_id, status);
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

  getTrapStats(guildId) {
    const row = this.db.prepare('SELECT * FROM trap_stats WHERE guild_id = ?').get(guildId);
    if (!row) return { guild_id: guildId, bans: 0, kicks: 0, messages: 0, failed: 0, updated_at: 0 };
    return {
      guild_id: guildId,
      bans: Number(row.bans) || 0,
      kicks: Number(row.kicks) || 0,
      messages: Number(row.messages) || 0,
      failed: Number(row.failed) || 0,
      updated_at: Number(row.updated_at) || 0,
    };
  }

  bumpTrapStats(guildId, deltas = {}) {
    this.db
      .prepare(
        `INSERT INTO trap_stats (guild_id, bans, kicks, messages, failed, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(guild_id) DO UPDATE SET
           bans = bans + excluded.bans,
           kicks = kicks + excluded.kicks,
           messages = messages + excluded.messages,
           failed = failed + excluded.failed,
           updated_at = excluded.updated_at`,
      )
      .run(
        guildId,
        Number(deltas.bans) || 0,
        Number(deltas.kicks) || 0,
        Number(deltas.messages) || 0,
        Number(deltas.failed) || 0,
        Date.now(),
      );
    return this.getTrapStats(guildId);
  }

  resetTrapStats(guildId) {
    this.db.prepare('DELETE FROM trap_stats WHERE guild_id = ?').run(guildId);
  }

  addTrapLog(guildId, entry = {}) {
    const createdAt = Number(entry.createdAt) || Date.now();
    const info = this.db
      .prepare(
        `INSERT INTO trap_log (guild_id, user_id, username, action, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        guildId,
        entry.userId ? String(entry.userId) : null,
        entry.username ? String(entry.username).slice(0, 100) : null,
        String(entry.action || 'unknown').slice(0, 32),
        entry.detail ? String(entry.detail).slice(0, 300) : null,
        createdAt,
      );
    // Prune old rows so the log stays small.
    this.db
      .prepare(
        `DELETE FROM trap_log
         WHERE guild_id = ? AND id NOT IN (
           SELECT id FROM trap_log WHERE guild_id = ? ORDER BY created_at DESC, id DESC LIMIT ?
         )`,
      )
      .run(guildId, guildId, TRAP_LOG_KEEP);
    return {
      id: Number(info.lastInsertRowid),
      guild_id: guildId,
      user_id: entry.userId ? String(entry.userId) : null,
      username: entry.username ? String(entry.username).slice(0, 100) : null,
      action: String(entry.action || 'unknown').slice(0, 32),
      detail: entry.detail ? String(entry.detail).slice(0, 300) : null,
      created_at: createdAt,
    };
  }

  listTrapLog(guildId, limit = 5) {
    return this.db
      .prepare('SELECT * FROM trap_log WHERE guild_id = ? ORDER BY created_at DESC, id DESC LIMIT ?')
      .all(guildId, Math.max(1, Number(limit) || 5));
  }

  clearTrapLog(guildId) {
    this.db.prepare('DELETE FROM trap_log WHERE guild_id = ?').run(guildId);
  }

  recordFastWin(guildId, userId, username, reactionMs) {
    const ms = Math.max(0, Math.floor(Number(reactionMs) || 0));
    this.db.prepare(
      `INSERT INTO fast_scores (guild_id, user_id, username, wins, best_ms, total_ms, last_played)
       VALUES (?, ?, ?, 1, ?, ?, ?)
       ON CONFLICT(guild_id, user_id) DO UPDATE SET
         username = excluded.username,
         wins = fast_scores.wins + 1,
         best_ms = MIN(fast_scores.best_ms, excluded.best_ms),
         total_ms = fast_scores.total_ms + excluded.total_ms,
         last_played = excluded.last_played`,
    ).run(guildId, String(userId), String(username || 'Unknown').slice(0, 100), ms, ms, Date.now());
    return this.getFastScore(guildId, userId);
  }

  getFastScore(guildId, userId) {
    return this.db.prepare('SELECT * FROM fast_scores WHERE guild_id = ? AND user_id = ?').get(guildId, String(userId)) || null;
  }

  listFastScores(guildId, limit = 10) {
    return this.db.prepare(
      'SELECT * FROM fast_scores WHERE guild_id = ? ORDER BY wins DESC, best_ms ASC LIMIT ?',
    ).all(guildId, Math.max(1, Number(limit) || 10));
  }

  createTicket(guildId, entry = {}) {
    const now = Date.now();
    const result = this.db.prepare(
      `INSERT INTO tickets (guild_id, channel_id, opener_id, opener_name, subject, details, category_key, status, created_at, last_activity_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(String(guildId), entry.channelId ? String(entry.channelId) : null, String(entry.openerId), String(entry.openerName || 'Unknown').slice(0, 100), String(entry.subject || '').slice(0, 100), String(entry.details || '').slice(0, 2000), String(entry.categoryKey || 'other'), String(entry.status || 'creating'), now, now, now);
    return this.getTicket(guildId, Number(result.lastInsertRowid));
  }

  getTicket(guildId, id) {
    return this.db.prepare('SELECT * FROM tickets WHERE guild_id = ? AND id = ?').get(String(guildId), Number(id)) || null;
  }

  getTicketByChannel(guildId, channelId) {
    return this.db.prepare('SELECT * FROM tickets WHERE guild_id = ? AND channel_id = ?').get(String(guildId), String(channelId)) || null;
  }

  updateTicket(guildId, id, patch = {}) {
    const columns = {
      channelId: 'channel_id', openerName: 'opener_name', subject: 'subject', details: 'details', categoryKey: 'category_key',
      status: 'status', claimedBy: 'claimed_by', closeReason: 'close_reason', closedAt: 'closed_at',
      lastActivityAt: 'last_activity_at',
    };
    const updates = Object.entries(patch).filter(([key]) => columns[key]).map(([key, value]) => [columns[key], value]);
    if (!updates.length) return this.getTicket(guildId, id);
    const sets = updates.map(([column]) => `${column} = ?`);
    sets.push('updated_at = ?');
    this.db.prepare(`UPDATE tickets SET ${sets.join(', ')} WHERE guild_id = ? AND id = ?`)
      .run(...updates.map(([, value]) => value), Date.now(), String(guildId), Number(id));
    return this.getTicket(guildId, id);
  }

  countOpenTickets(guildId, openerId) {
    return this.db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE guild_id = ? AND opener_id = ? AND status IN ('open', 'creating')")
      .get(String(guildId), String(openerId)).count;
  }

  listTickets(guildId, status = null, limit = 25) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 25));
    return status
      ? this.db.prepare('SELECT * FROM tickets WHERE guild_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?').all(String(guildId), String(status), safeLimit)
      : this.db.prepare('SELECT * FROM tickets WHERE guild_id = ? ORDER BY created_at DESC LIMIT ?').all(String(guildId), safeLimit);
  }

  touchTicket(guildId, channelId, at = Date.now()) {
    const result = this.db.prepare("UPDATE tickets SET last_activity_at = ?, updated_at = ? WHERE guild_id = ? AND channel_id = ? AND status = 'open'")
      .run(Number(at) || Date.now(), Number(at) || Date.now(), String(guildId), String(channelId));
    return result.changes > 0;
  }

  addTicketParticipant(guildId, ticketId, userId, addedBy) {
    const ticket = this.getTicket(guildId, ticketId);
    if (!ticket) return false;
    const result = this.db.prepare('INSERT OR REPLACE INTO ticket_participants (ticket_id, user_id, added_by, created_at) VALUES (?, ?, ?, ?)')
      .run(Number(ticketId), String(userId), String(addedBy), Date.now());
    return result.changes > 0;
  }

  removeTicketParticipant(guildId, ticketId, userId) {
    if (!this.getTicket(guildId, ticketId)) return false;
    return this.db.prepare('DELETE FROM ticket_participants WHERE ticket_id = ? AND user_id = ?').run(Number(ticketId), String(userId)).changes > 0;
  }

  listTicketParticipants(guildId, ticketId) {
    if (!this.getTicket(guildId, ticketId)) return [];
    return this.db.prepare('SELECT * FROM ticket_participants WHERE ticket_id = ? ORDER BY created_at ASC').all(Number(ticketId));
  }

  // --------------------------------------------------- v1.9 giveaways

  _giveawayRow(row) {
    if (!row) return null;
    let winnerIds = [];
    try {
      winnerIds = JSON.parse(row.winner_ids || '[]');
    } catch {
      winnerIds = [];
    }
    return {
      id: Number(row.id),
      guild_id: row.guild_id,
      channel_id: row.channel_id,
      message_id: row.message_id,
      host_id: row.host_id,
      prize: row.prize,
      winners: Number(row.winners) || 1,
      ends_at: Number(row.ends_at) || 0,
      required_role: row.required_role || null,
      required_days: Number(row.required_days) || 0,
      status: row.status || 'active',
      created_at: Number(row.created_at) || 0,
      ended_at: row.ended_at ? Number(row.ended_at) : null,
      winner_ids: Array.isArray(winnerIds) ? winnerIds.map(String) : [],
    };
  }

  createGiveaway(guildId, entry = {}) {
    const info = this.db
      .prepare(
        `INSERT INTO giveaways (guild_id, channel_id, message_id, host_id, prize, winners, ends_at, required_role, required_days, status, created_at, ended_at, winner_ids)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        guildId,
        entry.channelId ? String(entry.channelId) : null,
        entry.messageId ? String(entry.messageId) : null,
        entry.hostId ? String(entry.hostId) : null,
        String(entry.prize || '').slice(0, 200),
        Math.max(1, Math.min(50, Number(entry.winners) || 1)),
        Number(entry.endsAt) || 0,
        entry.requiredRole ? String(entry.requiredRole) : null,
        Math.max(0, Number(entry.requiredDays) || 0),
        String(entry.status || 'active'),
        Number(entry.createdAt) || Date.now(),
        entry.endedAt ? Number(entry.endedAt) : null,
        JSON.stringify(Array.isArray(entry.winnerIds) ? entry.winnerIds.map(String) : []),
      );
    return this.getGiveaway(Number(info.lastInsertRowid));
  }

  getGiveaway(id) {
    return this._giveawayRow(this.db.prepare('SELECT * FROM giveaways WHERE id = ?').get(Number(id)));
  }

  updateGiveaway(id, patch = {}) {
    const current = this.getGiveaway(id);
    if (!current) return null;
    const next = { ...current, ...patch };
    this.db
      .prepare(
        `UPDATE giveaways SET
           channel_id = ?, message_id = ?, host_id = ?, prize = ?, winners = ?, ends_at = ?,
           required_role = ?, required_days = ?, status = ?, ended_at = ?, winner_ids = ?
         WHERE id = ?`,
      )
      .run(
        next.channel_id ? String(next.channel_id) : null,
        next.message_id ? String(next.message_id) : null,
        next.host_id ? String(next.host_id) : null,
        String(next.prize || '').slice(0, 200),
        Math.max(1, Math.min(50, Number(next.winners) || 1)),
        Number(next.ends_at) || 0,
        next.required_role ? String(next.required_role) : null,
        Math.max(0, Number(next.required_days) || 0),
        String(next.status || 'active'),
        next.ended_at ? Number(next.ended_at) : null,
        JSON.stringify(Array.isArray(next.winner_ids) ? next.winner_ids.map(String) : []),
        Number(id),
      );
    return this.getGiveaway(id);
  }

  listGiveaways(guildId, status = null) {
    const rows = status
      ? this.db.prepare('SELECT * FROM giveaways WHERE guild_id = ? AND status = ? ORDER BY id DESC').all(guildId, status)
      : this.db.prepare('SELECT * FROM giveaways WHERE guild_id = ? ORDER BY id DESC').all(guildId);
    return rows.map(row => this._giveawayRow(row));
  }

  listAllActiveGiveaways() {
    return this.db
      .prepare("SELECT * FROM giveaways WHERE status = 'active' ORDER BY ends_at ASC")
      .all()
      .map(row => this._giveawayRow(row));
  }

  addGiveawayEntry(giveawayId, userId, username) {
    const info = this.db
      .prepare('INSERT OR IGNORE INTO giveaway_entries (giveaway_id, user_id, username, created_at) VALUES (?, ?, ?, ?)')
      .run(Number(giveawayId), String(userId), username ? String(username).slice(0, 100) : null, Date.now());
    return info.changes > 0;
  }

  removeGiveawayEntry(giveawayId, userId) {
    const info = this.db
      .prepare('DELETE FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?')
      .run(Number(giveawayId), String(userId));
    return info.changes > 0;
  }

  hasGiveawayEntry(giveawayId, userId) {
    const row = this.db
      .prepare('SELECT 1 AS found FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?')
      .get(Number(giveawayId), String(userId));
    return Boolean(row);
  }

  listGiveawayEntries(giveawayId) {
    return this.db
      .prepare('SELECT * FROM giveaway_entries WHERE giveaway_id = ? ORDER BY created_at ASC')
      .all(Number(giveawayId));
  }

  countGiveawayEntries(giveawayId) {
    const row = this.db
      .prepare('SELECT COUNT(*) AS total FROM giveaway_entries WHERE giveaway_id = ?')
      .get(Number(giveawayId));
    return Number(row?.total) || 0;
  }

  // --------------------------------------------------------- v1.9 polls

  _pollRow(row) {
    if (!row) return null;
    let options = [];
    try {
      options = JSON.parse(row.options || '[]');
    } catch {
      options = [];
    }
    return {
      id: Number(row.id),
      guild_id: row.guild_id,
      channel_id: row.channel_id,
      message_id: row.message_id,
      host_id: row.host_id,
      question: row.question,
      options: Array.isArray(options) ? options : [],
      multi: Boolean(row.multi),
      status: row.status || 'open',
      created_at: Number(row.created_at) || 0,
      closed_at: row.closed_at ? Number(row.closed_at) : null,
    };
  }

  createPoll(guildId, entry = {}) {
    const options = Array.isArray(entry.options) ? entry.options.map(opt => String(opt).slice(0, 100)) : [];
    const info = this.db
      .prepare(
        `INSERT INTO polls (guild_id, channel_id, message_id, host_id, question, options, multi, status, created_at, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        guildId,
        entry.channelId ? String(entry.channelId) : null,
        entry.messageId ? String(entry.messageId) : null,
        entry.hostId ? String(entry.hostId) : null,
        String(entry.question || '').slice(0, 200),
        JSON.stringify(options),
        entry.multi ? 1 : 0,
        String(entry.status || 'open'),
        Number(entry.createdAt) || Date.now(),
        entry.closedAt ? Number(entry.closedAt) : null,
      );
    return this.getPoll(Number(info.lastInsertRowid));
  }

  getPoll(id) {
    return this._pollRow(this.db.prepare('SELECT * FROM polls WHERE id = ?').get(Number(id)));
  }

  updatePoll(id, patch = {}) {
    const current = this.getPoll(id);
    if (!current) return null;
    const next = { ...current, ...patch };
    this.db
      .prepare(
        `UPDATE polls SET channel_id = ?, message_id = ?, host_id = ?, question = ?, options = ?, multi = ?, status = ?, closed_at = ?
         WHERE id = ?`,
      )
      .run(
        next.channel_id ? String(next.channel_id) : null,
        next.message_id ? String(next.message_id) : null,
        next.host_id ? String(next.host_id) : null,
        String(next.question || '').slice(0, 200),
        JSON.stringify(Array.isArray(next.options) ? next.options : []),
        next.multi ? 1 : 0,
        String(next.status || 'open'),
        next.closed_at ? Number(next.closed_at) : null,
        Number(id),
      );
    return this.getPoll(id);
  }

  listPolls(guildId, status = null) {
    const rows = status
      ? this.db.prepare('SELECT * FROM polls WHERE guild_id = ? AND status = ? ORDER BY id DESC').all(guildId, status)
      : this.db.prepare('SELECT * FROM polls WHERE guild_id = ? ORDER BY id DESC').all(guildId);
    return rows.map(row => this._pollRow(row));
  }

  setPollVote(pollId, userId, optionIndex) {
    this.db
      .prepare(
        `INSERT INTO poll_votes (poll_id, user_id, option_index, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(poll_id, user_id) DO UPDATE SET option_index = excluded.option_index, created_at = excluded.created_at`,
      )
      .run(Number(pollId), String(userId), Number(optionIndex), Date.now());
    return true;
  }

  clearPollVote(pollId, userId) {
    const info = this.db
      .prepare('DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?')
      .run(Number(pollId), String(userId));
    return info.changes > 0;
  }

  getPollVote(pollId, userId) {
    return (
      this.db
        .prepare('SELECT * FROM poll_votes WHERE poll_id = ? AND user_id = ?')
        .get(Number(pollId), String(userId)) || null
    );
  }

  listPollVotes(pollId) {
    return this.db.prepare('SELECT * FROM poll_votes WHERE poll_id = ? ORDER BY created_at ASC').all(Number(pollId));
  }

  // ----------------------------------------------------- v1.9 reminders

  _reminderRow(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      guild_id: row.guild_id,
      channel_id: row.channel_id,
      user_id: row.user_id,
      text: row.text,
      remind_at: Number(row.remind_at) || 0,
      status: row.status || 'pending',
      created_at: Number(row.created_at) || 0,
      sent_at: row.sent_at ? Number(row.sent_at) : null,
    };
  }

  createReminder(guildId, entry = {}) {
    const info = this.db
      .prepare(
        `INSERT INTO reminders (guild_id, channel_id, user_id, text, remind_at, status, created_at, sent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        guildId,
        entry.channelId ? String(entry.channelId) : null,
        entry.userId ? String(entry.userId) : null,
        String(entry.text || '').slice(0, 400),
        Number(entry.remindAt) || 0,
        String(entry.status || 'pending'),
        Number(entry.createdAt) || Date.now(),
        entry.sentAt ? Number(entry.sentAt) : null,
      );
    return this.getReminder(Number(info.lastInsertRowid));
  }

  getReminder(id) {
    return this._reminderRow(this.db.prepare('SELECT * FROM reminders WHERE id = ?').get(Number(id)));
  }

  updateReminder(id, patch = {}) {
    const current = this.getReminder(id);
    if (!current) return null;
    const next = { ...current, ...patch };
    this.db
      .prepare('UPDATE reminders SET channel_id = ?, user_id = ?, text = ?, remind_at = ?, status = ?, sent_at = ? WHERE id = ?')
      .run(
        next.channel_id ? String(next.channel_id) : null,
        next.user_id ? String(next.user_id) : null,
        String(next.text || '').slice(0, 400),
        Number(next.remind_at) || 0,
        String(next.status || 'pending'),
        next.sent_at ? Number(next.sent_at) : null,
        Number(id),
      );
    return this.getReminder(id);
  }

  listReminders(guildId, userId = null) {
    const rows = userId
      ? this.db
        .prepare("SELECT * FROM reminders WHERE guild_id = ? AND user_id = ? AND status = 'pending' ORDER BY remind_at ASC")
        .all(guildId, String(userId))
      : this.db
        .prepare("SELECT * FROM reminders WHERE guild_id = ? AND status = 'pending' ORDER BY remind_at ASC")
        .all(guildId);
    return rows.map(row => this._reminderRow(row));
  }

  listAllPendingReminders() {
    return this.db
      .prepare("SELECT * FROM reminders WHERE status = 'pending' ORDER BY remind_at ASC")
      .all()
      .map(row => this._reminderRow(row));
  }

  cancelReminder(guildId, userId, id) {
    const info = this.db
      .prepare("UPDATE reminders SET status = 'cancelled' WHERE id = ? AND guild_id = ? AND user_id = ? AND status = 'pending'")
      .run(Number(id), guildId, String(userId));
    return info.changes > 0;
  }

  // --------------------------------------------------- v2.0 partnerships

  _partnerRow(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      owner_guild_id: row.owner_guild_id,
      partner_guild_id: row.partner_guild_id,
      partner_name: row.partner_name,
      invite_url: row.invite_url || null,
      channel_id: row.channel_id || null,
      message_id: row.message_id || null,
      status: row.status || 'active',
      created_at: Number(row.created_at) || 0,
      ended_at: row.ended_at ? Number(row.ended_at) : null,
      created_by: row.created_by || null,
    };
  }

  createPartner(ownerGuildId, entry = {}) {
    const info = this.db
      .prepare(
        `INSERT INTO partners (owner_guild_id, partner_guild_id, partner_name, invite_url, channel_id, message_id, status, created_at, ended_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ownerGuildId,
        String(entry.partnerGuildId || ''),
        String(entry.partnerName || 'Partner Server').slice(0, 100),
        entry.inviteUrl ? String(entry.inviteUrl).slice(0, 200) : null,
        entry.channelId ? String(entry.channelId) : null,
        entry.messageId ? String(entry.messageId) : null,
        String(entry.status || 'active'),
        Number(entry.createdAt) || Date.now(),
        entry.endedAt ? Number(entry.endedAt) : null,
        entry.createdBy ? String(entry.createdBy) : null,
      );
    return this.getPartner(Number(info.lastInsertRowid));
  }

  getPartner(id) {
    return this._partnerRow(this.db.prepare('SELECT * FROM partners WHERE id = ?').get(Number(id)));
  }

  findPartner(ownerGuildId, partnerGuildId) {
    return this._partnerRow(
      this.db
        .prepare("SELECT * FROM partners WHERE owner_guild_id = ? AND partner_guild_id = ? AND status = 'active'")
        .get(ownerGuildId, String(partnerGuildId)),
    );
  }

  updatePartner(id, patch = {}) {
    const current = this.getPartner(id);
    if (!current) return null;
    const next = { ...current, ...patch };
    this.db
      .prepare(
        `UPDATE partners SET partner_guild_id = ?, partner_name = ?, invite_url = ?, channel_id = ?, message_id = ?,
           status = ?, ended_at = ?, created_by = ?
         WHERE id = ?`,
      )
      .run(
        String(next.partner_guild_id || ''),
        String(next.partner_name || 'Partner Server').slice(0, 100),
        next.invite_url ? String(next.invite_url).slice(0, 200) : null,
        next.channel_id ? String(next.channel_id) : null,
        next.message_id ? String(next.message_id) : null,
        String(next.status || 'active'),
        next.ended_at ? Number(next.ended_at) : null,
        next.created_by ? String(next.created_by) : null,
        Number(id),
      );
    return this.getPartner(id);
  }

  listPartners(ownerGuildId, status = null) {
    const rows = status
      ? this.db.prepare('SELECT * FROM partners WHERE owner_guild_id = ? AND status = ? ORDER BY id DESC').all(ownerGuildId, status)
      : this.db.prepare('SELECT * FROM partners WHERE owner_guild_id = ? ORDER BY id DESC').all(ownerGuildId);
    return rows.map(row => this._partnerRow(row));
  }

  removePartner(id) {
    const info = this.db.prepare('DELETE FROM partners WHERE id = ?').run(Number(id));
    return info.changes > 0;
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
    store.dbPath = dbPath;
    log.info('SQLite database ready', { path: dbPath });
    if (config?.nodeEnv === 'production' && !dbPath.startsWith('/data/')) {
      log.warn('SQLite is not under /data. If your hosting filesystem is ephemeral, settings and server templates will be lost on redeploy; attach a persistent volume at /data or set DATABASE_PATH to its mount.');
    }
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

function getDatabaseStatus() {
  if (!store) return { initialized: false, persistent: false, path: null };
  return {
    initialized: true,
    persistent: Boolean(store.persistent),
    path: store.dbPath || null,
    volumeLikely: typeof store.dbPath === 'string' && store.dbPath.startsWith('/data/'),
  };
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

function getTrapStats(guildId) {
  return safeDb(
    db => db.getTrapStats(guildId),
    { guild_id: guildId, bans: 0, kicks: 0, messages: 0, failed: 0, updated_at: 0 },
  );
}

function bumpTrapStats(guildId, deltas = {}) {
  return safeDb(
    db => db.bumpTrapStats(guildId, deltas),
    { guild_id: guildId, bans: 0, kicks: 0, messages: 0, failed: 0, updated_at: 0 },
  );
}

function resetTrapStats(guildId) {
  return safeDb(
    db => {
      db.resetTrapStats(guildId);
      return true;
    },
    false,
  );
}

function addTrapLog(guildId, entry = {}) {
  return safeDb(db => db.addTrapLog(guildId, entry), null);
}

function listTrapLog(guildId, limit = 5) {
  return safeDb(db => db.listTrapLog(guildId, limit), []);
}

function clearTrapLog(guildId) {
  return safeDb(
    db => {
      db.clearTrapLog(guildId);
      return true;
    },
    false,
  );
}

function recordFastWin(guildId, userId, username, reactionMs) {
  return safeDb(db => db.recordFastWin(guildId, userId, username, reactionMs), null);
}

function getFastScore(guildId, userId) {
  return safeDb(db => db.getFastScore(guildId, userId), null);
}

function listFastScores(guildId, limit = 10) {
  return safeDb(db => db.listFastScores(guildId, limit), []);
}

function getSetting(guildId, key, fallback = null) { return safeDb(db => db.getSetting(guildId, key, fallback), fallback); }
function setSetting(guildId, key, value) { return safeDb(db => { db.setSetting(guildId, key, value); return true; }, false); }
function deleteSetting(guildId, key) { return safeDb(db => db.deleteSetting(guildId, key), false); }
function createTicket(guildId, entry = {}) { return safeDb(db => db.createTicket(guildId, entry), null); }
function getTicket(guildId, id) { return safeDb(db => db.getTicket(guildId, id), null); }
function getTicketByChannel(guildId, channelId) { return safeDb(db => db.getTicketByChannel(guildId, channelId), null); }
function updateTicket(guildId, id, patch = {}) { return safeDb(db => db.updateTicket(guildId, id, patch), null); }
function countOpenTickets(guildId, openerId) { return safeDb(db => db.countOpenTickets(guildId, openerId), 0); }
function listTickets(guildId, status = null, limit = 25) { return safeDb(db => db.listTickets(guildId, status, limit), []); }
function touchTicket(guildId, channelId, at) { return safeDb(db => db.touchTicket(guildId, channelId, at), false); }
function addTicketParticipant(guildId, ticketId, userId, addedBy) { return safeDb(db => db.addTicketParticipant(guildId, ticketId, userId, addedBy), false); }
function removeTicketParticipant(guildId, ticketId, userId) { return safeDb(db => db.removeTicketParticipant(guildId, ticketId, userId), false); }
function listTicketParticipants(guildId, ticketId) { return safeDb(db => db.listTicketParticipants(guildId, ticketId), []); }

// ------------------------------------------------ v1.9 convenience wrappers

function createGiveaway(guildId, entry) {
  return safeDb(db => db.createGiveaway(guildId, entry), null);
}

function getGiveaway(id) {
  return safeDb(db => db.getGiveaway(id), null);
}

function updateGiveaway(id, patch) {
  return safeDb(db => db.updateGiveaway(id, patch), null);
}

function listGiveaways(guildId, status = null) {
  return safeDb(db => db.listGiveaways(guildId, status), []);
}

function listAllActiveGiveaways() {
  return safeDb(db => db.listAllActiveGiveaways(), []);
}

function addGiveawayEntry(giveawayId, userId, username) {
  return safeDb(db => db.addGiveawayEntry(giveawayId, userId, username), false);
}

function removeGiveawayEntry(giveawayId, userId) {
  return safeDb(db => db.removeGiveawayEntry(giveawayId, userId), false);
}

function hasGiveawayEntry(giveawayId, userId) {
  return safeDb(db => db.hasGiveawayEntry(giveawayId, userId), false);
}

function listGiveawayEntries(giveawayId) {
  return safeDb(db => db.listGiveawayEntries(giveawayId), []);
}

function countGiveawayEntries(giveawayId) {
  return safeDb(db => db.countGiveawayEntries(giveawayId), 0);
}

function createPoll(guildId, entry) {
  return safeDb(db => db.createPoll(guildId, entry), null);
}

function getPoll(id) {
  return safeDb(db => db.getPoll(id), null);
}

function updatePoll(id, patch) {
  return safeDb(db => db.updatePoll(id, patch), null);
}

function listPolls(guildId, status = null) {
  return safeDb(db => db.listPolls(guildId, status), []);
}

function setPollVote(pollId, userId, optionIndex) {
  return safeDb(db => db.setPollVote(pollId, userId, optionIndex), false);
}

function clearPollVote(pollId, userId) {
  return safeDb(db => db.clearPollVote(pollId, userId), false);
}

function getPollVote(pollId, userId) {
  return safeDb(db => db.getPollVote(pollId, userId), null);
}

function listPollVotes(pollId) {
  return safeDb(db => db.listPollVotes(pollId), []);
}

function createReminder(guildId, entry) {
  return safeDb(db => db.createReminder(guildId, entry), null);
}

function getReminder(id) {
  return safeDb(db => db.getReminder(id), null);
}

function updateReminder(id, patch) {
  return safeDb(db => db.updateReminder(id, patch), null);
}

function listReminders(guildId, userId = null) {
  return safeDb(db => db.listReminders(guildId, userId), []);
}

function listAllPendingReminders() {
  return safeDb(db => db.listAllPendingReminders(), []);
}

function cancelReminder(guildId, userId, id) {
  return safeDb(db => db.cancelReminder(guildId, userId, id), false);
}

// ------------------------------------------------ v2.0 partnership wrappers

function createPartner(ownerGuildId, entry) {
  return safeDb(db => db.createPartner(ownerGuildId, entry), null);
}

function getPartner(id) {
  return safeDb(db => db.getPartner(id), null);
}

function findPartner(ownerGuildId, partnerGuildId) {
  return safeDb(db => db.findPartner(ownerGuildId, partnerGuildId), null);
}

function updatePartner(id, patch) {
  return safeDb(db => db.updatePartner(id, patch), null);
}

function listPartners(ownerGuildId, status = null) {
  return safeDb(db => db.listPartners(ownerGuildId, status), []);
}

function removePartner(id) {
  return safeDb(db => db.removePartner(id), false);
}

module.exports = {
  initDatabase,
  getDatabase,
  getDatabaseStatus,
  closeDatabase,
  safeDb,
  getSetting,
  setSetting,
  deleteSetting,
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
  getTrapStats,
  bumpTrapStats,
  resetTrapStats,
  addTrapLog,
  listTrapLog,
  clearTrapLog,
  recordFastWin,
  getFastScore,
  listFastScores,
  createTicket,
  getTicket,
  getTicketByChannel,
  updateTicket,
  countOpenTickets,
  listTickets,
  touchTicket,
  addTicketParticipant,
  removeTicketParticipant,
  listTicketParticipants,
  // v1.9
  createGiveaway,
  getGiveaway,
  updateGiveaway,
  listGiveaways,
  listAllActiveGiveaways,
  addGiveawayEntry,
  removeGiveawayEntry,
  hasGiveawayEntry,
  listGiveawayEntries,
  countGiveawayEntries,
  createPoll,
  getPoll,
  updatePoll,
  listPolls,
  setPollVote,
  clearPollVote,
  getPollVote,
  listPollVotes,
  createReminder,
  getReminder,
  updateReminder,
  listReminders,
  listAllPendingReminders,
  cancelReminder,
  // v2.0
  createPartner,
  getPartner,
  findPartner,
  updatePartner,
  listPartners,
  removePartner,
};
