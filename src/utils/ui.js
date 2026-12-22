'use strict';

/**
 * DockeDock Components V2 UI helpers.
 *
 * Every bot message is built as a Components V2 payload:
 *   - Container (accent color = "embed color")
 *   - Text Display (title, body, footer)
 *   - Optional Section + Thumbnail, Media Gallery, Action Rows
 *
 * Branding rules enforced here:
 *   - The custom Docke emoji appears only in the title, once, at the start.
 *   - No other emoji is ever added by the UI helpers.
 */

const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SectionBuilder,
  ThumbnailBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  MessageFlags,
  SeparatorSpacingSize,
} = require('discord.js');
const { icon: getIconMark } = require('./icons');

const DOCKE_EMOJI_ID = '1582400428161630248';
const DOCKE_EMOJI = `<:Docke:${DOCKE_EMOJI_ID}>`;
const FOOTER_BRAND = 'DockeDock System';
const VERSION_LABEL = 'Docke v3';

// 0 = unknown, 1 = available, -1 = unavailable. Defaults to available so the
// branded title is used until the bot positively knows the emoji is missing.
let emojiState = 0;

// The active mention. branding.js updates this when it finds or uploads the
// Docke emoji (the uploaded emoji has its own generated ID).
let activeEmoji = DOCKE_EMOJI;

function setDockeEmojiAvailable(available) {
  emojiState = available ? 1 : -1;
}

/** Point the title at a specific Docke emoji by id or by full <:name:id> mention. */
function setDockeEmoji(emojiOrId) {
  if (!emojiOrId) return;
  const value = String(emojiOrId);
  if (/^<a?:[A-Za-z0-9_]+:\d+>$/.test(value)) {
    activeEmoji = value;
  } else if (/^\d+$/.test(value)) {
    activeEmoji = `<:Docke:${value}>`;
  }
}

function getDockeEmoji() {
  return activeEmoji;
}

function resetDockeEmojiAvailability() {
  emojiState = 0;
  activeEmoji = DOCKE_EMOJI;
}

function isDockeEmojiAvailable() {
  return emojiState >= 0;
}

/**
 * Card title line.
 *
 * v1.5 branding rule: card titles contain ONLY the Docke emoji. No other emoji
 * is ever placed in a title — the 3D Fluency icons are rendered inside the
 * description (body) instead. `iconKey`/`guildId` are accepted for backwards
 * compatibility with older callers but are intentionally ignored here.
 */
function titleText(title, iconKey, guildId) {
  void iconKey;
  void guildId;
  const clean = String(title || 'DockeDock').replace(/\s+/g, ' ').trim().slice(0, 80) || 'DockeDock';
  return isDockeEmojiAvailable() ? `## ${activeEmoji} ${clean}` : `## ${clean}`;
}

/** Put an icon mark at the start of a description line. */
function withIconMark(block, mark) {
  const text = String(block ?? '');
  if (!mark) return text;
  if (text.startsWith('> ')) return `> ${mark} ${text.slice(2)}`;
  if (text.startsWith('>')) return `> ${mark} ${text.slice(1).trimStart()}`;
  return `${mark} ${text}`;
}

// v1.8: one fixed embed colour for every card — Docke yellow. The v1.7
// per-status accents were dropped because mixed colours looked inconsistent.
const DOCKEDOCK_YELLOW = 0xffd427;
const STATUS_COLORS = {
  success: DOCKEDOCK_YELLOW,
  error: DOCKEDOCK_YELLOW,
  warning: DOCKEDOCK_YELLOW,
  info: DOCKEDOCK_YELLOW,
  neutral: DOCKEDOCK_YELLOW,
};
const COLORS = { ...STATUS_COLORS };

// v1.7: each card type gets a default 3D icon when the caller did not pick one.
// Pass `icon: null` to render a card with no icon at all. Icons only render
// once they were uploaded (see utils/icons.js), so this is always safe.
const AUTO_ICONS = {
  success: 'safe',
  error: 'deny',
  warning: 'shield',
  info: 'info',
  neutral: null,
};

const DEFAULT_TITLES = {
  success: 'Docke Done',
  error: 'Docke Error',
  warning: 'Docke Warning',
  info: 'Docke Info',
  neutral: 'DockeDock',
};

