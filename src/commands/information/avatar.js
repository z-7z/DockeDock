'use strict';

const { extractUserTarget } = require('../../utils/parse');
const { card, escapeText, kvLines } = require('../../utils/ui');
const { resolveMember, resolveUser } = require('../../utils/discord');

module.exports = {
  name: 'avatar',
  category: 'Information',
  description: 'Show a user avatar.',
  usage: '.avatar [@user]',
  aliases: ['av', 'pfp'],
  cooldown: 2,
  async execute(ctx) {
    const { guild, rawArgs, client } = ctx;
    const target = extractUserTarget(rawArgs, guild);
    const targetId = target.id || ctx.author.id;
    const member = await resolveMember(guild, targetId);
    const user = member?.user || (await resolveUser(client, targetId));
    if (!user) {
      await ctx.reply(card({ type: 'error', title: 'Docke Error', body: 'That user could not be found.', timestamp: true }));
      return;
    }
    const url = (member || user).displayAvatarURL({ extension: 'png', size: 512 });
    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Avatar',
        body: kvLines([
          ['User', `${escapeText(user.username, 64)} (${user.id})`],
        ]),
        media: [{ url, description: 'User avatar' }],
        timestamp: true,
      }),
    );
  },
};
