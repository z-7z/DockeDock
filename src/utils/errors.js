'use strict';

/**
 * User-facing error type and Discord error translation.
 * Internal details are never shown to Discord users.
 */

class UserError extends Error {
  constructor(message, options = {}) {
    super(typeof message === 'string' && message.length ? message : 'Something went wrong.');
    this.name = 'UserError';
    this.title = typeof options.title === 'string' ? options.title : 'Docke Error';
    this.expose = true;
  }
}

const FRIENDLY_DISCORD_ERRORS = {
  40003: 'Discord is throttling direct messages right now. Please wait a moment and try again.',
  40060: 'That action was already handled. Please try again.',
  10002: 'Unknown application or message. It may have been deleted.',
  10003: 'Unknown channel. It may have been deleted.',
  10004: 'Unknown server. I no longer have access to it.',
  10006: 'Unknown invite. It may have expired or been revoked.',
  10007: 'Unknown member. They may have left the server.',
  10008: 'Unknown message. It may have already been deleted.',
  10011: 'Unknown role. It may have been deleted.',
  10013: 'Unknown user.',
  10014: 'Unknown emoji or sticker.',
  10015: 'Unknown webhook.',
  10021: 'Unknown guild emoji.',
  10062: 'This request expired before Discord received it. Please try again.',
  10026: 'Unknown or invalid resource.',
  50001: 'I do not have access to that resource.',
  50005: 'I cannot edit that message.',
  50006: 'Discord rejected the message because it was empty.',
  50007: 'I could not send a direct message to this user. Their direct messages may be closed.',
  50013: 'I am missing permissions to perform that action.',
  50034: 'That action requires messages to be younger than 14 days.',
  50035: 'Discord rejected the request because some values were invalid.',
  40001: 'Discord rejected the request.',
  40005: 'That request was too large for Discord.',
  30005: 'The server has reached the maximum number of roles.',
  30008: 'The server has reached the maximum number of emojis.',
  30013: 'The server has reached the maximum number of channels.',
  30039: 'The server has reached the maximum number of stickers.',
  30010: 'The server has reached the maximum number of channels.',
  50036: 'That request contained invalid data for Discord.',
};

function friendlyDiscordError(error) {
  if (!error) return 'An unexpected error occurred.';
  if (error instanceof UserError) return error.message;
  const code = typeof error.code === 'number' ? error.code : Number.parseInt(error.code, 10);
  if (Number.isFinite(code)) {
    if (FRIENDLY_DISCORD_ERRORS[code]) return FRIENDLY_DISCORD_ERRORS[code];
    if (code === 429 || error.status === 429) {
      return 'Discord is rate limiting requests right now. Please try again shortly.';
    }
  }
  if (error.name === 'AbortError' || error.name === 'TimeoutError') {
    return 'The request timed out. Please try again.';
  }
  if (error.status >= 500) {
    return 'Discord is having problems right now. Please try again shortly.';
  }
  if (error.status === 403) {
    return 'I am missing permissions to perform that action.';
  }
  if (error.name === 'DiscordAPIError' && error.message) {
    // Discord sometimes returns a raw message instead of a code; keep it short
    // and free of technical details.
    if (/missing access/i.test(error.message)) return 'I do not have access to that resource.';
    if (/missing permissions/i.test(error.message)) return 'I am missing permissions to perform that action.';
    if (/unknown emoji/i.test(error.message)) return 'That emoji is not available anymore.';
    if (/maximum number of emojis/i.test(error.message)) return 'The server has reached the maximum number of emojis.';
    if (/message is too long/i.test(error.message)) return 'That text is too long for Discord.';
    if (/rate limit/i.test(error.message)) return 'Discord is rate limiting requests right now. Please try again shortly.';
  }
  return 'An unexpected error occurred. The details were written to the bot logs.';
}

module.exports = { UserError, friendlyDiscordError };
