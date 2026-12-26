'use strict';

const { createLogger } = require('../utils/logger');
const { routeInteraction } = require('../systems/interactions');
const { reportInteractionError } = require('../utils/respond');
const { UserError } = require('../utils/errors');

const log = createLogger('InteractionCreate');

module.exports = {
  name: 'interactionCreate',
  once: false,
  async execute(interaction) {
    try {
      const isGgsComponent = String(interaction.customId || '').startsWith('ggs:');
      if (!interaction.inGuild() && !isGgsComponent) return;
      const handled = await routeInteraction(interaction);
      if (!handled && interaction.isRepliable()) {
        // Unknown or stale component: answer gracefully instead of failing.
        await reportInteractionError(
          interaction,
          new UserError('This component is no longer active. Run the command again to start a new panel.'),
          'unhandled',
        ).catch(() => {});
      }
    } catch (error) {
      log.error('Unhandled interaction error', error);
      await reportInteractionError(interaction, error, 'top-level').catch(() => {});
    }
  },
};