const MAX_TEXT_BUDGET = 3900; // Discord limit is 4000 across all text displays
const MAX_COMPONENTS = 40; // Discord limit for Components V2 messages

/**
 * Escape user-supplied text so it cannot ping anyone or break markdown.
 */
function escapeText(input, maxLength = 1024) {
  if (input === undefined || input === null) return '';
  let text = String(input);
  // Remove control characters except newlines and tabs.
  // eslint-disable-next-line no-control-regex
  text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  // Neutralise mentions without changing how the text reads.
  text = text.replace(/@(everyone|here)/gi, '@\u200b$1');
  text = text.replace(/<(@[!&]?|#|:|a:|t:)/g, '<\u200b$1');
  text = text.replace(/```/g, '```\u200b');
  text = text.replace(/`/g, '\u02cb');
  if (text.length > maxLength) {
    text = `${text.slice(0, Math.max(0, maxLength - 3))}...`;
  }
  return text;
}

function clampText(text, maxLength) {
  const value = String(text ?? '');
  const parsedLimit = Number(maxLength);
  const limit = Number.isFinite(parsedLimit) ? Math.max(0, Math.floor(parsedLimit)) : value.length;
  if (value.length <= limit) return value;
  if (limit <= 3) return value.slice(0, limit);
  return `${value.slice(0, limit - 3)}...`;
}

/**
 * Build a bullet list from strings, truncating lines so the block stays within
 * the given character budget. Adds a trailing "... and N more" line when needed.
 */
function bulletList(lines, options = {}) {
  const maxChars = Math.max(0, Math.floor(Number(options.maxChars ?? 1500) || 0));
  const empty = options.empty ?? 'None';
  const bullet = String(options.bullet ?? '-');
  const items = (lines || []).filter(line => line !== undefined && line !== null && String(line).length > 0);
  if (!items.length) return clampText(empty, maxChars);
  const out = [];
  let used = 0;
  for (let i = 0; i < items.length; i += 1) {
    const raw = `${bullet} ${String(items[i]).replace(/\n+/g, ' ')}`;
    const line = clampText(raw, Math.min(300, maxChars));
    const remaining = items.length - i - 1;
    const reserve = remaining > 0 ? `\n${bullet} ... and ${remaining} more`.length : 0;
    if (used + line.length + (out.length ? 1 : 0) + reserve > maxChars) {
      out.push(`${bullet} ... and ${items.length - i} more`);
      break;
    }
    out.push(line);
    used += line.length + (out.length > 1 ? 1 : 0);
  }
  return clampText(out.join('\n'), maxChars);
}

function timestampMarkup(date = new Date()) {
  const seconds = Math.floor(new Date(date).getTime() / 1000);
  return `<t:${seconds}:f>`;
}

function countComponents(node) {
  if (!node || typeof node !== 'object') return 0;
  let count = 1;
  if (Array.isArray(node.components)) {
    for (const child of node.components) count += countComponents(child);
  }
  if (node.accessory) count += countComponents(node.accessory);
  if (Array.isArray(node.items)) {
    count += node.items.length; // media gallery items count as components
  }
  return count;
}

function collectText(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (typeof node.content === 'string') out.push(node.content);
  if (Array.isArray(node.components)) {
    for (const child of node.components) collectText(child, out);
  }
  if (node.accessory) collectText(node.accessory, out);
  return out;
}

function validateCard(card) {
  const json = typeof card.toJSON === 'function' ? card.toJSON() : card;
  const components = countComponents(json);
  const textLength = collectText(json).join('').length;
  return {
    components,
    textLength,
    componentsOk: components <= MAX_COMPONENTS,
    textOk: textLength <= 4000,
  };
}

/**
 * Create a branded Components V2 card.
 *
 * @param {object} options
 * @param {'success'|'error'|'warning'|'info'|'neutral'} [options.type]
 * @param {string} [options.title]
 * @param {string|null} [options.icon] 3D Fluency icon key (shield, deny, trash, stats, safe,
 *   megaphone, crown, gear, info, fun, clock, user, warning, lock, mute).
 *   Shown inside the description — never in the title (v1.5 rule). Omit for the
 *   type default (v1.7), or pass `null` for no icon.
 * @param {string} [options.iconGuild] guild id for a guild-uploaded icon (fallback)
 * @param {string} [options.body]
 * @param {string[]} [options.blocks] extra text display blocks (already formatted)
 * @param {string|{url:string, description?:string}} [options.thumbnail]
 * @param {Array<string|{url:string, description?:string}>} [options.media]
 * @param {Array} [options.rows] ActionRowBuilder instances
 * @param {boolean} [options.timestamp]
 * @param {string|false} [options.footer]
 * @param {number|false|null} [options.accentColor] false/null for a colorless card
 * @returns {ContainerBuilder}
 */
function card(options = {}, layoutFallback = 0) {
  const type = options.type && COLORS[options.type] !== undefined ? options.type : 'info';
  const title = options.title || DEFAULT_TITLES[type];
  // Accent color: brand yellow by default; pass `accentColor: false` (or null)
  // to send a colorless container, or a number to override.
  const accentColor =
    options.accentColor === false || options.accentColor === null
      ? null
      : typeof options.accentColor === 'number'
        ? options.accentColor
        : COLORS[type];

  const container = new ContainerBuilder();
  if (accentColor !== null) container.setAccentColor(accentColor);

  // v1.5: titles carry ONLY the Docke emoji. The optional 3D Fluency icon is
  // rendered inside the description instead (see below).
  const titleComponent = new TextDisplayBuilder().setContent(titleText(title));

  const thumbnail = normalizeMedia(options.thumbnail);
  if (thumbnail) {
    const section = new SectionBuilder()
      .addTextDisplayComponents(titleComponent)
      .setThumbnailAccessory(
        new ThumbnailBuilder().setURL(thumbnail.url).setDescription(thumbnail.description || 'Thumbnail'),
      );
    container.addSectionComponents(section);
  } else {
    container.addTextDisplayComponents(titleComponent);
  }

  // Optional one-line sub-header shown right under the title. Keep the exact
  // serialized text available so it is reserved in the message-wide budget.
  const subtitleContent = options.subtitle !== undefined && options.subtitle !== null && String(options.subtitle).length
    ? `-# ${clampText(options.subtitle, 200)}`
    : '';
  if (subtitleContent) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(subtitleContent));

  const bodyBlocks = [];
  if (options.body !== undefined && options.body !== null && String(options.body).length) {
    bodyBlocks.push(String(options.body));
  }
  if (Array.isArray(options.blocks)) {
    for (const block of options.blocks) {
      if (block !== undefined && block !== null && String(block).length) bodyBlocks.push(String(block));
    }
  }

  // v1.5: the requested 3D Fluency icon is placed at the start of the
  // description (never in the title). If the card has no description yet, the
  // icon becomes its own description line.
  // v1.7: when no icon is given the card type picks a sensible default
  // (`icon: null` disables it explicitly).
  const iconKey = options.icon === null ? null : options.icon !== undefined ? options.icon : AUTO_ICONS[type];
  const iconMark = iconKey ? getIconMark(iconKey, options.iconGuild) : '';
  if (iconMark) {
    if (bodyBlocks.length) bodyBlocks[0] = withIconMark(bodyBlocks[0], iconMark);
    else bodyBlocks.push(iconMark);
  }

  const mediaItems = normalizeMediaList(options.media);
  // Discord allows at most five action rows on a message.
  const rows = Array.isArray(options.rows) ? options.rows.filter(Boolean).slice(0, 5) : [];

  // Clamp text blocks to the shared Components V2 text budget.
  const footerEnabled = options.footer !== false;
  const footerText = clampText(
    typeof options.footer === 'string' ? options.footer : `${FOOTER_BRAND} • ${VERSION_LABEL}`,
    200,
  );
  const footerLine = footerEnabled
    ? `-# ${footerText}${options.timestamp ? ` • ${timestampMarkup()}` : ''}`
    : '';
  const reserved = titleComponent.data.content.length + subtitleContent.length + footerLine.length + 40;
  let budget = Math.max(0, MAX_TEXT_BUDGET - reserved);

  const spacer = () =>
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Large);

  // A prominent divider under the header whenever the card has a body.
  if (bodyBlocks.length || mediaItems.length || rows.length || footerLine) {
    container.addSeparatorComponents(spacer());
  }

  let renderedBlocks = 0;
  for (const block of bodyBlocks) {
    if (budget <= 0) break;
    if (renderedBlocks > 0) {
      // v1.7: compact Small spacing between blocks (was Large) keeps cards tight.
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small));
    }
    const clamped = budget <= 3 ? block.slice(0, budget) : clampText(block, budget);
    if (!clamped.length) break;
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(clamped));
    budget -= clamped.length + 8;
    renderedBlocks += 1;
  }

  if (mediaItems.length) {
    if (renderedBlocks > 0) {
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small));
    }
    const gallery = new MediaGalleryBuilder();
    for (const item of mediaItems.slice(0, 10)) {
      gallery.addItems(
        new MediaGalleryItemBuilder()
          .setURL(item.url)
          .setDescription(item.description || 'Image'),
      );
    }
    container.addMediaGalleryComponents(gallery);
  }

  if (rows.length) {
    if (renderedBlocks > 0 || mediaItems.length) {
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small));
    }
    for (const row of rows) container.addActionRowComponents(row);
  }

  if (footerLine) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(footerLine));
  }

  if (!validateCard(container).componentsOk) {
    // Keep all ordered text first by folding paragraphs into one text display;
    // then trim optional media before removing any interactive controls.
    if (bodyBlocks.length > 1) return card({ ...options, body: bodyBlocks.join('\n\n'), blocks: [] }, layoutFallback + 1);
    if (mediaItems.length) return card({ ...options, media: mediaItems.slice(0, -1) }, layoutFallback + 1);
    if (rows.length) return card({ ...options, rows: rows.slice(0, -1) }, layoutFallback + 1);
    if (layoutFallback < 20) {
      return card({ ...options, body: 'Some secondary layout content was omitted to fit Discord’s component limit.', blocks: [], media: [], rows: [] }, layoutFallback + 1);
    }
  }

  return container;
}

