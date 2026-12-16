'use strict';

const { onAuditLogEntryCreate } = require('../systems/monitor');

module.exports = {
  name: 'guildAuditLogEntryCreate',
  once: false,
  async execute(auditLogEntry, guild) {
    await onAuditLogEntryCreate(auditLogEntry, guild);
  },
};
