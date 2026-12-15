'use strict';

const { handleMemberAdd } = require('../systems/antiraid');

module.exports = {
  name: 'guildMemberAdd',
  once: false,
  async execute(member) {
    await handleMemberAdd(member);
  },
};
