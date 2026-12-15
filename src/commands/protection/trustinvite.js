'use strict';

const { UserError } = require('../../utils/errors');
const { card, kvLines } = require('../../utils/ui');
const { extractInviteCandidates } = require('../../utils/invites');
const { addTrustedInvite, removeTrustedInvite, listTrustedInvites } = require('../../utils/db');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');

function extractCode(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const candidates = extractInviteCandidates(text);
  if (candidates.length) return candidates[0].code;
  const bare = text.match(/^[A-Za-z0-9-]{2,32}$/);
  return bare ? bare[0].toLowerCase() : null;
}

module.exports = {
  name: 'trustinvite',
  category: 'Protection',
  description: 'Manage trusted Discord invites that automode never removes.',
  usage: '.trustinvite <add|remove|list> [code or url]',
  permissions: ['ManageGuild'],
  cooldown: 2,
  async execute(ctx) {
    const action = (ctx.args[0] || 'list').toLowerCase();
    const guild = ctx.guild;

    if (action === 'list') {
      const trusted = listTrustedInvites(guild.id);
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Trusted Invites',
          icon: 'info',
          iconGuild: guild?.id,
          body: trusted.length
            ? trusted.map(r => `- \`${r.code}\``).join('\n')
            : 'No trusted invites are configured for this server.',
          blocks: [
            '**Usage**\n`.trustinvite add <code or url>`\n`.trustinvite remove <code>`',
          ],
          timestamp: true,
        }),
      );
      return;
    }

    if (action === 'add') {
      const code = extractCode(ctx.rawArgs.split(/\s+/).slice(1).join(' '));
      if (!code) {
        throw new UserError('Provide an invite code or link.\n\n**Usage**\n`.trustinvite add <code or url>`');
      }
      const added = addTrustedInvite(guild.id, code, ctx.author.id);
      if (!added) throw new UserError('That invite code is already trusted in this server.');
      await logEvent(guild, {
        type: 'info',
        title: 'Changed Configuration',
        blocks: [
          kvBlock([
            ['Setting', 'Trusted invite added'],
            ['Invite Code', `\`${code}\``],
            ['Changed By', userLine(ctx.member.user)],
          ]),
        ],
      });
      await ctx.reply(
        card({
          type: 'success',
          title: 'Docke Trusted Invite',
          icon: 'safe',
          iconGuild: guild?.id,
          blocks: [kvLines([['Trusted Invite', `\`${code}\``], ['Result', 'Automode will not remove this invite.']])],
          timestamp: true,
        }),
      );
      return;
    }

    if (action === 'remove' || action === 'delete') {
      const code = extractCode(ctx.rawArgs.split(/\s+/).slice(1).join(' '));
      if (!code) {
        throw new UserError('Provide an invite code.\n\n**Usage**\n`.trustinvite remove <code>`');
      }
      const removed = removeTrustedInvite(guild.id, code);
      if (!removed) throw new UserError('That invite code is not in the trusted list.');
      await logEvent(guild, {
        type: 'info',
        title: 'Changed Configuration',
        blocks: [
          kvBlock([
            ['Setting', 'Trusted invite removed'],
            ['Invite Code', `\`${code}\``],
            ['Changed By', userLine(ctx.member.user)],
          ]),
        ],
      });
      await ctx.reply(
        card({
          type: 'success',
          title: 'Docke Untrusted Invite',
          icon: 'trash',
          iconGuild: guild?.id,
          blocks: [kvLines([['Trusted Invite', `\`${code}\``], ['Result', 'Removed from the trusted list.']])],
          timestamp: true,
        }),
      );
      return;
    }

    throw new UserError('Use `.trustinvite add <code>`, `.trustinvite remove <code>` or `.trustinvite list`.');
  },
};
