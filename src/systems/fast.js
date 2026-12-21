'use strict';

/** Shared, short-lived reaction game sessions for `.fast`. */
const { randomUUID } = require('node:crypto');
const { card, button, actionRow, payloadFromCard } = require('../utils/ui');
const { UserError } = require('../utils/errors');
const { registerNamespace } = require('./interactions');
const db = require('../utils/db');

const COUNTDOWN_MIN_MS = 1800;
const COUNTDOWN_MAX_MS = 4200;
const ROUND_TTL_MS = 20000;
const SESSION_RETENTION_MS = 60000;
const games = new Map();
const activeChannels = new Map();

function cardFor(game, state = game.state, winner = null, reactionMs = null) {
  const active = state === 'active';
  const expired = state === 'expired';
  return card({
    type: active ? 'warning' : state === 'won' ? 'success' : expired ? 'neutral' : 'info',
    title: active ? 'Docke Fast — Press Now!' : state === 'won' ? 'Docke Fast Winner' : expired ? 'Docke Fast Round Ended' : 'Docke Fast Reaction Game',
    icon: state === 'won' ? 'safe' : 'fun',
    iconGuild: game.guildId,
    body: active
      ? '> The button is live! The first person to press it wins.'
      : state === 'won'
        ? `> **${winner?.username || 'A player'}** was fastest!${reactionMs === null ? '' : ` Reaction: **${reactionMs} ms**.`}`
        : expired
          ? '> Nobody pressed in time. Start another round with `.fast`.'
          : '> Get ready. Wait for the button to activate, then press it as fast as you can.',
    rows: state === 'countdown' || active
      ? [actionRow(button({ id: `fast:press:${game.id}`, label: active ? 'PRESS NOW' : 'Wait for it…', disabled: !active }))]
      : undefined,
    timestamp: true,
  });
}

function releaseChannel(game) {
  if (activeChannels.get(game.channelId) === game.id) activeChannels.delete(game.channelId);
}

function clearTimer(game, name) {
  if (game[name]) clearTimeout(game[name]);
  game[name] = null;
}

function retireLater(game) {
  clearTimer(game, 'cleanupTimer');
  game.cleanupTimer = setTimeout(() => games.delete(game.id), SESSION_RETENTION_MS);
  game.cleanupTimer.unref?.();
}

async function startFastGame(ctx, options = {}) {
  if (!ctx.guild || !ctx.channel) throw new UserError('`.fast` can only be started in a server channel.');
  if (activeChannels.has(ctx.channel.id)) throw new UserError('A Fast round is already running in this channel. Wait for it to finish.');

  const game = {
    id: randomUUID().replace(/-/g, '').slice(0, 16),
    guildId: ctx.guild.id,
    channelId: ctx.channel.id,
    state: 'countdown',
    message: null,
    countdownTimer: null,
    roundTimer: null,
    cleanupTimer: null,
    activatedAt: null,
  };
  games.set(game.id, game);
  activeChannels.set(game.channelId, game.id);

  try {
    game.message = await ctx.reply(cardFor(game));
    if (!game.message?.edit) throw new UserError('I could not start the game panel.');
  } catch (error) {
    games.delete(game.id);
    releaseChannel(game);
    throw error;
  }

  const requestedDelay = options.countdownMs;
  const countdownMs = Number.isInteger(requestedDelay)
    ? Math.max(0, requestedDelay)
    : COUNTDOWN_MIN_MS + Math.floor(Math.random() * (COUNTDOWN_MAX_MS - COUNTDOWN_MIN_MS + 1));
  game.countdownTimer = setTimeout(() => {
    void activateGame(game.id);
  }, countdownMs);
  game.countdownTimer.unref?.();
  return game;
}

async function activateGame(id) {
  const game = games.get(id);
  if (!game || game.state !== 'countdown') return false;
  game.state = 'active';
  game.activatedAt = Date.now();
  clearTimer(game, 'countdownTimer');
  try {
    await game.message.edit(payloadFromCard(cardFor(game)));
  } catch {
    game.state = 'expired';
    releaseChannel(game);
    retireLater(game);
    return false;
  }
  game.roundTimer = setTimeout(async () => {
    if (game.state !== 'active') return;
    game.state = 'expired';
    releaseChannel(game);
    try {
      await game.message.edit(payloadFromCard(cardFor(game)));
    } catch {
      // The round still expires if its original message was deleted.
    }
    retireLater(game);
  }, ROUND_TTL_MS);
  game.roundTimer.unref?.();
  return true;
}

async function handleButton(interaction, parts) {
  const game = games.get(parts?.rest?.[0]);
  if (!game || game.state === 'expired' || game.state === 'won') throw new UserError('This Fast round has ended. Start another with `.fast`.');
  if (interaction.guildId !== game.guildId || interaction.channelId !== game.channelId || interaction.message?.id !== game.message?.id) {
    throw new UserError('This Fast button belongs to another round.');
  }
  if (interaction.user?.bot) throw new UserError('Bots cannot enter this reaction game.');
  if (parts.action !== 'press') throw new UserError('That Fast action is no longer available.');
  if (game.state !== 'active') throw new UserError('Too early! Wait until the button lights up.');

  // Claim the round synchronously before awaiting the network update so two
  // near-simultaneous button presses cannot both win.
  game.state = 'won';
  clearTimer(game, 'roundTimer');
  releaseChannel(game);
  const reactionMs = Math.max(0, Date.now() - game.activatedAt);
  const winner = interaction.user;
  db.recordFastWin(game.guildId, winner.id, winner.username || 'Unknown', reactionMs);
  try {
    await interaction.update(payloadFromCard(cardFor(game, 'won', winner, reactionMs)));
  } finally {
    retireLater(game);
  }
}

function getGame(id) {
  return games.get(id) || null;
}

function resetGames() {
  for (const game of games.values()) {
    clearTimer(game, 'countdownTimer');
    clearTimer(game, 'roundTimer');
    clearTimer(game, 'cleanupTimer');
  }
  games.clear();
  activeChannels.clear();
}

registerNamespace('fast', { button: handleButton });

module.exports = {
  COUNTDOWN_MIN_MS,
  COUNTDOWN_MAX_MS,
  ROUND_TTL_MS,
  startFastGame,
  getGame,
  _internal: { cardFor, activateGame, handleButton, resetGames },
};
