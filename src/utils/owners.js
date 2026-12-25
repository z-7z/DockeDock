'use strict';

const config = require('../config');

function getBotOwnerIds() {
  const configured = Array.isArray(config.ownerIds) ? config.ownerIds : [];
  return [...new Set([config.ownerId, ...configured].filter(Boolean).map(String))];
}

function isBotOwner(userId) {
  const id = String(userId || '');
  return Boolean(id && getBotOwnerIds().includes(id));
}

module.exports = { getBotOwnerIds, isBotOwner };
