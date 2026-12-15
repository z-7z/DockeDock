'use strict';

/**
 * Intelligent NSFW image moderation.
 *
 * - Uses Sightengine (model nudity-2.1) configured through SIGHTENGINE_API_USER
 *   and SIGHTENGINE_API_SECRET. Without credentials the feature does nothing
 *   (images are never deleted blindly).
 * - High confidence explicit -> delete message and log.
 * - Uncertain -> private moderator review channel, no automatic deletion.
 * - Safe / low confidence -> allow.
 * - URL fetching is restricted to public HTTP(S) image sources with DNS/SSRF
 *   protection, redirect limits, timeouts and a size cap.
 */

const dns = require('node:dns').promises;
const net = require('node:net');
const { PermissionFlagsBits } = require('discord.js');
const config = require('../config');
const { isNsfwModerationEnabled, getNsfwReviewChannelId, getLogChannelId } = require('./settings');
const { logEvent, kvBlock, userLine } = require('./modlog');
const {
  card,
  payloadFromCard,
  escapeText,
  actionRow,
  select,
} = require('../utils/ui');
const {
  ackComponent,
  finishReply,
} = require('../utils/interact');
const { sendCard } = require('../utils/respond');
const { createLogger } = require('../utils/logger');
const { resolveChannel } = require('../utils/discord');
const { relativeTimestamp } = require('../utils/time');
const { registerNamespace } = require('./interactions');
const { icon } = require('../utils/icons');

const log = createLogger('NSFW');

const MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024; // 8 MB
const DOWNLOAD_TIMEOUT_MS = 8000;
const MAX_REDIRECTS = 3;
const API_TIMEOUT_MS = 12000;
const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif|bmp|avif)(?:$|[?#])/i;

// ---------------------------------------------------------------- SSRF guard

function isPrivateIpv4(ip) {
  const [a, b] = ip.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return isPrivateIpv4(ip);
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique local
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true; // link local
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice(7);
      if (net.isIPv4(mapped)) return isPrivateIpv4(mapped);
    }
    return false;
  }
  return true;
}

/**
 * Validate a remote URL is a public HTTP(S) image source. Returns a URL object
 * or null when unsafe/invalid. Performs a DNS lookup so hostnames resolving to
 * private IPs are rejected.
 */
async function assertSafeUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
  if (net.isIP(host)) {
    return isPrivateIp(host) ? null : url;
  }
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (!records.length) return null;
    for (const record of records) {
      if (isPrivateIp(record.address)) return null;
    }
  } catch {
    return null;
  }
  return url;
}

/** Download an image from a safe public URL with limits. */
async function downloadImage(rawUrl) {
  let current = await assertSafeUrl(rawUrl);
  if (!current) return { ok: false, reason: 'unsafe-url' };

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    let response;
    try {
      // eslint-disable-next-line no-await-in-loop
      response = await fetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          accept: 'image/*',
          'user-agent': 'DockeDock/1.0 (image moderation)',
        },
      });
    } catch {
      clearTimeout(timer);
      return { ok: false, reason: 'network' };
    }
    clearTimeout(timer);

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location || hop === MAX_REDIRECTS) return { ok: false, reason: 'redirect' };
      let next;
      try {
        next = new URL(location, current);
      } catch {
        return { ok: false, reason: 'redirect' };
      }
      // eslint-disable-next-line no-await-in-loop
      current = await assertSafeUrl(next.toString());
      if (!current) return { ok: false, reason: 'unsafe-redirect' };
      continue;
    }
    if (!response.ok) return { ok: false, reason: `http-${response.status}` };

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.startsWith('image/')) return { ok: false, reason: 'not-image' };

    const declaredLength = Number.parseInt(response.headers.get('content-length') || '', 10);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_DOWNLOAD_BYTES) {
      return { ok: false, reason: 'too-large' };
    }

    const reader = response.body?.getReader();
    if (!reader) return { ok: false, reason: 'no-body' };
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_DOWNLOAD_BYTES) {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          return { ok: false, reason: 'too-large' };
        }
        chunks.push(Buffer.from(value));
      }
    } catch {
      return { ok: false, reason: 'network' };
    }
    return {
      ok: true,
      buffer: Buffer.concat(chunks),
      contentType: contentType || 'image/png',
    };
  }
  return { ok: false, reason: 'redirect' };
}

