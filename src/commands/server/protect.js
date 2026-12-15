'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { UserError } = require('../../utils/errors');
const { card, kvLines, escapeText } = require('../../utils/ui');
const { extractChannelTarget, extractRoleTarget, parseEmojiMention } = require('../../utils/parse');
const {
  addProtectedResource,
  removeProtectedResource,
  listProtectedResources,
} = require('../../utils/db');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const { resolveChannel, resolveRole } = require('../../utils/discord');

const TYPE_LABELS = {
  channel: 'Channel',
  role: 'Role',
  emoji: 'Emoji',
  sticker: 'Sticker',
};

function parseTarget(guild, type, rest) {
  if (type === 'channel') {
    const { id } = extractChannelTarget(rest);
    return id ? resolveChannel(guild, id) : null;
  }
  if (type === 'role') {
    const { id } = extractRoleTarget(rest);
    return id ? resolveRole(guild, id) : null;
  }
  if (type === 'emoji') {
    const parsed = parseEmojiMention(rest.trim());
    if (parsed) return guild.emojis.cache.get(parsed.id) || null;
    const idMatch = rest.trim().match(/^(\d{15,25})$/);
    return idMatch ? guild.emojis.cache.get(idMatch[1]) || null : null;
  }
  if (type === 'sticker') {
    const idMatch = rest.trim().match(/^(\d{15,25})$/);
    return idMatch ? guild.stickers.cache.get(idMatch[1]) || null : null;
  }
  return null;
}

module.exports = {
  name: 'protect',
  category: 'Server Management',
  description: 'Protect resources from cleanup so .kill never deletes them.',
  usage: '.protect <list|add|remove> <channel|role|emoji|sticker> <resource>',
  permissions: ['Administrator'],
  cooldown: 2,
  async execute(ctx) {
    const { guild, member } = ctx;
    const action = (ctx.args[0] || 'list').toLowerCase();

    if (action === 'list') {
      const resources = listProtectedResources(guild.id);
      const lines = resources.map(row => `- ${TYPE_LABELS[row.type] || row.type}: \`${row.resource_id}\``);
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Protected Resources',
          icon: 'shield',
          iconGuild: ctx.guild?.id,
          body: lines.length ? lines.join('\n') : 'No protected resources are configured for this server.',
          blocks: [
            '**Important**\nThe @everyone role, managed roles, roles and channels I cannot manage, and the active cleanup channel are always protected automatically.',
            '**Usage**\n`.protect add channel #channel`\n`.protect add role @role`\n`.protect add emoji <:name:ID>`\n`.protect remove channel #channel`',
          ],
          timestamp: true,
        }),
      );
      return;
    }

    if (action !== 'add' && action !== 'remove') {
      throw new UserError('Use `.protect list`, `.protect add <type> <resource>` or `.protect remove <type> <resource>`.');
    }

    const type = String(ctx.args[1] || '').toLowerCase();
    if (!TYPE_LABELS[type]) {
      throw new UserError('Specify a resource type: `channel`, `role`, `emoji` or `sticker`.');
    }
    const rest = ctx.rawArgs.split(/\s+/).slice(2).join(' ');
    if (!rest) {
      throw new UserError(`Mention the ${type} to ${action}.\n\n**Usage**\n\`.protect ${action} ${type} <resource>\``);
    }

    const resource = await parseTarget(guild, type, rest);
    if (!resource) {
      throw new UserError(`That ${type} could not be found in this server.`);
    }

    if (action === 'add') {
      const added = addProtectedResource(guild.id, type, resource.id, member.id);
      if (!added) throw new UserError('That resource is already protected.');
    } else {
      const removed = removeProtectedResource(guild.id, type, resource.id);
      if (!removed) throw new UserError('That resource is not in the protected list.');
    }

    await logEvent(guild, {
      type: 'info',
      title: 'Configuration Changed',
      blocks: [
        kvBlock([
          ['Setting', `Protected resource ${action === 'add' ? 'added' : 'removed'}`],
          ['Type', TYPE_LABELS[type]],
          ['Resource', `${escapeText(resource.name || 'Unknown', 80)} \`${resource.id}\``],
          ['Changed By', userLine(member.user)],
        ]),
      ],
    });

    const resources = listProtectedResources(guild.id, type);
    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Protection Updated',
        icon: 'shield',
        iconGuild: ctx.guild?.id,
        blocks: [
          kvLines([
            ['Type', TYPE_LABELS[type]],
            ['Resource', `${escapeText(resource.name || 'Unknown', 80)} (${resource.id})`],
            ['Result', action === 'add' ? 'Protected from cleanup' : 'Removed from protection'],
            [
              `Protected ${TYPE_LABELS[type]}s`,
              resources.length ? resources.map(r => `\`${r.resource_id}\``).join(', ') : 'None',
            ],
          ]),
        ],
        timestamp: true,
      }),
    );
  },
};
