'use strict';

const { UserError } = require('../../utils/errors');
const { card } = require('../../utils/ui');
const {
  renderTrapPanel,
  trapStatus,
  createSpamTrap,
  deleteSpamTrap,
  normalizeTrapRoomName,
  setEnabled,
  TRAP_TYPES,
} = require('../../systems/traps');
const {
  setTrapSpamName,
  setHackersBanDurationSeconds,
  getHackersBanDurationSeconds,
} = require('../../systems/settings');
const { parseDuration, formatDuration } = require('../../utils/parse');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const { getTrapStats, listTrapLog } = require('../../utils/db');

const HACKERS_MAX_BAN_SECONDS = 7 * 24 * 60 * 60;

/** v1.4: one-line trap counters for the `.traps status` card. */
function statsLine(guildId) {
  const stats = getTrapStats(guildId);
  const recent = listTrapLog(guildId, 3);
  const lines = [
    `**Members Banned:** ${stats.bans}`,
    `**Messages Deleted:** ${stats.messages}`,
  ];
  if (stats.failed) lines.push(`**Failed Bans:** ${stats.failed}`);
  if (recent.length) {
    const log = recent
      .map(row => `**${row.action === 'ban' ? 'Banned' : row.action === 'failed' ? 'Failed' : 'Deleted'}** — ${row.username || row.user_id || 'unknown'}`)
      .join(' • ');
    lines.push(`**Recent Ban Log:** ${log}`);
  }
  return lines.join('\n');
}

