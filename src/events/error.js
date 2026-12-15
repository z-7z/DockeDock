'use strict';

const { createLogger } = require('../utils/logger');

const log = createLogger('Client');

module.exports = {
  name: 'error',
  once: false,
  async execute(error) {
    log.error('Discord client error', error);
  },
};
