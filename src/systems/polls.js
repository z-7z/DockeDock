'use strict';

/**
 * DockeDock polls (v1.9).
 *
 * "نظام اختيارات عام" — a public, Discord-native poll system:
 *
 *   - `.pull create <question> | <option 1> | <option 2> | ...` posts a poll
 *     card in the current channel (2–10 options, an optional `#channel` first).
 *   - The card carries a **dropdown** with every option; picking an option
 *     records or changes the member's vote and redraws the card with the vote
 *     bars, counts and percentages, so everyone sees the live result.
 *   - `.pull list` lists open polls, `.pull results <id>` shows the tally,
 *     `.pull close <id>` ends a poll (author or Manage Messages).
 *   - Votes persist in SQLite (`polls` + `poll_votes`), one vote per member.
 *
 * The card is public: the tally is visible to everyone in the channel.
 */

const { PermissionFlagsBits } = require('discord.js');
const { createLogger } = require('../utils/logger');
const { UserError, friendlyDiscordError } = require('../utils/errors');
const {
  card,
  escapeText,
  kvLines,
  actionRow,
  button,
  select,
  payloadFromCard,
} = require('../utils/ui');
const { icon } = require('../utils/icons');
const { ackComponent, finishReply } = require('../utils/interact');
const { registerNamespace } = require('./interactions');
const { logEvent, kvBlock, userLine } = require('./modlog');
const { hasPermission } = require('../utils/discord');
const {
  createPoll,
  getPoll,
  updatePoll,
  listPolls,
  setPollVote,
  clearPollVote,
  getPollVote,
  listPollVotes,
} = require('../utils/db');
const { fullTimestamp, relativeTimestamp } = require('../utils/time');

const log = createLogger('Poll');

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 10;
const MAX_QUESTION_LENGTH = 200;
const MAX_OPTION_LENGTH = 100;
const BAR_WIDTH = 14;

// ------------------------------------------------------------------ parsing

/**
 * Parse `.pull create` arguments.
 *
 * Accepts an optional leading channel (`#channel`) followed by the question
 * and the options separated by `|` (or by `,` when no `|` is present):
 *
 *   `.pull create Best game? | Minecraft | Terraria | Roblox`
 *   `.pull create #polls Tea or coffee? | Tea | Coffee`
 */
