'use strict';

/** Explicit-confirmation bulk ban flow used by `.kill banall`. */
const { randomUUID } = require('node:crypto');
const { PermissionFlagsBits } = require('discord.js');
const config = require('../config');
const { createLogger } = require('../utils/logger');
const { UserError, friendlyDiscordError } = require('../utils/errors');
const { card, kvLines, actionRow, button, payloadFromCard } = require('../utils/ui');
const { ackComponent, finishReply, sendEphemeral } = require('../utils/interact');
const { hasPermission } = require('../utils/discord');
const { logEvent, kvBlock, userLine } = require('./modlog');
const { registerNamespace } = require('./interactions');

const log = createLogger('BanAll');
const CONFIRM_TTL_MS = 2 * 60 * 1000;
const BAN_DELAY_MS = 500;
const PROGRESS_EVERY = 10;
const sessions = new Map();
const activeGuilds = new Set();

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getMembers(values) {
  if (!values) return [];
  if (Array.isArray(values)) return values;
  if (typeof values.values === 'function') return [...values.values()];
  return [];
}

/** Only include accounts that can be targeted, while protecting key operators. */
function planBanTargets(guild, members, executorId, botId = guild?.members?.me?.id) {
  const protectedIds = new Set([guild?.ownerId, botId, executorId, config.ownerId].filter(Boolean).map(String));
  const targets = [];
  let protectedCount = 0;
  let unmanageableCount = 0;
  for (const member of getMembers(members)) {
    const id = String(member?.id || member?.user?.id || '');
    if (!id) continue;
    if (protectedIds.has(id)) {
      protectedCount += 1;
      continue;
    }
    if (!member.bannable) {
      unmanageableCount += 1;
      continue;
    }
    targets.push(member);
  }
  return { targets, protectedCount, unmanageableCount, total: getMembers(members).length };
}

function assertBanPermissions(guild, member) {
  if (!hasPermission(member, PermissionFlagsBits.BanMembers)) {
    throw new UserError('You need the **Ban Members** permission to use `.kill banall`. Administrator permission is not required.');
  }
  if (!hasPermission(guild?.members?.me, PermissionFlagsBits.BanMembers)) {
    throw new UserError('I need the **Ban Members** permission to perform this action.');
  }
}

function makeConfirmationPhrase(count) {
  return `BAN ALL ${count} MEMBERS`;
}

function buildPreviewCard(guild, session) {
  return card({
    type: 'error',
    title: 'Docke Confirm Ban All Members',
    icon: 'warning',
    iconGuild: guild.id,
    body: '> **Dangerous and irreversible:** confirming will ban every listed target, including regular human members and bots. Review the counts carefully.',
    blocks: [
      kvLines([
        ['Server', guild.name],
        ['Members to ban', String(session.targets.length)],
        ['Protected (owner, bot, invoker, bot owner)', String(session.protectedCount)],
        ['Skipped (bot role hierarchy)', String(session.unmanageableCount)],
        ['Required confirmation', `\`${session.confirmationPhrase}\``],
        ['Requested by', userLine(session.executorUser)],
      ]),
      'This action cannot be undone automatically. The server owner, this bot, the command invoker, and the configured bot owner are excluded. Members above the bot role are skipped.',
      'Press **Review & Confirm** and type the exact phrase above in the private confirmation box. Any membership change before confirmation cancels this review.',
    ],
    rows: [actionRow(
      button({ id: `banall:confirm:${session.id}`, label: 'Review & Confirm' }),
      button({ id: `banall:cancel:${session.id}`, label: 'Cancel' }),
    )],
    timestamp: true,
  });
}

function buildProgressCard(guild, session, result, done = false) {
  return card({
    type: done ? (result.failed ? 'warning' : 'success') : 'warning',
    title: done ? 'Docke Finished Ban All Members' : 'Docke Ban All Members In Progress',
    icon: done ? (result.failed ? 'warning' : 'safe') : 'clock',
    iconGuild: guild.id,
    body: done
      ? `> Bulk ban finished. ${result.banned} members were banned; ${result.failed} failed.`
      : '> The confirmed bulk ban is running. Do not restart the bot until it finishes.',
    blocks: [kvLines([
      ['Confirmed targets', String(session.targets.length)],
      ['Banned', String(result.banned)],
      ['Failed', String(result.failed)],
      ['Remaining', String(Math.max(0, session.targets.length - result.banned - result.failed))],
      ['Requested by', userLine(session.executorUser)],
    ])],
    timestamp: true,
  });
}

