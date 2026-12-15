'use strict';

const { onEmojiDelete } = require('../systems/gatewayLogs');

module.exports = {
  name: 'emojiDelete',
  once: false,
  async execute(emoji) {
    await onEmojiDelete(emoji);
  },
};