function normalizeMedia(item) {
  if (!item) return null;
  if (typeof item === 'string') return { url: item, description: undefined };
  if (typeof item === 'object' && typeof item.url === 'string' && /^https?:\/\//i.test(item.url)) {
    return { url: item.url, description: item.description };
  }
  return null;
}

function normalizeMediaList(list) {
  if (!Array.isArray(list)) return [];
  return list.map(normalizeMedia).filter(Boolean);
}

function payloadFromCard(cardOrCards, options = {}) {
  const cards = Array.isArray(cardOrCards) ? cardOrCards : [cardOrCards];
  let flags = MessageFlags.IsComponentsV2;
  if (options.ephemeral) flags |= MessageFlags.Ephemeral;
  return {
    components: cards,
    flags,
    allowedMentions: { parse: [], users: [], roles: [], repliedUser: false },
  };
}

/**
 * The temporary "Docke Think.." card shown while a command runs.
 * It is always edited in place with the final result (or an error card), so
 * the channel never fills with an extra message per command.
 */
function thinkingCard(commandName, prefix = '.') {
  const label = commandName ? `\`${prefix}${commandName}\`` : 'your request';
  return card({
    type: 'info',
    title: 'Docke Think..',
    icon: 'clock',
    body: `> Working on ${label} — this message will update with the result.`,
    footer: false,
  });
}

