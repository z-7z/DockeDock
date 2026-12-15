'use strict';

const { extractUserTarget } = require('../../utils/parse');
const { UserError } = require('../../utils/errors');
const { card, escapeText, kvLines, bulletList } = require('../../utils/ui');
const { resolveMember, resolveUser } = require('../../utils/discord');
const { fullTimestamp, relativeTimestamp } = require('../../utils/time');

module.exports = {
  name: 'infouser',
  category: 'Information',
  description: 'Show detailed information about a user.',
  usage: '.infouser [@user]',
  aliases: ['whois', 'userinfo'],
  cooldown: 2,
  async execute(ctx) {
    const { guild, rawArgs, client } = ctx;
    const target = extractUserTarget(rawArgs, guild);
    const targetId = target.id || ctx.author.id;

    const member = await resolveMember(guild, targetId);
    const user = member?.user || (await resolveUser(client, targetId));
    if (!user) throw new UserError('That user could not be found.');

    const displayName = member?.displayName || user.displayName || user.username;
    const nickname = member?.nickname || 'None';
    const highestRole = member ? member.roles.highest : null;
    const roleCount = member ? member.roles.cache.size : 0;
    const joined = member?.joinedTimestamp ? fullTimestamp(member.joinedTimestamp) : 'Not a member';
    const avatar = (member || user).displayAvatarURL({ extension: 'png', size: 256 });

    const lines = [
      ['Username', escapeText(user.username, 64)],
      ['Display Name', escapeText(displayName, 64)],
      ['User ID', `\`${user.id}\``],
      ['Account Created', `${fullTimestamp(user.createdTimestamp)} (${relativeTimestamp(user.createdTimestamp)})`],
      ['Joined Server', joined],
      ['Server Nickname', escapeText(nickname, 64)],
      ['Highest Role', highestRole ? `${escapeText(highestRole.name, 80)} \`${highestRole.id}\`` : 'None'],
      ['Role Count', `${roleCount}`],
      ['Account Type', user.bot ? 'Bot' : 'Human'],
    ];

    let roleList = null;
    if (member) {
      const roles = [...member.roles.cache.values()]
        .filter(role => role.id !== guild.id)
        .sort((a, b) => b.position - a.position)
        .map(role => `${escapeText(role.name, 60)} \`${role.id}\``);
      if (roles.length) roleList = `**Roles**\n${bulletList(roles, { maxChars: 900 })}`;
    }

    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke User Info',
        icon: 'user',
        iconGuild: ctx.guild?.id,
        thumbnail: avatar,
        blocks: [kvLines(lines), roleList].filter(Boolean),
        timestamp: true,
      }),
    );
  },
};
