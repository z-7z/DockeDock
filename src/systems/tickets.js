'use strict';

const {
  ActionRowBuilder,
  AttachmentBuilder,
  ChannelSelectMenuBuilder,
  ChannelType,
  LabelBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const db = require('../utils/db');
const { card, escapeText, kvLines, payloadFromCard, select } = require('../utils/ui');
const { UserError, friendlyDiscordError } = require('../utils/errors');
const { hasPermission } = require('../utils/discord');
const { registerNamespace } = require('./interactions');
const { createLogger } = require('../utils/logger');

const log = createLogger('Tickets');
const SETTING_KEY = 'ticket_config';
const MAX_OPEN_TICKETS = 10;
const TRANSCRIPT_LIMIT = 100;
const AUTO_CLOSE_CHECK_MS = 15 * 60 * 1000;
const createLocks = new Set();
let watcher = null;
let watcherClient = null;
let watcherBusy = false;

const DEFAULT_CONFIG = Object.freeze({
  supportRoleIds: [],
  previousSupportRoleIds: [],
  ticketCategoryId: null,
  archiveCategoryId: null,
  logChannelId: null,
  maxOpenPerUser: 3,
  autoCloseHours: 0,
  panelChannelId: null,
  panelMessageId: null,
});

const CATEGORIES = [
  { key: 'support', label: 'General support', description: 'Ask a question or get help.' },
  { key: 'technical', label: 'Technical issue', description: 'Report a bug or troubleshoot a problem.' },
  { key: 'report', label: 'Report a member', description: 'Privately share a concern with staff.' },
  { key: 'appeal', label: 'Appeal a moderation action', description: 'Ask staff to review an action.' },
  { key: 'partnership', label: 'Partnership', description: 'Discuss a collaboration.' },
  { key: 'other', label: 'Something else', description: 'Choose this for any other request.' },
];
const CATEGORY_MAP = new Map(CATEGORIES.map(category => [category.key, category]));

function getConfig(guildId) {
  const saved = db.getSetting(guildId, SETTING_KEY, {}) || {};
  return {
    ...DEFAULT_CONFIG,
    ...saved,
    supportRoleIds: Array.isArray(saved.supportRoleIds) ? saved.supportRoleIds.map(String).slice(0, 10) : [],
    previousSupportRoleIds: Array.isArray(saved.previousSupportRoleIds) ? saved.previousSupportRoleIds.map(String).slice(0, 25) : [],
    maxOpenPerUser: Math.max(1, Math.min(MAX_OPEN_TICKETS, Number(saved.maxOpenPerUser) || DEFAULT_CONFIG.maxOpenPerUser)),
    autoCloseHours: Math.max(0, Math.min(720, Number(saved.autoCloseHours) || 0)),
  };
}

function saveConfig(guildId, patch) {
  const updated = { ...getConfig(guildId), ...patch };
  if (!db.setSetting(guildId, SETTING_KEY, updated)) throw new UserError('Ticket settings could not be saved to the database.');
  return getConfig(guildId);
}

function isStaff(guild, member, ticketConfig = getConfig(guild?.id)) {
  if (!guild || !member) return false;
  if (member.id === guild.ownerId || hasPermission(member, PermissionFlagsBits.Administrator)) return true;
  return ticketConfig.supportRoleIds.some(roleId => member.roles?.cache?.has?.(roleId) || member.roles?.some?.(role => role.id === roleId));
}

function isTicketOwner(ticket, userId) {
  return String(ticket?.opener_id) === String(userId);
}

function buildPublicPanel(guild) {
  return card({
    type: 'info',
    title: 'Docke Support Center',
    icon: 'info',
    iconGuild: guild.id,
    body: '> Need help? Choose the closest topic below. Docke will open a private ticket and ask for a short summary. Only you and the support team can see it.',
    blocks: [
      `**Available topics**\n${CATEGORIES.map(item => `• ${item.label} — ${item.description}`).join('\n')}`,
      '-# Do not share passwords, recovery codes or payment details in a ticket.',
    ],
    rows: [new ActionRowBuilder().addComponents(select({
      id: 'ticket:category',
      placeholder: 'Choose a ticket topic',
      options: CATEGORIES.map(item => ({ label: item.label, value: item.key, description: item.description })),
    }))],
    timestamp: true,
  });
}

function setupActionMenu() {
  const options = [
    { label: 'Choose support roles', value: 'support_roles', description: 'Select up to 10 staff roles.' },
    { label: 'Choose ticket category', value: 'ticket_category', description: 'Choose where new private channels are created.' },
    { label: 'Choose archive category', value: 'archive_category', description: 'Choose where closed tickets are moved.' },
    { label: 'Choose log channel', value: 'log_channel', description: 'Choose where ticket logs and transcripts go.' },
    { label: 'Set open-ticket limit', value: 'max_open', description: 'Limit open tickets per member.' },
    { label: 'Set auto-close timer', value: 'auto_close', description: 'Auto-close inactive tickets, or turn it off.' },
    { label: 'Publish ticket panel here', value: 'publish_here', description: 'Post the public topic dropdown in this channel.' },
    { label: 'Sync staff access', value: 'sync_staff', description: 'Apply current support roles to existing tickets.' },
    { label: 'Clear archive category', value: 'clear_archive', description: 'Keep closed tickets in their current category.' },
    { label: 'Clear log channel', value: 'clear_log', description: 'Stop sending ticket logs and transcripts.' },
    { label: 'View setup and open tickets', value: 'status', description: 'Review current settings and recent tickets.' },
  ];
  return select({ id: 'ticketadmin:action', placeholder: 'Choose a setup action', options });
}

function buildAdminPanel(guild) {
  const cfg = getConfig(guild.id);
  const roleText = cfg.supportRoleIds.length ? cfg.supportRoleIds.map(id => `<@&${id}>`).join(', ') : 'No support role configured; the server owner and Administrators can still manage tickets.';
  const body = kvLines([
    ['Support roles', roleText],
    ['New ticket category', cfg.ticketCategoryId ? `<#${cfg.ticketCategoryId}>` : 'Server default (no category)'],
    ['Closed-ticket category', cfg.archiveCategoryId ? `<#${cfg.archiveCategoryId}>` : 'Not set'],
    ['Log channel', cfg.logChannelId ? `<#${cfg.logChannelId}>` : 'Not set'],
    ['Open tickets per member', `${cfg.maxOpenPerUser}`],
    ['Inactive auto-close', cfg.autoCloseHours ? `${cfg.autoCloseHours} hours` : 'Off'],
    ['Public panel', cfg.panelMessageId ? `<#${cfg.panelChannelId}>` : 'Not published'],
  ]);
  return card({
    type: 'info', title: 'Docke Ticket Control Center', icon: 'gear', iconGuild: guild.id,
    body: '> Configure the support workflow with this dropdown. Setup actions are restricted to the configured support team, server owner or Administrators.',
    blocks: [body, 'New ticket topics are prebuilt: General support, Technical issue, Member report, Appeal, Partnership and Other.'],
    rows: [new ActionRowBuilder().addComponents(setupActionMenu())], timestamp: true,
  });
}

function buildTicketCard(guild, ticket, statusNote = null) {
  const category = CATEGORY_MAP.get(ticket.category_key) || CATEGORY_MAP.get('other');
  const closed = ticket.status !== 'open';
  const options = closed
    ? [
      { label: 'Reopen ticket', value: 'reopen', description: 'Restore the opener’s ability to reply.' },
      { label: 'Export transcript', value: 'transcript', description: 'Create a text transcript for staff.' },
      { label: 'Delete ticket', value: 'delete', description: 'Permanently remove this closed channel after confirmation.' },
    ]
    : [
      ticket.claimed_by
        ? { label: 'Release claim', value: 'unclaim', description: 'Return this ticket to the unassigned queue.' }
        : { label: 'Claim ticket', value: 'claim', description: 'Assign this ticket to yourself as staff.' },
      { label: 'Add participants', value: 'add_user', description: 'Give selected members access to this ticket.' },
      { label: 'Remove participants', value: 'remove_user', description: 'Remove an added participant from this ticket.' },
      { label: 'Export transcript', value: 'transcript', description: 'Create a text transcript for staff.' },
      { label: 'Rename ticket', value: 'rename', description: 'Set a short, clear channel name.' },
      { label: 'Close ticket', value: 'close', description: 'Resolve this request and archive it.' },
    ];
  return card({
    type: closed ? 'neutral' : 'info',
    title: `Docke Ticket #${ticket.id} · ${closed ? 'Closed' : 'Open'}`,
    icon: closed ? 'lock' : 'info',
    iconGuild: guild.id,
    body: `**${escapeText(ticket.subject, 100)}**\n${escapeText(ticket.details, 1200)}\n\nCategory: **${escapeText(category.label, 50)}** · Opened by <@${ticket.opener_id}>${ticket.claimed_by ? `\nClaimed by <@${ticket.claimed_by}>` : ''}${statusNote ? `\n\n${escapeText(statusNote, 300)}` : ''}`,
    rows: [new ActionRowBuilder().addComponents(select({ id: `ticket:manage:${ticket.id}`, placeholder: 'Manage this ticket', options }))],
    timestamp: true,
  });
}

function textInput(customId, placeholder, { style = TextInputStyle.Short, required = true, minLength, maxLength, value } = {}) {
  const input = new TextInputBuilder().setCustomId(customId).setStyle(style).setPlaceholder(placeholder).setRequired(required);
  if (minLength !== undefined) input.setMinLength(minLength);
  if (maxLength !== undefined) input.setMaxLength(maxLength);
  if (value !== undefined) input.setValue(String(value).slice(0, maxLength || 4000));
  return input;
}

function ticketCreateModal(categoryKey) {
  const category = CATEGORY_MAP.get(categoryKey);
  const modal = new ModalBuilder().setCustomId(`ticket:create:${categoryKey}`).setTitle(`New ${category.label} Ticket`);
  modal.addLabelComponents(
    new LabelBuilder().setLabel('Short subject').setDescription('Keep it clear; staff will see this first.').setTextInputComponent(textInput('subject', 'Example: I cannot join the server', { minLength: 4, maxLength: 100 })),
    new LabelBuilder().setLabel('Describe what happened').setDescription('Give enough detail for staff to help. Do not include passwords.').setTextInputComponent(textInput('details', 'Share the relevant details and what you already tried.', { style: TextInputStyle.Paragraph, minLength: 10, maxLength: 1500 })),
  );
  return modal;
}

function configModal(settingKey) {
  const isAutoClose = settingKey === 'auto_close';
  const modal = new ModalBuilder().setCustomId(`ticketadmin:config:${settingKey}`).setTitle(isAutoClose ? 'Set Inactivity Auto-Close' : 'Set Open Ticket Limit');
  modal.addLabelComponents(new LabelBuilder()
    .setLabel(isAutoClose ? 'Hours before auto-close (0 disables)' : 'Maximum open tickets per member (1–10)')
    .setTextInputComponent(textInput('value', isAutoClose ? '0 to disable; otherwise 1–720' : '1 to 10', { minLength: 1, maxLength: 3 })));
  return modal;
}

function closeModal(ticketId) {
  const modal = new ModalBuilder().setCustomId(`ticket:close:${ticketId}`).setTitle('Close Support Ticket');
  modal.addLabelComponents(new LabelBuilder().setLabel('Resolution note (optional)').setTextInputComponent(textInput('reason', 'Briefly explain the outcome', { style: TextInputStyle.Paragraph, required: false, maxLength: 500 })));
  return modal;
}

function renameModal(ticketId, currentName) {
  const modal = new ModalBuilder().setCustomId(`ticket:rename:${ticketId}`).setTitle('Rename Ticket Channel');
  modal.addLabelComponents(new LabelBuilder().setLabel('New channel name').setTextInputComponent(textInput('name', 'lowercase-words-with-hyphens', { minLength: 3, maxLength: 90, value: currentName })));
  return modal;
}

function deleteModal(ticketId) {
  const modal = new ModalBuilder().setCustomId(`ticket:delete:${ticketId}`).setTitle('Delete Closed Ticket');
  modal.addLabelComponents(new LabelBuilder().setLabel('Type DELETE to confirm').setTextInputComponent(textInput('confirmation', 'DELETE', { minLength: 6, maxLength: 6 })));
  return modal;
}

function ephemeral(interaction, built) {
  return interaction.reply(payloadFromCard(built, { ephemeral: true }));
}

function checkGuildInteraction(interaction) {
  if (!interaction.guildId || !interaction.guild) throw new UserError('Ticket actions only work inside the server.');
}

function assertStaff(interaction, cfg = getConfig(interaction.guildId)) {
  if (!isStaff(interaction.guild, interaction.member, cfg)) throw new UserError('This ticket action is for the configured support team.');
}

function ticketFromInteraction(interaction, id) {
  const ticket = db.getTicket(interaction.guildId, id);
  if (!ticket || String(ticket.channel_id) !== String(interaction.channelId)) throw new UserError('This ticket panel is not active in this channel.');
  return ticket;
}

function createChannelSelect(customId, placeholder, types) {
  const menu = new ChannelSelectMenuBuilder().setCustomId(customId).setPlaceholder(placeholder).setMinValues(1).setMaxValues(1);
  if (types) menu.setChannelTypes(...types);
  return menu;
}

async function setupAction(interaction, action) {
  checkGuildInteraction(interaction);
  assertStaff(interaction);
  if (action === 'publish_here') {
    await publishPanel(interaction.guild, interaction.channel);
    return ephemeral(interaction, card({ type: 'success', title: 'Docke Published Ticket Panel', icon: 'safe', iconGuild: interaction.guildId, body: `> The public ticket dropdown is now in <#${interaction.channelId}>.`, timestamp: true }));
  }
  if (action === 'status') {
    const open = db.listTickets(interaction.guildId, 'open', 10);
    const summary = open.length ? open.map(ticket => `• **#${ticket.id}** ${escapeText(ticket.subject, 80)} · <#${ticket.channel_id}> · <@${ticket.opener_id}>`).join('\n') : 'There are no open tickets.';
    return ephemeral(interaction, card({ type: 'info', title: 'Docke Ticket Overview', icon: 'stats', iconGuild: interaction.guildId, body: `**Open tickets**: ${db.listTickets(interaction.guildId, 'open', 500).length}\n\n${summary}`, timestamp: true }));
  }
  if (action === 'sync_staff') {
    const cfg = getConfig(interaction.guildId);
    const openTickets = db.listTickets(interaction.guildId, 'open', 200);
    const removedRoleIds = cfg.previousSupportRoleIds.filter(roleId => !cfg.supportRoleIds.includes(roleId));
    const failedRemovals = new Set();
    let synced = 0;
    let removed = 0;
    for (const ticket of openTickets) {
      const channel = interaction.guild.channels.cache.get(ticket.channel_id);
      if (!channel) continue;
      let ticketSynced = true;
      for (const roleId of removedRoleIds) {
        if (!interaction.guild.roles.cache.has(roleId) || !channel.permissionOverwrites.cache.has(roleId)) continue;
        try {
          await channel.permissionOverwrites.delete(roleId);
          removed += 1;
        } catch {
          failedRemovals.add(roleId);
          ticketSynced = false;
        }
      }
      for (const roleId of cfg.supportRoleIds) {
        try {
          await channel.permissionOverwrites.edit(roleId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true });
        } catch { ticketSynced = false; }
      }
      if (ticketSynced) synced += 1;
    }
    saveConfig(interaction.guildId, { previousSupportRoleIds: [...failedRemovals] });
    return ephemeral(interaction, card({ type: failedRemovals.size ? 'warning' : 'success', title: 'Docke Synced Ticket Access', icon: failedRemovals.size ? 'warning' : 'safe', iconGuild: interaction.guildId, body: `> Applied current support-role access to **${synced}** open tickets and revoked **${removed}** removed-role overwrite(s).${failedRemovals.size ? `\n\nCould not revoke access for ${[...failedRemovals].map(id => `<@&${id}>`).join(', ')} on some tickets; try again after checking bot permissions.` : ''}`, timestamp: true }));
  }
  if (action === 'clear_archive' || action === 'clear_log') {
    saveConfig(interaction.guildId, action === 'clear_archive' ? { archiveCategoryId: null } : { logChannelId: null });
    return ephemeral(interaction, card({ type: 'success', title: 'Docke Updated Ticket Setup', icon: 'safe', iconGuild: interaction.guildId, body: `> ${action === 'clear_archive' ? 'Archive category cleared' : 'Log channel cleared'}.`, timestamp: true }));
  }
  if (action === 'max_open' || action === 'auto_close') return interaction.showModal(configModal(action));
  if (action === 'support_roles') {
    const menu = new RoleSelectMenuBuilder().setCustomId('ticketadmin:roles').setPlaceholder('Select up to 10 support roles').setMinValues(0).setMaxValues(10);
    return ephemeral(interaction, card({ type: 'info', title: 'Docke Choose Support Roles', icon: 'user', iconGuild: interaction.guildId, body: '> Select roles whose members can see and manage tickets. The server owner and Administrators always retain access.', rows: [new ActionRowBuilder().addComponents(menu)], timestamp: true }));
  }
  const channelConfig = {
    ticket_category: { label: 'new-ticket category', type: [ChannelType.GuildCategory] },
    archive_category: { label: 'closed-ticket category', type: [ChannelType.GuildCategory] },
    log_channel: { label: 'ticket log channel', type: [ChannelType.GuildText, ChannelType.GuildAnnouncement] },
  }[action];
  if (channelConfig) {
    const menu = createChannelSelect(`ticketadmin:channel:${action}`, `Choose ${channelConfig.label}`, channelConfig.type);
    return ephemeral(interaction, card({ type: 'info', title: 'Docke Choose Ticket Destination', icon: 'info', iconGuild: interaction.guildId, body: `> Select a ${channelConfig.label}.`, rows: [new ActionRowBuilder().addComponents(menu)], timestamp: true }));
  }
  throw new UserError('That setup action is not available.');
}

