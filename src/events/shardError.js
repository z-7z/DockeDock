'use strict';

const { createLogger } = require('../utils/logger');

const log = createLogger('Client');

module.exports = {
  name: 'shardError',
  once: false,
  async execute(error) {
    log.error('Gateway shard error', error);
  },
};