async function startBanAll(ctx) {
  const { guild, member, author, client, channel } = ctx;
  if (!guild || !member) throw new UserError('`.kill banall` only works inside a server.');
  assertBanPermissions(guild, member);
  for (const [sessionId, pending] of sessions) {
    if (pending.guildId === guild.id && !pending.busy && pending.expiresAt <= Date.now()) {
      sessions.delete(sessionId);
      activeGuilds.delete(guild.id);
    }
  }
  if (activeGuilds.has(guild.id)) throw new UserError('A Ban All review or operation is already active in this server. Cancel it or wait for it to expire.');

  let fetched;
  try {
    fetched = await guild.members.fetch();
  } catch (error) {
    log.warn('Could not fetch the member list for Ban All', { code: error?.code || null });
    throw new UserError('I could not fetch the full member list. Check the Server Members Intent and try again.');
  }
  const executorId = member.id || author?.id;
  const botId = client?.user?.id || guild.members?.me?.id;
  const plan = planBanTargets(guild, fetched, executorId, botId);
  if (!plan.targets.length) throw new UserError('There are no members I can ban in this server. The owner, invoker, bot owner, and members above my role are protected.');

  const id = randomUUID().slice(0, 16);
  const session = {
    id,
    guildId: guild.id,
    guild,
    channel,
    executorId,
    executorUser: member.user || author,
    targets: plan.targets,
    protectedCount: plan.protectedCount,
    unmanageableCount: plan.unmanageableCount,
    confirmationPhrase: makeConfirmationPhrase(plan.targets.length),
    expiresAt: Date.now() + CONFIRM_TTL_MS,
    busy: false,
    panelMessage: null,
  };
  sessions.set(id, session);
  activeGuilds.add(guild.id);
  try {
    session.panelMessage = await ctx.reply(buildPreviewCard(guild, session));
  } catch (error) {
    sessions.delete(id);
    activeGuilds.delete(guild.id);
    throw error;
  }
  if (!session.panelMessage?.edit) {
    sessions.delete(id);
    activeGuilds.delete(guild.id);
    throw new UserError('I could not open the confirmation panel. No members were banned.');
  }
  return session;
}

function getSession(id) {
  const session = sessions.get(id);
  if (!session) return null;
  if (!session.busy && session.expiresAt <= Date.now()) {
    sessions.delete(id);
    activeGuilds.delete(session.guildId);
    return null;
  }
  return session;
}

