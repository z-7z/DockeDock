'use strict';

const fast = require('../../systems/fast');

module.exports = {
  name: 'fast',
  category: 'Fun',
  description: 'Start a reaction race: wait for the button to activate, then be the first to press it.',
  usage: '.fast',
  aliases: ['quick', 'reaction'],
  cooldown: 3,
  async execute(ctx) {
    await fast.startFastGame(ctx);
  },
};
