'use strict';

const { onEmojiCreate } = require('../systems/gatewayLogs');

module.exports = {
  name: 'emojiCreate',
  once: false,
  async execute(emoji) {
    await onEmojiCreate(emoji);
  },
};
