'use strict';

const { onRoleCreate } = require('../systems/gatewayLogs');

module.exports = {
  name: 'roleCreate',
  once: false,
  async execute(role) {
    await onRoleCreate(role);
  },
};
