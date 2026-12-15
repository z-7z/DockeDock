'use strict';

const {
  getCommandsByCategory,
  getCategoryOrder,
  getCommand,
  getCommands,
} = require('../../systems/commands');
const { card, escapeText, kvLines } = require('../../utils/ui');
const { UserError } = require('../../utils/errors');

const CATEGORY_BLURB = {
  Moderation: 'keep the server clean and safe',
  Roles: 'assign and manage roles',
  Protection: 'automated invite, raid and image protection',
  Information: 'look up users, servers and bot status',
  Utility: 'handy tools for everyone',
  'Server Management': 'logging, protection locks and cleanup',
  Fun: 'light commands for the community',
};

module.exports = {
  name: 'help',
  category: 'Utility',
  description: 'Show the command list by category or details for one command.',
  usage: '.help [command]',
  aliases: ['commands', 'h'],
  cooldown: 2,
  async execute(ctx) {
    const { prefix, rawArgs } = ctx;

    // ---- single command detail ------------------------------------------
    if (rawArgs.trim()) {
      const target = rawArgs.trim().split(/\s+/)[0].toLowerCase().replace(/^[.!/]/, '');
      const command = getCommand(target) || getCommand(rawArgs.trim().toLowerCase());
      if (!command || command.enabled === false) {
        throw new UserError(
          `Command \`${escapeText(target, 32)}\` was not found. Use \`${prefix}help\` to see all commands.`,
        );
      }
      const lines = [
        ['Category', command.category],
        ['Description', command.description || 'No description'],
        ['Usage', `\`${command.usage || `${prefix}${command.name}`}\``],
      ];
      if (command.aliases?.length) {
        lines.push(['Aliases', command.aliases.map(alias => `\`${prefix}${alias}\``).join(', ')]);
      }
      if (command.permissions?.length) {
        lines.push(['Required Permissions', command.permissions.map(perm => `\`${perm}\``).join(', ')]);
      }
      if (command.botPermissions?.length) {
        lines.push(['Bot Permissions', command.botPermissions.map(perm => `\`${perm}\``).join(', ')]);
      }
      lines.push(['Cooldown', `${command.cooldown}s`]);

      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Help',
          icon: 'info',
          iconGuild: ctx.guild?.id,
          body: `### \`${prefix}${command.name}\``,
          blocks: [kvLines(lines), '-# Run the command with the prefix shown above.'],
          timestamp: true,
        }),
      );
      return;
    }

    // ---- full command list ----------------------------------------------
    const grouped = getCommandsByCategory();
    const order = getCategoryOrder();
    const total = getCommands().size;
    const blocks = [];

    blocks.push(`**Prefix** \`${escapeText(prefix, 8)}\`\nUse \`${prefix}help <command>\` for details about a single command.`);

    for (const category of order) {
      const list = (grouped.get(category) || []).filter(command => command.enabled);
      if (!list.length) continue;
      const blurb = CATEGORY_BLURB[category] ? ` — ${CATEGORY_BLURB[category]}` : '';
      // v1.7: aliases are listed next to each command when they exist.
      const names = list
        .map(command => {
          const aliasList = Array.isArray(command.aliases) && command.aliases.length
            ? ` (${command.aliases.map(alias => `\`${prefix}${alias}\``).join(', ')})`
            : '';
          return `\`${prefix}${command.name}\`${aliasList}`;
        })
        .join(' • ');
      blocks.push(`**${category}** (${list.length})${blurb}\n${names}`);
    }

    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Help',
        icon: 'info',
        iconGuild: ctx.guild?.id,
        body: `> Overview of all **${total}** commands across **${order.length}** categories.`,
        blocks: [
          ...blocks,
          `-# Aliases are shown in parentheses • Use \`${prefix}help <command>\` for usage and permissions.`,
        ],
        timestamp: true,
      }),
    );
  },
};