// ------------------------------------------------------------- API client
//
// Sightengine "nudity-2.1" model (https://sightengine.com/docs/).
//   POST https://api.sightengine.com/1.0/check.json
//   multipart: media=<image file>, models=nudity-2.1, api_user, api_secret
//   response: { status: 'success', nudity: { sexual_activity, sexual_display,
//               erotica, very_suggestive, suggestive, mildly_suggestive, none } }
// The decisive score is the highest explicit intensity class
// (sexual_activity / sexual_display / erotica). Suggestive classes such as
// swimwear or cleavage alone never trigger deletion.

const EXPLICIT_CLASSES = ['sexual_activity', 'sexual_display', 'erotica'];
const CLASS_LABELS = {
  sexual_activity: 'Sexual activity',
  sexual_display: 'Sexual display',
  erotica: 'Erotica',
  very_suggestive: 'Very suggestive',
  suggestive: 'Suggestive',
  mildly_suggestive: 'Mildly suggestive',
};

let apiCooldownUntil = 0;
let apiFailures = 0;

function isConfigured() {
  return Boolean(config.sightengineUser && config.sightengineSecret);
}

function isAvailable() {
  return isConfigured() && apiFailures < 5 && Date.now() >= apiCooldownUntil;
}

function numericScore(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 1.0001) return null;
  return Math.min(1, Math.max(0, num));
}

/**
 * Parse a Sightengine response into a moderation score and details.
 * Returns { score, topClass, classes } or null when the response is unusable.
 * `score` is the highest explicit class; `classes` holds every intensity class.
 */
function parseSightengine(json) {
  if (!json || typeof json !== 'object') return null;
  const nudity = json.nudity;
  if (!nudity || typeof nudity !== 'object') return null;
  const classes = {};
  for (const [key, label] of Object.entries(CLASS_LABELS)) {
    const value = numericScore(nudity[key]);
    if (value !== null) classes[key] = { value, label };
  }
  if (!Object.keys(classes).length) return null;
  let score = 0;
  let topClass = null;
  for (const key of EXPLICIT_CLASSES) {
    const entry = classes[key];
    if (entry && entry.value > score) {
      score = entry.value;
      topClass = key;
    }
  }
  return { score, topClass, classes };
}

/** Extract the numeric moderation score from a Sightengine response. */
function parseScore(json) {
  const parsed = parseSightengine(json);
  return parsed ? parsed.score : null;
}

/** Short human-readable breakdown of the Sightengine intensity classes. */
function formatSightengineClasses(classes) {
  if (!classes) return '';
  return Object.values(classes)
    .map(entry => `${entry.label} ${entry.value.toFixed(3)}`)
    .join(', ');
}

/** Parse a Sightengine error body into a reason code. */
function sightengineErrorReason(status, json) {
  const apiError = json && json.error;
  const type = apiError && apiError.type ? String(apiError.type) : '';
  if (type === 'usage_limit' || status === 429) return 'rate-limited';
  if (type === 'credentials_error' || type === 'plan_error' || status === 401 || status === 403) {
    return 'auth';
  }
  if (type === 'media_error' || type === 'argument_error' || type === 'request_error') {
    return `api-${type}`;
  }
  if (status === 400 || status === 413) return `api-${status}`;
  if (status >= 500) return 'unavailable';
  return `api-${status}`;
}

/**
 * Classify an image buffer through Sightengine.
 * Returns { ok: true, score, topClass, classes, details } or { ok: false, reason }.
 */
