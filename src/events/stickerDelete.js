'use strict';

const { onStickerDelete } = require('../systems/gatewayLogs');

module.exports = {
  name: 'stickerDelete',
  once: false,
  async execute(sticker) {
    await onStickerDelete(sticker);
  },
};