function buildConfirmModal(session) {
  const { ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
  const input = new TextInputBuilder()
    .setCustomId('confirmation')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder(session.confirmationPhrase)
    .setMinLength(session.confirmationPhrase.length)
    .setMaxLength(session.confirmationPhrase.length)
    .setRequired(true);
  const modal = new ModalBuilder()
    .setCustomId(`banall:modal:${session.id}`)
    .setTitle('Confirm Mass Ban');
  modal.addLabelComponents(new LabelBuilder().setLabel('Type the exact phrase to continue').setTextInputComponent(input));
  return modal;
}

async function cancelSession(interaction, session, message) {
  sessions.delete(session.id);
  activeGuilds.delete(session.guildId);
  const acknowledged = await ackComponent(interaction);
  await finishReply(interaction, card({
    type: 'info', title: 'Docke Cancelled Ban All', icon: 'safe', iconGuild: session.guildId,
    body: `> ${message}`, timestamp: true,
  }), { acknowledged });
}

async function handleButton(interaction, parts) {
  const session = getSession(parts?.rest?.[0]);
  if (!session || interaction.guildId !== session.guildId) throw new UserError('This Ban All confirmation expired. Run `.kill banall` to review a new one.');
  if (interaction.user?.id !== session.executorId) throw new UserError('Only the member who started this Ban All review can confirm it.');
  if (session.busy) throw new UserError('This Ban All operation is already running.');
  if (parts.action === 'cancel') {
    await cancelSession(interaction, session, 'No members were banned.');
    return;
  }
  if (parts.action !== 'confirm') throw new UserError('That Ban All action is no longer available.');
  assertBanPermissions(session.guild, interaction.member);
  await interaction.showModal(buildConfirmModal(session));
}

async function handleModal(interaction, parts) {
  const session = getSession(parts?.rest?.[0]);
  if (!session || interaction.guildId !== session.guildId) throw new UserError('This Ban All confirmation expired. No members were banned.');
  if (interaction.user?.id !== session.executorId) throw new UserError('Only the member who started this Ban All review can confirm it.');
  if (session.busy) throw new UserError('This Ban All operation is already running.');
  assertBanPermissions(session.guild, interaction.member);
  const phrase = interaction.fields.getTextInputValue('confirmation').trim();
  if (phrase !== session.confirmationPhrase) throw new UserError('Confirmation did not match. No members were banned. Cancel this review and run `.kill banall` again.');

  session.busy = true;
  const progressPayload = payloadFromCard(card({
    type: 'warning', title: 'Docke Starting Ban All', icon: 'clock', iconGuild: session.guildId,
    body: `> Confirmation accepted for **${session.targets.length}** members. Docke is refreshing the list before starting.`, timestamp: true,
  }), { ephemeral: true });
  try {
    await interaction.reply(progressPayload);
  } catch (error) {
    session.busy = false;
    throw error;
  }

  let fresh;
  try {
    fresh = await session.guild.members.fetch();
  } catch {
    sessions.delete(session.id);
    activeGuilds.delete(session.guildId);
    await interaction.editReply(payloadFromCard(card({ type: 'error', title: 'Docke Cancelled Ban All', icon: 'deny', iconGuild: session.guildId, body: '> I could not refresh the member list. No members were banned.', timestamp: true })));
    return;
  }
  const plan = planBanTargets(session.guild, fresh, session.executorId, session.guild.members?.me?.id);
  const reviewedIds = session.targets.map(target => target.id).sort();
  const currentIds = plan.targets.map(target => target.id).sort();
  if (reviewedIds.length !== currentIds.length || reviewedIds.some((id, index) => id !== currentIds[index])) {
    sessions.delete(session.id);
    activeGuilds.delete(session.guildId);
    await interaction.editReply(payloadFromCard(card({ type: 'warning', title: 'Docke Ban All Review Expired', icon: 'warning', iconGuild: session.guildId, body: `> The target count changed from **${session.targets.length}** to **${plan.targets.length}**. Nothing was banned. Run \\.kill banall to review again.`, timestamp: true })));
    return;
  }

  try {
    assertBanPermissions(session.guild, interaction.member);
  } catch (error) {
    sessions.delete(session.id);
    activeGuilds.delete(session.guildId);
    await interaction.editReply(payloadFromCard(card({ type: 'error', title: 'Docke Cancelled Ban All', icon: 'deny', iconGuild: session.guildId, body: `> ${error.message} No members were banned.`, timestamp: true })));
    return;
  }
  session.targets = plan.targets;
  const result = { banned: 0, failed: 0 };
  try {
    await session.panelMessage.edit(payloadFromCard(buildProgressCard(session.guild, session, result)));
  } catch (error) {
    session.busy = false;
    sessions.delete(session.id);
    activeGuilds.delete(session.guildId);
    await interaction.editReply(payloadFromCard(card({ type: 'error', title: 'Docke Cancelled Ban All', icon: 'deny', iconGuild: session.guildId, body: `> I could not start the progress panel (${friendlyDiscordError(error)}). No members were banned.`, timestamp: true })));
    return;
  }
  await interaction.editReply(payloadFromCard(card({ type: 'warning', title: 'Docke Ban All Started', icon: 'clock', iconGuild: session.guildId, body: `> Processing ${session.targets.length} members. Progress is shown in the server panel.`, timestamp: true })));

  const reason = `Ban All confirmed by ${session.executorUser?.tag || session.executorId} (${session.executorId})`;
  for (let index = 0; index < session.targets.length; index += 1) {
    const target = session.targets[index];
    try {
      await target.ban({ reason });
      result.banned += 1;
    } catch (error) {
      result.failed += 1;
      log.info('Ban All could not ban a member', { guildId: session.guildId, code: error?.code || null });
    }
    if ((index + 1) % PROGRESS_EVERY === 0 || index === session.targets.length - 1) {
      try {
        await session.panelMessage.edit(payloadFromCard(buildProgressCard(session.guild, session, result, index === session.targets.length - 1)));
      } catch (error) {
        log.warn('Could not update Ban All progress panel', { guildId: session.guildId, code: error?.code || null });
      }
    }
    if (index < session.targets.length - 1) await delay(BAN_DELAY_MS);
  }

  try {
    await logEvent(session.guild, {
      title: 'Banned Server Members',
      blocks: [kvBlock([
        ['Action', 'Ban All Members'],
        ['Banned', String(result.banned)],
        ['Failed', String(result.failed)],
        ['Requested by', userLine(session.executorUser)],
      ])],
    });
  } catch (error) {
    log.debug('Could not write Ban All summary to the moderation log', { code: error?.code || null });
  }
  sessions.delete(session.id);
  activeGuilds.delete(session.guildId);
}

registerNamespace('banall', { button: handleButton, modal: handleModal });

module.exports = {
  CONFIRM_TTL_MS,
  BAN_DELAY_MS,
  planBanTargets,
  makeConfirmationPhrase,
  buildPreviewCard,
  buildProgressCard,
  startBanAll,
  getSession,
  _internal: { handleButton, handleModal },
};
