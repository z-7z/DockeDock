'use strict';

const { PermissionFlagsBits, GuildPremiumTier } = require('discord.js');
const { parseEmojiMention } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, escapeText, kvLines, bulletList } = require('../../utils/ui');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const { getStealFormat, setStealFormat } = require('../../systems/settings');
const {
  DEFAULT_STEAL_FORMAT,
  normalizeStealFormat,
  buildEmojiName,
  uniqueEmojiName,
} = require('../../utils/naming');

const MAX_EMOJI_BYTES = 256 * 1024;
const MAX_PER_COMMAND = 5;

function slotLimits(guild) {
  switch (guild.premiumTier) {
    case GuildPremiumTier.Tier3:
      return { static: 250, animated: 250 };
    case GuildPremiumTier.Tier2:
      return { static: 150, animated: 150 };
    case GuildPremiumTier.Tier1:
      return { static: 100, animated: 100 };
    default:
      return { static: 50, animated: 50 };
  }
}

/** Find a custom emoji by name in any guild the bot can see, or in the current guild. */
function findEmojiByName(client, guild, name) {
  const lower = String(name || '').toLowerCase();
  if (!lower) return null;

  // Prefer the current server.
  const local = [...guild.emojis.cache.values()].find(emoji => emoji.name.toLowerCase() === lower);
  if (local) return { emoji: local, sourceGuild: guild.name, source: 'This server' };

  for (const other of client.guilds.cache.values()) {
    const found = [...other.emojis.cache.values()].find(emoji => emoji.name.toLowerCase() === lower);
    if (found) return { emoji: found, sourceGuild: other.name, source: 'Bot server list' };
  }
  return null;
}

/** Find which server an emoji id belongs to (when the bot is in that server). */
function findEmojiSourceById(client, emojiId) {
  if (!client || !emojiId) return null;
  try {
    for (const other of client.guilds.cache.values()) {
      const found = other.emojis?.cache?.get?.(emojiId);
      if (found) return other.name || null;
    }
  } catch {
    // ignore malformed cache
  }
  return null;
}

/** Resolve the server name an emoji came from (source server, else this server). */
function resolveSourceName(ctx, target, sourceGuildName) {
  if (sourceGuildName) return sourceGuildName;
  if (target.sourceGuild) return target.sourceGuild;
  const byId = findEmojiSourceById(ctx.client, target.id);
  if (byId) return byId;
  return ctx.guild?.name || '';
}

/** Collect emoji targets from raw arguments, replies, or names. */
async function resolveTargets(ctx) {
  const { guild, client, rawArgs, message } = ctx;
  const targets = [];
  const seen = new Set();

  const push = entry => {
    if (!entry || seen.has(entry.id)) return;
    seen.add(entry.id);
    targets.push(entry);
  };

  // 1. Emoji mentions in the arguments (<:name:id>, <a:name:id>).
  const mentions = String(rawArgs || '').match(/<a?:[A-Za-z0-9_]+:\d+>/g) || [];
  for (const mention of mentions) {
    const parsed = parseEmojiMention(mention);
    if (parsed) {
      push({ id: parsed.id, name: parsed.name, animated: parsed.animated, source: 'Emoji mention', sourceGuild: null });
    }
  }

  // 2. If the command replies to a message, grab emoji mentions from it.
  let referenced = null;
  if (message?.reference?.messageId) {
    try {
      referenced = await message.channel.messages.fetch(message.reference.messageId);
    } catch {
      referenced = null;
    }
  }
  if (referenced?.content) {
    const replyMentions = referenced.content.match(/<a?:[A-Za-z0-9_]+:\d+>/g) || [];
    for (const mention of replyMentions) {
      const parsed = parseEmojiMention(mention);
      if (parsed) {
        push({ id: parsed.id, name: parsed.name, animated: parsed.animated, source: 'Replied message', sourceGuild: null });
      }
    }
  }

  // 3. Bare names: look them up in this server and any server the bot is in.
  if (!targets.length) {
    const names = String(rawArgs || '')
      .split(/\s+/)
      .map(token => token.replace(/^:|:$/g, ''))
      .filter(Boolean);
    for (const rawName of names) {
      // ":name:" style
      const bare = rawName.replace(/[^A-Za-z0-9_]/g, '');
      if (!bare) continue;
      const found = findEmojiByName(client, guild, bare);
      if (found) {
        push({
          id: found.emoji.id,
          name: found.emoji.name,
          animated: Boolean(found.emoji.animated),
          source: found.source,
          sourceGuild: found.sourceGuild,
        });
      }
    }
  }

  return targets.slice(0, MAX_PER_COMMAND);
}