async function classifyBuffer(buffer, filename = 'image.png', contentType = 'image/png') {
  if (!isConfigured()) return { ok: false, reason: 'not-configured' };
  if (!isAvailable()) return { ok: false, reason: 'unavailable' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    const form = new FormData();
    form.append('media', new Blob([buffer], { type: contentType }), filename);
    form.append('models', config.sightengineModel);
    form.append('api_user', config.sightengineUser);
    form.append('api_secret', config.sightengineSecret);
    const response = await fetch(config.nsfwApiUrl, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    const json = await response.json().catch(() => null);
    if (!response.ok || (json && json.status === 'failure')) {
      const reason = sightengineErrorReason(response.status, json);
      if (reason === 'rate-limited') {
        apiCooldownUntil = Date.now() + 30000;
      } else if (reason !== 'unavailable') {
        apiFailures += 1;
      }
      const errorType = json && json.error && json.error.type ? json.error.type : null;
      const errorMessage = json && json.error && json.error.message ? json.error.message : null;
      log.warn('Image moderation API returned an error', {
        status: response.status,
        reason,
        errorType,
        errorMessage,
      });
      return { ok: false, reason };
    }
    const parsed = parseSightengine(json);
    if (!parsed) {
      apiFailures += 1;
      log.warn('Image moderation API response did not contain recognisable nudity scores');
      return { ok: false, reason: 'bad-response' };
    }
    apiFailures = 0;
    return {
      ok: true,
      score: parsed.score,
      topClass: parsed.topClass,
      classes: parsed.classes,
      details: formatSightengineClasses(parsed.classes),
    };
  } catch (error) {
    if (error?.name === 'AbortError') return { ok: false, reason: 'timeout' };
    apiFailures += 1;
    log.warn('Image moderation API request failed', error);
    return { ok: false, reason: 'network' };
  } finally {
    clearTimeout(timer);
  }
}

function decisionFor(score) {
  if (score >= config.nsfwHighThreshold) return 'explicit';
  if (score >= config.nsfwReviewThreshold) return 'review';
  return 'safe';
}

// ------------------------------------------------------------- review state

const pendingReviews = new Map(); // reviewId -> { guildId, channelId, messageId, authorId, createdAt }
let reviewSeq = 0;

function createReviewState(state) {
  reviewSeq += 1;
  const id = `r${Date.now().toString(36)}${reviewSeq.toString(36)}`;
  pendingReviews.set(id, { ...state, createdAt: Date.now() });
  // Cap memory: drop old entries after 24h.
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const [key, value] of pendingReviews) {
    if (value.createdAt < cutoff) pendingReviews.delete(key);
  }
  return id;
}

function getReviewState(id) {
  return pendingReviews.get(id) || null;
}

function removeReviewState(id) {
  pendingReviews.delete(id);
}

// ------------------------------------------------------------ message logic

/** Extract image URLs from message text that look like direct images. */
function extractImageUrls(content) {
  const urls = [];
  const regex = /https?:\/\/[^\s<>"']+/gi;
  let match;
  while ((match = regex.exec(String(content || ''))) !== null) {
    const url = match[0].replace(/[),.;!?]+$/g, '');
    if (IMAGE_EXTENSIONS.test(url)) urls.push(url);
  }
  return urls;
}

function isImageAttachment(attachment) {
  const type = (attachment.contentType || '').toLowerCase();
  if (type.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|bmp|avif)(?:$|\?)/i.test(attachment.name || attachment.url || '');
}

let unavailableWarned = new Map();

async function logModerationUnavailable(guild, reason) {
  const now = Date.now();
  const last = unavailableWarned.get(guild.id) || 0;
  if (now - last < 5 * 60 * 1000) return;
  unavailableWarned.set(guild.id, now);
  if (unavailableWarned.size > 500) unavailableWarned = new Map();
  log.warn('Image moderation could not run; images left untouched', { guildId: guild.id, reason });
  await logEvent(guild, {
    type: 'warning',
    title: 'Image Moderation Unavailable',
    blocks: [
      '**Image moderation could not run.**\nThe image was left untouched. No message was deleted.',
      kvBlock([['Reason', escapeText(reason, 200)]]),
    ],
    dedupeKey: `nsfw-unavailable:${guild.id}:${reason}`,
  });
}

/**
 * Moderate a message. Called from the messageCreate event when NSFW moderation
 * is enabled for the guild and the API is configured.
 */