/** Ready-made status cards (v1.7: each carries its own default 3D icon) */
function successCard(title, body, extra = {}) {
  return card({ type: 'success', title: title || DEFAULT_TITLES.success, body, icon: 'safe', ...extra });
}
function errorCard(body, title, extra = {}) {
  return card({ type: 'error', title: title || DEFAULT_TITLES.error, body, icon: 'deny', ...extra });
}
function warningCard(body, title, extra = {}) {
  return card({ type: 'warning', title: title || DEFAULT_TITLES.warning, body, icon: 'shield', ...extra });
}
function infoCard(body, title, extra = {}) {
  return card({ type: 'info', title: title || DEFAULT_TITLES.info, body, icon: 'info', ...extra });
}
function neutralCard(body, title, extra = {}) {
  return card({ type: 'neutral', title: title || DEFAULT_TITLES.neutral, body, ...extra });
}

/**
 * Buttons (no emoji in labels, ever).
 *
 * v1.6 rule: every interactive button is **grey** (`ButtonStyle.Secondary`).
 * Blue, green and red styles are intentionally ignored so the whole bot looks
 * uniform. Link buttons (with `url`) keep the link style Discord requires.
 */
function button({ id, label, style, disabled = false, url }) {
  void style;
  const builder = new ButtonBuilder()
    .setLabel(label)
    .setStyle(url ? ButtonStyle.Link : ButtonStyle.Secondary);
  if (url) {
    builder.setURL(url);
  } else {
    builder.setCustomId(id);
  }
  if (disabled) builder.setDisabled(true);
  return builder;
}

