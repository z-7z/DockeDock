'use strict';

const { UserError } = require('../../utils/errors');
const { card } = require('../../utils/ui');
const {
  handleCreate,
  handleList,
  handleResults,
  handleClose,
} = require('../../systems/polls');

module.exports = {
  name: 'pull',
  category: 'Utility',
  description: 'Public polls: create a poll with a voting dropdown, list results and close polls.',
  usage: '.pull create <question> | <option> | <option>  •  .pull list [all]  •  .pull results <id>  •  .pull close <id>',
  aliases: ['poll', 'vote'],
  cooldown: 3,
  async execute(ctx) {
    const action = (ctx.args[0] || '').toLowerCase();
    const rest = ctx.rawArgs.replace(/^\S*\s*/, '');

    if (action === 'create' || action === 'new' || action === 'start') {
      // create receives the arguments after the subcommand.
      await handleCreate({ ...ctx, rawArgs: rest });
      return;
    }
    if (action === 'list' || action === 'all') {
      await handleList({ ...ctx, rawArgs: rest });
      return;
    }
    if (action === 'results' || action === 'result' || action === 'show') {
      await handleResults({ ...ctx, rawArgs: rest });
      return;
    }
    if (action === 'close' || action === 'end') {
      await handleClose({ ...ctx, rawArgs: rest });
      return;
    }

    if (!action) {
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Poll',
          icon: 'stats',
          iconGuild: ctx.guild?.id,
          body: '> Create a public poll that everyone can vote on, or manage the existing ones.',
          blocks: [
            '**Create a poll**\n`.pull create Best game? | Minecraft | Terraria | Roblox`\n\n**Choose another channel**\n`.pull create #polls Tea or coffee? | Tea | Coffee`\n\n**Manage polls**\n`.pull list` — open polls (`.pull list all` for every poll)\n`.pull results <id>` — show a poll again\n`.pull close <id>` — end a poll (author or Manage Messages)',
          ],
          timestamp: true,
        }),
      );
      return;
    }

    throw new UserError(
      'Unknown poll option.\n\n**Usage**\n`.pull create <question> | <option> | <option>`\n`.pull list`\n`.pull results <id>`\n`.pull close <id>`',
    );
  },
};