async function moderateMessage(message) {
  if (!message.guild || message.author?.bot || message.webhookId) return { action: 'ignored' };
  if (!isNsfwModerationEnabled(message.guild.id)) return { action: 'disabled' };

  const guild = message.guild;
  const attachments = [...message.attachments.values()].filter(isImageAttachment);
  const imageUrls = extractImageUrls(message.content);
  if (!attachments.length && !imageUrls.length) return { action: 'no-images' };

  if (!isConfigured()) {
    await logModerationUnavailable(guild, 'Sightengine credentials are not configured');
    return { action: 'not-configured' };
  }
  if (!isAvailable()) {
    await logModerationUnavailable(guild, 'The moderation service is temporarily unavailable');
    return { action: 'unavailable' };
  }

  const targets = [];
  for (const attachment of attachments) {
    targets.push({
      kind: 'attachment',
      url: attachment.url,
      name: attachment.name || 'image',
      contentType: attachment.contentType || 'image/png',
      size: attachment.size,
    });
  }
  for (const url of imageUrls) {
    targets.push({ kind: 'url', url, name: 'linked-image', contentType: null, size: null });
  }

  let worstScore = -1;
  let worstTarget = null;
  let worstDetails = '';
  let worstClass = null;
  let checked = 0;

  for (const target of targets) {
    let buffer;
    let contentType = target.contentType || 'image/png';
    let filename = target.name;

    if (target.kind === 'attachment') {
      if (target.size && target.size > MAX_DOWNLOAD_BYTES) continue;
      // Attachment CDN URLs are Discord-owned; download with the same limits.
      // eslint-disable-next-line no-await-in-loop
      const downloaded = await downloadImage(target.url);
      if (!downloaded.ok) {
        log.debug('Could not download attachment for moderation', { reason: downloaded.reason });
        continue;
      }
      buffer = downloaded.buffer;
      contentType = downloaded.contentType || contentType;
    } else {
      // eslint-disable-next-line no-await-in-loop
      const downloaded = await downloadImage(target.url);
      if (!downloaded.ok) continue;
      buffer = downloaded.buffer;
      contentType = downloaded.contentType || 'image/png';
    }
    if (!buffer || !buffer.length) continue;

    // eslint-disable-next-line no-await-in-loop
    const result = await classifyBuffer(buffer, filename, contentType);
    if (!result.ok) {
      if (result.reason === 'rate-limited' || result.reason === 'unavailable') {
        await logModerationUnavailable(guild, 'The moderation service is rate limiting or unavailable');
        return { action: 'unavailable' };
      }
      continue;
    }
    checked += 1;
    if (result.score > worstScore) {
      worstScore = result.score;
      worstTarget = target;
      worstDetails = result.details || '';
      worstClass = result.topClass || null;
    }
  }

  if (!checked || worstScore < 0) {
    await logModerationUnavailable(guild, 'Image classification did not return a usable result');
    return { action: 'unavailable' };
  }

  const decision = decisionFor(worstScore);
  if (decision === 'safe') return { action: 'allowed', score: worstScore };

  if (decision === 'explicit') {
    const deleted = await deleteExplicitMessage(message);
    await logExplicit(guild, message, worstTarget, worstScore, deleted, { details: worstDetails, topClass: worstClass });
    await notifyAuthor(message, worstScore);
    return { action: 'deleted', score: worstScore, deleted };
  }

  // Uncertain: send to moderator review channel; never auto-delete.
  await sendToReview(guild, message, worstTarget, worstScore, { details: worstDetails, topClass: worstClass });
  return { action: 'review', score: worstScore };
}

async function deleteExplicitMessage(message) {
  try {
    await message.delete();
    return true;
  } catch (error) {
    log.warn('Failed to delete explicit message', error);
    return false;
  }
}

async function logExplicit(guild, message, target, score, deleted, meta = {}) {
  const logChannelId = getLogChannelId(guild.id);
  const evidenceUrl = target?.url || null;
  const topLabel = meta.topClass ? CLASS_LABELS[meta.topClass] || meta.topClass : null;
  await logEvent(guild, {
    type: 'success',
    title: 'Image Moderation Action',
    blocks: [
      kvBlock([
        ['Decision', '**High-confidence explicit content**'],
        ['Score', score.toFixed(3)],
        ['Detected Class', topLabel || undefined],
        ['Breakdown', meta.details || undefined],
        ['Message Author', userLine(message.author)],
        ['Channel', `<#${message.channelId}>`],
        ['Message Link', `[Jump to message](https://discord.com/channels/${guild.id}/${message.channelId}/${message.id})`],
        ['Action', deleted ? 'Message deleted' : 'Deletion failed; review manually'],
      ]),
      logChannelId ? `-# Evidence: ${evidenceUrl ? `[image](${evidenceUrl})` : 'attachment'}` : '',
    ],
    dedupeKey: `nsfw-explicit:${message.id}`,
  });
}

