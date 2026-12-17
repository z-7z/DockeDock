'use strict';

const { version: djsVersion } = require('discord.js');
const { card, kvLines, VERSION_LABEL } = require('../../utils/ui');
const { formatUptime } = require('../../utils/time');
const config = require('../../config');
const nsfw = require('../../systems/nsfw');
const { OFFICIAL_INVITE_URL } = require('../../utils/links');
const icons = require('../../utils/icons');
const db = require('../../utils/db');

/** v1.7: process RSS in MB (no extra dependency). */
function memoryMb() {
  try {
    return Math.round(process.memoryUsage().rss / (1024 * 1024));
  } catch {
    return null;
  }
}

/** v1.7: how many 3D icons are registered right now. */
function iconCounts() {
  const total = typeof icons.listIcons === 'function' ? icons.listIcons().length : 0;
  let ready = 0;
  for (const def of typeof icons.listIcons === 'function' ? icons.listIcons() : []) {
    if (icons.icon(def.key)) ready += 1;
  }
  return { ready, total };
}

/** v1.7: database state (connected + file size when available). */
function databaseInfo() {
  try {
    const status = typeof db.getDatabaseStatus === 'function' ? db.getDatabaseStatus() : null;
    const handle = typeof db.getDatabase === 'function' ? db.getDatabase() : null;
    if (!handle) return 'Not initialised';
    if (status && !status.persistent) return 'Memory only — resets on restart';
    let sizeKb = null;
    try {
      const fs = require('node:fs');
      const dbPath = status?.path || db.resolveDatabasePath(config);
      if (dbPath && fs.existsSync(dbPath)) sizeKb = Math.round(fs.statSync(dbPath).size / 1024);
    } catch {
      sizeKb = null;
    }
    const location = status?.volumeLikely ? 'persistent volume' : 'local filesystem; may reset on redeploy';
    return sizeKb === null ? `SQLite (${location})` : `SQLite (${sizeKb} KB · ${location})`;
  } catch {
    return 'Unavailable';
  }
}

const startedAt = Date.now();

module.exports = {
  name: 'botinfo',
  category: 'Information',
  description: 'Show information about DockeDock.',
  usage: '.botinfo',
  aliases: ['about', 'info'],
  cooldown: 2,
  async execute(ctx) {
    const { client, prefix } = ctx;
    const uptime = formatUptime(Date.now() - startedAt);
    const memory = memoryMb();
    const { ready: iconsReady, total: iconsTotal } = iconCounts();
    const lines = [
      ['Bot Name', client.user.username],
      ['Bot ID', `\`${client.user.id}\``],
      ['Version', VERSION_LABEL],
      ['Prefix', `\`${prefix}\``],
      ['Servers', `${client.guilds.cache.size}`],
      ['Uptime', uptime],
      ['Memory', memory === null ? 'Unavailable' : `${memory} MB`],
      ['Discord Library', `discord.js v${djsVersion}`],
      ['Runtime', `Node.js ${process.version}`],
      ['Icons', iconsTotal ? `${iconsReady}/${iconsTotal} ready` : 'None'],
      ['Database', databaseInfo()],
      ['Image Moderation', nsfw.isConfigured() ? 'Sightengine configured' : 'Disabled (no Sightengine credentials)'],
      ['Official Server', OFFICIAL_INVITE_URL],
    ];
    await ctx.reply(
      card({
        type: 'info',
        title: 'Docke Bot Info',
        icon: 'stats',
        iconGuild: ctx.guild?.id,
        body: kvLines(lines),
        blocks: ['> Moderation, roles, protection, information, utility and controlled server cleanup.'],
        timestamp: true,
        thumbnail: client.user.displayAvatarURL({ extension: 'png', size: 256 }),
      }),
    );
    void config;
  },
};
