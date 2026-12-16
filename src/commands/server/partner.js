'use strict';

const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, kvLines, escapeText, payloadFromCard } = require('../../utils/ui');
const { extractChannelTarget } = require('../../utils/parse');
const { resolveChannel } = require('../../utils/discord');
const partner = require('../../systems/partner');
const {
  getPartner,
  listPartners,
} = require('../../utils/db');
const { fullTimestamp } = require('../../utils/time');

module.exports = {
  name: 'partner',
  category: 'Server Management',
  description: 'Bot owner only. Partner the open-source DockeDock project with another server: creates a partnership room there and posts a partnership card with @here and the GitHub link.',
  usage: '.partner add <guild id | invite> [room name]  •  .partner list [all]  •  .partner refresh <id>  •  .partner remove <id>  •  .partner text <message>  •  .partner panel [#channel]',
  aliases: ['partnership', 'partners'],
  ownerOnly: true,
  cooldown: 3,
  async execute(ctx) {
    const { client, guild, member, channel, rawArgs, args } = ctx;
    const action = (args[0] || '').toLowerCase();
    const rest = rawArgs.replace(/^\S+\s*/, '').trim();

    // Bot owner only — checked before anything else.
    partner.assertBotOwner(member?.id || ctx.author?.id);

    // ---- .partner (status) ------------------------------------------------
    if (!action) {
      await ctx.reply(partner.buildPartnerStatusCard(guild, client?.application?.owner?.id || require('../../config').ownerId));
      return;
    }

    // ---- .partner list [all] ----------------------------------------------
    if (action === 'list' || action === 'all') {
      const showAll = action === 'all' || /\ball\b/i.test(rest);
      const records = listPartners(guild.id, showAll ? null : 'active');
      await ctx.reply(partner.buildPartnerListCard(guild, records, { showAll }));
      return;
    }

    // ---- .partner text <message> ------------------------------------------
    if (action === 'text' || action === 'message') {
      if (!rest) {
        await ctx.reply(
          card({
            type: 'info',
            title: 'Docke Partnership',
            icon: 'megaphone',
            iconGuild: guild.id,
            body: '> The partnership message shown in partner servers.',
            blocks: [
              `**Current message**\n${escapeText(partner.getPartnerText(guild.id), partner.MAX_PARTNER_TEXT_LENGTH)}`,
              `\`.partner text <message>\` sets it (max ${partner.MAX_PARTNER_TEXT_LENGTH} characters). \`.partner text reset\` restores the default.`,
            ],
            timestamp: true,
          }),
        );
        return;
      }
      if (rest.toLowerCase() === 'reset') {
        partner.setPartnerText(guild.id, null);
        await ctx.reply(
          card({
            type: 'success',
            title: 'Docke Reset Partnership Message',
            icon: 'megaphone',
            iconGuild: guild.id,
            body: '> The default partnership message is back.',
            blocks: [`**Default message**\n${escapeText(partner.DEFAULT_PARTNER_TEXT, partner.MAX_PARTNER_TEXT_LENGTH)}`],
            timestamp: true,
          }),
        );
        return;
      }
      if (rest.length > partner.MAX_PARTNER_TEXT_LENGTH) {
        throw new UserError(`The partnership message can be at most **${partner.MAX_PARTNER_TEXT_LENGTH}** characters long.`);
      }
      partner.setPartnerText(guild.id, rest);
      await ctx.reply(
        card({
          type: 'success',
          title: 'Docke Updated Partnership Message',
          icon: 'megaphone',
          iconGuild: guild.id,
          body: '> The new message is used the next time a partnership card is posted or refreshed.',
          blocks: [`\`Message\`  ${escapeText(rest, partner.MAX_PARTNER_TEXT_LENGTH)}`],
          timestamp: true,
        }),
      );
      return;
    }

    // ---- .partner panel [#channel] ----------------------------------------
    if (action === 'panel' || action === 'info') {
      const { id: channelId } = extractChannelTarget(rest);
      let target = channel || null;
      if (channelId) {
        target = await resolveChannel(guild, channelId);
        if (!target) throw new UserError('That channel could not be found in this server.');
      }
      if (!target || typeof target.send !== 'function') throw new UserError('The partnership panel channel could not be found.');
      const built = partner.buildPartnerPanelCard(guild);
      await target.send(payloadFromCard(built));
      await ctx.reply(
        card({
          type: 'success',
          title: 'Docke Sent Partnership Panel',
          icon: 'megaphone',
          iconGuild: guild.id,
          body: `> The partnership panel was posted in <#${target.id}>.`,
          timestamp: true,
        }),
      );
      return;
    }

    // ---- .partner refresh <id> --------------------------------------------
    if (action === 'refresh' || action === 'repost') {
      const id = Number.parseInt(rest.replace(/\D+/g, ' ').trim().split(/\s+/)[0], 10);
      if (!Number.isFinite(id)) throw new UserError('Give the partnership ID.\n\n**Usage**\n`.partner refresh <id>`');
      const record = getPartner(id);
      if (!record || record.owner_guild_id !== guild.id) throw new UserError('That partnership could not be found in this server.');
      if (record.status !== 'active') throw new UserError('That partnership has already ended.');
      try {
        const result = await partner.refreshPartnership(client, record);
        await ctx.reply(
          card({
            type: 'success',
            title: 'Docke Reposted Partnership',
            icon: 'megaphone',
            iconGuild: guild.id,
            body: `> The partnership card for **${escapeText(record.partner_name, 80)}** was ${result.edited ? 'updated' : 'posted again'} in <#${result.channel.id}>.`,
            timestamp: true,
          }),
        );
      } catch (error) {
        const isUser = error instanceof UserError;
        throw new UserError(isUser ? error.message : `The partnership could not be refreshed: ${friendlyDiscordError(error)}`);
      }
      return;
    }

    // ---- .partner remove <id> ---------------------------------------------
    if (action === 'remove' || action === 'end' || action === 'delete') {
      const id = Number.parseInt(rest.replace(/\D+/g, ' ').trim().split(/\s+/)[0], 10);
      if (!Number.isFinite(id)) throw new UserError('Give the partnership ID.\n\n**Usage**\n`.partner remove <id>`');
      const record = getPartner(id);
      if (!record || record.owner_guild_id !== guild.id) throw new UserError('That partnership could not be found in this server.');
      if (record.status !== 'active') throw new UserError('That partnership has already ended.');
      await ctx.reply(
        card({
          type: 'warning',
          title: 'Docke End Partnership',
          icon: 'warning',
          iconGuild: guild.id,
          body: `> End the partnership with **${escapeText(record.partner_name, 80)}**?`,
          blocks: [
            kvLines([
              ['Partnership ID', `\`${record.id}\``],
              ['Partner Server', `\`${record.partner_guild_id}\``],
              ['Partnership Room', record.channel_id ? `<#${record.channel_id}>` : 'Unknown'],
              ['Created', record.created_at ? fullTimestamp(record.created_at) : 'Unknown'],
            ]),
            'The partnership room in the partner server will be **deleted**. This cannot be undone.',
          ],
          rows: [
            require('../../utils/ui').actionRow(
              require('../../utils/ui').button({ id: `partner:confirmremove:${record.id}`, label: 'End Partnership' }),
              require('../../utils/ui').button({ id: `partner:cancel:${record.id}`, label: 'Cancel' }),
            ),
          ],
          timestamp: true,
        }),
      );
      return;
    }

    // ---- .partner add <guild id | invite> [room name] ----------------------
    if (action === 'add' || action === 'create' || action === 'start') {
      if (!rest) {
        throw new UserError('Give the partner server ID or an invite link.\n\n**Usage**\n`.partner add <guild id | invite> [room name]`');
      }
      // The room name is the last word(s) only when the first token is a guild
      // id or invite; keep the parsing predictable: first token is the target.
      const tokens = rest.split(/\s+/);
      const target = tokens[0];
      const roomNameRaw = tokens.slice(1).join(' ').trim();
      const roomName = roomNameRaw ? normalizeRoomName(roomNameRaw) : null;

      if (roomName && roomName.length > partner.MAX_CHANNEL_NAME_LENGTH) {
        throw new UserError(`The room name can be at most **${partner.MAX_CHANNEL_NAME_LENGTH}** characters long.`);
      }

      const resolved = await partner.resolvePartnerGuild(client, target);
      if (!resolved) throw new UserError('That server or invite could not be found. Check the ID or invite link and try again.');
      if (resolved.guildId === guild.id) throw new UserError('You cannot partner with the same server.');

      if (!resolved.guild) {
        await ctx.reply(partner.buildInviteNeededCard(client, resolved.guildId, guild));
        return;
      }

      const existing = require('../../utils/db').findPartner(guild.id, resolved.guild.id);
      if (existing && existing.status === 'active') {
        await ctx.reply(
          card({
            type: 'info',
            title: 'Docke Partnership Exists',
            icon: 'megaphone',
            iconGuild: guild.id,
            body: `> **DockeDock** is already partnered with **${escapeText(existing.partner_name, 80)}**.`,
            blocks: [
              kvLines([
                ['Partnership ID', `\`${existing.id}\``],
                ['Partnership Room', existing.channel_id ? `<#${existing.channel_id}>` : 'Unknown'],
              ]),
              'Use `.partner refresh <id>` to repost the card, or `.partner remove <id>` to end it.',
            ],
            rows: [
              require('../../utils/ui').actionRow(
                require('../../utils/ui').button({ id: `partner:refresh:${existing.id}`, label: 'Repost Message' }),
                require('../../utils/ui').button({ id: `partner:remove:${existing.id}`, label: 'End Partnership' }),
              ),
            ],
            timestamp: true,
          }),
        );
        return;
      }

      try {
        const result = await partner.createPartnership(client, guild, resolved.guild, {
          channelName: roomName || partner.getPartnerChannelName(guild.id),
          inviteUrl: resolved.invite || null,
          createdBy: member?.id || ctx.author?.id || null,
          createdByUser: member?.user || ctx.author,
        });
        const url = partner.channelUrl(resolved.guild.id, result.channel?.id);
        await ctx.reply(partner.buildPartnerCreatedCard(result.partner, url));
        if (!result.canMentionEveryone) {
          await ctx.reply(
            card({
              type: 'warning',
              title: 'Docke Warning',
              icon: 'warning',
              iconGuild: guild.id,
              body: '> The partnership card was posted without the `@here` ping because I do not have **Mention @everyone, @here** in the partner server.',
              timestamp: true,
            }),
          );
        }
      } catch (error) {
        const isUser = error instanceof UserError;
        if (!isUser) throw error;
        throw new UserError(error.message);
      }
      return;
    }

    throw new UserError(
      'Unknown partnership option.\n\n**Usage**\n`.partner add <guild id | invite>`\n`.partner list`\n`.partner refresh <id>`\n`.partner remove <id>`\n`.partner text <message>`\n`.partner panel [#channel]`',
    );
  },
};

/** Normalise a partnership room name to a valid Discord channel name. */
function normalizeRoomName(raw) {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return cleaned || null;
}

module.exports.normalizeRoomName = normalizeRoomName;