async function notifyAuthor(message, score) {
  try {
    const built = card({
      type: 'warning',
      title: 'Docke Notification',
      body: `Your image in **${escapeText(message.guild.name, 100)}** was removed by automatic image moderation.\n\n**Confidence**\n${score.toFixed(2)}\n\nIf you believe this was a mistake, contact the server staff.`,
      timestamp: true,
    });
    await message.author.send(payloadFromCard(built));
  } catch {
    // DMs closed: ignore.
  }
}

async function sendToReview(guild, message, target, score, meta = {}) {
  const reviewChannelId = getNsfwReviewChannelId(guild.id);
  const reviewChannel = reviewChannelId ? await resolveChannel(guild, reviewChannelId) : null;

  if (!reviewChannel || !reviewChannel.isTextBased()) {
    await logExplicitFallback(guild, message, target, score, meta);
    return;
  }

  const reviewId = createReviewState({
    guildId: guild.id,
    channelId: message.channelId,
    messageId: message.id,
    authorId: message.author.id,
  });

  const built = card({
    type: 'warning',
    title: 'Image Review Needed',
    body: `> Uncertain classification. The message was **not** deleted and is waiting for a moderator decision.`,
    blocks: [
      kvBlock([
        ['Score', `${score.toFixed(3)} (review threshold ${config.nsfwReviewThreshold}, auto-delete ${config.nsfwHighThreshold})`],
        ['Detected Class', meta.topClass ? CLASS_LABELS[meta.topClass] || meta.topClass : undefined],
        ['Breakdown', meta.details || undefined],
        ['Author', userLine(message.author)],
        ['Source Channel', `<#${message.channelId}>`],
        ['Message', `[Jump to message](https://discord.com/channels/${guild.id}/${message.channelId}/${message.id})`],
        ['Detected At', `${relativeTimestamp(Date.now())}`],
        ['Image URL', target?.url ? `[Open image](${target.url})` : 'Unavailable'],
      ]),
    ],
    media: target?.url ? [{ url: target.url, description: 'Image flagged for review' }] : [],
    rows: [
      actionRow(
        select({
          id: `nsfwreview:action:${reviewId}`,
          placeholder: 'Choose what to do with this message',
          options: [
            {
              label: 'Delete Message',
              value: 'delete',
              emoji: icon('trash') || undefined,
              description: 'Delete the flagged message and log the decision',
            },
            {
              label: 'Allow Message',
              value: 'ignore',
              emoji: icon('safe') || undefined,
              description: 'Keep the message and log the decision',
            },
          ],
        }),
      ),
    ],
    timestamp: true,
  });

  try {
    const sent = await sendCard(reviewChannel, built);
    pendingReviews.set(reviewId, { ...pendingReviews.get(reviewId), reviewChannelId: reviewChannel.id, reviewMessageId: sent.id });
  } catch (error) {
    log.warn('Could not post to review channel; logging instead', error);
    await logExplicitFallback(guild, message, target, score, meta);
  }
}

async function logExplicitFallback(guild, message, target, score, meta = {}) {
  await logEvent(guild, {
    type: 'warning',
    title: 'Image Review Needed',
    blocks: [
      kvBlock([
        ['Decision', '**Uncertain classification; message left untouched**'],
        ['Score', score.toFixed(3)],
        ['Detected Class', meta.topClass ? CLASS_LABELS[meta.topClass] || meta.topClass : undefined],
        ['Breakdown', meta.details || undefined],
        ['Author', userLine(message.author)],
        ['Channel', `<#${message.channelId}>`],
        ['Message', `[Jump to message](https://discord.com/channels/${guild.id}/${message.channelId}/${message.id})`],
        ['Image URL', target?.url ? `[Open image](${target.url})` : 'Unavailable'],
      ]),
      '-# Configure a private review channel with `.nsfw channel #channel` for interactive review.',
    ],
    dedupeKey: `nsfw-review:${message.id}`,
  });
}