module.exports = {
  name: 'traps',
  category: 'Protection',
  description: 'Configure the decoy protection traps: spam trap, mrbest trap and hackers trap.',
  usage: '.traps [spam on|off|name <name> | mrbest on|off | hackers on|off|duration <time> | status]',
  aliases: ['trap'],
  permissions: ['ManageGuild'],
  cooldown: 3,
  async execute(ctx) {
    const { guild, rawArgs } = ctx;
    const tokens = rawArgs.trim().split(/\s+/).filter(Boolean);
    const action = (tokens[0] || 'panel').toLowerCase();

    if (action === 'status') {
      const status = trapStatus(guild.id);
      const lines = [
        `**Spam Trap**\n${status.spam.enabled ? `Enabled • <#${status.spam.channelId || 'unknown'}>` : 'Disabled'}`,
        `**Mrbest Trap**\n${status.mrbest.enabled ? 'Enabled' : 'Disabled'}`,
        `**Hackers Trap**\n${status.hackers.enabled ? `Enabled • temporary ban ${formatDuration(status.hackers.banSeconds)}` : 'Disabled'}`,
        `**Trap Room Name**\n${status.spam.name ? `\`${status.spam.name}\`` : 'Not set (default `trap-room`)'}`,
        `**Active Temporary Bans**\n${status.tempBans.filter(b => !b.expired).length}`,
      ];
      await ctx.reply(
        card({
          type: 'info',
          title: 'Docke Traps Status',
          icon: 'stats',
          iconGuild: guild.id,
          body: '> Current trap configuration for this server.',
          blocks: [lines.join('\n\n'), statsLine(guild.id)],
          timestamp: true,
        }),
      );
      return;
    }

    if (action === 'spam') {
      const sub = (tokens[1] || 'on').toLowerCase();
      if (sub === 'off') {
        const result = await deleteSpamTrap(guild);
        await logConfig(ctx, 'Spam trap', 'Disabled', result.deleted ? 'Trap room deleted' : undefined);
        await ctx.reply(
          renderTrapPanel(guild, result.deleted
            ? '> Spam trap disabled and its room was deleted.'
            : '> Spam trap disabled. There was no trap room to delete.'),
        );
        return;
      }
      if (sub === 'name') {
        const nameArg = tokens.slice(2).join(' ').trim();
        if (!nameArg) {
          throw new UserError('Give the room name. Example: `.traps spam name trap-room`');
        }
        const name = normalizeTrapRoomName(nameArg);
        setTrapSpamName(guild.id, name);
        const existing = trapStatus(guild.id);
        if (existing.spam.enabled) {
          // Apply the name to the active trap room right away.
          await createSpamTrap(guild, { name });
        }
        await logConfig(ctx, 'Trap room name', name);
        await ctx.reply(
          renderTrapPanel(guild, `> The trap room name was saved as \`${name}\`.`),
        );
        return;
      }
      // "on" (default for `.traps spam`)
      const made = await createSpamTrap(guild, {});
      await logConfig(
        ctx,
        'Spam trap',
        'Enabled',
        `${made.madeNew ? 'Trap room created' : 'Existing trap room reused'}: <#${made.channel.id}>`,
      );
      await ctx.reply(
        renderTrapPanel(guild, made.madeNew
          ? `> Spam trap enabled. One trap room was created: <#${made.channel.id}>`
          : `> Spam trap is enabled on the existing trap room: <#${made.channel.id}>`),
      );
      return;
    }

    if (action === 'mrbest' || action === 'hackers') {
      const sub = (tokens[1] || 'on').toLowerCase();
      if (sub === 'duration' && action === 'hackers') {
        const raw = tokens.slice(2).join(' ');
        const seconds = parseDuration(raw);
        if (seconds === null || seconds < 60 || seconds > HACKERS_MAX_BAN_SECONDS) {
          throw new UserError('Enter a duration between **1 minute** and **7 days**, for example `30m`, `6h` or `1d`.');
        }
        setHackersBanDurationSeconds(guild.id, seconds);
        await logConfig(ctx, 'Hackers trap temporary ban duration', formatDuration(seconds));
        await ctx.reply(
          renderTrapPanel(guild, `> Hackers trap temporary ban duration set to **${formatDuration(seconds)}**.`),
        );
        return;
      }
      if (sub !== 'on' && sub !== 'off') {
        throw new UserError(`Use \`.traps ${action} on\` or \`.traps ${action} off\`.`);
      }
      const enabled = sub === 'on';
      setEnabled(guild.id, action, enabled);
      await logConfig(ctx, action === 'mrbest' ? 'Mrbest trap' : 'Hackers trap', enabled ? 'Enabled' : 'Disabled');
      await ctx.reply(
        renderTrapPanel(guild, `> **${action === 'mrbest' ? 'Mrbest trap' : 'Hackers trap'}** is now **${enabled ? 'enabled' : 'disabled'}**.`),
      );
      return;
    }

    if (action === 'panel' || action === 'menu' || action === '') {
      await ctx.reply(renderTrapPanel(guild, null));
      return;
    }

    if (action === 'on') {
      setEnabled(guild.id, 'mrbest', true);
      setEnabled(guild.id, 'hackers', true);
      // Enabling everything also sets up the single decoy spam room.
      const made = await createSpamTrap(guild, {});
      await logConfig(ctx, 'All traps', 'Enabled', `${made.madeNew ? 'Trap room created' : 'Existing trap room reused'}: <#${made.channel.id}>`);
      await ctx.reply(
        renderTrapPanel(
          guild,
          made.madeNew
            ? `> All traps are now **enabled** and the trap room was created: <#${made.channel.id}>`
            : `> All traps are now **enabled** on the existing trap room: <#${made.channel.id}>`,
        ),
      );
      return;
    }

    if (action === 'off') {
      for (const type of TRAP_TYPES) setEnabled(guild.id, type, false);
      await logConfig(ctx, 'All traps', 'Disabled');
      await ctx.reply(renderTrapPanel(guild, '> All traps are now **disabled**. The trap room (if any) was left in place; use `.traps spam off` to delete it.'));
      return;
    }

    throw new UserError(
      'Unknown trap option.\n\n**Usage**\n`.traps` — open the trap panel\n`.traps spam on` — create the decoy trap room\n`.traps spam off` — remove the trap room\n`.traps spam name <name>` — rename the trap room\n`.traps mrbest on|off`\n`.traps hackers on|off`\n`.traps hackers duration <time>`\n`.traps status`',
    );
  },
};

async function logConfig(ctx, setting, value, note) {
  await logEvent(ctx.guild, {
    type: 'info',
    title: 'Configuration Changed',
    blocks: [
      kvBlock([
        ['Setting', setting],
        ['Value', value],
        ['Note', note],
        ['Changed By', userLine(ctx.member.user)],
      ]),
    ],
  });
}
