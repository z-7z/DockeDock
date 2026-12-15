'use strict';

/**
 * Interaction acknowledgement helpers (v1.3).
 *
 * Discord only gives a component or modal interaction 3 seconds to receive its
 * first response. Anything slower makes Discord show "DockeDock didn't respond
 * in time" to the user even when the handler works fine afterwards.
 *
 * The helpers in this file always acknowledge FIRST and do the slow work
 * later:
 *
 *   1. deferUpdate()            - instant ACK, message keeps showing the panel
 *   2. run the slow handler     - Discord calls, DB writes, logs...
 *   3. editReply(payload)       - paints the new panel in the same message
 *
 * If the first fix ever fails (for example the interaction token already
 * expired, or the component interaction cannot defer), there is an explicit
 * fallback chain:
 *
 *   editReply() -> interaction.message.edit() -> ephemeral follow-up card.
 *
 * That way the user always gets an answer, and the 3 second window is only
 * ever used by the ACK itself.
 */

const { createLogger } = require('./logger');
const { UserError, friendlyDiscordError } = require('./errors');
const { payloadFromCard, errorCard } = require('./ui');

const log = createLogger('Interact');

function isAcknowledged(interaction) {
  return Boolean(interaction && (interaction.deferred || interaction.replied));
}

/**
 * Acknowledge a component interaction immediately without changing the message.
 * Returns true when the ACK was sent (or had already been sent).
 */
async function ackComponent(interaction) {
  if (!interaction) return false;
  if (isAcknowledged(interaction)) return true;
  if (typeof interaction.deferUpdate !== 'function') return false;
  try {
    await interaction.deferUpdate();
    return true;
  } catch (error) {
    log.debug('deferUpdate ACK failed', error);
    return false;
  }
}

/**
 * Replace the message the component is attached to, whatever state the
 * interaction is in.
 *
 * Order: interaction.update() (single request, no ACK needed beforehand) ->
 * deferUpdate() + editReply() -> editReply() alone -> interaction.message.edit()
 * -> ephemeral follow-up. The first path that succeeds wins.
 */
async function updateCard(interaction, cardOrCards) {
  const payload = payloadFromCard(cardOrCards);
  const ephemeralPayload = payloadFromCard(cardOrCards, { ephemeral: true });

  if (!isAcknowledged(interaction)) {
    if (typeof interaction.update === 'function') {
      try {
        await interaction.update(payload);
        return true;
      } catch (error) {
        log.debug('interaction.update failed; trying deferred update', error);
      }
    }
    if (typeof interaction.deferUpdate === 'function') {
      try {
        await interaction.deferUpdate();
      } catch (error) {
        log.debug('deferUpdate failed; trying direct edit', error);
      }
    }
  }

  if (isAcknowledged(interaction) && typeof interaction.editReply === 'function') {
    try {
      await interaction.editReply(payload);
      return true;
    } catch (error) {
      log.debug('editReply failed; trying message.edit', error);
    }
  }

  // Fallback 1: edit the panel message straight through the channel.
  try {
    const message = interaction.message || (typeof interaction.fetchReply === 'function' ? await interaction.fetchReply() : null);
    if (message && typeof message.edit === 'function') {
      await message.edit(payload);
      return true;
    }
  } catch (error) {
    log.debug('message.edit fallback failed', error);
  }

  // Fallback 2: ephemeral follow-up so the user always sees a result.
  try {
    if (typeof interaction.followUp === 'function') {
      await interaction.followUp(ephemeralPayload);
      return true;
    }
    if (typeof interaction.reply === 'function' && !isAcknowledged(interaction)) {
      await interaction.reply(ephemeralPayload);
      return true;
    }
  } catch (error) {
    log.debug('follow-up fallback failed', error);
  }
  return false;
}

/**
 * Acknowledge first, then run `work` and paint its result with editReply.
 *
 * @param {object} interaction  Component interaction
 * @param {object} options
 * @param {(acknowledged: boolean) => Promise<any>} options.work  Returns a card,
 *   a payload object, or undefined.
 * @param {boolean} [options.acknowledge=true] Send deferUpdate() before work.
 *   Pass false when the work itself must start with a single non-deferred
 *   response (for example showModal()).
 * @returns {Promise<any>} The value returned by `work`.
 */
async function acknowledgeThenUpdate(interaction, { work, acknowledge = true } = {}) {
  const acknowledged = acknowledge ? await ackComponent(interaction) : isAcknowledged(interaction);
  const result = await work(acknowledged);
  if (result !== undefined && result !== null) {
    const payload = payloadFromCard(result);
    if (acknowledged || isAcknowledged(interaction)) {
      try {
        await interaction.editReply(payload);
      } catch (error) {
        log.debug('editReply after ACK failed', error);
        await updateCard(interaction, result);
      }
    } else {
      await updateCard(interaction, result);
    }
  }
  return result;
}

/**
 * Deliver a card after an optional earlier ACK. When the interaction was
 * acknowledged with deferUpdate() the card is painted with editReply(); in
 * every other state the updateCard() fallback chain is used.
 */
async function finishReply(interaction, cardOrCards, { acknowledged = false } = {}) {
  if (acknowledged) {
    try {
      await interaction.editReply(payloadFromCard(cardOrCards));
      return true;
    } catch (error) {
      log.debug('editReply after ACK failed; falling back', error);
    }
  }
  return updateCard(interaction, cardOrCards);
}

/**
 * Fallback answer for a slow interaction. Sends an ephemeral card to the user
 * who clicked, without touching the panel message.
 */
async function sendEphemeral(interaction, cardOrCards) {
  const payload = payloadFromCard(cardOrCards, { ephemeral: true });
  try {
    if (isAcknowledged(interaction)) {
      if (typeof interaction.followUp === 'function') {
        await interaction.followUp(payload);
        return true;
      }
      if (typeof interaction.editReply === 'function') {
        await interaction.editReply(payload);
        return true;
      }
      return false;
    }
    if (typeof interaction.reply === 'function') {
      await interaction.reply(payload);
      return true;
    }
  } catch (error) {
    log.debug('Could not deliver ephemeral card', error);
  }
  return false;
}

/**
 * Deliver an error card for a failed interaction: an ephemeral follow-up when
 * the interaction was already acknowledged, otherwise an ephemeral reply.
 */
async function deliverError(interaction, error, context = '') {
  const isUser = error instanceof UserError;
  const body = isUser ? error.message : friendlyDiscordError(error);
  const title = isUser ? error.title : undefined;
  const built = errorCard(body, title, { timestamp: true });
  const payload = payloadFromCard(built, { ephemeral: true });
  try {
    if (isAcknowledged(interaction) && typeof interaction.followUp === 'function') {
      await interaction.followUp(payload);
      return true;
    }
    if (!isAcknowledged(interaction) && typeof interaction.reply === 'function') {
      await interaction.reply(payload);
      return true;
    }
  } catch (followUpError) {
    log.debug(`Could not deliver interaction error card${context ? ` (${context})` : ''}`, followUpError);
  }
  return false;
}

module.exports = {
  ACK_DEADLINE_MS: 3000,
  isAcknowledged,
  ackComponent,
  updateCard,
  acknowledgeThenUpdate,
  finishReply,
  sendEphemeral,
  deliverError,
};