async function fetchEmojiAsset(emoji) {
  const ext = emoji.animated ? 'gif' : 'png';
  const urls = [
    `https://cdn.discordapp.com/emojis/${emoji.id}.${ext}?size=128&quality=lossless`,
    `https://cdn.discordapp.com/emojis/${emoji.id}.${ext}`,
  ];
  let lastReason = 'Asset could not be fetched';
  for (const url of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      // eslint-disable-next-line no-await-in-loop
      const response = await fetch(url, {
        headers: { 'user-agent': 'DockeDock/1.0 (emoji stealer)' },
        signal: controller.signal,
      });
      if (!response.ok) {
        lastReason = `Discord returned status ${response.status} for the emoji asset`;
        continue;
      }
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType && !contentType.startsWith('image/')) {
        lastReason = 'The emoji asset is not an image';
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const buffer = Buffer.from(await response.arrayBuffer());
      if (!buffer.length) {
        lastReason = 'The emoji asset was empty';
        continue;
      }
      if (buffer.length > MAX_EMOJI_BYTES) {
        lastReason = `The emoji asset is larger than the ${Math.floor(MAX_EMOJI_BYTES / 1024)} KB limit`;
        continue;
      }
      return { ok: true, buffer, url };
    } catch (error) {
      lastReason = error?.name === 'AbortError' ? 'Fetching the emoji asset timed out' : 'The emoji asset could not be reached';
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, reason: lastReason };
}

/**
 * `.steal format` shows the current naming format; `.steal format <pattern>`
 * lets an administrator change it. Tokens: {server}/{N} = source server name,
 * {name}/{E} = original emoji name, {id} = emoji id. Discord emoji names only
 * allow letters, digits and underscores, so other characters become `_`.
 */
async function handleFormatCommand(ctx, formatArg) {
  const { guild, member } = ctx;

  if (!formatArg || formatArg.toLowerCase() === 'show') {
    const current = getStealFormat(guild.id) || DEFAULT_STEAL_FORMAT;
    const example = buildEmojiName({
      format: current,
      serverName: guild.name || 'server',
      emojiName: 'hiii',
      emojiId: '123456789012345678',
    });
    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Steal Format',
        icon: 'gear',
        iconGuild: ctx.guild?.id,
        body: '> Name format used for every stolen emoji.',
        blocks: [
          kvLines([
            ['Current Format', `\`${escapeText(current, 80)}\``],
            ['Default', `\`${DEFAULT_STEAL_FORMAT}\``],
            ['Example', `\`${escapeText(example, 60)}\``],
            ['Tokens', '`{server}` or `{N}` — server the emoji came from\n`{name}` or `{E}` — original emoji name\n`{id}` — emoji id'],
            ['Customize', '`.steal format {server}-{name}`\n`.steal format {N}~{name}`\n`.steal format reset`'],
          ]),
          '-# Discord emoji names only allow letters, digits and underscores, so `-` or `~` are stored as `_` (for example `arena_hiii`).',
        ],
        timestamp: true,
      }),
    );
    return;
  }

  if (formatArg.toLowerCase() === 'reset' || formatArg.toLowerCase() === 'default') {
    setStealFormat(guild.id, null);
    const example = buildEmojiName({
      format: DEFAULT_STEAL_FORMAT,
      serverName: guild.name || 'server',
      emojiName: 'hiii',
      emojiId: '123456789012345678',
    });
    await logFormatChange(ctx, DEFAULT_STEAL_FORMAT);
    await ctx.reply(
      card({
        type: 'success',
        title: 'Docke Format Reset',
        icon: 'safe',
        iconGuild: ctx.guild?.id,
        body: '> The steal naming format was reset to the default.',
        blocks: [kvLines([['Format', `\`${DEFAULT_STEAL_FORMAT}\``], ['Example', `\`${escapeText(example, 60)}\``]])],
        timestamp: true,
      }),
    );
    return;
  }

  const normalized = normalizeStealFormat(formatArg);
  if (!normalized.ok) throw new UserError(normalized.error);

  const canConfigure =
    member.id === guild.ownerId || member.permissions.has(PermissionFlagsBits.ManageGuild);
  if (!canConfigure) {
    throw new UserError('Only the server owner or a member with **Manage Server** can change the steal format.');
  }

  setStealFormat(guild.id, normalized.format);
  const example = buildEmojiName({
    format: normalized.format,
    serverName: guild.name || 'server',
    emojiName: 'hiii',
    emojiId: '123456789012345678',
  });
  await logFormatChange(ctx, normalized.format);
  await ctx.reply(
    card({
      type: 'success',
      title: 'Docke Format Updated',
      icon: 'gear',
      iconGuild: ctx.guild?.id,
      body: '> The steal naming format was updated.',
      blocks: [
        kvLines([
          ['Format', `\`${escapeText(normalized.format, 80)}\``],
          ['Example', `\`${escapeText(example, 60)}\``],
        ]),
        '-# Discord emoji names only allow letters, digits and underscores, so separators like `-` or `~` are stored as `_`.',
      ],
      timestamp: true,
    }),
  );
}

