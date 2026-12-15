'use strict';

const { onStickerCreate } = require('../systems/gatewayLogs');

module.exports = {
  name: 'stickerCreate',
  once: false,
  async execute(sticker) {
    await onStickerCreate(sticker);
  },
};
