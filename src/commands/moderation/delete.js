'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { parseCount } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, kvLines } = require('../../utils/ui');
const { logEvent, kvBlock, userLine, markOwnAction } = require('../../systems/modlog');
const { beginThinking } = require('../../systems/presence');

const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

module.exports = {
  name: 'delete',
  category: 'Moderation',
  description: 'Delete between 1 and 100 recent messages in this channel.',
  usage: '.delete <amount>',
  aliases: ['purge', 'clear'],
  permissions: ['ManageMessages'],
  botPermissions: ['ManageMessages'],
  cooldown: 5,
  async execute(ctx) {
    const { message, channel, member, guild, rawArgs } = ctx;
    const amount = parseCount(rawArgs, { min: 1, max: 100 });
    if (!amount) {
      throw new UserError('Provide a number between **1** and **100**.\n\n**Usage**\n`.delete <amount>`');
    }
    if (!channel.isTextBased() || channel.type === 1) {
      throw new UserError('This command can only be used in a server text channel.');
    }
    const me = guild.members.me;
    const perms = channel.permissionsFor(me);
    if (
      !perms ||
      !perms.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.ReadMessageHistory,
      ])
    ) {
      throw new UserError('I need **View Channel**, **Read Message History** and **Manage Messages** in this channel.');
    }

    const release = beginThinking('delete');
    try {
      const now = Date.now();
      let fetched;
      try {
        fetched = await channel.messages.fetch({ limit: Math.min(100, amount + 10), cache: false });
      } catch (error) {
        throw new UserError(`I could not read this channel: ${friendlyDiscordError(error)}`);
      }

      const candidates = [...fetched.values()].filter(m => m.id !== message.id);
      const recent = candidates.filter(m => now - m.createdTimestamp < FOURTEEN_DAYS_MS);
      const older = candidates.filter(m => now - m.createdTimestamp >= FOURTEEN_DAYS_MS);
      const toDelete = recent.slice(0, amount);

      if (!toDelete.length) {
        const body = older.length
          ? 'No eligible messages could be deleted. Messages older than 14 days cannot be bulk deleted by Discord.'
          : 'No eligible messages were found to delete.';
        await ctx.reply(card({ type: 'warning', title: 'Docke Warning', body, timestamp: true }));
        return;
      }

      let deletedCount = 0;
      let requiredIndividualDeletion = false;
      let failureMessage = null;

      try {
        if (toDelete.length === 1) {
          await toDelete[0].delete();
          deletedCount = 1;
        } else {
          const result = await channel.bulkDelete(toDelete, false);
          deletedCount = result?.size ?? 0;
        }
      } catch (error) {
        failureMessage = friendlyDiscordError(error);
        // Fall back to individual deletes; some messages may not be eligible for bulk delete.
        for (const target of toDelete) {
          try {
            // eslint-disable-next-line no-await-in-loop
            await target.delete();
            deletedCount += 1;
            requiredIndividualDeletion = true;
          } catch {
            // skip messages that cannot be deleted
          }
        }
        if (!deletedCount) {
          throw new UserError(`Messages could not be deleted: ${failureMessage}`);
        }
      }

      const skippedOld = older.length;
      const failedCount = Math.max(0, toDelete.length - deletedCount);
      markOwnAction(guild.id, 'bulk-delete', channel.id);

      await logEvent(guild, {
        type: 'warning',
        title: 'Messages Deleted',
        blocks: [
          kvBlock([
            ['Channel', `<#${channel.id}>`],
            ['Moderator', userLine(member.user)],
            ['Requested', `${amount}`],
            ['Deleted', `${deletedCount}`],
            ['Skipped (older than 14 days)', skippedOld ? `${skippedOld}` : undefined],
            ['Failed', failedCount ? `${failedCount}` : undefined],
          ]),
        ],
      });

      const lines = [
        ['Requested', `${amount}`],
        ['Deleted', `${deletedCount}`],
      ];
      if (requiredIndividualDeletion) {
        lines.push(['Note', 'Some messages required individual deletion.']);
      }
      if (skippedOld > 0) {
        lines.push(['Skipped', `${skippedOld} message(s) older than 14 days were left untouched by Discord limits.`]);
      }
      if (failedCount > 0) {
        lines.push(['Failed', `${failedCount} message(s) could not be deleted.`]);
      }

      const summary = await ctx.reply(
        card({
          type: deletedCount > 0 ? 'success' : 'warning',
          title: 'Docke Finished',
          blocks: [kvLines(lines)],
          timestamp: true,
        }),
      );
      if (summary) {
        setTimeout(() => summary.delete().catch(() => {}), 8000).unref?.();
      }
    } finally {
      release();
    }
  },
};