async function publishPanel(guild, channel) {
  if (!channel?.isTextBased?.() || typeof channel.send !== 'function') throw new UserError('Choose a text channel for the ticket panel.');
  const perms = channel.permissionsFor?.(guild.members.me);
  if (!perms?.has?.([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) throw new UserError('I need **View Channel** and **Send Messages** in the panel channel.');
  const message = await channel.send(payloadFromCard(buildPublicPanel(guild)));
  saveConfig(guild.id, { panelChannelId: channel.id, panelMessageId: message.id });
  return message;
}

function topicForTicket(ticket) {
  return `DockeTicket:${ticket.id} | opener:${ticket.opener_id} | category:${ticket.category_key}`.slice(0, 1024);
}

async function createTicketChannel(interaction, categoryKey, subject, details) {
  const guild = interaction.guild;
  const user = interaction.user;
  const cfg = getConfig(guild.id);
  const lockKey = `${guild.id}:${user.id}`;
  if (createLocks.has(lockKey)) throw new UserError('Your ticket is already being created. Please wait.');
  createLocks.add(lockKey);
  let record = null;
  let channel = null;
  try {
    if (db.countOpenTickets(guild.id, user.id) >= cfg.maxOpenPerUser) throw new UserError(`You already have the maximum of **${cfg.maxOpenPerUser}** open tickets.`);
    const me = guild.members.me;
    if (!me || !hasPermission(me, PermissionFlagsBits.ManageChannels)) throw new UserError('I need **Manage Channels** to create a private ticket channel.');
    const category = CATEGORY_MAP.get(categoryKey);
    if (!category) throw new UserError('That ticket topic is no longer available.');
    record = db.createTicket(guild.id, { openerId: user.id, openerName: user.username, subject, details, categoryKey, status: 'creating' });
    if (!record) throw new UserError('The ticket could not be recorded in storage.');

    const overwrites = [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
      { id: me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
      ...cfg.supportRoleIds.filter(roleId => roleId !== guild.roles.everyone.id && guild.roles.cache.has(roleId)).map(roleId => ({
        id: roleId,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks],
      })),
    ];
    const parent = cfg.ticketCategoryId && guild.channels.cache.get(cfg.ticketCategoryId)?.type === ChannelType.GuildCategory ? cfg.ticketCategoryId : undefined;
    channel = await guild.channels.create({
      name: `ticket-${String(record.id).padStart(4, '0')}`,
      type: ChannelType.GuildText,
      parent,
      topic: topicForTicket(record),
      permissionOverwrites: overwrites,
      reason: `Support ticket opened by ${user.id}`,
    });
    db.updateTicket(guild.id, record.id, { channelId: channel.id, status: 'open' });
    record = db.getTicket(guild.id, record.id);
    await channel.send(payloadFromCard(buildTicketCard(guild, record, 'Please share relevant details here. Support staff can claim, add participants, export a transcript or close the ticket from the dropdown.')));
    await logTicket(guild, cfg, record, 'Ticket opened', 'info');
    return channel;
  } catch (error) {
    if (record) db.updateTicket(guild.id, record.id, { status: 'failed', closeReason: 'Ticket creation failed' });
    if (channel) await channel.delete('Cleaning up a ticket that could not be initialized').catch(() => {});
    if (error instanceof UserError) throw error;
    throw new UserError(`The private ticket channel could not be created: ${friendlyDiscordError(error)}`);
  } finally {
    createLocks.delete(lockKey);
  }
}

async function logTicket(guild, cfg, ticket, action, type = 'info', attachment = null) {
  if (!cfg?.logChannelId) return false;
  const channel = guild.channels.cache.get(cfg.logChannelId) || await guild.channels.fetch(cfg.logChannelId).catch(() => null);
  if (!channel?.isTextBased?.() || typeof channel.send !== 'function') return false;
  const built = card({
    type, title: `Docke Ticket ${action}`, icon: type === 'error' ? 'deny' : 'info', iconGuild: guild.id,
    body: kvLines([
      ['Ticket', `#${ticket.id}`], ['Subject', escapeText(ticket.subject, 100)],
      ['Category', CATEGORY_MAP.get(ticket.category_key)?.label || ticket.category_key],
      ['Opener', `${escapeText(ticket.opener_name, 80)} (${ticket.opener_id})`],
      ['Channel', ticket.channel_id ? `<#${ticket.channel_id}>` : 'Removed'],
      ['Claimed by', ticket.claimed_by || 'Unclaimed'],
      ['Reason', ticket.close_reason ? escapeText(ticket.close_reason, 300) : '—'],
    ]), timestamp: true,
  });
  try {
    const payload = payloadFromCard(built);
    if (attachment) payload.files = [attachment];
    await channel.send(payload);
    return true;
  } catch (error) {
    log.warn('Could not post ticket log', { guildId: guild.id, ticketId: ticket.id, code: error?.code || null });
    return false;
  }
}

async function makeTranscript(channel, ticket) {
  let fetched;
  try { fetched = await channel.messages.fetch({ limit: TRANSCRIPT_LIMIT }); }
  catch (error) { throw new UserError(`Transcript could not be fetched: ${friendlyDiscordError(error)}`); }
  const messages = [...fetched.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  const lines = [
    `DockeDock ticket #${ticket.id} — ${ticket.subject}`,
    `Guild: ${ticket.guild_id} | Channel: ${ticket.channel_id} | Opener: ${ticket.opener_name} (${ticket.opener_id})`,
    `Status: ${ticket.status} | Opened: ${new Date(ticket.created_at).toISOString()}`,
    `Transcript contains the latest ${messages.length} messages (maximum ${TRANSCRIPT_LIMIT}).`,
    '',
  ];
  for (const message of messages) {
    const time = new Date(message.createdTimestamp || Date.now()).toISOString();
    const text = String(message.content || '').replace(/\r/g, '').slice(0, 5000);
    const files = [...(message.attachments?.values?.() || [])].map(item => item.url).join(' ');
    lines.push(`[${time}] ${message.author?.tag || message.author?.username || 'Unknown'}: ${text}${files ? ` [attachments: ${files}]` : ''}`);
  }
  const buffer = Buffer.from(lines.join('\n').slice(0, 180000), 'utf8');
  return new AttachmentBuilder(buffer, { name: `ticket-${ticket.id}-transcript.txt` });
}

async function closeTicket(guild, channel, ticket, actorId, reason = '', automatic = false) {
  if (ticket.status !== 'open') throw new UserError('This ticket is already closed.');
  const cfg = getConfig(guild.id);
  const originalName = channel.name;
  const originalParentId = channel.parentId || null;
  try {
    await channel.permissionOverwrites.edit(ticket.opener_id, { ViewChannel: true, SendMessages: false, AddReactions: false });
    await channel.setName(`closed-ticket-${String(ticket.id).padStart(4, '0')}`.slice(0, 100));
    if (cfg.archiveCategoryId && channel.setParent && guild.channels.cache.get(cfg.archiveCategoryId)?.type === ChannelType.GuildCategory) {
      await channel.setParent(cfg.archiveCategoryId, { lockPermissions: false });
    }
  } catch (error) {
    try { await channel.permissionOverwrites.edit(ticket.opener_id, { ViewChannel: true, SendMessages: true, AddReactions: true }); } catch { /* partial rollback is best effort */ }
    if (channel.name !== originalName) await channel.setName(originalName).catch(() => {});
    if (channel.parentId !== originalParentId && channel.setParent) await channel.setParent(originalParentId, { lockPermissions: false }).catch(() => {});
    throw new UserError(`The ticket could not be closed: ${friendlyDiscordError(error)}`);
  }
  const updated = db.updateTicket(guild.id, ticket.id, {
    status: 'closed', closedAt: Date.now(), closeReason: String(reason || (automatic ? 'Automatically closed after inactivity' : 'Resolved')).slice(0, 500),
  });
  if (!updated) throw new UserError('The ticket channel was closed, but its status could not be saved. Contact a server administrator.');
  const note = automatic ? 'Auto-closed after the configured inactivity period.' : `Closed by <@${actorId}>${reason ? ` — ${escapeText(reason, 200)}` : ''}.`;
  try { await channel.send(payloadFromCard(buildTicketCard(guild, updated, note))); } catch { /* channel still marked closed */ }
  let transcript = null;
  try { transcript = await makeTranscript(channel, updated); } catch (error) { log.debug('Ticket close transcript unavailable', { ticketId: ticket.id, message: error.message }); }
  await logTicket(guild, cfg, updated, 'closed', 'warning', transcript);
  return updated;
}

async function reopenTicket(guild, channel, ticket) {
  if (ticket.status !== 'closed') throw new UserError('Only a closed ticket can be reopened.');
  const cfg = getConfig(guild.id);
  try {
    await channel.permissionOverwrites.edit(ticket.opener_id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true });
    await channel.setName(`ticket-${String(ticket.id).padStart(4, '0')}`);
    if (cfg.ticketCategoryId && channel.setParent && guild.channels.cache.get(cfg.ticketCategoryId)?.type === ChannelType.GuildCategory) {
      await channel.setParent(cfg.ticketCategoryId, { lockPermissions: false });
    }
  } catch (error) { throw new UserError(`The ticket could not be reopened: ${friendlyDiscordError(error)}`); }
  const updated = db.updateTicket(guild.id, ticket.id, { status: 'open', closedAt: null, closeReason: null, lastActivityAt: Date.now() });
  if (!updated) throw new UserError('The ticket was reopened, but its status could not be saved. Contact a server administrator.');
  try { await channel.send(payloadFromCard(buildTicketCard(guild, updated, 'This ticket has been reopened.'))); } catch { /* channel still marked open */ }
  await logTicket(guild, cfg, updated, 'reopened', 'success');
  return updated;
}

async function ticketStaffAction(interaction, ticket, cfg) {
  const action = interaction.values?.[0];
  if (action === 'claim') {
    assertStaff(interaction, cfg);
    if (ticket.status !== 'open') throw new UserError('Closed tickets cannot be claimed.');
    if (ticket.claimed_by && ticket.claimed_by !== interaction.user.id) throw new UserError(`This ticket is already claimed by <@${ticket.claimed_by}>.`);
    const updated = db.updateTicket(interaction.guildId, ticket.id, { claimedBy: interaction.user.id });
    await interaction.update(payloadFromCard(buildTicketCard(interaction.guild, updated, `Claimed by ${interaction.user.username}.`)));
    await logTicket(interaction.guild, cfg, updated, 'claimed');
    return;
  }
  if (action === 'unclaim') {
    assertStaff(interaction, cfg);
    if (ticket.status !== 'open' || !ticket.claimed_by) throw new UserError('This ticket does not have an active staff assignment.');
    const updated = db.updateTicket(interaction.guildId, ticket.id, { claimedBy: null });
    await interaction.update(payloadFromCard(buildTicketCard(interaction.guild, updated, 'The staff assignment was released.')));
    await logTicket(interaction.guild, cfg, updated, 'unclaimed');
    return;
  }
  if (action === 'add_user' || action === 'remove_user') {
    const menu = new UserSelectMenuBuilder()
      .setCustomId(`ticket:${action === 'add_user' ? 'participant_add' : 'participant_remove'}:${ticket.id}`)
      .setPlaceholder(action === 'add_user' ? 'Choose members to add' : 'Choose participants to remove')
      .setMinValues(1).setMaxValues(5);
    await ephemeral(interaction, card({ type: 'info', title: action === 'add_user' ? 'Docke Add Ticket Participants' : 'Docke Remove Ticket Participants', icon: 'user', iconGuild: interaction.guildId, body: '> Choose up to five members. The ticket opener cannot be removed.', rows: [new ActionRowBuilder().addComponents(menu)], timestamp: true }));
    return;
  }
  if (action === 'close') {
    if (ticket.status !== 'open') throw new UserError('This ticket is already closed.');
    if (!isTicketOwner(ticket, interaction.user.id) && !isStaff(interaction.guild, interaction.member, cfg)) throw new UserError('Only the opener or support staff can close this ticket.');
    await interaction.showModal(closeModal(ticket.id));
    return;
  }
  if (action === 'reopen') {
    if (!isTicketOwner(ticket, interaction.user.id) && !isStaff(interaction.guild, interaction.member, cfg)) throw new UserError('Only the opener or support staff can reopen this ticket.');
    const updated = await reopenTicket(interaction.guild, interaction.channel, ticket);
    await interaction.update(payloadFromCard(buildTicketCard(interaction.guild, updated, `Reopened by ${interaction.user.username}.`)));
    return;
  }
  if (action === 'transcript') {
    const attachment = await makeTranscript(interaction.channel, ticket);
    await interaction.reply({ ...payloadFromCard(card({ type: 'success', title: 'Docke Ticket Transcript', icon: 'safe', iconGuild: interaction.guildId, body: `> Transcript for ticket **#${ticket.id}** is attached.`, timestamp: true }), { ephemeral: true }), files: [attachment] });
    return;
  }
  if (action === 'rename') {
    if (ticket.status !== 'open') throw new UserError('Reopen the ticket before renaming it.');
    await interaction.showModal(renameModal(ticket.id, interaction.channel.name));
    return;
  }
  if (action === 'delete') {
    if (ticket.status !== 'closed') throw new UserError('Close the ticket before deleting it.');
    await interaction.showModal(deleteModal(ticket.id));
    return;
  }
  throw new UserError('That ticket action is not available.');
}

async function handleTicketSelect(interaction, parts) {
  checkGuildInteraction(interaction);
  if (parts.action === 'category') {
    const cfg = getConfig(interaction.guildId);
    if (cfg.panelMessageId !== interaction.message?.id || cfg.panelChannelId !== interaction.channelId) throw new UserError('This ticket panel is no longer active. Ask staff to publish a new one.');
    const categoryKey = interaction.values?.[0];
    const category = CATEGORY_MAP.get(categoryKey);
    if (!category) throw new UserError('Select a valid ticket topic.');
    const maxOpen = cfg.maxOpenPerUser;
    if (db.countOpenTickets(interaction.guildId, interaction.user.id) >= maxOpen) throw new UserError(`You have reached the open-ticket limit (**${maxOpen}**). Close an existing ticket first.`);
    await interaction.showModal(ticketCreateModal(categoryKey));
    return;
  }
  if (parts.action === 'manage') {
    const ticket = ticketFromInteraction(interaction, parts.rest[0]);
    const cfg = getConfig(interaction.guildId);
    const allowed = isTicketOwner(ticket, interaction.user.id) || isStaff(interaction.guild, interaction.member, cfg);
    if (!allowed) throw new UserError('Only the ticket opener and support staff can use this menu.');
    if (ticket.status === 'open' && interaction.values?.[0] === 'close' && !isTicketOwner(ticket, interaction.user.id)) assertStaff(interaction, cfg);
    if (ticket.status === 'open' && interaction.values?.[0] === 'claim') assertStaff(interaction, cfg);
    if (['add_user', 'remove_user', 'rename', 'delete', 'transcript'].includes(interaction.values?.[0])) assertStaff(interaction, cfg);
    await ticketStaffAction(interaction, ticket, cfg);
    return;
  }
  if (parts.action === 'participant_add' || parts.action === 'participant_remove') {
    const ticket = db.getTicket(interaction.guildId, parts.rest[0]);
    if (!ticket || ticket.channel_id !== interaction.channelId) throw new UserError('This ticket is no longer active.');
    const cfg = getConfig(interaction.guildId);
    assertStaff(interaction, cfg);
    const userIds = interaction.values || [];
    const existingParticipants = new Set(db.listTicketParticipants(interaction.guildId, ticket.id).map(entry => String(entry.user_id)));
    let changed = 0;
    for (const userId of userIds) {
      if (userId === ticket.opener_id) continue;
      const member = await interaction.guild.members.fetch(userId).catch(() => null);
      if (!member || member.user.bot) continue;
      if (parts.action === 'participant_add') {
        await interaction.channel.permissionOverwrites.edit(userId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true });
        db.addTicketParticipant(interaction.guildId, ticket.id, userId, interaction.user.id);
      } else {
        if (!existingParticipants.has(String(userId))) continue;
        await interaction.channel.permissionOverwrites.delete(userId);
        db.removeTicketParticipant(interaction.guildId, ticket.id, userId);
      }
      changed += 1;
    }
    await interaction.update(payloadFromCard(card({ type: 'success', title: 'Docke Updated Ticket Participants', icon: 'safe', iconGuild: interaction.guildId, body: `> Updated access for **${changed}** member(s) in ticket **#${ticket.id}**.`, timestamp: true })));
    return;
  }
  if (parts.action === 'roles') {
    checkGuildInteraction(interaction);
    assertStaff(interaction);
    const cfg = getConfig(interaction.guildId);
    const selectedRoles = [...new Set((interaction.values || []).map(String))].slice(0, 10);
    if (selectedRoles.includes(interaction.guild.roles.everyone.id)) throw new UserError('The @everyone role cannot be used as a support role.');
    const selectedSet = new Set(selectedRoles);
    const previousSupportRoleIds = [...new Set([...cfg.previousSupportRoleIds, ...cfg.supportRoleIds])]
      .filter(roleId => !selectedSet.has(roleId)).slice(0, 25);
    saveConfig(interaction.guildId, { previousSupportRoleIds, supportRoleIds: selectedRoles });
    await interaction.update(payloadFromCard(card({ type: 'success', title: 'Docke Saved Support Roles', icon: 'safe', iconGuild: interaction.guildId, body: `> Saved **${selectedRoles.length}** support roles. Use **Sync staff access** to apply the new list and revoke removed roles in existing tickets.`, timestamp: true })));
    return;
  }
  if (parts.action === 'channel') {
    checkGuildInteraction(interaction);
    assertStaff(interaction);
    const key = parts.rest[0];
    const channelId = interaction.values?.[0];
    const channel = interaction.guild.channels.cache.get(channelId);
    const configKey = { ticket_category: 'ticketCategoryId', archive_category: 'archiveCategoryId', log_channel: 'logChannelId' }[key];
    if (!configKey || !channel) throw new UserError('That channel selection is no longer available.');
    const expectedType = key === 'log_channel' ? [ChannelType.GuildText, ChannelType.GuildAnnouncement] : [ChannelType.GuildCategory];
    if (!expectedType.includes(channel.type)) throw new UserError('Select the correct channel type for this setting.');
    saveConfig(interaction.guildId, { [configKey]: channelId });
    await interaction.update(payloadFromCard(card({ type: 'success', title: 'Docke Saved Ticket Destination', icon: 'safe', iconGuild: interaction.guildId, body: `> Saved <#${channelId}> for **${key.replaceAll('_', ' ')}**.`, timestamp: true })));
  }
}

async function handleTicketModal(interaction, parts) {
  checkGuildInteraction(interaction);
  if (parts.action === 'create') {
    const subject = interaction.fields.getTextInputValue('subject').trim();
    const details = interaction.fields.getTextInputValue('details').trim();
    if (subject.length < 4 || details.length < 10) throw new UserError('Add a clear subject and at least a little detail so staff can help.');
    await interaction.deferReply({ ephemeral: true });
    try {
      const channel = await createTicketChannel(interaction, parts.rest[0], subject, details);
      await interaction.editReply(payloadFromCard(card({ type: 'success', title: 'Docke Created Ticket', icon: 'safe', iconGuild: interaction.guildId, body: `> Your private ticket is ready: <#${channel.id}>. Keep sensitive credentials out of the conversation.`, timestamp: true })));
    } catch (error) {
      await interaction.editReply(payloadFromCard(card({ type: 'error', title: 'Docke Could Not Create Ticket', icon: 'deny', iconGuild: interaction.guildId, body: `> ${escapeText(error.message, 1000)}`, timestamp: true })));
    }
    return;
  }
  const ticket = ticketFromInteraction(interaction, parts.rest[0]);
  const cfg = getConfig(interaction.guildId);
  if (!isTicketOwner(ticket, interaction.user.id) && !isStaff(interaction.guild, interaction.member, cfg)) throw new UserError('You cannot manage this ticket.');
  if (parts.action === 'close') {
    if (ticket.status !== 'open') throw new UserError('This ticket is already closed.');
    const reason = interaction.fields.getTextInputValue('reason').trim();
    await closeTicket(interaction.guild, interaction.channel, ticket, interaction.user.id, reason);
    await interaction.reply(payloadFromCard(card({ type: 'success', title: 'Docke Closed Ticket', icon: 'safe', iconGuild: interaction.guildId, body: `> Ticket **#${ticket.id}** is closed. Staff or the opener can reopen it from the dropdown.`, timestamp: true }), { ephemeral: true }));
    return;
  }
  if (parts.action === 'rename') {
    if (!isStaff(interaction.guild, interaction.member, cfg) || ticket.status !== 'open') throw new UserError('Only support staff can rename open tickets.');
    const requested = interaction.fields.getTextInputValue('name').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 90);
    if (requested.length < 3) throw new UserError('Use at least three letters, numbers or hyphens for the channel name.');
    try { await interaction.channel.setName(requested); }
    catch (error) { throw new UserError(`Ticket could not be renamed: ${friendlyDiscordError(error)}`); }
    await interaction.reply(payloadFromCard(card({ type: 'success', title: 'Docke Renamed Ticket', icon: 'safe', iconGuild: interaction.guildId, body: `> Channel renamed to **#${requested}**.`, timestamp: true }), { ephemeral: true }));
    return;
  }
  if (parts.action === 'delete') {
    if (!isStaff(interaction.guild, interaction.member, cfg) || ticket.status !== 'closed') throw new UserError('Only staff can delete a closed ticket.');
    if (interaction.fields.getTextInputValue('confirmation').trim() !== 'DELETE') throw new UserError('Confirmation must be exactly `DELETE`. Nothing was deleted.');
    await interaction.reply(payloadFromCard(card({ type: 'warning', title: 'Docke Deleting Ticket', icon: 'warning', iconGuild: interaction.guildId, body: `> Deleting closed ticket **#${ticket.id}**. If a log channel was configured and reachable, the close transcript was sent there.`, timestamp: true }), { ephemeral: true }));
    try { await interaction.channel.delete(`Ticket #${ticket.id} deleted by ${interaction.user.id}`); }
    catch (error) {
      db.updateTicket(interaction.guildId, ticket.id, { status: 'closed' });
      throw new UserError(`The ticket channel could not be deleted: ${friendlyDiscordError(error)}`);
    }
    db.updateTicket(interaction.guildId, ticket.id, { status: 'deleted', channelId: null, closedAt: Date.now() });
  }
}

