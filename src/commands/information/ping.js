'use strict';

const { Routes } = require('discord.js');
const { card, kvLines } = require('../../utils/ui');

module.exports = {
  name: 'ping',
  category: 'Information',
  description: 'Show gateway and REST latency.',
  usage: '.ping',
  cooldown: 3,
  async execute(ctx) {
    const { client, message } = ctx;
    const sentAt = Date.now();
    const gateway = Math.max(0, Math.round(client.ws?.ping ?? 0));
    let rest = null;
    try {
      const start = performance.now();
      await client.rest.get(Routes.gateway());
      rest = Math.round(performance.now() - start);
    } catch {
      rest = null;
    }
    const roundTrip = Date.now() - sentAt;
    const lines = [
      ['Gateway Latency', `${gateway} ms`],
      ['REST Latency', rest === null ? 'Unavailable' : `${rest} ms`],
      ['Reply Time', `${roundTrip} ms`],
    ];
    await ctx.reply(
      card({
        type: gateway < 150 && rest !== null && rest < 500 ? 'success' : 'info',
        title: 'Docke Ping',
        icon: 'clock',
        iconGuild: ctx.guild?.id,
        body: kvLines(lines),
        timestamp: true,
      }),
    );
    void message;
  },
};
