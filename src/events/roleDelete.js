'use strict';

const { onRoleDelete } = require('../systems/gatewayLogs');

module.exports = {
  name: 'roleDelete',
  once: false,
  async execute(role) {
    await onRoleDelete(role);
  },
};