async function handleAdminSelect(interaction, parts) {
  checkGuildInteraction(interaction);
  if (parts.action === 'action') return setupAction(interaction, interaction.values?.[0]);
  if (parts.action === 'roles' || parts.action === 'channel') return handleTicketSelect(interaction, parts);
  throw new UserError('That ticket setup action is not available.');
}

async function handleAdminModal(interaction, parts) {
  checkGuildInteraction(interaction);
  assertStaff(interaction);
  const value = Number(interaction.fields.getTextInputValue('value'));
  if (!Number.isInteger(value)) throw new UserError('Enter a whole number.');
  if (parts.rest[0] === 'max_open') {
    if (value < 1 || value > MAX_OPEN_TICKETS) throw new UserError('The limit must be from 1 to 10.');
    saveConfig(interaction.guildId, { maxOpenPerUser: value });
  } else if (parts.rest[0] === 'auto_close') {
    if (value < 0 || value > 720) throw new UserError('Use 0 to disable auto-close or a value from 1 to 720 hours.');
    saveConfig(interaction.guildId, { autoCloseHours: value });
  } else throw new UserError('That setup value is no longer available.');
  await interaction.reply(payloadFromCard(card({ type: 'success', title: 'Docke Saved Ticket Setting', icon: 'safe', iconGuild: interaction.guildId, body: `> ${parts.rest[0] === 'max_open' ? `Members may now have **${value}** open tickets.` : value ? `Inactive tickets close after **${value} hours**.` : 'Automatic inactivity close is disabled.'}`, timestamp: true }), { ephemeral: true }));
}

