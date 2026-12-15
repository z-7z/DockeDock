'use strict';

const { onMessageBulkDelete } = require('../systems/gatewayLogs');

module.exports = {
  name: 'messageDeleteBulk',
  once: false,
  async execute(messages, channel) {
    await onMessageBulkDelete(messages, channel);
  },
};
