'use strict';

/**
 * Response helpers for Components V2 messages.
 * All bot output goes through these helpers so no legacy content/embeds are
 * ever sent and every message carries the IsComponentsV2 flag.
 */

const { MessageFlags } = require('discord.js');
const { payloadFromCard, errorCard, warningCard, card } = require('./ui');
const { friendlyDiscordError, UserError } = require('./errors');
const { createLogger } = require('./logger');

const log = createLogger('Respond');

function toPayload(cardOrCards, options = {}) {
  return payloadFromCard(cardOrCards, options);
}

/** Reply to a prefix message with a card. */
async function replyCard(message, cardOrCards, options = {}) {
  const payload = toPayload(cardOrCards, options);
  if (options.mention === true) {
    return message.reply(payload);
  }
  // Reply without pinging the author by deleting the reply mention target.
  payload.allowedMentions = { parse: [], repliedUser: false };
  return message.reply(payload);
}

/** Send a card to a channel. */
async function sendCard(channel, cardOrCards, options = {}) {
  return channel.send(toPayload(cardOrCards, options));
}

/** Edit a message (bot message) with a card. Keeps the V2 flag. */
async function editCard(message, cardOrCards, options = {}) {
  return message.edit(toPayload(cardOrCards, options));
}

/** Try to delete a message silently. */
async function safeDelete(message) {
  if (!message) return false;
  try {
    await message.delete();
    return true;
  } catch {
    return false;
  }
}

/**
 * Handle an unexpected error from a command or component interaction.
 * Detailed errors are logged; users only ever see friendly text.
 */
async function reportCommandError(message, error, context = '') {
  if (error instanceof UserError) {
    log.info(`User error in command${context ? ` (${context})` : ''}`, { message: error.message });
  } else {
    log.error(`Command failed${context ? ` (${context})` : ''}`, error);
  }
  const body = error instanceof UserError ? error.message : friendlyDiscordError(error);
  const title = error instanceof UserError ? error.title : undefined;
  const built = errorCard(body, title, { timestamp: true });
  try {
    await message.reply(toPayload(built));
  } catch (replyError) {
    log.debug('Failed to deliver command error card', replyError);
  }
}

/**
 * Reply to an interaction (component or command) with an ephemeral card.
 */
async function interactionReply(interaction, cardOrCards, options = {}) {
  const payload = toPayload(cardOrCards, { ephemeral: options.ephemeral !== false });
  if (interaction.replied || interaction.deferred) {
    // If deferred as a reply update, followUp is the only path for extraneous messages.
    if (options.update) {
      return interaction.editReply(payload);
    }
    return interaction.followUp(payload);
  }
  return interaction.reply(payload);
}

/** Update the message a component is attached to. */
async function interactionUpdate(interaction, cardOrCards, options = {}) {
  const payload = toPayload(cardOrCards, { ephemeral: false });
  if (interaction.deferred || interaction.replied) {
    return interaction.editReply(payload);
  }
  if (typeof interaction.update === 'function' && interaction.isFromMessage && interaction.isFromMessage()) {
    return interaction.update(payload);
  }
  return interaction.reply(toPayload(cardOrCards, { ephemeral: options.ephemeral !== false }));
}

/** Report an error for an interaction, ephemerally. */
async function reportInteractionError(interaction, error, context = '') {
  const isUser = error instanceof UserError;
  if (isUser) {
    log.info(`User error in interaction${context ? ` (${context})` : ''}`, { message: error.message });
  } else {
    log.error(`Interaction failed${context ? ` (${context})` : ''}`, error);
  }
  const body = isUser ? error.message : friendlyDiscordError(error);
  const title = isUser ? error.title : undefined;
  const built = errorCard(body, title, { timestamp: true });
  try {
    if (interaction.deferred || interaction.replied) {
      if (typeof interaction.followUp === 'function') {
        await interaction.followUp(toPayload(built, { ephemeral: true }));
      } else if (typeof interaction.editReply === 'function') {
        await interaction.editReply(toPayload(built));
      }
    } else {
      await interaction.reply(toPayload(built, { ephemeral: true }));
    }
  } catch (followUpError) {
    log.debug('Failed to deliver interaction error card', followUpError);
  }
}

module.exports = {
  toPayload,
  replyCard,
  sendCard,
  editCard,
  safeDelete,
  reportCommandError,
  interactionReply,
  interactionUpdate,
  reportInteractionError,
  warningCard,
  card,
  MessageFlags,
};
