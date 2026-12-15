'use strict';

const { createLogger } = require('../utils/logger');

const log = createLogger('Client');

module.exports = {
  name: 'warn',
  once: false,
  async execute(message) {
    log.warn('Discord client warning', { message });
  },
};
