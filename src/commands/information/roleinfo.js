'use strict';

const { extractRoleTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { card, escapeText, kvLines } = require('../../utils/ui');
const { resolveRole } = require('../../utils/discord');
const { fullTimestamp, relativeTimestamp } = require('../../utils/time');

function permissionList(role) {
  try {
    const flags = role.permissions?.toArray?.() || [];
    if (!flags.length) return 'None';
    return flags.slice(0, 25).join(', ') + (flags.length > 25 ? ` ... and ${flags.length - 25} more` : '');
  } catch {
    return 'Unavailable';
  }
}

module.exports = {
  name: 'roleinfo',
  category: 'Information',
  description: 'Show details about a role.',
  usage: '.roleinfo @role',
  aliases: ['roleinformation'],
  cooldown: 2,
  async execute(ctx) {
    const { guild, rawArgs } = ctx;
    const { id } = extractRoleTarget(rawArgs);
    if (!id) {
      throw new UserError('Mention a role or provide its ID.\n\n**Usage**\n`.roleinfo @role`');
    }
    const role = await resolveRole(guild, id);
    if (!role) throw new UserError('That role could not be found in this server.');

    const lines = [
      ['Role Name', escapeText(role.name, 100)],
      ['Role ID', `\`${role.id}\``],
      ['Color', role.hexColor ? role.hexColor.toUpperCase() : 'Default'],
      ['Position', `${role.position}`],
      ['Members', `${role.members?.size ?? 'Unavailable'}`],
      ['Mentionable', role.mentionable ? 'Yes' : 'No'],
      ['Displayed Separately', role.hoist ? 'Yes' : 'No'],
      ['Managed', role.managed ? 'Yes (managed by an integration)' : 'No'],
      ['Created', `${fullTimestamp(role.createdTimestamp)} (${relativeTimestamp(role.createdTimestamp)})`],
      ['Key Permissions', escapeText(permissionList(role), 500)],
    ];

    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Role Info',
        blocks: [kvLines(lines)],
        timestamp: true,
      }),
    );
  },
};
