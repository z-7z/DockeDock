'use strict';

const { PermissionFlagsBits, GuildPremiumTier } = require('discord.js');
const { parseEmojiMention } = require('../../utils/parse');
const { UserError, friendlyDiscordError } = require('../../utils/errors');
const { card, escapeText, kvLines } = require('../../utils/ui');
const { logEvent, kvBlock, userLine } = require('../../systems/modlog');
const { beginThinking } = require('../../systems/presence');

const MAX_EMOJI_BYTES = 256 * 1024;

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
  description: 'Copy a custom emoji into this server.',
  usage: '.steal <:emoji:ID>',
  aliases: ['stealemoji'],
  permissions: ['ManageGuildExpressions'],
  botPermissions: ['ManageGuildExpressions'],
  cooldown: 5,
  async execute(ctx) {
    const { guild, member, rawArgs, client } = ctx;
    const parsed = parseEmojiMention(rawArgs);
    if (!parsed) {
      throw new UserError(
        'Provide a custom emoji to steal, for example `<:name:123456789012345678>`.\n\n**Usage**\n`.steal <:emoji:ID>`',
      );
    }

    const me = guild.members.me;
    if (!me || !me.permissions.has(PermissionFlagsBits.ManageGuildExpressions)) {
      throw new UserError('I am missing the **Manage Expressions** permission.');
    }

    // Duplicate checks: same ID or same name already in this server.
    const existingById = guild.emojis.cache.get(parsed.id);
    if (existingById) {
      throw new UserError(`This emoji already exists in this server as \`:${existingById.name}:\` (${existingById.id}).`);
    }

    const name = sanitizeEmojiName(parsed.name);
    const existingByName = [...guild.emojis.cache.values()].find(e => e.name.toLowerCase() === name.toLowerCase());
    if (existingByName) {
      throw new UserError(`An emoji named \`:${existingByName.name}:\` already exists in this server.`);
    }

    // Emoji slot check (static and animated pools are separate).
    const limits = slotLimits(guild);
    const all = [...guild.emojis.cache.values()];
    const animatedCount = all.filter(e => e.animated).length;
    const staticCount = all.length - animatedCount;
    if (parsed.animated && animatedCount >= limits.animated) {
      throw new UserError(`No animated emoji slots are available (${animatedCount}/${limits.animated}).`);
    }
    if (!parsed.animated && staticCount >= limits.static) {
      throw new UserError(`No static emoji slots are available (${staticCount}/${limits.static}).`);
    }

    const release = beginThinking('steal');
    try {
      const asset = await fetchEmojiAsset(parsed);
      if (!asset.ok) {
        throw new UserError(`The emoji could not be copied: ${asset.reason}`);
      }

      let created;
      try {
        created = await guild.emojis.create({
          attachment: asset.buffer,
          name,
          reason: `Emoji stolen by ${member.user.username} (${member.id})`,
        });
      } catch (error) {
        throw new UserError(`Discord rejected the emoji: ${friendlyDiscordError(error)}`);
      }

      // Check whether it is animated after upload (Discord may normalise).
      const finalName = created.name;
      const finalAnimated = Boolean(created.animated);

      await logEvent(guild, {
        type: 'info',
        title: 'Emoji Added',
        blocks: [
          kvBlock([
            ['Emoji', `:${escapeText(finalName, 64)}: \`${created.id}\``],
            ['Type', finalAnimated ? 'Animated emoji' : 'Static emoji'],
            ['Source Emoji ID', `\`${parsed.id}\``],
            ['Added By', userLine(member.user)],
          ]),
        ],
        dedupeKey: `emoji-add:${guild.id}:${created.id}`,
      });

      // The emoji preview is shown as an image in a media gallery rather than as
      // an emoji character in text, so no emoji is used anywhere except titles.
      await ctx.reply(
        card({
          type: 'success',
          title: 'Docke Finished',
          body: '> The emoji was added to this server.',
          blocks: [
            kvLines([
              ['Name', `\`${finalName}\``],
              ['Emoji ID', `\`${created.id}\``],
              ['Source ID', `\`${parsed.id}\``],
              ['Type', finalAnimated ? 'Animated' : 'Static'],
              ['Result', 'Added to this server'],
            ]),
          ],
          media: [{ url: asset.url, description: 'Stolen emoji preview' }],
          timestamp: true,
        }),
      );

      void client;
    } finally {
      release();
    }
  },
};
