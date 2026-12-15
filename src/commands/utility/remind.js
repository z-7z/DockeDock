'use strict';

const { UserError } = require('../../utils/errors');
const { card } = require('../../utils/ui');
const {
  parseRemindArgs,
  createReminderFromCommand,
  listUserReminders,
  cancelUserReminder,
  buildReminderCreatedCard,
  buildReminderListCard,
} = require('../../systems/reminders');

module.exports = {
  name: 'remind',
  category: 'Utility',
  description: 'Set a personal reminder in this channel, list or cancel reminders.',
  usage: '.remind <duration> <text>  •  .remind list  •  .remind cancel <id>',
  aliases: ['reminder', 'remindme'],
  cooldown: 3,
  async execute(ctx) {
    const { prefix, rawArgs } = ctx;
    const action = (ctx.args[0] || '').toLowerCase();
    const rest = rawArgs.replace(/^\S+\s*/, '');

    if (action === 'list') {
      const reminders = await listUserReminders(ctx);
      await ctx.reply(buildReminderListCard(ctx.guild?.id, reminders));
      return;
    }

    if (action === 'cancel' || action === 'remove' || action === 'delete') {
      const id = Number.parseInt(String(rest).replace(/\D+/g, ' ').trim().split(/\s+/)[0], 10);
      if (!Number.isFinite(id)) {
        throw new UserError(`Give the reminder ID.\n\n**Usage**\n\`${prefix}remind cancel <id>\``);
      }
      await cancelUserReminder(ctx, id);
      await ctx.reply(
        card({
          type: 'success',
          title: 'Docke Cancelled Reminder',
          icon: 'clock',
          iconGuild: ctx.guild?.id,
          body: `> Reminder **#${id}** was cancelled.`,
          timestamp: true,
        }),
      );
      return;
    }

    // Default: `.remind <duration> <text>`
    const parsed = parseRemindArgs(rawArgs);
    const reminder = await createReminderFromCommand(ctx, parsed);
    await ctx.reply(buildReminderCreatedCard(reminder));
  },
};