async function logFormatChange(ctx, format) {
  await logEvent(ctx.guild, {
    type: 'info',
    title: 'Configuration Changed',
    blocks: [
      kvBlock([
        ['Setting', 'Steal naming format'],
        ['Value', `\`${format}\``],
        ['Changed By', userLine(ctx.member.user)],
      ]),
    ],
  });
}

module.exports = {
  name: 'steal',
  category: 'Utility',
  description: 'Copy custom emojis into this server by mention, name, or by replying to a message. Stolen emojis are named <server>_<emoji> unless a custom format is set.',
  usage: '.steal <:emoji:id> | .steal <name> | reply to a message with .steal | .steal format <format>',
  aliases: ['stealemoji', 'addemoji'],
  permissions: ['ManageGuildExpressions'],
  botPermissions: ['ManageGuildExpressions'],
  cooldown: 5,
  async execute(ctx) {
    const { guild, member, rawArgs, client } = ctx;

    // ---- naming format management ----------------------------------------
    const formatMatch = String(rawArgs || '').match(/^(?:format|naming|name-format)\b\s*([\s\S]*)$/i);
    if (formatMatch) {
      await handleFormatCommand(ctx, formatMatch[1].trim());
      return;
    }

    const me = guild.members.me;
    if (!me || !me.permissions.has(PermissionFlagsBits.ManageGuildExpressions)) {
      throw new UserError('I am missing the **Manage Expressions** permission.');
    }

    const targets = await resolveTargets(ctx);
    if (!targets.length) {
      throw new UserError(
        'Provide an emoji to steal. You can mention it, write its name, or reply to a message containing it.\n\n**Usage**\n`.steal <:emoji:ID>`\n`.steal <emoji-name>`\nReply to a message: `.steal`',
      );
    }

    const added = [];
    const failed = [];
    const skipped = [];

    // Naming format: default `<server>_<emoji>` so every stolen emoji carries
    // the source server name; the owner can change it with `.steal format`.
    const format = getStealFormat(guild.id) || DEFAULT_STEAL_FORMAT;
    const takenNames = new Set([...guild.emojis.cache.values()].map(emoji => emoji.name.toLowerCase()));
    const plannedNames = new Set();
    let usedFormat = format;

    for (const target of targets) {
      // Duplicate by ID.
      if (guild.emojis.cache.get(target.id)) {
        skipped.push({ name: target.name, reason: 'Already in this server (same emoji)' });
        continue;
      }

      const sourceName = resolveSourceName(ctx, target, target.sourceGuild);
      let name = buildEmojiName({ format, serverName: sourceName, emojiName: target.name, emojiId: target.id });
      let candidate = uniqueEmojiName(name, new Set([...takenNames, ...plannedNames]));
      if (!candidate) {
        // The base name is already taken: keep the original emoji name.
        const plain = buildEmojiName({ format: '{name}', emojiName: target.name, emojiId: target.id });
        candidate = uniqueEmojiName(plain, new Set([...takenNames, ...plannedNames]));
      }
      if (!candidate) {
        skipped.push({ name: target.name, reason: 'No free emoji name variants are available' });
        continue;
      }
      name = candidate;
      plannedNames.add(name);

      // Separate pools per boost tier.
      const limits = slotLimits(guild);
      const all = [...guild.emojis.cache.values()];
      const animatedCount = all.filter(emoji => emoji.animated).length;
      const staticCount = all.length - animatedCount;
      const alreadyAddedAnimated = added.filter(entry => entry.animated).length;
      const alreadyAddedStatic = added.length - alreadyAddedAnimated;
      if (target.animated && animatedCount + alreadyAddedAnimated >= limits.animated) {
        skipped.push({ name: target.name, reason: `No animated emoji slots available (${limits.animated})` });
        continue;
      }
      if (!target.animated && staticCount + alreadyAddedStatic >= limits.static) {
        skipped.push({ name: target.name, reason: `No static emoji slots available (${limits.static})` });
        continue;
      }

      // eslint-disable-next-line no-await-in-loop
      const asset = await fetchEmojiAsset(target);
      if (!asset.ok) {
        failed.push({ name: target.name, reason: asset.reason });
        continue;
      }

      try {
        // eslint-disable-next-line no-await-in-loop
        const created = await guild.emojis.create({
          attachment: asset.buffer,
          name,
          reason: `Emoji stolen by ${member.user.username} (${member.id})`,
        });
        added.push({
          id: created.id,
          name: created.name,
          animated: Boolean(created.animated),
          source: target.source,
          sourceId: target.id,
          sourceGuild: sourceName,
          originalName: target.name,
        });
      } catch (error) {
        failed.push({ name: target.name, reason: friendlyDiscordError(error) });
      }
    }

    if (added.length) {
      await logEvent(guild, {
        type: 'info',
        title: 'Emoji Added',
        blocks: [
          kvBlock([
            ['Added By', userLine(member.user)],
            ['Count', `${added.length}`],
            [
              'Emojis',
              added.map(entry => `**${escapeText(entry.name, 64)}** \`${entry.id}\` (${entry.animated ? 'animated' : 'static'})`).join('\n'),
            ],
          ]),
        ],
        dedupeKey: `emoji-add:${guild.id}:${added.map(entry => entry.id).join(',')}`,
      });
    }

    const blocks = [];
    const summaryLines = [];
    if (added.length) {
      summaryLines.push(['Added', `${added.length}`]);
      summaryLines.push(['Server', escapeText(guild.name, 100)]);
      summaryLines.push(['Naming Format', `\`${escapeText(usedFormat, 60)}\``]);
    }
    if (skipped.length) summaryLines.push(['Skipped', `${skipped.length}`]);
    if (failed.length) summaryLines.push(['Failed', `${failed.length}`]);

    if (summaryLines.length) blocks.push(kvLines(summaryLines));

    if (added.length) {
      blocks.push(
        `**Added Emojis**\n${bulletList(
          added.map(
            entry =>
              `**${escapeText(entry.name, 60)}** \`${entry.id}\` — ${entry.animated ? 'animated' : 'static'}${entry.sourceGuild ? ` — from ${escapeText(entry.sourceGuild, 40)}` : ''}`,
          ),
          { maxChars: 1200 },
        )}`,
      );
    }
    if (skipped.length) {
      blocks.push(
        `**Skipped**\n${bulletList(
          skipped.map(entry => `${escapeText(entry.name, 60)} — ${entry.reason}`),
          { maxChars: 600 },
        )}`,
      );
    }
    if (failed.length) {
      blocks.push(
        `**Failed**\n${bulletList(
          failed.map(entry => `${escapeText(entry.name, 60)} — ${escapeText(entry.reason, 120)}`),
          { maxChars: 600 },
        )}`,
      );
    }

    // A small 128px thumbnail keeps the card clean; the raw emoji image is not
    // embedded as a big media block.
    const first = added[0];
    const thumbnail = first
      ? `https://cdn.discordapp.com/emojis/${first.id}.${first.animated ? 'gif' : 'png'}?size=128`
      : null;

    await ctx.reply(
      card({
        type: added.length ? 'success' : failed.length ? 'warning' : 'neutral',
        title: added.length ? 'Docke Emoji Stolen' : 'Docke Info',
        icon: added.length ? 'safe' : 'info',
        iconGuild: ctx.guild?.id,
        body: added.length
          ? '> The emoji was copied into this server.'
          : '> No emoji was copied.',
        blocks,
        thumbnail: thumbnail ? { url: thumbnail, description: 'Copied emoji' } : null,
        timestamp: true,
      }),
    );

    void rawArgs;
    void client;
  },
};