/**
 * Handle a review action (button click or select-menu choice).
 *
 * The interaction is acknowledged with deferUpdate() before the flagged
 * message is fetched and deleted, so the 3 second Discord window is never
 * spent on API calls. The panel message is then painted with editReply().
 */
async function handleReviewInteraction(interaction, action, reviewId) {
  const { UserError } = require('../utils/errors');
  const { hasPermission } = require('../utils/discord');
  const state = getReviewState(reviewId);
  if (!state || state.guildId !== interaction.guildId) {
    removeReviewState(reviewId);
    throw new UserError('This review request has expired or was already handled.', { title: 'Docke Error' });
  }
  const member = interaction.member;
  if (
    !member ||
    (!hasPermission(member, PermissionFlagsBits.ManageMessages) &&
      !hasPermission(member, PermissionFlagsBits.Administrator))
  ) {
    throw new UserError('You need the Manage Messages permission to handle image reviews.', { title: 'Docke Error' });
  }

  if (action !== 'delete' && action !== 'ignore') {
    throw new UserError('Unknown image review action.', { title: 'Docke Error' });
  }

  // Acknowledge first: deleting the message below can take longer than 3 s.
  const acknowledged = await ackComponent(interaction);

  if (action === 'ignore') {
    removeReviewState(reviewId);
    const built = card({
      type: 'neutral',
      title: 'Review Completed',
      body: '> The image was **allowed** and the message was left untouched.',
      blocks: [
        kvBlock([
          ['Handled By', userLine(interaction.user)],
          ['Original Author', `<@${state.authorId}>`],
        ]),
      ],
      timestamp: true,
    });
    await finishReply(interaction, built, { acknowledged });
    return;
  }

  const channel = await resolveChannel(interaction.guild, state.channelId);
  let deleted = false;
  if (channel && channel.isTextBased()) {
    try {
      const targetMessage = await channel.messages.fetch(state.messageId);
      await targetMessage.delete();
      deleted = true;
    } catch {
      deleted = false;
    }
  }
  removeReviewState(reviewId);

  const built = card({
    type: deleted ? 'success' : 'warning',
    title: 'Review Completed',
    body: deleted
      ? '> The flagged message was deleted.'
      : '> The flagged message could not be deleted. It may already be removed.',
    blocks: [
      kvBlock([
        ['Handled By', userLine(interaction.user)],
        ['Original Author', `<@${state.authorId}>`],
      ]),
    ],
    timestamp: true,
  });
  await finishReply(interaction, built, { acknowledged });

  await logEvent(interaction.guild, {
    type: 'neutral',
    title: 'Image Moderation Decision',
    blocks: [
      kvBlock([
        ['Decision', deleted ? 'Message deleted by moderator' : 'Deletion failed or already removed'],
        ['Moderator', userLine(interaction.user)],
        ['Original Author', `<@${state.authorId}>`],
        ['Channel', `<#${state.channelId}>`],
      ]),
    ],
  });
}

registerNamespace('nsfwreview', {
  button: async (interaction, { action, rest }) => {
    await handleReviewInteraction(interaction, action, rest[0]);
  },
  select: async (interaction, { rest }) => {
    const choice = (interaction.values && interaction.values[0]) || '';
    await handleReviewInteraction(interaction, choice, rest[0]);
  },
});

module.exports = {
  isConfigured,
  isAvailable,
  isNsfwModerationEnabled,
  assertSafeUrl,
  downloadImage,
  classifyBuffer,
  parseSightengine,
  parseScore,
  formatSightengineClasses,
  decisionFor,
  moderateMessage,
  handleReviewInteraction,
  extractImageUrls,
  isImageAttachment,
  EXPLICIT_CLASSES,
  MAX_DOWNLOAD_BYTES,
  IMAGE_EXTENSIONS,
};