function parsePollArgs(rawArgs) {
  const text = String(rawArgs ?? '').trim();
  let channelId = null;
  let rest = text;
  const channelMatch = rest.match(/^<#(\d{15,25})>\s*/);
  if (channelMatch) {
    channelId = channelMatch[1];
    rest = rest.slice(channelMatch[0].length).trim();
  }
  const separator = rest.includes('|') ? '|' : null;
  const parts = separator
    ? rest.split('|').map(part => part.trim()).filter(Boolean)
    : rest.split(',').map(part => part.trim()).filter(Boolean);
  const [question, ...options] = parts;
  return {
    channelId,
    question: question || '',
    options,
  };
}

/** Validate a poll definition. Returns clean values or throws a UserError. */
function validatePoll({ question, options }) {
  const cleanQuestion = String(question || '').replace(/\s+/g, ' ').trim();
  if (!cleanQuestion) {
    throw new UserError(
      'Give the poll a question and its options.\n\n**Usage**\n`.pull create <question> | <option> | <option>`',
    );
  }
  if (cleanQuestion.length > MAX_QUESTION_LENGTH) {
    throw new UserError(`The question can be at most ${MAX_QUESTION_LENGTH} characters long.`);
  }
  const cleanOptions = (options || [])
    .map(opt => String(opt || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map(opt => (opt.length > MAX_OPTION_LENGTH ? opt.slice(0, MAX_OPTION_LENGTH) : opt));
  if (cleanOptions.length < MIN_OPTIONS) {
    throw new UserError(
      `A poll needs at least **${MIN_OPTIONS}** options separated by \`|\`.\n\n**Usage**\n\`.pull create <question> | <option> | <option>\``,
    );
  }
  if (cleanOptions.length > MAX_OPTIONS) {
    throw new UserError(`A poll can have at most **${MAX_OPTIONS}** options.`);
  }
  return { question: cleanQuestion, options: cleanOptions };
}

// ------------------------------------------------------------------ rendering

function bar(count, total) {
  if (!total) return '';
  const filled = Math.max(0, Math.min(BAR_WIDTH, Math.round((count / total) * BAR_WIDTH)));
  return `\`${'█'.repeat(filled)}${'░'.repeat(BAR_WIDTH - filled)}\``;
}

/** Tally of the votes: `{ total, counts, byUser }`. */
function tally(poll, votes) {
  const counts = poll.options.map(() => 0);
  const byUser = new Map();
  for (const vote of votes || []) {
    const index = Number(vote.option_index);
    if (!Number.isInteger(index) || index < 0 || index >= counts.length) continue;
    counts[index] += 1;
    byUser.set(String(vote.user_id), index);
  }
  const total = counts.reduce((sum, n) => sum + n, 0);
  return { total, counts, byUser };
}

/** The public poll card, with live bars and a dropdown while open. */
function buildPollCard(poll, options = {}) {
  const votes = typeof options.votes !== 'undefined' ? options.votes : listPollVotes(poll.id);
  const { total, counts } = tally(poll, votes);
  const open = poll.status === 'open';
  const gid = poll.guild_id || null;
  const stats = icon('stats', gid);

  const lines = poll.options.map((option, index) => {
    const count = counts[index] || 0;
    const percent = total ? Math.round((count / total) * 100) : 0;
    const leader = open ? '' : total && count === Math.max(...counts) ? ' • leading' : '';
    return `**${index + 1}. ${escapeText(option, MAX_OPTION_LENGTH)}**${leader}\n${bar(count, total)} ${count} vote${count === 1 ? '' : 's'} (${percent}%)`;
  });

  const blocks = [
    `## ${escapeText(poll.question, MAX_QUESTION_LENGTH)}`,
    `${stats ? `${stats} ` : ''}${lines.join('\n\n')}`,
    kvLines([
      ['Total Votes', `${total}`],
      ['Status', open ? 'Open' : 'Closed'],
      ['Created By', poll.host_id ? `<@${poll.host_id}>` : 'Unknown'],
      ['Created', poll.created_at ? `${fullTimestamp(poll.created_at)} (${relativeTimestamp(poll.created_at)})` : 'Unknown'],
    ]),
  ];
  if (options.notice) blocks.splice(1, 0, `> ${options.notice}`);

  const rows = [];
  if (open) {
    rows.push(
      actionRow(
        select({
          id: `pull:vote:${poll.id}`,
          placeholder: 'Choose your option',
          options: poll.options.map((option, index) => ({
            label: escapeText(option, 100),
            value: `${poll.id}:${index}`,
            description: `${counts[index] || 0} vote(s) so far`,
            emoji: icon('fun', gid) || undefined,
          })),
        }),
      ),
    );
  }

  return card({
    type: open ? 'info' : 'neutral',
    title: open ? 'Docke Poll' : 'Docke Poll Closed',
    icon: 'stats',
    iconGuild: gid,
    blocks,
    rows,
    timestamp: true,
  });
}

/** Small card used by `.pull list` and `.pull results`. */
function buildPollListCard(guild, polls, options = {}) {
  const gid = guild?.id || null;
  if (!polls.length) {
    return card({
      type: 'info',
      title: 'Docke Polls',
      icon: 'stats',
      iconGuild: gid,
      body: '> There are no polls in this server yet. Start one with `.pull create Question? | Option A | Option B`.',
      timestamp: true,
    });
  }
  const lines = polls.slice(0, 10).map(poll => {
    const votes = listPollVotes(poll.id);
    const { total, counts } = tally(poll, votes);
    const top = counts.indexOf(Math.max(...counts));
    const winner = votes.length ? ` — leading: **${escapeText(poll.options[top] || 'Unknown', 60)}**` : '';
    return `- **#${poll.id}** — ${escapeText(poll.question, 120)} (${total} vote${total === 1 ? '' : 's'}, ${poll.status})${winner}`;
  });
  return card({
    type: 'info',
    title: 'Docke Polls',
    icon: 'stats',
    iconGuild: gid,
    body: `> **${polls.length}** poll(s) in this server${options.showAll ? '' : ' (open)'}.`,
    blocks: [lines.join('\n'), '-# `.pull results <id>` shows a poll again • `.pull close <id>` ends it.'],
    timestamp: true,
  });
}

// ------------------------------------------------------------------ commands

async function replyCard(ctx, built) {
  return ctx.reply(built);
}

/** `.pull create ...` — create a public poll and post its card. */
async function handleCreate(ctx) {
  const { guild, member, rawArgs } = ctx;
  const parsed = parsePollArgs(rawArgs.replace(/^\s*create\s+/i, ''));
  const { question, options } = validatePoll(parsed);

  let channel = ctx.channel || null;
  if (parsed.channelId) {
    channel = guild.channels?.cache?.get?.(parsed.channelId) || null;
    if (!channel && typeof guild.channels?.fetch === 'function') {
      try {
        channel = await guild.channels.fetch(parsed.channelId);
      } catch {
        channel = null;
      }
    }
    if (!channel) throw new UserError('That channel could not be found in this server.');
  }
  if (!channel) throw new UserError('The poll channel could not be found.');
  if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) {
    throw new UserError('Polls can only be posted in a text channel.');
  }

  const me = guild?.members?.me;
  if (me && typeof channel.permissionsFor === 'function') {
    const perms = channel.permissionsFor(me);
    if (perms?.has && !perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
      throw new UserError(`I cannot post in <#${channel.id}>. Check my **View Channel** and **Send Messages** permissions there.`);
    }
  }

  const draft = {
    id: 'pending',
    guild_id: guild.id,
    channel_id: channel.id,
    message_id: null,
    host_id: member?.id || null,
    question,
    options,
    multi: false,
    status: 'open',
    created_at: Date.now(),
  };
  let posted;
  try {
    posted = await channel.send(payloadFromCard(buildPollCard(draft, { votes: [] })));
  } catch (error) {
    throw new UserError(`The poll could not be posted in <#${channel.id}>: ${friendlyDiscordError(error)}`);
  }

  const poll = createPoll(guild.id, {
    channelId: channel.id,
    messageId: posted?.id || null,
    hostId: member?.id || null,
    question,
    options,
    multi: false,
  });
  if (!poll) {
    try {
      await posted?.delete?.();
    } catch {
      // ignore
    }
    throw new UserError('The poll could not be saved. Nothing was posted.');
  }

  if (posted && typeof posted.edit === 'function') {
    try {
      await posted.edit(payloadFromCard(buildPollCard(poll, { votes: [] })));
    } catch (error) {
      log.debug('Could not bind the poll dropdown to the saved id', error);
    }
  }

  await logEvent(guild, {
    type: 'info',
    title: 'Started Poll',
    blocks: [
      kvBlock([
        ['Poll ID', `\`${poll.id}\``],
        ['Question', escapeText(question, MAX_QUESTION_LENGTH)],
        ['Options', `${options.length}`],
        ['Channel', `<#${channel.id}>`],
        ['Created By', userLine(member?.user || member)],
      ]),
    ],
    dedupeKey: `poll-start:${poll.id}`,
  });

  await replyCard(
    ctx,
    card({
      type: 'success',
      title: 'Docke Created Poll',
      icon: 'stats',
      iconGuild: guild.id,
      body: `> The poll **${escapeText(question, MAX_QUESTION_LENGTH)}** was posted in <#${channel.id}>.`,
      blocks: [
        kvLines([
          ['Poll ID', `\`${poll.id}\``],
          ['Options', `${options.length}`],
          ['Channel', `<#${channel.id}>`],
        ]),
      ],
      timestamp: true,
    }),
  );
}

/** `.pull list` — list open polls (or all with `all`). */
async function handleList(ctx) {
  const { guild, rawArgs } = ctx;
  const showAll = /\ball\b/i.test(rawArgs);
  const polls = listPolls(guild.id, showAll ? null : 'open');
  await replyCard(ctx, buildPollListCard(guild, polls, { showAll }));
}

/** `.pull results <id>` — show a poll's results again (redraws the card). */
async function handleResults(ctx) {
  const { guild, rawArgs } = ctx;
  const id = Number.parseInt(String(rawArgs).replace(/\D+/g, ' ').trim().split(/\s+/)[0], 10);
  if (!Number.isFinite(id)) {
    throw new UserError('Give the poll ID.\n\n**Usage**\n`.pull results <id>`');
  }
  const poll = getPoll(id);
  if (!poll || poll.guild_id !== guild.id) throw new UserError('That poll could not be found in this server.');
  await replyCard(ctx, buildPollCard(poll, {}));
}

/** `.pull close <id>` — end a poll (author or Manage Messages). */
async function handleClose(ctx) {
  const { guild, member, rawArgs } = ctx;
  const id = Number.parseInt(String(rawArgs).replace(/\D+/g, ' ').trim().split(/\s+/)[0], 10);
  if (!Number.isFinite(id)) {
    throw new UserError('Give the poll ID.\n\n**Usage**\n`.pull close <id>`');
  }
  const poll = getPoll(id);
  if (!poll || poll.guild_id !== guild.id) throw new UserError('That poll could not be found in this server.');
  if (poll.status !== 'open') throw new UserError('That poll is already closed.');
  const isAuthor = poll.host_id && member?.id === poll.host_id;
  if (!isAuthor && !hasPermission(member, PermissionFlagsBits.ManageMessages)) {
    throw new UserError('Only the member who created the poll or a moderator with **Manage Messages** can close it.');
  }

  const updated = updatePoll(poll.id, { status: 'closed', closed_at: Date.now() }) || { ...poll, status: 'closed', closed_at: Date.now() };

  // Redraw the original card so the dropdown disappears.
  const channel = guild.channels?.cache?.get?.(updated.channel_id) || null;
  if (channel && updated.message_id && typeof channel.messages?.fetch === 'function') {
    try {
      const message = await channel.messages.fetch(updated.message_id);
      if (message?.edit) await message.edit(payloadFromCard(buildPollCard(updated, {})));
    } catch (error) {
      log.debug('Could not edit the closed poll card', error);
    }
  }

  await logEvent(guild, {
    type: 'info',
    title: 'Closed Poll',
    blocks: [
      kvBlock([
        ['Poll ID', `\`${updated.id}\``],
        ['Question', escapeText(updated.question, MAX_QUESTION_LENGTH)],
        ['Closed By', userLine(member?.user || member)],
      ]),
    ],
    dedupeKey: `poll-close:${updated.id}`,
  });

  await replyCard(ctx, buildPollCard(updated, { notice: 'The poll was closed.' }));
}

// ------------------------------------------------------------ interactions

/** Dropdown change: record the member's vote and redraw the card. */
async function handleVoteSelect(interaction, parts) {
  const pollId = Number.parseInt(Array.isArray(parts.rest) ? parts.rest[0] : '', 10);
  if (!Number.isFinite(pollId)) throw new UserError('This poll is invalid.');
  const poll = getPoll(pollId);
  if (!poll || poll.guild_id !== interaction.guildId) {
    throw new UserError('This poll no longer exists.');
  }
  if (poll.status !== 'open') {
    const acknowledged = await ackComponent(interaction);
    await finishReply(
      interaction,
      buildPollCard(poll, { notice: 'This poll is closed. Votes are no longer accepted.' }),
      { acknowledged },
    );
    return;
  }
  const choice = String(interaction.values?.[0] || '');
  const [idPart, indexPart] = choice.split(':');
  const optionIndex = Number.parseInt(indexPart, 10);
  if (Number(idPart) !== poll.id || !Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= poll.options.length) {
    throw new UserError('That option is not valid for this poll.');
  }
  const userId = interaction.user?.id || interaction.member?.id;
  if (!userId) throw new UserError('I could not identify you, so the vote was not saved.');

  setPollVote(poll.id, userId, optionIndex);
  const votes = listPollVotes(poll.id);
  const acknowledged = await ackComponent(interaction);
  await finishReply(
    interaction,
    buildPollCard(poll, {
      votes,
      notice: `Your vote for **${escapeText(poll.options[optionIndex], MAX_OPTION_LENGTH)}** was saved.`,
    }),
    { acknowledged },
  );
}

registerNamespace('pull', {
  select: (interaction, parts) => handleVoteSelect(interaction, parts),
});

module.exports = {
  MIN_OPTIONS,
  MAX_OPTIONS,
  MAX_QUESTION_LENGTH,
  MAX_OPTION_LENGTH,
  parsePollArgs,
  validatePoll,
  tally,
  buildPollCard,
  buildPollListCard,
  handleCreate,
  handleList,
  handleResults,
  handleClose,
  _internal: {
    handleVoteSelect,
    bar,
  },
};
