'use strict';

const { UserError } = require('../../utils/errors');
const { card, escapeText } = require('../../utils/ui');
const { extractChannelTarget } = require('../../utils/parse');
const db = require('../../utils/db');
const tickets = require('../../systems/tickets');

module.exports = {
  name: 'ticket',
  category: 'Server Management',
  description: 'Open the ticket setup dashboard, publish a private support panel, or review open tickets.',
  usage: '.ticket setup\n.ticket panel [#channel]\n.ticket status',
  cooldown: 3,
  async execute(ctx) {
    const action = String(ctx.args?.[0] || '').toLowerCase();
    if (!ctx.guild) throw new UserError('Ticket management only works in a server.');
    if (!tickets._internal.isStaff(ctx.guild, ctx.member)) throw new UserError('Only configured support staff, the server owner or Administrators can manage ticket setup.');

    if (action === 'setup') {
      await ctx.reply(tickets.buildAdminPanel(ctx.guild));
      return;
    }
    if (action === 'panel') {
      const rest = String(ctx.rawArgs || '').replace(/^\S+\s*/, '').trim();
      const { id: channelId } = extractChannelTarget(rest);
      const target = channelId ? await ctx.guild.channels.fetch(channelId).catch(() => null) : ctx.channel;
      const message = await tickets.publishPanel(ctx.guild, target);
      await ctx.reply(card({ type: 'success', title: 'Docke Published Ticket Panel', icon: 'safe', iconGuild: ctx.guild.id, body: `> Public ticket options are posted in <#${message.channelId}>.`, timestamp: true }));
      return;
    }
    if (action === 'status') {
      const open = db.listTickets(ctx.guild.id, 'open', 20);
      const rows = open.map(ticket => `• **#${ticket.id}** ${escapeText(ticket.subject, 90)} · <#${ticket.channel_id}> · <@${ticket.opener_id}>`);
      await ctx.reply(card({
        type: 'info', title: 'Docke Open Tickets', icon: 'stats', iconGuild: ctx.guild.id,
        body: open.length ? `**${db.listTickets(ctx.guild.id, 'open', 500).length} open tickets**\n\n${rows.join('\n')}` : '> There are no open tickets.',
        blocks: ['-# Showing at most 20 recent tickets. Manage a ticket from its channel dropdown.'], timestamp: true,
      }));
      return;
    }

    throw new UserError('Choose a panel action.\n\n**Usage**\n`.ticket setup` — configure categories and staff\n`.ticket panel [#channel]` — publish the topic dropdown\n`.ticket status` — list open tickets');
  },
};
