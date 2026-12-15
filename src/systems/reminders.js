'use strict';

/**
 * DockeDock reminders (v1.9).
 *
 * `.remind <duration> <text>` — the member is reminded in the same channel
 * when the duration passes. `.remind list` shows pending reminders and
 * `.remind cancel <id>` removes one. Reminders live in SQLite (`reminders`)
 * so a restart never loses them; a watcher checks every 15 seconds (and once
 * shortly after startup).
 *
 * Delivery: the reminder is sent as a card in the original channel mentioning
 * the member with a short ping (the reminder is useless without a ping), and
 * the stored reminder is marked `sent`. When the bot cannot post in the
 * channel it tries a direct message, and marks the reminder `failed` when
 * neither works.
 */

const { createLogger } = require('../utils/logger');
const { UserError, friendlyDiscordError } = require('../utils/errors');
const { card, escapeText, kvLines, payloadFromCard } = require('../utils/ui');
const { parseDuration } = require('../utils/parse');
const {
  createReminder,
  getReminder,
  updateReminder,
  listReminders,
  listAllPendingReminders,
  cancelReminder,
} = require('../utils/db');
const { fullTimestamp, relativeTimestamp } = require('../utils/time');

const log = createLogger('Reminders');

const WATCHER_INTERVAL_MS = 15 * 1000;
const MIN_DURATION_SECONDS = 10;
const MAX_DURATION_SECONDS = 365 * 24 * 60 * 60; // 1 year
const MAX_REMINDERS_PER_USER = 20;
const MAX_TEXT_LENGTH = 300;

let watcherTimer = null;

/** Validate `.remind` arguments. Returns `{ seconds, text }` or throws. */
function parseRemindArgs(rawArgs) {
  const tokens = String(rawArgs ?? '').trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) {
    throw new UserError(
      'Give a duration and what to remind you about.\n\n**Usage**\n`.remind 10m Check the tickets`',
    );
  }
  const seconds = parseDuration(tokens[0]);
  if (seconds === null || seconds < MIN_DURATION_SECONDS || seconds > MAX_DURATION_SECONDS) {
    throw new UserError(
      'Enter a duration between **10 seconds** and **1 year**, for example `10m`, `2h` or `1d`.\n\n**Usage**\n`.remind 10m Check the tickets`',
    );
  }
  const text = tokens.slice(1).join(' ').replace(/\s+/g, ' ').trim();
  if (!text) throw new UserError('Say what I should remind you about.');
  if (text.length > MAX_TEXT_LENGTH) {
    throw new UserError(`The reminder text can be at most ${MAX_TEXT_LENGTH} characters long.`);
  }
  return { seconds, text };
}

/** Public reminder card delivered when the time is up. */
function buildReminderCard(reminder) {
  const gid = reminder.guild_id || null;
  return card({
    type: 'info',
    title: 'Docke Reminder',
    icon: 'clock',
    iconGuild: gid,
    body: `> <@${reminder.user_id}> your reminder is due.`,
    blocks: [
      kvLines([
        ['Reminder', escapeText(reminder.text, MAX_TEXT_LENGTH)],
        ['Set', reminder.created_at ? `${fullTimestamp(reminder.created_at)} (${relativeTimestamp(reminder.created_at)})` : 'Unknown'],
        ['Due', fullTimestamp(reminder.remind_at)],
      ]),
    ],
    timestamp: true,
  });
}

/** Confirmation card for `.remind <duration> <text>`. */
function buildReminderCreatedCard(reminder) {
  return card({
    type: 'success',
    title: 'Docke Set Reminder',
    icon: 'clock',
    iconGuild: reminder.guild_id || null,
    body: `> I will remind you <t:${Math.floor(reminder.remind_at / 1000)}:R> in <#${reminder.channel_id}>.`,
    blocks: [
      kvLines([
        ['Reminder ID', `\`${reminder.id}\``],
        ['Reminder', escapeText(reminder.text, MAX_TEXT_LENGTH)],
        ['Channel', reminder.channel_id ? `<#${reminder.channel_id}>` : 'Unknown'],
        ['Due', `${fullTimestamp(reminder.remind_at)} (${relativeTimestamp(reminder.remind_at)})`],
      ]),
    ],
    timestamp: true,
  });
}

/** List card for `.remind list`. */
function buildReminderListCard(guildId, reminders) {
  if (!reminders.length) {
    return card({
      type: 'info',
      title: 'Docke Reminders',
      icon: 'clock',
      iconGuild: guildId,
      body: '> You have no pending reminders in this server. Create one with `.remind 10m Check the tickets`.',
      timestamp: true,
    });
  }
  const lines = reminders.map(reminder =>
    `- **#${reminder.id}** — ${escapeText(reminder.text, 120)} • <t:${Math.floor(reminder.remind_at / 1000)}:R> in <#${reminder.channel_id}>`,
  );
  return card({
    type: 'info',
    title: 'Docke Reminders',
    icon: 'clock',
    iconGuild: guildId,
    body: `> You have **${reminders.length}** pending reminder(s) in this server.`,
    blocks: [lines.join('\n'), '-# `.remind cancel <id>` removes one.'],
    timestamp: true,
  });
}

