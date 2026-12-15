'use strict';

const { onChannelDelete } = require('../systems/gatewayLogs');

module.exports = {
  name: 'channelDelete',
  once: false,
  async execute(channel) {
    await onChannelDelete(channel);
  },
};
