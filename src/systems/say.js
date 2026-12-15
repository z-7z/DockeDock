'use strict';

/**
 * `.say` — speak on behalf of the server owner (v1.5).
 *
 * Discord modals can only be opened from an interaction, so the prefix command
 * posts a small panel first:
 *
 *   1. `.say [#channel]` (Administrator only) replies with the "Docke Say"
 *      panel — a **Write Owner Message** button.
 *   2. The button opens a modal with **two textboxes**:
 *        - Title       (the message title)
 *        - Description (the message body)
 *   3. Submitting the modal posts the owner message card in the channel (the
 *      current one, or the `#channel` given to the command). The card shows
 *      the server owner's name and avatar, and the official DockeDock link.
 *
 * Branding rules (v1.5):
 *   - Card TITLES only ever contain the Docke emoji — never another emoji.
 *   - The other emojis (3D Fluency icons) are used inside the descriptions.
 *
 * The modal submit acknowledges the interaction FIRST (an ephemeral "Docke
 * Think.." reply) and only then posts, so Discord never shows "DockeDock didn't
 * respond in time".
 */

const {
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  PermissionFlagsBits,
  ChannelType,
  ChannelSelectMenuBuilder,
} = require('discord.js');
const { createLogger } = require('../utils/logger');
const { UserError } = require('../utils/errors');
const {
  card,
  escapeText,
  kvLines,
  payloadFromCard,
  thinkingCard,
  actionRow,
  button,
} = require('../utils/ui');
const { icon } = require('../utils/icons');
const { isAcknowledged, updateCard } = require('../utils/interact');
const { registerNamespace } = require('./interactions');
const { logEvent, kvBlock, userLine } = require('./modlog');
const { hasPermission } = require('../utils/discord');

const log = createLogger('Say');

const MAX_TITLE_LENGTH = 80;
const MAX_DESCRIPTION_LENGTH = 2000;

// ------------------------------------------------------------------ helpers

function isAdministrator(member) {
  return hasPermission(member, PermissionFlagsBits.Administrator);
}