async function recordMessage(message) {
  if (!message?.guild || !message.channel?.topic?.includes('DockeTicket:')) return false;
  return db.touchTicket(message.guild.id, message.channel.id, message.createdTimestamp || Date.now());
}

function startWatcher(client) {
  watcherClient = client;
  if (watcher) clearInterval(watcher);
  watcher = setInterval(() => { void runAutoClose(); }, AUTO_CLOSE_CHECK_MS);
  watcher.unref?.();
  void runAutoClose();
}

async function runAutoClose() {
  if (watcherBusy || !watcherClient) return;
  watcherBusy = true;
  try {
    for (const guild of watcherClient.guilds.cache.values()) {
      const cfg = getConfig(guild.id);
      if (!cfg.autoCloseHours) continue;
      const cutoff = Date.now() - cfg.autoCloseHours * 60 * 60 * 1000;
      const due = db.listTickets(guild.id, 'open', 500).filter(ticket => ticket.last_activity_at < cutoff);
      for (const ticket of due) {
        const channel = guild.channels.cache.get(ticket.channel_id);
        if (!channel) {
          db.updateTicket(guild.id, ticket.id, { status: 'deleted', channelId: null, closeReason: 'Ticket channel was missing during inactivity check' });
          continue;
        }
        try { await closeTicket(guild, channel, ticket, null, 'Automatically closed after inactivity', true); }
        catch (error) { log.warn('Could not auto-close inactive ticket', { guildId: guild.id, ticketId: ticket.id, message: error.message }); }
      }
    }
  } finally { watcherBusy = false; }
}

function stopWatcher() {
  if (watcher) clearInterval(watcher);
  watcher = null;
  watcherClient = null;
}

registerNamespace('ticket', { select: handleTicketSelect, modal: handleTicketModal });
registerNamespace('ticketadmin', { select: handleAdminSelect, modal: handleAdminModal });

module.exports = {
  CATEGORIES,
  DEFAULT_CONFIG,
  getConfig,
  saveConfig,
  buildPublicPanel,
  buildAdminPanel,
  buildTicketCard,
  publishPanel,
  createTicketChannel,
  makeTranscript,
  startWatcher,
  stopWatcher,
  recordMessage,
  runAutoClose,
  _internal: { isStaff, handleTicketSelect, handleTicketModal, handleAdminSelect, handleAdminModal, closeTicket, reopenTicket, logTicket, getConfig },
};