/**
 * Deliver every reminder whose time arrived. Returns the list of reminders
 * that were handled (sent or failed). Never throws.
 */
async function processDueReminders(client) {
  if (!client) return [];
  const due = listAllPendingReminders() || [];
  const now = Date.now();
  const handled = [];
  for (const reminder of due) {
    if (Number(reminder.remind_at) > now) continue;
    let delivered = false;
    let failure = null;

    const guild = client.guilds?.cache?.get?.(reminder.guild_id) || null;
    let channel = guild?.channels?.cache?.get?.(reminder.channel_id) || null;
    if (!channel && guild && reminder.channel_id && typeof guild.channels?.fetch === 'function') {
      try {
        // eslint-disable-next-line no-await-in-loop
        channel = await guild.channels.fetch(reminder.channel_id);
      } catch {
        channel = null;
      }
    }
    if (channel && typeof channel.send === 'function') {
      try {
        // The reminder must be able to ping its owner, so this single send
        // carries an explicit user mention.
        const payload = payloadFromCard(buildReminderCard(reminder));
        payload.allowedMentions = { parse: [], users: [reminder.user_id], roles: [], repliedUser: false };
        // eslint-disable-next-line no-await-in-loop
        await channel.send(payload);
        delivered = true;
      } catch (error) {
        failure = friendlyDiscordError(error);
      }
    } else {
      failure = 'The reminder channel is no longer available.';
    }

    if (!delivered) {
      // Fall back to a direct message.
      try {
        const user = client.users?.cache?.get?.(reminder.user_id) || (typeof client.users?.fetch === 'function'
          ? await client.users.fetch(reminder.user_id)
          : null);
        if (user && typeof user.send === 'function') {
          // eslint-disable-next-line no-await-in-loop
          await user.send(payloadFromCard(buildReminderCard(reminder)));
          delivered = true;
        }
      } catch (error) {
        failure = failure || friendlyDiscordError(error);
      }
    }

    updateReminder(reminder.id, {
      status: delivered ? 'sent' : 'failed',
      sent_at: Date.now(),
    });
    if (!delivered) log.debug('Reminder could not be delivered', { id: reminder.id, failure });
    handled.push({ reminder, delivered, failure });
  }
  return handled;
}

function startReminderWatcher(client) {
  if (watcherTimer) clearInterval(watcherTimer);
  watcherTimer = setInterval(() => {
    processDueReminders(client).catch(error => log.warn('Reminder watcher failed', error));
  }, WATCHER_INTERVAL_MS);
  if (typeof watcherTimer.unref === 'function') watcherTimer.unref();
  const startup = setTimeout(() => {
    processDueReminders(client).catch(() => {});
  }, 6 * 1000);
  if (typeof startup.unref === 'function') startup.unref();
  return watcherTimer;
}

/** `.remind <duration> <text>` */
async function createReminderFromCommand(ctx, parsed) {
  const { guild, member, channel } = ctx;
  const existing = listReminders(guild.id, member.id);
  if (existing.length >= MAX_REMINDERS_PER_USER) {
    throw new UserError(
      `You already have **${MAX_REMINDERS_PER_USER}** pending reminders in this server. Cancel one with \`.remind cancel <id>\` first.`,
    );
  }
  const remindAt = Date.now() + parsed.seconds * 1000;
  const reminder = createReminder(guild.id, {
    channelId: channel?.id || null,
    userId: member.id,
    text: parsed.text,
    remindAt,
  });
  if (!reminder) throw new UserError('The reminder could not be saved. Try again in a moment.');
  return reminder;
}

/** `.remind list` */
async function listUserReminders(ctx) {
  return listReminders(ctx.guild.id, ctx.member.id);
}

/** `.remind cancel <id>` — returns true when a reminder was removed. */
async function cancelUserReminder(ctx, id) {
  const reminder = getReminder(id);
  if (!reminder || reminder.guild_id !== ctx.guild.id || reminder.user_id !== ctx.member.id) {
    throw new UserError('That reminder could not be found. Use `.remind list` to see your reminder IDs.');
  }
  if (reminder.status !== 'pending') {
    throw new UserError('That reminder is no longer pending.');
  }
  return cancelReminder(ctx.guild.id, ctx.member.id, reminder.id);
}

module.exports = {
  WATCHER_INTERVAL_MS,
  MIN_DURATION_SECONDS,
  MAX_DURATION_SECONDS,
  MAX_REMINDERS_PER_USER,
  parseRemindArgs,
  buildReminderCard,
  buildReminderCreatedCard,
  buildReminderListCard,
  createReminderFromCommand,
  listUserReminders,
  cancelUserReminder,
  processDueReminders,
  startReminderWatcher,
};
