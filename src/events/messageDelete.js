'use strict';

const { recordDeletedMessage } = require('../systems/snipe');
const { createLogger } = require('../utils/logger');

const log = createLogger('MessageDelete');

module.exports = {
  name: 'messageDelete',
  once: false,
  async execute(message) {
    try {
      recordDeletedMessage(message);
    } catch (error) {
      log.debug('messageDelete handler failed', error);
    }
  },
};