/** The only button style allowed for interactive buttons (grey). */
const BUTTON_STYLE = ButtonStyle.Secondary;

function actionRow(...components) {
  return new ActionRowBuilder().addComponents(...components);
}

/**
 * Build a string select menu ("dropdown") for an action row.
 *
 * @param {object} options
 * @param {string} options.id Custom id of the select menu.
 * @param {Array<{label:string,value:string,description?:string,default?:boolean,disabled?:boolean}>} options.options
 * @param {string} [options.placeholder]
 * @param {number} [options.minValues=1]
 * @param {number} [options.maxValues=1]
 * @param {boolean} [options.disabled=false]
 * @returns {StringSelectMenuBuilder}
 */
function select({ id, options, placeholder, minValues = 1, maxValues = 1, disabled = false }) {
  const menu = new StringSelectMenuBuilder().setCustomId(id);
  if (placeholder) menu.setPlaceholder(String(placeholder).slice(0, 150));
  menu.setMinValues(Math.max(0, minValues));
  menu.setMaxValues(Math.max(1, maxValues));
  // Discord cannot disable a single option, only the whole menu. When every
  // option is flagged disabled the menu itself is disabled instead.
  const source = (options || []).slice(0, 25);
  const allDisabled = source.length > 0 && source.every(option => option.disabled);
  if (disabled || allDisabled) menu.setDisabled(true);
  const items = source.map(option => {
    const built = new StringSelectMenuOptionBuilder()
      .setLabel(String(option.label || 'Option').slice(0, 100))
      .setValue(String(option.value || 'none').slice(0, 100));
    if (option.description) built.setDescription(String(option.description).slice(0, 100));
    if (option.default) built.setDefault(true);
    // v1.7: optional emoji on the option (a custom mention or a unicode emoji).
    if (option.emoji) {
      try {
        built.setEmoji(option.emoji);
      } catch {
        // An unsupported emoji is simply ignored.
      }
    }
    return built;
  });
  if (!items.length) {
    // An empty select menu is invalid; disable it and show a placeholder row.
    menu.setDisabled(true);
    items.push(new StringSelectMenuOptionBuilder().setLabel('No options available').setValue('none'));
  }
  menu.addOptions(items);
  return menu;
}

function kvLines(pairs, options = {}) {
  const maxChars = options.maxChars ?? 1500;
  const lines = [];
  for (const [label, value] of pairs) {
    if (value === undefined || value === null || value === '') continue;
    // A compact, modern "label → value" layout keeps long cards readable.
    lines.push(`\`${label}\`  ${value}`);
  }
  return clampText(lines.join('\n'), maxChars);
}

module.exports = {
  DOCKE_EMOJI,
  DOCKE_EMOJI_ID,
  FOOTER_BRAND,
  VERSION_LABEL,
  DOCKEDOCK_YELLOW,
  STATUS_COLORS,
  COLORS,
  AUTO_ICONS,
  DEFAULT_TITLES,
  MAX_COMPONENTS,
  MAX_TEXT_BUDGET,
  setDockeEmojiAvailable,
  setDockeEmoji,
  getDockeEmoji,
  resetDockeEmojiAvailability,
  isDockeEmojiAvailable,
  titleText,
  withIconMark,
  escapeText,
  clampText,
  bulletList,
  timestampMarkup,
  countComponents,
  collectText,
  validateCard,
  card,
  payloadFromCard,
  thinkingCard,
  successCard,
  errorCard,
  warningCard,
  infoCard,
  neutralCard,
  button,
  BUTTON_STYLE,
  select,
  actionRow,
  kvLines,
  ButtonStyle,
  MessageFlags,
};
