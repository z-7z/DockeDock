'use strict';

const { PermissionFlagsBits, GuildPremiumTier } = require('discord.js');
const { parseEmojiMention } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, escapeText, kvLines, bulletList } = require('../../utils/ui');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const { beginThinking } = require('../../systems/presence');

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

function sanitizeEmojiName(name) {
  const cleaned = String(name || '').replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').slice(0, 32);
  const padded = cleaned.length < 2 ? `${cleaned}_`.slice(0, 32) : cleaned;
  return padded || 'emoji';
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

module.exports = {
  name: 'steal',
  category: 'Utility',
  description: 'Copy custom emojis into this server by mention, name, or by replying to a message.',
  usage: '.steal <:emoji:id> | .steal <name> | reply to a message with .steal',
  aliases: ['stealemoji', 'addemoji'],
  permissions: ['ManageGuildExpressions'],
  botPermissions: ['ManageGuildExpressions'],
  cooldown: 5,
  async execute(ctx) {
    const { guild, member, rawArgs, client } = ctx;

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

    const release = beginThinking('steal');
    try {
      const added = [];
      const failed = [];
      const skipped = [];

      for (const target of targets) {
        // Duplicate by ID.
        if (guild.emojis.cache.get(target.id)) {
          skipped.push({ name: target.name, reason: 'Already in this server (same emoji)' });
          continue;
        }

        const name = sanitizeEmojiName(target.name);
        const existingByName = [...guild.emojis.cache.values()].find(
          emoji => emoji.name.toLowerCase() === name.toLowerCase(),
        );
        if (existingByName) {
          skipped.push({ name: target.name, reason: `An emoji named ${escapeText(existingByName.name, 40)} already exists` });
          continue;
        }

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
      }
      if (skipped.length) summaryLines.push(['Skipped', `${skipped.length}`]);
      if (failed.length) summaryLines.push(['Failed', `${failed.length}`]);

      if (summaryLines.length) blocks.push(kvLines(summaryLines));

      if (added.length) {
        blocks.push(
          `**Added Emojis**\n${bulletList(
            added.map(
              entry =>
                `**${escapeText(entry.name, 60)}** \`${entry.id}\` — ${entry.animated ? 'animated' : 'static'}${entry.source ? ` — from ${escapeText(entry.source, 40)}` : ''}`,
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
          title: added.length ? 'Docke Finished' : 'Docke Info',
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
    } finally {
      release();
    }
  },
};