/** Administrator check that also works when the member object is partial. */
function isAdministratorInteraction(interaction) {
  try {
    if (interaction.memberPermissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  } catch {
    // fall through to the member check
  }
  return Boolean(interaction.member && isAdministrator(interaction.member));
}

/**
 * Sanitise owner-message text: keep ordinary markdown intact but strip control
 * characters, neutralise mentions (so nothing renders as a mention or pings)
 * and enforce the maximum length.
 */
function sanitizeOwnerText(input, maxLength) {
  if (input === undefined || input === null) return '';
  let text = String(input);
  // eslint-disable-next-line no-control-regex
  text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  text = text.replace(/@(everyone|here)/gi, '@\u200b$1');
  text = text.replace(/<(@[!&]?|#|:|a:|t:)/g, '<\u200b$1');
  if (text.length > maxLength) {
    text = `${text.slice(0, Math.max(0, maxLength - 1))}…`;
  }
  return text.trim();
}

// -------------------------------------------------------------------- modal

/**
 * The `.say` modal with the **two textboxes**: Title and Description.
 * The target channel id travels inside the modal custom id
 * (`say:modal:<channelId>`).
 */
function buildSayModal(channelId, options = {}) {
  const modal = new ModalBuilder()
    .setCustomId(`say:modal:${channelId || 'current'}`)
    .setTitle('Docke Say — Owner Message');

  const titleInput = new TextInputBuilder()
    .setCustomId('say_title')
    .setLabel('Title')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(MAX_TITLE_LENGTH)
    .setPlaceholder('Write the message title');

  const descriptionInput = new TextInputBuilder()
    .setCustomId('say_description')
    .setLabel('Description')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(MAX_DESCRIPTION_LENGTH)
    .setPlaceholder('Write the message description');

  if (options.title) titleInput.setValue(String(options.title).slice(0, MAX_TITLE_LENGTH));
  if (options.description) {
    descriptionInput.setValue(String(options.description).slice(0, MAX_DESCRIPTION_LENGTH));
  }

  modal.addComponents(actionRow(titleInput), actionRow(descriptionInput));
  return modal;
}

// -------------------------------------------------------------------- cards

/**
 * The `.say` panel card posted by the command. Its button opens the modal.
 * The title carries only the Docke emoji (ui.card); the icons live in the
 * description blocks.
 */
function buildSayPanel(channelId, guild, notice) {
  const gid = guild?.id || null;
  const megaphone = icon('megaphone', gid);
  const gear = icon('gear', gid);
  return card({
    type: 'info',
    title: 'Docke Say',
    body: notice
      ? `> ${escapeText(notice, 200)}`
      : `> ${megaphone ? `${megaphone} ` : ''}Write a message that will be sent on behalf of **${escapeText(guild?.name || 'this server', 100)}'s** owner.`,
    blocks: [
      kvLines([
        ['Title', 'The message title'],
        ['Description', 'The message body'],
        ['Who can use it', 'Administrators only'],
        ['Channel', channelId ? `<#${channelId}>` : 'This channel (change it with the dropdown)'],
      ]),
      `${gear ? `${gear} ` : ''}The **Write Owner Message** button opens a window with two textboxes.`,
    ],
    rows: [
      // v1.9: the administrator can pick any text channel for the message.
      actionRow(buildSayChannelPicker(channelId)),
      actionRow(
        button({
          id: `say:open:${channelId || 'current'}`,
          label: 'Write Owner Message',
        }),
      ),
    ],
    timestamp: true,
  });
}

/**
 * v1.9: the channel picker shown on the `.say` panel. Discord's own channel
 * select lists every text/announcement channel; the administrator can change
 * the destination without re-running the command.
 */
function buildSayChannelPicker(channelId) {
  const picker = new ChannelSelectMenuBuilder()
    .setCustomId(`say:channel:${channelId || 'current'}`)
    .setPlaceholder('Choose the destination channel')
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement])
    .setMinValues(1)
    .setMaxValues(1);
  if (channelId && channelId !== 'current' && /^\d+$/.test(channelId)) {
    picker.setDefaultChannels([channelId]);
  }
  return picker;
}

/**
 * The public owner message card.
 * Title: the administrator's title with ONLY the Docke emoji (added by
 * ui.card). Description: the body, the owner signature and the official link.
 */
function buildOwnerMessageCard(options = {}) {
  const gid = options.guildId || null;
  const title = sanitizeOwnerText(options.title, MAX_TITLE_LENGTH).replace(/\s+/g, ' ') || 'Announcement';
  const description = sanitizeOwnerText(options.description, MAX_DESCRIPTION_LENGTH);
  const ownerName = escapeText(options.ownerName || 'Server Owner', 64);
  const crown = icon('crown', gid);

  // v1.6: no owner picture (no thumbnail) — the owner name is only a plain
  // signature line with the crown icon, and the official server link is not
  // repeated on every owner message.
  // v1.7: the owner message also shows when it was published (relative time).
  const now = options.timestamp ?? Date.now();
  return card({
    type: 'info',
    title,
    body: description,
    blocks: [
      `${crown ? `${crown} ` : ''}— ${ownerName}`,
      `-# Published <t:${Math.floor(new Date(now).getTime() / 1000)}:R>`,
    ],
    timestamp: true,
  });
}

// -------------------------------------------------------------------- owner

async function resolveOwner(guild) {
  const fallback = { name: 'Server Owner', avatar: null };
  if (!guild || !guild.ownerId) return fallback;
  try {
    const cached = guild.members?.cache?.get?.(guild.ownerId);
    if (cached?.user) {
      return {
        name: cached.user.username || 'Server Owner',
        avatar: typeof cached.user.displayAvatarURL === 'function'
          ? cached.user.displayAvatarURL({ extension: 'png', size: 256 })
          : null,
      };
    }
    if (typeof guild.fetchOwner === 'function') {
      const owner = await guild.fetchOwner();
      if (owner?.user) {
        return {
          name: owner.user.username || 'Server Owner',
          avatar: typeof owner.user.displayAvatarURL === 'function'
            ? owner.user.displayAvatarURL({ extension: 'png', size: 256 })
            : null,
        };
      }
    }
  } catch (error) {
    log.debug('Could not resolve the server owner', error);
  }
  return fallback;
}

async function resolveTargetChannel(guild, channelId, fallbackChannel) {
  if (channelId && channelId !== 'current' && guild) {
    let channel = guild.channels?.cache?.get?.(channelId) || null;
    if (!channel && typeof guild.channels?.fetch === 'function') {
      try {
        channel = await guild.channels.fetch(channelId);
      } catch {
        channel = null;
      }
    }
    return channel || null;
  }
  return fallbackChannel || null;
}

/** Post the owner message card in the channel and write the mod-log entry. */
async function postOwnerMessage({ guild, channel, title, description, actor, guildId }) {
  const owner = await resolveOwner(guild);
  const built = buildOwnerMessageCard({
    title,
    description,
    ownerName: owner.name,
    guildId: guild?.id || guildId || null,
  });
  const message = await channel.send(payloadFromCard(built));
  const guildForLog = guild || null;
  if (guildForLog) {
    logEvent(guildForLog, {
      type: 'info',
      title: 'Sent Owner Message',
      blocks: [
        kvBlock([
          ['Sent By', userLine(actor?.user || actor)],
          ['Channel', channel.id ? `<#${channel.id}>` : undefined],
          ['Posted As', owner.name],
          ['Title', escapeText(title, MAX_TITLE_LENGTH)],
          ['Description', escapeText(String(description || '').slice(0, 300), 300)],
        ]),
      ],
      dedupeKey: `say:${guildForLog.id}:${channel.id}:${Date.now()}`,
    }).catch(() => {});
  }
  return message;
}

// ------------------------------------------------------------- interactions

/** Button on the `.say` panel: opens the two-textbox modal (first response). */
async function handleSayOpen(interaction, parts = {}) {
  if (!isAdministratorInteraction(interaction)) {
    throw new UserError('You need the **Administrator** permission to use `.say`.', { title: 'Docke Error' });
  }
  const channelId = Array.isArray(parts.rest) && parts.rest[0] ? parts.rest[0] : 'current';
  try {
    await interaction.showModal(buildSayModal(channelId));
  } catch (error) {
    log.debug('Could not open the say modal', error);
    if (!isAcknowledged(interaction)) {
      await replyEphemeral(interaction, card({
        type: 'error',
        title: 'Docke Error',
        body: '> The message editor could not be opened. Run `.say` again.',
        timestamp: true,
      }));
    }
  }
}

/** Modal submit: ACK first, then post the owner message. */
async function handleSayModal(interaction, parts = {}) {
  let channelId = Array.isArray(parts.rest) && parts.rest[0] ? parts.rest[0] : 'current';
  // v1.9: the panel may have been opened for another channel via the picker.
  if (!channelId || channelId === 'current') channelId = interaction.channelId || 'current';

  if (!isAdministratorInteraction(interaction)) {
    await replyEphemeral(interaction, card({
      type: 'error',
      title: 'Docke Error',
      body: '> You need the **Administrator** permission to use `.say`.',
      timestamp: true,
    }));
    return;
  }

  const title = sanitizeOwnerText(interaction.fields?.getTextInputValue?.('say_title') ?? '', MAX_TITLE_LENGTH)
    .replace(/\s+/g, ' ');
  const description = sanitizeOwnerText(interaction.fields?.getTextInputValue?.('say_description') ?? '', MAX_DESCRIPTION_LENGTH);

  if (!title) {
    await replyEphemeral(interaction, card({
      type: 'error',
      title: 'Docke Error',
      body: '> The **Title** textbox cannot be empty.',
      timestamp: true,
    }));
    return;
  }
  if (!description) {
    await replyEphemeral(interaction, card({
      type: 'error',
      title: 'Docke Error',
      body: '> The **Description** textbox cannot be empty.',
      timestamp: true,
    }));
    return;
  }

  // ACK first: reply immediately with an ephemeral "Docke Think.." card, then
  // post the owner message and paint the result over that same card. Nothing
  // slow ever happens inside Discord's 3 second window.
  let acknowledged = false;
  try {
    await interaction.reply(payloadFromCard(thinkingCard('say', '.'), { ephemeral: true }));
    acknowledged = true;
  } catch (error) {
    log.debug('say thinking ACK failed; trying deferReply', error);
    try {
      await interaction.deferReply({ flags: 64 });
      acknowledged = true;
    } catch (deferError) {
      log.debug('say deferReply failed as well', deferError);
    }
  }

  const guild = interaction.guild || null;
  const fallbackChannel = interaction.channel || (guild?.channels?.cache?.get?.(interaction.channelId) ?? null);
  let channel = null;
  try {
    channel = await resolveTargetChannel(guild, channelId, fallbackChannel);
  } catch {
    channel = null;
  }

  try {
    if (!channel || typeof channel.send !== 'function') {
      throw new UserError('The target channel could not be found. Check that I can see it.');
    }
    await postOwnerMessage({
      guild,
      channel,
      title,
      description,
      actor: interaction.user,
      guildId: interaction.guildId,
    });
    const gid = guild?.id || interaction.guildId || null;
    const safe = icon('safe', gid);
    await deliverResult(
      interaction,
      card({
        type: 'success',
        title: 'Docke Sent Message',
        body: `> ${safe ? `${safe} ` : ''}The owner message **${escapeText(title, MAX_TITLE_LENGTH)}** was posted in <#${channel.id}>.`,
        blocks: [
          kvLines([
            ['Channel', `<#${channel.id}>`],
            ['Title', escapeText(title, MAX_TITLE_LENGTH)],
            ['Description', escapeText(description.slice(0, 200), 200)],
          ]),
        ],
        timestamp: true,
      }),
      acknowledged,
    );
  } catch (error) {
    const isUser = error instanceof UserError;
    const body = isUser
      ? error.message
      : 'The message could not be posted. Check that I can send messages in that channel.';
    if (!isUser) log.warn('Could not post the owner message', error);
    await deliverResult(
      interaction,
      card({ type: 'error', title: 'Docke Error', body: `> ${body}`, timestamp: true }),
      acknowledged,
    );
  }
}

/** First-response ephemeral reply. */
async function replyEphemeral(interaction, builtCard) {
  const payload = payloadFromCard(builtCard, { ephemeral: true });
  try {
    await interaction.reply(payload);
    return true;
  } catch (error) {
    log.debug('Could not deliver the say card', error);
    try {
      if (typeof interaction.deferReply === 'function') {
        await interaction.deferReply({ flags: 64 });
        await interaction.editReply(payloadFromCard(builtCard));
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }
}

/**
 * Deliver the result after the ACK. The ephemeral reply/editReply pair keeps
 * the response ephemeral; no public follow-up is ever sent.
 */
async function deliverResult(interaction, builtCard, acknowledged) {
  if (acknowledged) {
    try {
      await interaction.editReply(payloadFromCard(builtCard));
      return true;
    } catch (error) {
      log.debug('say editReply failed; trying followUp', error);
      try {
        if (typeof interaction.followUp === 'function') {
          await interaction.followUp(payloadFromCard(builtCard, { ephemeral: true }));
          return true;
        }
      } catch (followError) {
        log.debug('say followUp failed too', followError);
      }
      return updateCard(interaction, builtCard);
    }
  }
  return replyEphemeral(interaction, builtCard);
}

/**
 * v1.9: channel picker on the `.say` panel. The chosen channel is written into
 * the redrawn panel (the custom ids carry it), so the **Write Owner Message**
 * button opens the modal for that channel.
 */
async function handleSayChannelSelect(interaction, parts = {}) {
  if (!isAdministratorInteraction(interaction)) {
    throw new UserError('You need the **Administrator** permission to use `.say`.', { title: 'Docke Error' });
  }
  const chosen = interaction.values?.[0] || null;
  const guild = interaction.guild || null;
  if (!chosen) throw new UserError('Pick a channel from the list.');
  let channel = guild?.channels?.cache?.get?.(chosen) || null;
  if (!channel && typeof guild?.channels?.fetch === 'function') {
    try {
      channel = await guild.channels.fetch(chosen);
    } catch {
      channel = null;
    }
  }
  if (!channel) throw new UserError('That channel could not be found in this server.');
  if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) {
    throw new UserError('Pick a regular text channel for owner messages.');
  }
  await updateCard(interaction, buildSayPanel(channel.id, guild, `Channel set to <#${channel.id}>. Press **Write Owner Message** to continue.`));
  void parts;
}

registerNamespace('say', {
  button: (interaction, parts) => handleSayOpen(interaction, parts),
  select: (interaction, parts) => handleSayChannelSelect(interaction, parts),
  modal: (interaction, parts) => handleSayModal(interaction, parts),
});

module.exports = {
  MAX_TITLE_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  isAdministrator,
  isAdministratorInteraction,
  sanitizeOwnerText,
  buildSayModal,
  buildSayPanel,
  buildSayChannelPicker,
  buildOwnerMessageCard,
  postOwnerMessage,
  _internal: {
    handleSayOpen,
    handleSayModal,
    handleSayChannelSelect,
    resolveOwner,
    resolveTargetChannel,
  },
};
