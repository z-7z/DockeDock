'use strict';

const {
  getCommandsByCategory,
  getCategoryOrder,
  getCommand,
} = require('../../systems/commands');
const { card, bulletList, escapeText, kvLines } = require('../../utils/ui');
const { UserError } = require('../../utils/errors');

module.exports = {
  name: 'help',
  category: 'Utility',
  description: 'List available commands and categories.',
  usage: '.help [command]',
  aliases: ['commands', 'h'],
  cooldown: 2,
  async execute(ctx) {
    const { prefix, rawArgs } = ctx;

    if (rawArgs.trim()) {
      const target = rawArgs.trim().split(/\s+/)[0].toLowerCase().replace(/^[.!/]/, '');
      const command = getCommand(target) || getCommand(rawArgs.trim().toLowerCase());
      if (!command || command.enabled === false) {
        throw new UserError(`Command \`${escapeText(target, 32)}\` was not found. Use \`${prefix}help\` to see all commands.`);
      }
      const lines = [
        ['Command', `\`${prefix}${command.name}\``],
        ['Category', command.category],
        ['Description', command.description || 'No description'],
        ['Usage', `\`${command.usage || `${prefix}${command.name}`}\``],
      ];
      if (command.aliases?.length) {
        lines.push(['Aliases', command.aliases.map(a => `\`${prefix}${a}\``).join(', ')]);
      }
      if (command.permissions?.length) {
        lines.push(['Permissions', command.permissions.map(p => `\`${p}\``).join(', ')]);
      }
      lines.push(['Cooldown', `${command.cooldown}s`]);
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Help',
          body: kvLines(lines),
          timestamp: true,
        }),
      );
      return;
    }

    const grouped = getCommandsByCategory();
    const order = getCategoryOrder();
    const blocks = [];
    blocks.push(`**Prefix**\n\`${escapeText(prefix, 8)}\``);

    for (const category of order) {
      const list = (grouped.get(category) || []).filter(command => command.enabled);
      if (!list.length) continue;
      const lines = list.map(command => `\`${prefix}${command.name}\` — ${escapeText(command.description || '', 120)}`);
      blocks.push(`**${category}**\n${bulletList(lines, { maxChars: 900 })}`);
    }

    blocks.push(`-# Use \`${prefix}help <command>\` for details about one command.`);
    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Help',
        blocks,
        timestamp: true,
      }),
    );
  },
};
