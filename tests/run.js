'use strict';

/**
 * DockeDock local test runner.
 * Runs offline checks that do not need a live Discord connection:
 *   - utility parsing (durations, emoji mentions, invite extraction)
 *   - embed/card validation (Components V2 limits, no emoji outside titles)
 *   - SQLite persistence and settings
 *   - invite validation logic with stubbed Discord client
 *   - NSFW decision thresholds, URL safety checks and unavailable behaviour
 *   - cleanup snapshot / protected resource logic
 *   - command loading and help integrity
 *
 * Usage: npm test
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

process.env.DISCORD_TOKEN = process.env.DISCORD_TOKEN || 'test-token';
process.env.DATABASE_PATH = path.join(__dirname, '.tmp', 'test.sqlite');
process.env.SIGHTENGINE_API_USER = '';
process.env.SIGHTENGINE_API_SECRET = '';
process.env.LOG_LEVEL = 'error';

fs.rmSync(path.join(__dirname, '.tmp'), { recursive: true, force: true });
fs.mkdirSync(path.join(__dirname, '.tmp'), { recursive: true });

const results = [];
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed += 1;
    results.push({ name, ok: false, error });
    console.log(`FAIL  ${name}`);
    console.log(`      ${error && error.stack ? error.stack.split('\n').slice(0, 4).join('\n      ') : error}`);
  }
}

async function main() {
  const config = require('../src/config');
  const ui = require('../src/utils/ui');
  const parse = require('../src/utils/parse');
  const invites = require('../src/utils/invites');
  const { initDatabase, closeDatabase, getDatabase } = require('../src/utils/db');
  const { PermissionFlagsBits } = require('discord.js');

  console.log('\nDockeDock test suite\n');

  // ---------------------------------------------------------------- config
  await test('config falls back to safe defaults without optional keys', async () => {
    assert.strictEqual(config.prefix, '.');
    assert.strictEqual(config.sightengineUser, '');
    assert.strictEqual(config.sightengineSecret, '');
    assert.strictEqual(config.sightengineModel, 'nudity-2.1');
    assert.strictEqual(config.nsfwApiUrl, 'https://api.sightengine.com/1.0/check.json');
    assert.ok(config.nsfwHighThreshold > config.nsfwReviewThreshold);
    assert.ok(config.nsfwHighThreshold <= 1);
  });

  await test('env loader parses lines and never overrides existing values', async () => {
    const { parseEnvLine, loadEnvFile } = require('../src/utils/envLoader');
    assert.deepStrictEqual(parseEnvLine('KEY=value'), { key: 'KEY', value: 'value' });
    assert.deepStrictEqual(parseEnvLine('export KEY="quoted value"'), { key: 'KEY', value: 'quoted value' });
    assert.deepStrictEqual(parseEnvLine("KEY='single'"), { key: 'KEY', value: 'single' });
    assert.deepStrictEqual(parseEnvLine('KEY=value # comment'), { key: 'KEY', value: 'value' });
    assert.strictEqual(parseEnvLine('# comment'), null);
    assert.strictEqual(parseEnvLine('not a pair'), null);

    const tmpFile = path.join(__dirname, '.tmp', 'env.test');
    fs.writeFileSync(tmpFile, 'DOCKEDOCK_TEST_A=first\nDOCKEDOCK_TEST_B="second value"\n');
    process.env.DOCKEDOCK_TEST_A = 'preset';
    delete process.env.DOCKEDOCK_TEST_B;
    const result = loadEnvFile(tmpFile);
    assert.strictEqual(result.loaded, true);
    assert.strictEqual(process.env.DOCKEDOCK_TEST_A, 'preset');
    assert.strictEqual(process.env.DOCKEDOCK_TEST_B, 'second value');
    delete process.env.DOCKEDOCK_TEST_A;
    delete process.env.DOCKEDOCK_TEST_B;
    assert.strictEqual(loadEnvFile(path.join(__dirname, '.tmp', 'missing.env')).loaded, false);
  });

  // --------------------------------------------------------------- parsing
  await test('duration parsing accepts valid values', async () => {
    assert.strictEqual(parse.parseDuration('10m'), 600);
    assert.strictEqual(parse.parseDuration('1h30m'), 5400);
    assert.strictEqual(parse.parseDuration('2 days'), 172800);
    assert.strictEqual(parse.parseDuration('90s'), 90);
    assert.strictEqual(parse.parseDuration('nonsense'), null);
  });

  await test('timeout duration validates Discord limits', async () => {
    assert.strictEqual(parse.parseTimeoutDuration('30s').valid, false);
    assert.strictEqual(parse.parseTimeoutDuration('10m').valid, true);
    assert.strictEqual(parse.parseTimeoutDuration('28d').valid, true);
    assert.strictEqual(parse.parseTimeoutDuration('29d').valid, false);
  });

  await test('emoji mention parsing handles static and animated', async () => {
    const staticEmoji = parse.parseEmojiMention('<:smirk:1506675403715248188>');
    assert.deepStrictEqual(staticEmoji, { animated: false, name: 'smirk', id: '1506675403715248188' });
    const animated = parse.parseEmojiMention('<a:party:1506675403715248188>');
    assert.deepStrictEqual(animated, { animated: true, name: 'party', id: '1506675403715248188' });
    assert.strictEqual(parse.parseEmojiMention('not an emoji'), null);
  });

  await test('user target parsing supports mentions, IDs and quoted reasons', async () => {
    const mentioned = parse.extractUserTarget('<@123456789012345678> "spamming links" again', {});
    assert.strictEqual(mentioned.id, '123456789012345678');
    assert.strictEqual(mentioned.reason, '"spamming links" again');
    const idOnly = parse.extractUserTarget('123456789012345678 being rude', {});
    assert.strictEqual(idOnly.id, '123456789012345678');
    assert.strictEqual(idOnly.reason, 'being rude');
  });

  await test('tokenizer handles quotes and escapes', async () => {
    assert.deepStrictEqual(parse.tokenize('a "b c" d'), ['a', 'b c', 'd']);
    assert.deepStrictEqual(parse.tokenize("'one two' three"), ['one two', 'three']);
  });

  await test('count parser enforces bounds', async () => {
    assert.strictEqual(parse.parseCount('50', { min: 1, max: 100 }), 50);
    assert.strictEqual(parse.parseCount('0', { min: 1, max: 100 }), null);
    assert.strictEqual(parse.parseCount('101', { min: 1, max: 100 }), null);
    assert.strictEqual(parse.parseCount('abc', { min: 1, max: 100 }), null);
  });

  // ------------------------------------------------------------ UI / V2
  await test('cards use Components V2 and validate limits', async () => {
    const built = ui.card({
      type: 'success',
      title: 'Docke Finished',
      body: '> Test body',
      blocks: ['**Bold** text', 'plain footer-ish block'],
      rows: [ui.actionRow(ui.button({ id: 'x', label: 'Cancel' }))],
      timestamp: true,
    });
    const check = ui.validateCard(built);
    assert.ok(check.componentsOk, `components ${check.components}`);
    assert.ok(check.textOk, `text ${check.textLength}`);
    assert.ok(check.components <= 40);
    assert.ok(check.textLength <= 4000);
  });

  await test('Docke emoji appears once at the start of the title', async () => {
    const built = ui.card({ type: 'info', title: 'Docke Info', body: 'body' });
    const json = built.toJSON();
    const text = JSON.stringify(json);
    const occurrences = (text.match(/<:Docke:1582400428161630248>/g) || []).length;
    assert.strictEqual(occurrences, 1);
    const first = json.components[0];
    assert.ok(JSON.stringify(first).includes(`## ${ui.DOCKE_EMOJI} Docke Info`));
  });

  await test('emoji can be omitted when unavailable without substitution', async () => {
    ui.resetDockeEmojiAvailability();
    ui.setDockeEmojiAvailable(false);
    const built = ui.card({ type: 'error', title: 'Docke Error', body: 'x' });
    const text = JSON.stringify(built.toJSON());
    assert.ok(!text.includes('<:Docke:'));
    assert.ok(text.includes('## Docke Error'));
    ui.resetDockeEmojiAvailability();
    assert.ok(JSON.stringify(ui.card({ type: 'info', title: 'Docke Info', body: 'x' }).toJSON()).includes('<:Docke:'));
  });

  await test('escapeText neutralises mentions and backticks', async () => {
    const escaped = ui.escapeText('@everyone <@123456789012345678> ```code``` `x`', 500);
    assert.ok(!/@everyone/.test(escaped));
    assert.ok(!/```/.test(escaped));
    assert.ok(!/<@123456789012345678>/.test(escaped) || escaped.includes('\u200b'));
  });

  await test('bulletList truncates long lists cleanly and respects tiny character budgets', async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `item number ${i}`);
    const out = ui.bulletList(lines, { maxChars: 400 });
    assert.ok(out.length <= 400);
    assert.ok(/\.\.\. and \d+ more/.test(out));
    assert.ok(ui.bulletList(['a long item'], { maxChars: 2 }).length <= 2);
    assert.ok(ui.bulletList(['one', 'two'], { bullet: '*', maxChars: 30 }).startsWith('* one'));
  });

  await test('cards reserve subtitle/footer text before truncating long content', async () => {
    const built = ui.card({
      type: 'info',
      title: 'Long card title '.repeat(8),
      subtitle: 'Subtitle '.repeat(80),
      body: 'Primary detail '.repeat(1200),
      blocks: ['Secondary detail '.repeat(120)],
      footer: 'Custom footer '.repeat(100),
      timestamp: true,
    });
    const validation = ui.validateCard(built);
    assert.ok(validation.textOk, `card text must stay below 4000; got ${validation.textLength}`);
    assert.ok(validation.textLength <= ui.MAX_TEXT_BUDGET);
    const texts = [];
    const walk = node => {
      if (!node || typeof node !== 'object') return;
      if (typeof node.content === 'string') texts.push(node.content);
      for (const child of node.components || []) walk(child);
      if (node.accessory) walk(node.accessory);
    };
    walk(built.toJSON());
    assert.ok(texts.some(text => text.startsWith('-# Subtitle')));
    assert.ok(texts.at(-1).startsWith('-# Custom footer'));
  });

  await test('payload flags include IsComponentsV2 and optional Ephemeral', async () => {
    const card = ui.card({ type: 'info', body: 'x' });
    const publicPayload = ui.payloadFromCard(card);
    assert.ok(publicPayload.flags & 32768);
    assert.ok(!(publicPayload.flags & 64));
    const ephemeral = ui.payloadFromCard(card, { ephemeral: true });
    assert.ok(ephemeral.flags & 64);
    assert.ok(ephemeral.flags & 32768);
  });

  await test('oversized card layouts compact paragraphs and trim optional components before controls', async () => {
    const rows = Array.from({ length: 5 }, (_, row) => ui.actionRow(...Array.from({ length: 5 }, (_, buttonIndex) => (
      ui.button({ id: `row-${row}-button-${buttonIndex}`, label: `Action ${buttonIndex}` })
    ))));
    const built = ui.card({
      title: 'Stress Layout',
      blocks: Array.from({ length: 20 }, (_, i) => `Ordered detail ${i + 1}`),
      rows,
      media: Array.from({ length: 10 }, () => 'https://cdn.example.com/preview.png'),
    });
    const check = ui.validateCard(built);
    assert.ok(check.componentsOk, `component count ${check.components} must stay within Discord limits`);
    assert.ok(check.textOk, `text length ${check.textLength} must stay within Discord limits`);
    const json = built.toJSON();
    const actionRows = json.components.filter(component => component.type === 1);
    assert.ok(actionRows.length <= 5, 'the card must never emit more than five action rows');
    const text = JSON.stringify(json);
    assert.ok(text.includes('Ordered detail 1'));
    assert.ok(text.includes('Action 0'), 'interactive controls are retained before optional media');
  });

  await test('large preview card stays within component limit', async () => {
    const built = ui.card({
      type: 'warning',
      title: 'Cleanup Preview',
      body: '> Review',
      blocks: [
        `**Resources**\n${ui.bulletList(Array.from({ length: 60 }, (_, i) => `#channel-${i} \`123456789012345678\``), { maxChars: 1100 })}`,
        `**Protected**\n${ui.bulletList(Array.from({ length: 40 }, (_, i) => `role-${i} — protected`), { maxChars: 550 })}`,
        '**Acting Administrator**\nadmin (1)',
        '-# No changes have been made yet.',
      ],
      rows: [
        ui.actionRow(ui.button({ id: 'a', label: 'Include Child Channels: Off' })),
        ui.actionRow(ui.button({ id: 'b', label: 'Confirm Delete', style: ui.ButtonStyle.Danger }), ui.button({ id: 'c', label: 'Cancel' })),
      ],
    });
    const check = ui.validateCard(built);
    assert.ok(check.componentsOk);
    assert.ok(check.textOk);
  });

  // ------------------------------------------------------------- invites
  await test('invite extraction finds Discord invite domains only', async () => {
    const found = invites.extractInviteCandidates(
      'join https://discord.gg/abc123 and discord.com/invite/DefGhi?event=1 and discordapp.com/invite/xYz and dsc.gg/shorty.',
    );
    const codes = found.map(c => `${c.host}:${c.code}`);
    assert.ok(codes.includes('discord.gg:abc123'));
    assert.ok(codes.includes('discord:defghi'));
    assert.ok(codes.includes('discord:xyz'));
    assert.ok(codes.includes('dsc.gg:shorty'));
  });

  await test('invite extraction ignores GitHub and ordinary URLs', async () => {
    const text = [
      'https://github.com/z-7z/DockeDock',
      'https://raw.githubusercontent.com/z-7z/DockeDock/main/README.md',
      'https://docs.discord.com/developers',
      'https://pastebin.com/abc123',
      'https://example.com/discord.gg/fake',
      'https://discord.com/channels/123/456',
    ].join(' ');
    assert.strictEqual(invites.extractInviteCandidates(text).length, 0);
  });

  await test('invite validation confirms real invites via stubbed client', async () => {
    const client = {
      fetchInvite: async code => {
        if (code === 'validcode') return { code, guild: { id: '1', name: 'Real Server' }, channel: { name: 'general' } };
        const err = new Error('Unknown Invite');
        err.code = 10006;
        throw err;
      },
    };
    const valid = await invites.validateCandidate(client, { host: 'discord.gg', code: 'validcode', shortLink: false });
    assert.strictEqual(valid.status, 'invite');
    assert.strictEqual(valid.guildName, 'Real Server');
    const invalid = await invites.validateCandidate(client, { host: 'discord.gg', code: 'badcode', shortLink: false });
    assert.strictEqual(invalid.status, 'not-invite');
  });

  await test('invite validation is inconclusive on API failure and never confirms', async () => {
    const client = {
      fetchInvite: async () => {
        const err = new Error('Rate limited');
        err.status = 429;
        throw err;
      },
    };
    const result = await invites.validateCandidate(client, { host: 'discord.gg', code: 'othercode', shortLink: false });
    assert.strictEqual(result.status, 'inconclusive');
  });

  // --------------------------------------------------------- database
  await test('database initialises, persists settings and warnings', async () => {
    initDatabase(config);
    const db = getDatabase();
    assert.ok(db.persistent, 'expected SQLite persistent store');
    db.setSetting('g1', 'automode', true);
    assert.strictEqual(db.getSetting('g1', 'automode', false), true);
    db.setSetting('g1', 'automode', false);
    assert.strictEqual(db.getSetting('g1', 'automode', true), false);
    const w = db.addWarning('g1', 'u1', 'm1', 'first warning');
    assert.ok(w.id > 0);
    const list = db.getWarnings('g1', 'u1');
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].reason, 'first warning');
    assert.ok(db.removeWarning('g1', w.id));
    assert.strictEqual(db.getWarnings('g1', 'u1').length, 0);
  });

  await test('ticket records, activity, participants and per-guild isolation persist in SQLite', async () => {
    const db = require('../src/utils/db');
    const ticket = db.createTicket('tickets-guild-a', {
      openerId: 'ticket-user', openerName: 'Ticket User', subject: 'Login issue',
      details: 'I cannot sign in after resetting my password.', categoryKey: 'technical', status: 'creating',
    });
    assert.ok(ticket?.id);
    assert.strictEqual(ticket.status, 'creating');
    assert.strictEqual(db.getTicket('tickets-guild-b', ticket.id), null);
    assert.strictEqual(db.countOpenTickets('tickets-guild-a', 'ticket-user'), 1);

    db.updateTicket('tickets-guild-a', ticket.id, { channelId: 'ticket-channel-a', status: 'open', claimedBy: 'staff-user' });
    assert.strictEqual(db.getTicketByChannel('tickets-guild-a', 'ticket-channel-a').claimed_by, 'staff-user');
    assert.strictEqual(db.touchTicket('tickets-guild-a', 'ticket-channel-a', Date.now() + 1000), true);
    assert.ok(db.addTicketParticipant('tickets-guild-a', ticket.id, 'participant-user', 'staff-user'));
    assert.strictEqual(db.listTicketParticipants('tickets-guild-a', ticket.id).length, 1);
    assert.ok(db.removeTicketParticipant('tickets-guild-a', ticket.id, 'participant-user'));
    assert.strictEqual(db.listTicketParticipants('tickets-guild-a', ticket.id).length, 0);

    db.updateTicket('tickets-guild-a', ticket.id, { status: 'closed', closedAt: Date.now(), closeReason: 'Resolved' });
    assert.strictEqual(db.countOpenTickets('tickets-guild-a', 'ticket-user'), 0);
    assert.strictEqual(db.getTicket('tickets-guild-a', ticket.id).close_reason, 'Resolved');
  });

  await test('ticket panels use dropdown-driven Components V2 and staff permissions are scoped', async () => {
    const tickets = require('../src/systems/tickets');
    const ui = require('../src/utils/ui');
    const guild = { id: 'ticket-ui-guild', ownerId: 'guild-owner' };
    const publicPanel = tickets.buildPublicPanel(guild);
    const adminPanel = tickets.buildAdminPanel(guild);
    const ticketPanel = tickets.buildTicketCard(guild, {
      id: 123, guild_id: guild.id, channel_id: 'ticket-channel', opener_id: 'ticket-opener',
      opener_name: 'Ticket Opener', subject: 'Need help', details: 'Some details', category_key: 'support',
      status: 'open', claimed_by: null, created_at: Date.now(),
    });
    for (const built of [publicPanel, adminPanel, ticketPanel]) {
      const validation = ui.validateCard(built);
      assert.ok(validation.componentsOk, `Components V2 limit: ${validation.components}`);
      assert.ok(validation.textOk, `Components V2 text limit: ${validation.textLength}`);
    }
    for (const built of [publicPanel, adminPanel, ticketPanel]) {
      const rows = built.toJSON().components.filter(component => component.type === 1);
      assert.strictEqual(rows.length, 1, 'each ticket dropdown should have one action row');
      assert.strictEqual(rows[0].components.length, 1, 'each action row should contain exactly one dropdown');
      assert.strictEqual(rows[0].components[0].type, 3, 'each action row should contain a string select menu');
    }
    assert.ok(JSON.stringify(publicPanel.toJSON()).includes('ticket:category'));
    assert.ok(JSON.stringify(adminPanel.toJSON()).includes('ticketadmin:action'));
    assert.ok(JSON.stringify(ticketPanel.toJSON()).includes('ticket:manage:123'));

    tickets.saveConfig(guild.id, { supportRoleIds: ['support-role'] });
    const supportMember = { id: 'support-user', permissions: { has: () => false }, roles: { cache: new Map([['support-role', {}]]) } };
    const outsider = { id: 'outsider', permissions: { has: () => false }, roles: { cache: new Map() } };
    assert.strictEqual(tickets._internal.isStaff(guild, supportMember), true);
    assert.strictEqual(tickets._internal.isStaff(guild, outsider), false);
    const manageGuildOnly = { id: 'manager-only', permissions: { has: flag => flag === PermissionFlagsBits.ManageGuild }, roles: { cache: new Map() } };
    assert.strictEqual(tickets._internal.isStaff(guild, manageGuildOnly), false, 'Manage Server alone cannot bypass private ticket channel overwrites');
    assert.strictEqual(tickets._internal.isStaff(guild, { id: 'guild-owner' }), true);
    const { getHandlers } = require('../src/systems/interactions');
    assert.ok(getHandlers().has('ticket') && getHandlers().has('ticketadmin'), 'ticket interaction namespaces must be registered');
    const rolePickerInteraction = {
      guildId: guild.id,
      guild: { ...guild, roles: { everyone: { id: 'everyone-role' }, cache: new Map() } },
      member: { id: guild.ownerId },
      values: ['everyone-role'],
      update: async () => {},
    };
    await assert.rejects(() => tickets._internal.handleTicketSelect(rolePickerInteraction, { action: 'roles' }), /@everyone/);
  });

  await test('fast game wins persist and rank by wins then best reaction time', async () => {
    const db = getDatabase();
    db.recordFastWin('fast-guild', 'fast-user-a', 'Runner A', 520);
    db.recordFastWin('fast-guild', 'fast-user-a', 'Runner A', 410);
    db.recordFastWin('fast-guild', 'fast-user-b', 'Runner B', 300);
    const score = db.getFastScore('fast-guild', 'fast-user-a');
    assert.strictEqual(score.wins, 2);
    assert.strictEqual(score.best_ms, 410);
    assert.strictEqual(score.total_ms, 930);
    assert.deepStrictEqual(db.listFastScores('fast-guild', 2).map(row => row.user_id), ['fast-user-a', 'fast-user-b']);
    assert.strictEqual(db.getFastScore('other-guild', 'fast-user-a'), null);
  });

  await test('trusted bots, invites and protected resources round-trip', async () => {
    const db = getDatabase();
    assert.ok(db.addTrustedBot('g2', 'bot1', 'admin'));
    assert.ok(!db.addTrustedBot('g2', 'bot1', 'admin'));
    assert.ok(db.isTrustedBot('g2', 'bot1'));
    assert.strictEqual(db.listTrustedBots('g2').length, 1);
    assert.ok(db.removeTrustedBot('g2', 'bot1'));
    assert.ok(!db.isTrustedBot('g2', 'bot1'));

    assert.ok(db.addTrustedInvite('g2', 'code1', 'admin'));
    assert.ok(db.isTrustedInvite('g2', 'code1'));
    assert.ok(!db.isTrustedInvite('g2', 'other'));

    assert.ok(db.addProtectedResource('g2', 'role', 'role1', 'admin'));
    assert.ok(db.isProtectedResource('g2', 'role', 'role1'));
    assert.strictEqual(db.listProtectedResources('g2').length, 1);
    assert.ok(db.removeProtectedResource('g2', 'role', 'role1'));
  });

  // ------------------------------------------------------------- NSFW
  await test('NSFW thresholds classify scores correctly', async () => {
    process.env.NSFW_HIGH_THRESHOLD = '0.9';
    process.env.NSFW_REVIEW_THRESHOLD = '0.5';
    const nsfw = require('../src/systems/nsfw');
    assert.strictEqual(nsfw.decisionFor(0.1), 'safe');
    assert.strictEqual(nsfw.decisionFor(0.6), 'review');
    assert.strictEqual(nsfw.decisionFor(0.95), 'explicit');
  });

  await test('Sightengine parser reads nudity-2.1 classes and picks the explicit score', async () => {
    const nsfw = require('../src/systems/nsfw');
    const explicit = {
      status: 'success',
      nudity: {
        sexual_activity: 0.02,
        sexual_display: 0.91,
        erotica: 0.95,
        very_suggestive: 0.96,
        suggestive: 0.97,
        mildly_suggestive: 0.98,
        none: 0.01,
      },
    };
    const parsed = nsfw.parseSightengine(explicit);
    assert.strictEqual(parsed.score, 0.95); // highest explicit class, not suggestive ones
    assert.strictEqual(parsed.topClass, 'erotica');
    assert.strictEqual(parsed.classes.sexual_activity.value, 0.02);
    assert.strictEqual(nsfw.parseScore(explicit), 0.95);

    const suggestiveOnly = {
      status: 'success',
      nudity: { sexual_activity: 0.01, sexual_display: 0.01, erotica: 0.02, very_suggestive: 0.9, none: 0.1 },
    };
    // Swimwear / cleavage style scores are suggestive only and must not count as explicit.
    assert.strictEqual(nsfw.parseScore(suggestiveOnly), 0.02);

    const safe = {
      status: 'success',
      nudity: { sexual_activity: 0.01, sexual_display: 0.01, erotica: 0.01, none: 0.99 },
    };
    assert.strictEqual(nsfw.parseScore(safe), 0.01);

    assert.strictEqual(nsfw.parseScore({ status: 'failure', error: { type: 'credentials_error' } }), null);
    assert.strictEqual(nsfw.parseScore({ status: 'success' }), null);
    assert.strictEqual(nsfw.parseScore({ nudity: { erotica: 'not-a-number' } }), null);
    assert.strictEqual(nsfw.parseScore({}), null);
    assert.strictEqual(nsfw.parseScore(null), null);
  });

  await test('Sightengine breakdown formatting lists intensity classes', async () => {
    const nsfw = require('../src/systems/nsfw');
    const parsed = nsfw.parseSightengine({
      status: 'success',
      nudity: { sexual_activity: 0.1, sexual_display: 0.2, erotica: 0.3 },
    });
    const text = nsfw.formatSightengineClasses(parsed.classes);
    assert.ok(text.includes('Sexual activity 0.100'));
    assert.ok(text.includes('Sexual display 0.200'));
    assert.ok(text.includes('Erotica 0.300'));
    assert.strictEqual(nsfw.formatSightengineClasses(null), '');
  });

  await test('NSFW URL guard blocks private networks and non-http schemes', async () => {
    const nsfw = require('../src/systems/nsfw');
    assert.strictEqual(await nsfw.assertSafeUrl('http://127.0.0.1/a.png'), null);
    assert.strictEqual(await nsfw.assertSafeUrl('http://localhost/a.png'), null);
    assert.strictEqual(await nsfw.assertSafeUrl('http://192.168.1.5/a.png'), null);
    assert.strictEqual(await nsfw.assertSafeUrl('http://10.0.0.1/a.png'), null);
    assert.strictEqual(await nsfw.assertSafeUrl('http://[::1]/a.png'), null);
    assert.strictEqual(await nsfw.assertSafeUrl('file:///etc/passwd'), null);
    assert.strictEqual(await nsfw.assertSafeUrl('ftp://example.com/a.png'), null);
  });

  await test('NSFW module is disabled without Sightengine credentials and never calls the API', async () => {
    const nsfw = require('../src/systems/nsfw');
    assert.strictEqual(nsfw.isConfigured(), false);
    assert.strictEqual(nsfw.isAvailable(), false);
    const result = await nsfw.classifyBuffer(Buffer.from('x'), 'a.png', 'image/png');
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'not-configured');
  });

  await test('NSFW image URL detection only matches image extensions', async () => {
    const nsfw = require('../src/systems/nsfw');
    const urls = nsfw.extractImageUrls('look https://example.com/pic.PNG?size=1 and https://example.com/page.html');
    assert.deepStrictEqual(urls, ['https://example.com/pic.PNG?size=1']);
  });

  await test('NSFW message moderation is a no-op when disabled for the guild', async () => {
    const nsfw = require('../src/systems/nsfw');
    const fakeMessage = {
      guild: { id: 'g-nsfw', name: 'x' },
      author: { bot: false, id: 'u1' },
      webhookId: null,
      attachments: new Map([['a', { contentType: 'image/png', url: 'https://cdn.discordapp.com/a.png', name: 'a.png', size: 10 }]]),
      content: '',
    };
    const result = await nsfw.moderateMessage(fakeMessage);
    assert.strictEqual(result.action, 'disabled');
  });

  // ------------------------------------------------------------- cleanup
  await test('cleanup snapshot protects @everyone, managed roles and active channel', async () => {
    const cleanup = require('../src/systems/cleanup');
    const guild = {
      id: 'guild1',
      ownerId: 'owner1',
      rulesChannelId: null,
      publicUpdatesChannelId: null,
      members: {
        me: {
          id: 'bot1',
          permissions: { has: flag => true },
          roles: {
            highest: {
              comparePositionTo: other => (other.id === 'top' ? 1 : 1),
            },
          },
        },
      },
      roles: {
        cache: new Map([
          ['guild1', { id: 'guild1', name: '@everyone', managed: false, position: 0 }],
          ['top', { id: 'top', name: 'Top Role', managed: false, position: 10 }],
          ['managed', { id: 'managed', name: 'Integration', managed: true, position: 5 }],
          ['member', { id: 'member', name: 'Member', managed: false, position: 1 }],
        ]),
      },
      channels: { cache: new Map() },
      emojis: { cache: new Map() },
      stickers: { cache: new Map() },
    };
    const snapshot = cleanup.buildSnapshot(guild, 'roles', { activeChannelId: null });
    const itemIds = snapshot.items.map(i => i.id);
    const protectedIds = snapshot.protectedItems.map(i => i.id);
    assert.ok(!itemIds.includes('guild1'), '@everyone must not be deletable');
    assert.ok(protectedIds.includes('guild1'));
    assert.ok(!itemIds.includes('managed'), 'managed roles must not be deletable');
    assert.ok(protectedIds.includes('managed'));
    assert.ok(itemIds.includes('member'));
  });

  await test('cleanup deletion phrase matches resource type', async () => {
    const cleanup = require('../src/systems/cleanup');
    assert.strictEqual(cleanup.phraseFor({ type: 'rooms' }), 'DELETE ALL ROOMS');
    assert.strictEqual(cleanup.phraseFor({ type: 'roles' }), 'DELETE ALL ROLES');
    assert.strictEqual(cleanup.phraseFor({ type: 'categories', includeChildren: false }), 'DELETE ALL CATEGORIES');
    assert.strictEqual(
      cleanup.phraseFor({ type: 'categories', includeChildren: true }),
      'DELETE ALL CATEGORIES AND CHILDREN',
    );
  });

  await test('cleanup completion card reports deleted/failed/skipped accurately', async () => {
    const cleanup = require('../src/systems/cleanup');
    const built = cleanup._internal.renderCompletionCard({
      deleted: [{ name: 'a', id: '1' }],
      failed: [{ name: 'b', id: '2', reason: 'Missing permissions' }],
      skipped: [{ name: 'c', id: '3', reason: 'Protected' }, { name: 'd', id: '4', reason: 'Protected' }],
      failureNotes: ['b — Missing permissions'],
    });
    const text = JSON.stringify(built.toJSON());
    assert.ok(text.includes('**Deleted:** 1'));
    assert.ok(text.includes('**Failed:** 1'));
    assert.ok(text.includes('**Skipped:** 2'));
  });

  await test('cleanup deleteOne never deletes the active channel unless explicitly allowed', async () => {
    const cleanup = require('../src/systems/cleanup');
    let deleted = false;
    const channel = {
      id: 'active',
      deletable: true,
      delete: async () => {
        deleted = true;
      },
    };
    const guild = {
      id: 'g',
      rulesChannelId: null,
      publicUpdatesChannelId: null,
      channels: { cache: new Map([['active', channel]]) },
    };
    const outcome = await cleanup.deleteOne(
      guild,
      { id: 'active', kind: 'channel', name: '#active' },
      { activeChannelId: 'active', explicitActiveChannel: false, actorTag: 'admin' },
    );
    assert.strictEqual(outcome.status, 'skipped');
    assert.strictEqual(deleted, false);

    const allowed = await cleanup.deleteOne(
      guild,
      { id: 'active', kind: 'channel', name: '#active' },
      { activeChannelId: 'active', explicitActiveChannel: true, actorTag: 'admin' },
    );
    assert.strictEqual(allowed.status, 'deleted');
    assert.strictEqual(deleted, true);
  });

  // ------------------------------------------------------- commands
  await test('all commands load with metadata and help renders', async () => {
    const commands = require('../src/systems/commands');
    commands.loadCommands();
    const loaded = commands.getCommands();
    assert.ok(loaded.size >= 100, `expected 100+ unique commands, found ${loaded.size}`);
    assert.strictEqual(loaded.size, 105, 'v4 ships 105 distinct commands including the test grant command');
    const expected = [
      'faststats', 'accountage', 'joined', 'servercreated', 'serverowner', 'serverid',
      'channelcount', 'rolecount', 'botcount', 'humancount', 'boostcount', 'emojicount', 'stickercount',
      'randomuser', 'rps', 'randomnumber', 'choose', 'rate', 'ship', 'hug', 'highfive',
      'joke', 'fact', 'truth', 'dare', 'wouldyourather', 'wordcount', 'charcount', 'uppercase',
      'lowercase', 'reverse', 'clap', 'morse', 'unmorse', 'binary', 'unbinary', 'base64', 'timestamp',
      'topic', 'announce', 'pin', 'unpin', 'purgeuser', 'purgebots',
      'ban', 'kick', 'warn', 'warnings', 'unwarn', 'timeout', 'delete',
      'softban', 'unban', 'slowmode', 'lock', 'unlock', 'nick', 'clearwarns',
      'steal', 'automode', 'nsfw', 'role', 'unrole', 'mange-r',
      'infouser', 'infoserver', 'avatar', 'servericon', 'membercount', 'botinfo', 'uptime', 'ping', 'prefix',
      'roleinfo', 'channelinfo', 'banner',
      'antiraid', 'call', 'kill', 'setlogs', 'help', 'protect', 'trustinvite', 'traps',
      '8ball', 'coinflip', 'dice', 'compliment',
      'say', 'giveaway', 'pull', 'remind', 'snipe', 'welcome', 'leave', 'partner', 'roles', 'verify', 'autorole', 'monit', 'templete',
    ];
    for (const name of expected) {
      assert.ok(loaded.has(name), `missing command ${name}`);
      const command = loaded.get(name);
      assert.strictEqual(typeof command.execute, 'function');
      assert.ok(command.category);
      assert.ok(command.description);
    }
    const categories = commands.getCommandsByCategory();
    assert.ok(categories.get('Moderation').length >= 7);
    assert.ok(categories.get('Information').length >= 8);
    assert.ok(categories.get('Protection').length >= 4);
    assert.ok(categories.get('Fun').length >= 4);
  });

  await test('v1.8: every card uses one fixed Docke yellow accent regardless of type', async () => {
    const types = ['success', 'error', 'warning', 'info', 'neutral'];
    const colors = new Set();
    for (const type of types) {
      const json = ui.card({ type, title: 'T', body: 'B' }).toJSON();
      assert.strictEqual(json.accent_color, 0xffd427, `${type} card must use the fixed Docke yellow`);
      colors.add(json.accent_color);
    }
    assert.strictEqual(colors.size, 1, 'all card types must share one colour');
    assert.strictEqual(ui.DOCKEDOCK_YELLOW, 0xffd427, 'brand yellow stays the base identity');
    for (const type of types) {
      assert.strictEqual(ui.STATUS_COLORS[type], 0xffd427, `${type} status colour must be the fixed yellow`);
    }
    const colorless = ui.card({ type: 'info', title: 'T', body: 'B', accentColor: false }).toJSON();
    assert.strictEqual(colorless.accent_color, undefined, 'accentColor:false must produce a colorless container');
    const override = ui.card({ type: 'error', title: 'T', body: 'B', accentColor: 0x123456 }).toJSON();
    assert.strictEqual(override.accent_color, 0x123456, 'an explicit accentColor still overrides the fixed colour');
  });

  await test('v1.7: every card type gets a default 3D icon inside the description (icon:null disables it)', async () => {
    const icons = require('../src/utils/icons');
    icons.resetIcons();
    for (const key of ['safe', 'deny', 'shield', 'info', 'clock']) icons.setIcon(key, String(100 + key.length));
    const expectations = { success: 'DockeSafe', error: 'DockeDeny', warning: 'DockeShield', info: 'DockeInfo' };
    for (const [type, emojiName] of Object.entries(expectations)) {
      const json = ui.card({ type, title: 'T', body: '> Body' }).toJSON();
      const text = JSON.stringify(json);
      assert.ok(text.includes(`:${emojiName}:`), `${type} card must carry the ${emojiName} icon by default`);
    }
    const neutral = ui.card({ type: 'neutral', title: 'T', body: '> Body' }).toJSON();
    assert.ok(!/Docke(Safe|Deny|Shield|Info):/.test(JSON.stringify(neutral)), 'neutral cards have no default icon');
    const none = ui.card({ type: 'success', title: 'T', body: '> Body', icon: null }).toJSON();
    assert.ok(!/DockeSafe:/.test(JSON.stringify(none)), 'icon:null must disable the default icon');
    // Thinking card uses the clock icon.
    const thinking = JSON.stringify(ui.thinkingCard('ban', '.').toJSON());
    assert.ok(thinking.includes(':DockeClock:'), 'thinking card must use the clock icon');
    icons.resetIcons();
  });

  await test('card footer carries the version label and the title uses the Docke emoji once', async () => {
    const json = ui.card({ type: 'info', title: 'Docke Help', body: 'Body', timestamp: true }).toJSON();
    const text = JSON.stringify(json);
    assert.ok(text.includes('DockeDock System'), 'footer brand missing');
    assert.ok(text.includes('Docke v4'), 'version label missing from footer');
    const titleNode = json.components[0];
    const title = titleNode.content || titleNode.components?.[0]?.content || '';
    assert.ok(title.startsWith('## '), 'title must be a heading');
    assert.ok(title.includes('Docke'), 'title must include the brand mark');
    const matches = title.match(/Docke/g) || [];
    assert.ok(matches.length >= 1, 'title must include the Docke emoji');
    const componentText = JSON.stringify(json);
    assert.strictEqual((componentText.match(/:1582400428161630248>/g) || []).length, 1, 'emoji must appear exactly once');
  });

  await test('title falls back to plain text when the Docke emoji is unavailable', async () => {
    ui.setDockeEmojiAvailable(false);
    assert.ok(!ui.titleText('Docke Help').includes('<:Docke:'));
    assert.ok(ui.titleText('Docke Help').startsWith('## Docke Help'));
    ui.resetDockeEmojiAvailability();
    ui.setDockeEmojiAvailable(true);
    assert.ok(ui.titleText('Docke Help').includes('<:Docke:'));
  });

  await test('Docke emoji id can be swapped once the emoji is uploaded', async () => {
    ui.setDockeEmoji('999999999999999999');
    assert.ok(ui.titleText('X').includes('<:Docke:999999999999999999>'));
    ui.resetDockeEmojiAvailability();
    assert.ok(ui.titleText('X').includes(':1582400428161630248>'));
  });

  // ------------------------------------------------------------ v1.2: style
  await test('kvLines renders compact labelled lines inside the card', async () => {
    const block = ui.kvLines([['Member', 'target (1)'], ['Reason', 'spam'], ['Ignored', '']]);
    assert.ok(block.includes('`Member`  target (1)'), 'label/value pair must render');
    assert.ok(block.includes('`Reason`  spam'));
    assert.ok(!block.includes('Ignored'), 'empty values must be dropped');
    assert.ok(!block.includes('\n\n'), 'pairs must not be separated by blank lines');
    const built = ui.card({ type: 'info', title: 'Docke Info', blocks: [block] });
    assert.ok(ui.validateCard(built).componentsOk);
  });

  await test('v1.2 card layout adds a divider above the body and keeps Large spacing', async () => {
    const json = ui.card({ type: 'success', title: 'Docke Finished', body: '> done', timestamp: true }).toJSON();
    const kinds = json.components.map(node => node.type);
    // title (10), divider (14), body (10), separator (14), footer (10)
    assert.strictEqual(kinds[0], 10);
    assert.strictEqual(kinds[1], 14, 'a divider must follow the title');
    assert.strictEqual(kinds[2], 10);
    assert.strictEqual(json.components[1].divider, true, 'the header divider must be visible');
    assert.strictEqual(json.components[1].spacing, 2, 'the header divider must use Large spacing');
    const check = ui.validateCard(json);
    assert.ok(check.componentsOk && check.textOk);
    assert.ok(JSON.stringify(json).includes('Docke v4'));
  });

  await test('v1.2 subtitle option renders a small header line under the title', async () => {
    const json = ui.card({ type: 'info', title: 'Docke Help', subtitle: '26 commands', body: 'body' }).toJSON();
    const texts = json.components.filter(node => node.type === 10).map(node => node.content);
    assert.ok(texts.includes('-# 26 commands'), 'subtitle must render as a small text line');
  });

  // ------------------------------------------------------- v1.2: steal names
  await test('steal naming builds server_emoji names by default', async () => {
    const naming = require('../src/utils/naming');
    assert.strictEqual(
      naming.buildEmojiName({ format: '{server}_{name}', serverName: 'Arena', emojiName: 'hiii', emojiId: '1' }),
      'Arena_hiii',
    );
    assert.strictEqual(
      naming.buildEmojiName({ format: '{server}_{name}', serverName: 'Another Server!', emojiName: 'Party', emojiId: '1' }),
      'Another_Server_Party',
    );
    assert.strictEqual(
      naming.buildEmojiName({ format: '{N}-{name}', serverName: 'arena', emojiName: 'hiii', emojiId: '1' }),
      'arena_hiii',
    );
    assert.strictEqual(
      naming.buildEmojiName({ format: '{N}~{name}', serverName: 'arena', emojiName: 'hiii', emojiId: '1' }),
      'arena_hiii',
    );
    assert.strictEqual(
      naming.buildEmojiName({ format: '{name}', serverName: 'arena', emojiName: 'hiii', emojiId: '1' }),
      'hiii',
    );
    // Discord emoji names must be 2-32 chars of letters, digits and underscores.
    const longName = naming.buildEmojiName({
      format: '{server}_{name}',
      serverName: 'Very Long Server Name Here',
      emojiName: 'a_very_long_emoji_name_that_keeps_going',
      emojiId: '1',
    });
    assert.ok(longName.length >= 2 && longName.length <= 32, `invalid length ${longName.length}`);
    assert.ok(/^[A-Za-z0-9_]+$/.test(longName), `invalid characters in ${longName}`);
  });

  await test('steal naming format validation requires the name token', async () => {
    const naming = require('../src/utils/naming');
    assert.deepStrictEqual(naming.normalizeStealFormat('{server}-{name}'), { ok: true, format: '{server}-{name}' });
    assert.strictEqual(naming.normalizeStealFormat('{server}').ok, false, 'a format without {name} would lose the emoji name');
    assert.strictEqual(naming.normalizeStealFormat('   ').ok, false);
    assert.strictEqual(naming.normalizeStealFormat('x'.repeat(200)).ok, false);
    // A plain prefix without tokens keeps the emoji name.
    assert.strictEqual(naming.normalizeStealFormat('steal_').format, 'steal__{name}');
    // A server token without {name} is rejected.
    assert.strictEqual(naming.normalizeStealFormat('{server}_').ok, false);
  });

  await test('steal naming picks a unique variant when the name is taken', async () => {
    const naming = require('../src/utils/naming');
    assert.strictEqual(naming.uniqueEmojiName('arena_hiii', ['arena_hiii']), 'arena_hiii_2');
    assert.strictEqual(naming.uniqueEmojiName('arena_hiii', ['ARENA_HIII', 'arena_hiii_2']), 'arena_hiii_3');
    assert.strictEqual(naming.uniqueEmojiName('arena_hiii', []), 'arena_hiii');
    const longBase = 'x'.repeat(32);
    const variant = naming.uniqueEmojiName(longBase, [longBase]);
    assert.ok(variant.length <= 32 && variant.endsWith('_2'), 'variant must fit the 32 character limit');
  });

  // ---------------------------------------------------------- v1.2: traps
  await test('trap room names are normalised to valid channel names', async () => {
    const traps = require('../src/systems/traps');
    assert.strictEqual(traps.normalizeTrapRoomName('Trap Room'), 'trap-room');
    assert.strictEqual(traps.normalizeTrapRoomName('  Spam  Trap!!  '), 'spam-trap');
    assert.strictEqual(traps.normalizeTrapRoomName(''), 'trap-room');
    assert.ok(traps.normalizeTrapRoomName('x'.repeat(200)).length <= 90);
  });

  await test('spam trap does not touch old messages inside the trap room', async () => {
    const traps = require('../src/systems/traps');
    const settings = require('../src/systems/settings');
    const guildId = 'g-trap-old';
    settings.setTrapEnabled(guildId, 'spam', true);
    settings.setTrapSpamChannelId(guildId, 'chan-trap');
    settings.setTrapSpamActivatedAt(guildId, Date.now());

    let deleted = false;
    let kicked = false;
    const oldMessage = {
      guild: { id: guildId, ownerId: 'owner', members: { me: null } },
      channelId: 'chan-trap',
      createdTimestamp: Date.now() - 24 * 3600 * 1000,
      member: {
        id: 'u1',
        guild: { id: guildId },
        permissions: { has: () => false },
        kick: async () => {
          kicked = true;
        },
      },
      author: { id: 'u1', username: 'user', bot: false },
      content: 'old message',
      delete: async () => {
        deleted = true;
      },
      channel: { messages: { delete: async () => {} } },
    };
    const handled = await traps.handleSpamTrapMessage(oldMessage);
    assert.strictEqual(handled, false, 'messages from before the trap activation are ignored');
    assert.strictEqual(deleted, false);
    assert.strictEqual(kicked, false);
    traps._internal.reset();
  });

  await test('spam trap deletes a new message and bans the writer once', async () => {
    const traps = require('../src/systems/traps');
    const settings = require('../src/systems/settings');
    const db = require('../src/utils/db');
    const guildId = 'g-trap-new';
    settings.setTrapEnabled(guildId, 'spam', true);
    settings.setTrapSpamChannelId(guildId, 'chan-trap');
    settings.setTrapSpamActivatedAt(guildId, Date.now() - 1000);

    let deletes = 0;
    let bans = 0;
    const bansList = [];
    const makeMessage = () => ({
      guild: {
        id: guildId,
        name: 'Trap Server',
        ownerId: 'owner',
        members: {
          me: {
            id: 'bot',
            permissions: { has: flag => flag === 1099511627776n || flag === 2n || flag === 8192n || flag === 4n },
            roles: { highest: { position: 50, comparePositionTo: () => 1 } },
          },
          ban: async (userId, options) => {
            bans += 1;
            bansList.push({ userId, options });
          },
        },
        roles: { cache: new Map() },
        channels: { cache: new Map() },
      },
      channelId: 'chan-trap',
      createdTimestamp: Date.now(),
      member: {
        id: 'u2',
        guild: { id: guildId },
        // No moderator permissions (fake permission object).
        permissions: { has: () => false },
        roles: { highest: { position: 1, comparePositionTo: () => -1 } },
      },
      author: { id: 'u2', username: 'spammer', bot: false },
      content: 'hello trap',
      delete: async () => {
        deletes += 1;
      },
      channel: { messages: { delete: async () => {}, fetch: async () => new Map() }, send: async () => ({ id: 'notice' }) },
    });
    db.resetTrapStats(guildId);
    db.clearTrapLog(guildId);
    const first = await traps.handleSpamTrapMessage(makeMessage());
    assert.strictEqual(first, true);
    assert.strictEqual(deletes, 1, 'the new trap message must be deleted');
    assert.strictEqual(bans, 1, 'the writer must be banned (temporary)');
    assert.ok(bansList[0].options.reason.includes('temporary'), 'the ban reason must say it is temporary');
    assert.ok(traps.isTempBanned(guildId, 'u2'), 'the temporary ban must be stored');
    // A follow-up message right away must be removed without another ban.
    const second = await traps.handleSpamTrapMessage(makeMessage());
    assert.strictEqual(second, true);
    assert.strictEqual(deletes, 2);
    assert.strictEqual(bans, 1, 'the ban is deduped for rapid messages');
    // v1.4: counters + ban log recorded for the Trap Room message.
    const stats = db.getTrapStats(guildId);
    assert.strictEqual(stats.bans, 1, 'one banned member must be counted');
    assert.strictEqual(stats.messages, 2, 'both deleted messages must be counted');
    const logRows = db.listTrapLog(guildId, 5);
    assert.ok(logRows.some(row => row.action === 'ban'), 'the ban log must contain the ban entry');
    db.removeTempBan(guildId, 'u2');
    db.resetTrapStats(guildId);
    db.clearTrapLog(guildId);
    traps._internal.reset();
  });

  await test('spam trap never punishes staff or the owner', async () => {
    const traps = require('../src/systems/traps');
    const settings = require('../src/systems/settings');
    const guildId = 'g-trap-staff';
    settings.setTrapEnabled(guildId, 'spam', true);
    settings.setTrapSpamChannelId(guildId, 'chan-trap');
    settings.setTrapSpamActivatedAt(guildId, Date.now() - 1000);

    const staffMessage = {
      guild: { id: guildId, ownerId: 'owner', members: { me: null } },
      channelId: 'chan-trap',
      createdTimestamp: Date.now(),
      member: { id: 'staff', permissions: { has: () => true } },
      author: { id: 'staff', username: 'staff', bot: false },
      content: 'staff test',
      delete: async () => {
        throw new Error('should not delete');
      },
      channel: { messages: { delete: async () => {} } },
    };
    const handled = await traps.handleSpamTrapMessage(staffMessage);
    assert.strictEqual(handled, false);
    traps._internal.reset();
  });

  await test('mrbest trap fires on 4 images in a burst and bans once', async () => {
    const traps = require('../src/systems/traps');
    const settings = require('../src/systems/settings');
    const db = require('../src/utils/db');
    const guildId = 'g-mrbest';
    settings.setTrapEnabled(guildId, 'mrbest', true);
    traps._internal.reset();
    db.resetTrapStats(guildId);
    db.clearTrapLog(guildId);

    let bans = 0;
    const makeMessage = (imageCount) => ({
      guild: {
        id: guildId,
        name: 'Mrbest Server',
        ownerId: 'owner',
        members: {
          me: {
            id: 'bot',
            permissions: { has: () => true },
            roles: { highest: { position: 50, comparePositionTo: () => 1 } },
          },
          ban: async () => {
            bans += 1;
          },
        },
        roles: { cache: new Map() },
        channels: { cache: new Map() },
      },
      channelId: 'chan-general',
      createdTimestamp: Date.now(),
      member: {
        id: 'u3',
        guild: { id: guildId },
        permissions: { has: () => false },
        roles: { highest: { position: 1, comparePositionTo: () => -1 } },
      },
      author: { id: 'u3', username: 'fakemoney', bot: false },
      content: '',
      attachments: new Map(Array.from({ length: imageCount }, (_, i) => [`a${i}`, { contentType: 'image/png', name: `receipt${i}.png`, url: `https://cdn.discordapp.com/a${i}.png` }])),
      embeds: [],
      channel: { messages: { fetch: async () => new Map(), delete: async () => {} }, send: async () => ({ id: 'notice' }) },
      delete: async () => {},
    });
    // 3 images do not trigger.
    const r1 = await traps.handleMrbestMessage(makeMessage(3));
    assert.strictEqual(r1.action, 'tracked');
    assert.strictEqual(bans, 0);
    // The 4th image in the burst triggers the trap.
    const r2 = await traps.handleMrbestMessage(makeMessage(1));
    assert.strictEqual(r2.action, 'triggered');
    assert.strictEqual(bans, 1, 'the image spammer must be banned');
    assert.strictEqual(r2.banned, true);
    assert.ok(traps.countImages(makeMessage(4)) === 4, 'image counting must see all attachments');
    assert.strictEqual(db.getTrapStats(guildId).bans, 1, 'the ban must be counted in the trap stats');
    db.removeTempBan(guildId, 'u3');
    db.resetTrapStats(guildId);
    db.clearTrapLog(guildId);
    traps._internal.reset();
  });

  await test('hackers trap detects NSFW links and other-server invites', async () => {
    const traps = require('../src/systems/traps');
    const settings = require('../src/systems/settings');
    const guildId = 'g-hackers';
    settings.setTrapEnabled(guildId, 'hackers', true);
    settings.setHackersBanDurationSeconds(guildId, 3600);

    const nsfw = traps.detectHackersContent({ content: 'free stuff https://pornhub.com/view_video?viewkey=abc' });
    assert.strictEqual(nsfw.hasNsfwUrl, true);
    const invite = traps.detectHackersContent({ content: 'join https://discord.gg/abc123' });
    assert.strictEqual(invite.invites.length, 1);
    const safe = traps.detectHackersContent({ content: 'https://github.com/z-7z/DockeDock' });
    assert.strictEqual(safe.hasNsfwUrl, false);
    assert.strictEqual(safe.invites.length, 0);
  });

  await test('hackers trap deletes the message and applies a temporary ban', async () => {
    const traps = require('../src/systems/traps');
    const settings = require('../src/systems/settings');
    const db = require('../src/utils/db');
    const guildId = 'g-hackers-ban';
    settings.setTrapEnabled(guildId, 'hackers', true);
    settings.setHackersBanDurationSeconds(guildId, 3600);

    let banned = null;
    let deleted = false;
    const message = {
      guild: {
        id: guildId,
        name: 'Hacked Server',
        ownerId: 'owner',
        members: {
          me: {
            id: 'bot',
            permissions: { has: () => true },
            roles: { highest: { position: 50, comparePositionTo: () => 1 } },
          },
        },
        roles: { cache: new Map() },
        members: {
          me: {
            id: 'bot',
            permissions: { has: () => true },
            roles: { highest: { position: 50, comparePositionTo: () => 1 } },
          },
          ban: async (userId, options) => {
            banned = { userId, options };
          },
        },
      },
      guildId,
      channelId: 'chan-general',
      createdTimestamp: Date.now(),
      member: {
        id: 'u4',
        guild: { id: guildId },
        permissions: { has: () => false },
        roles: { highest: { position: 1, comparePositionTo: () => -1 } },
      },
      author: { id: 'u4', username: 'compromised', bot: false },
      content: 'check this https://pornhub.com/x',
      attachments: new Map(),
      embeds: [],
      client: { user: { id: 'bot' } },
      delete: async () => {
        deleted = true;
      },
      channel: { messages: { delete: async () => {} } },
    };
    const result = await traps.handleHackersMessage(message, message.client);
    assert.strictEqual(result.action, 'banned');
    assert.strictEqual(deleted, true, 'the message must be deleted');
    assert.ok(banned, 'the user must be banned');
    assert.strictEqual(banned.userId, 'u4');
    assert.ok(banned.options.reason.includes('temporary'), 'the reason must say it is temporary');
    const record = traps.isTempBanned(guildId, 'u4');
    assert.ok(record, 'the temporary ban must be stored');
    db.removeTempBan(guildId, 'u4');
    traps._internal.reset();
  });

  await test('temporary ban watcher lifts expired bans automatically', async () => {
    const traps = require('../src/systems/traps');
    const db = require('../src/utils/db');
    const guildId = 'g-tempban-watch';
    db.addTempBan(guildId, 'u5', Date.now() - 1000, 'expired test ban', 'bot');
    db.addTempBan(guildId, 'u6', Date.now() + 3600 * 1000, 'active test ban', 'bot');
    const unbanned = [];
    const client = {
      guilds: {
        cache: new Map([
          [
            guildId,
            {
              id: guildId,
              members: {
                unban: async userId => {
                  unbanned.push(userId);
                },
              },
              channels: { cache: new Map() },
            },
          ],
        ]),
      },
    };
    const lifted = await traps.processExpiredTempBans(client);
    assert.ok(lifted.some(entry => entry.userId === 'u5' && entry.unbanned), 'the expired ban must be lifted');
    assert.ok(!lifted.some(entry => entry.userId === 'u6'), 'active bans must stay');
    assert.strictEqual(db.getTempBan(guildId, 'u5'), null, 'the expired record must be removed');
    assert.ok(db.getTempBan(guildId, 'u6'), 'the active record must remain');
    db.removeTempBan(guildId, 'u6');
  });

  await test('traps panel uses one dropdown for every trap and setting', async () => {
    const traps = require('../src/systems/traps');
    const guild = { id: 'g-panel', name: 'Panel Server' };
    const built = traps.renderTrapPanel(guild, '> notice');
    const json = built.toJSON();
    const text = JSON.stringify(json);
    assert.ok(text.includes('A spams trap'));
    assert.ok(text.includes('A mrbest trap'));
    assert.ok(text.includes('A hackers trap'));
    // v1.3: all six actions live in a single select menu.
    assert.ok(text.includes('traps:action'), 'the panel must contain the action dropdown');
    const rows = json.components.filter(node => node.type === 1);
    const menus = rows.flatMap(row => row.components.filter(c => c.type === 3));
    assert.strictEqual(menus.length, 1, 'exactly one select menu must be rendered');
    const values = menus[0].options.map(option => option.value);
    for (const value of ['spam', 'mrbest', 'hackers', 'roomname', 'duration', 'tempbans']) {
      assert.ok(values.includes(value), `dropdown is missing the ${value} option`);
    }
    const buttons = rows.flatMap(row => row.components.filter(c => c.type === 2));
    assert.ok(buttons.length <= 2, 'the panel must stay compact (at most two buttons)');
    assert.ok(text.includes('traps:refresh'));
    const check = ui.validateCard(json);
    assert.ok(check.componentsOk, `components ${check.components}`);
    assert.ok(check.textOk, `text ${check.textLength}`);
  });

  await test('select menu helper builds valid Components V2 dropdowns', async () => {
    const ui = require('../src/utils/ui');
    const { StringSelectMenuBuilder } = require('discord.js');
    const menu = ui.select({
      id: 'demo:action',
      placeholder: 'Pick one',
      options: [
        { label: 'First', value: 'a', description: 'The first option' },
        { label: 'Second', value: 'b', default: true },
      ],
    });
    assert.ok(menu instanceof StringSelectMenuBuilder);
    const row = ui.actionRow(menu);
    const built = ui.card({ type: 'info', title: 'Docke Demo', rows: [row] });
    const json = built.toJSON();
    const actionRows = json.components.filter(node => node.type === 1);
    assert.strictEqual(actionRows.length, 1);
    assert.strictEqual(actionRows[0].components[0].type, 3);
    assert.strictEqual(actionRows[0].components[0].custom_id, 'demo:action');
    assert.strictEqual(actionRows[0].components[0].options.length, 2);
    assert.ok(ui.validateCard(json).componentsOk);
    // Without options the menu is disabled with a placeholder instead of failing.
    const empty = ui.select({ id: 'demo:empty', options: [] });
    const emptyJson = empty.toJSON();
    assert.strictEqual(emptyJson.disabled, true, 'an empty menu must be disabled');
    assert.strictEqual(emptyJson.options[0].label, 'No options available');
  });

  await test('traps panel dropdown options route through the interaction router', async () => {
    const traps = require('../src/systems/traps');
    const settings = require('../src/systems/settings');
    const { routeInteraction } = require('../src/systems/interactions');
    const guildId = 'g-panel-select';
    const guild = {
      id: guildId,
      name: 'Select Server',
      ownerId: 'owner',
      members: { me: { id: 'bot', permissions: { has: () => true, toArray: () => [] } } },
      channels: { cache: new Map(), create: async () => ({ id: 'trap-chan', name: 'trap-room', setName: async () => {} }) },
      roles: { cache: new Map() },
    };
    const calls = [];
    const interaction = {
      guild,
      guildId,
      channelId: 'c1',
      customId: 'traps:action',
      values: ['mrbest'],
      user: { id: 'owner', username: 'owner' },
      member: { id: 'owner', permissions: { has: () => true } },
      message: { id: 'msg1' },
      deferred: false,
      replied: false,
      isButton: () => false,
      isAnySelectMenu: () => true,
      isModalSubmit: () => false,
      isRepliable: () => true,
      deferUpdate: async () => {
        calls.push('deferUpdate');
        interaction.deferred = true;
      },
      editReply: async () => {
        calls.push('editReply');
      },
      update: async () => calls.push('update'),
      reply: async () => calls.push('reply'),
      followUp: async () => calls.push('followUp'),
    };
    const handled = await routeInteraction(interaction);
    assert.strictEqual(handled, true);
    assert.strictEqual(calls[0], 'deferUpdate', 'the interaction must be acknowledged first');
    assert.ok(calls.includes('editReply'), 'the panel must be painted after the ACK');
    assert.strictEqual(settings.isTrapEnabled(guildId, 'mrbest'), true, 'the dropdown must toggle the trap');
    traps._internal.reset();
  });

  await test('stale traps panel buttons still work through the router', async () => {
    const traps = require('../src/systems/traps');
    const settings = require('../src/systems/settings');
    const { routeInteraction } = require('../src/systems/interactions');
    const guildId = 'g-panel-legacy';
    const guild = {
      id: guildId,
      name: 'Legacy Server',
      ownerId: 'owner',
      members: { me: { id: 'bot', permissions: { has: () => true, toArray: () => [] } } },
      channels: { cache: new Map() },
      roles: { cache: new Map() },
    };
    const calls = [];
    const interaction = {
      guild,
      guildId,
      channelId: 'c1',
      customId: 'traps:hackers',
      user: { id: 'owner', username: 'owner' },
      member: { id: 'owner', permissions: { has: () => true } },
      message: { id: 'msg1' },
      deferred: false,
      replied: false,
      isButton: () => true,
      isAnySelectMenu: () => false,
      isModalSubmit: () => false,
      isRepliable: () => true,
      deferUpdate: async () => {
        calls.push('deferUpdate');
        interaction.deferred = true;
      },
      editReply: async () => calls.push('editReply'),
      update: async () => calls.push('update'),
      reply: async () => calls.push('reply'),
      followUp: async () => calls.push('followUp'),
    };
    await routeInteraction(interaction);
    assert.strictEqual(calls[0], 'deferUpdate', 'old panel buttons must be acknowledged first');
    assert.strictEqual(settings.isTrapEnabled(guildId, 'hackers'), true);
    traps._internal.reset();
  });

  await test('traps modal submit routes through the router and renames the room', async () => {
    const traps = require('../src/systems/traps');
    const settings = require('../src/systems/settings');
    const { routeInteraction } = require('../src/systems/interactions');
    const guildId = 'g-panel-modal';
    const renamed = [];
    const guild = {
      id: guildId,
      name: 'Modal Server',
      ownerId: 'owner',
      members: { me: { id: 'bot', permissions: { has: () => true, toArray: () => [] } } },
      channels: {
        cache: new Map([['trap-chan', { id: 'trap-chan', name: 'trap-room', setName: async name => { renamed.push(name); } }]]),
        fetch: async () => null,
      },
      roles: { cache: new Map() },
    };
    settings.setTrapSpamChannelId(guildId, 'trap-chan');
    const calls = [];
    const interaction = {
      guild,
      guildId,
      channelId: 'c1',
      customId: 'traps:modal:roomname',
      user: { id: 'owner', username: 'owner' },
      member: { id: 'owner', permissions: { has: () => true } },
      message: { id: 'msg1' },
      deferred: false,
      replied: false,
      isButton: () => false,
      isAnySelectMenu: () => false,
      isModalSubmit: () => true,
      isFromMessage: () => true,
      isRepliable: () => true,
      fields: { getTextInputValue: () => 'Secret Bait Room' },
      deferUpdate: async () => {
        calls.push('deferUpdate');
        interaction.deferred = true;
      },
      editReply: async () => calls.push('editReply'),
      update: async () => calls.push('update'),
      reply: async () => calls.push('reply'),
      followUp: async () => calls.push('followUp'),
    };
    const handled = await routeInteraction(interaction);
    assert.strictEqual(handled, true);
    assert.strictEqual(calls[0], 'deferUpdate', 'the modal submit must be acknowledged first');
    assert.ok(calls.includes('editReply'), 'the panel must be repainted after the ACK');
    assert.strictEqual(settings.getTrapSpamName(guildId), 'secret-bait-room');
    assert.deepStrictEqual(renamed, ['secret-bait-room'], 'the trap room must be renamed');
    settings.setTrapSpamChannelId(guildId, null);
    traps._internal.reset();
  });

  await test('interaction update falls back to message.edit and then a follow-up', async () => {
    const interact = require('../src/utils/interact');
    const ui = require('../src/utils/ui');
    // Path 1: update() throws -> deferUpdate() + editReply() succeeds.
    {
      const calls = [];
      const ix = {
        deferred: false,
        replied: false,
        update: async () => {
          calls.push('update');
          throw new Error('interaction token expired');
        },
        deferUpdate: async () => {
          calls.push('deferUpdate');
          ix.deferred = true;
        },
        editReply: async () => calls.push('editReply'),
      };
      const ok = await interact.updateCard(ix, ui.card({ type: 'info', title: 'Docke Test', body: 'a' }));
      assert.strictEqual(ok, true);
      assert.deepStrictEqual(calls, ['update', 'deferUpdate', 'editReply']);
    }
    // Path 2: the interaction can no longer be used -> interaction.message.edit.
    {
      const calls = [];
      const ix = {
        deferred: false,
        replied: false,
        update: async () => {
          calls.push('update');
          throw new Error('Unknown interaction');
        },
        deferUpdate: async () => {
          calls.push('deferUpdate');
          throw new Error('Unknown interaction');
        },
        message: {
          edit: async payload => {
            calls.push('message.edit');
            assert.ok(payload.flags & 32768, 'fallback edit must keep the Components V2 flag');
          },
        },
      };
      const ok = await interact.updateCard(ix, ui.card({ type: 'info', title: 'Docke Test', body: 'b' }));
      assert.strictEqual(ok, true);
      assert.ok(calls.includes('message.edit'));
    }
    // Path 3: everything message-related fails -> ephemeral follow-up.
    {
      const calls = [];
      const ix = {
        deferred: true,
        replied: false,
        editReply: async () => {
          calls.push('editReply');
          throw new Error('Missing Access');
        },
        message: {
          edit: async () => {
            calls.push('message.edit');
            throw new Error('Missing Access');
          },
        },
        followUp: async payload => {
          calls.push('followUp');
          assert.ok(payload.flags & 64, 'the fallback follow-up must be ephemeral');
        },
      };
      const ok = await interact.updateCard(ix, ui.card({ type: 'info', title: 'Docke Test', body: 'c' }));
      assert.strictEqual(ok, true);
      assert.deepStrictEqual(calls, ['editReply', 'message.edit', 'followUp']);
    }
    // deferUpdate() ACK helper reports state correctly.
    {
      const ix = { deferred: false, replied: false, deferUpdate: async () => { ix.deferred = true; } };
      assert.strictEqual(interact.isAcknowledged(ix), false);
      assert.strictEqual(await interact.ackComponent(ix), true);
      assert.strictEqual(interact.isAcknowledged(ix), true);
    }
  });

  await test('router acknowledges a handler that forgot to answer', async () => {
    const { registerNamespace, routeInteraction } = require('../src/systems/interactions');
    registerNamespace('unanswered-test', {
      button: async () => {},
    });
    const calls = [];
    const interaction = {
      customId: 'unanswered-test:noop',
      user: { id: 'u' },
      deferred: false,
      replied: false,
      isButton: () => true,
      isAnySelectMenu: () => false,
      isModalSubmit: () => false,
      isRepliable: () => true,
      reply: async payload => {
        calls.push(payload);
        interaction.replied = true;
      },
    };
    await routeInteraction(interaction);
    assert.strictEqual(calls.length, 1, 'the router must answer on behalf of the silent handler');
    assert.ok(calls[0].flags & 64, 'the fallback answer must be ephemeral');
    assert.ok(JSON.stringify(calls[0]).includes('no longer active'));
  });

  await test('role manager panel uses one dropdown for add/remove/refresh/close', async () => {
    const rolemgr = require('../src/systems/rolemgr');
    const mkRole = (id, name, position) => ({
      id, name, position, managed: false, members: new Map(),
      permissions: { has: () => false, toArray: () => [] },
    });
    const guild = {
      id: 'g-rm-panel', ownerId: 'owner',
      members: {
        me: { id: 'bot', permissions: { has: () => true, toArray: () => [] }, roles: { highest: { position: 100, comparePositionTo: () => 1 } } },
        cache: new Map(), fetch: async () => null,
      },
      roles: { cache: new Map([['g-rm-panel', mkRole('g-rm-panel', '@everyone', 0)], ['r1', mkRole('r1', 'Member', 1)]]) },
      channels: { cache: new Map() },
    };
    const actor = { id: 'owner', guild, user: { username: 'owner', id: 'owner' }, permissions: { has: () => true, toArray: () => [] }, roles: { highest: { position: 50, comparePositionTo: () => 1 } } };
    const target = { id: 'target', guild, user: { username: 'target', id: 'target', displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png' }, roles: { cache: new Map(), highest: { position: 0, comparePositionTo: () => -1 } } };
    const session = { id: 'rmp1', guildId: guild.id, guild, channelId: 'c1', invokerId: 'owner', targetId: 'target', expiresAt: Date.now() + 60000 };
    const json = rolemgr._internal.renderPanel(session, actor, target).toJSON();
    const text = JSON.stringify(json);
    assert.ok(text.includes('rolemgr:menu:rmp1'), 'the panel must contain the action dropdown');
    assert.ok(!text.includes('rolemgr:add:rmp1'), 'the old four-button layout must be gone');
    const rows = json.components.filter(node => node.type === 1);
    assert.strictEqual(rows.length, 1, 'the panel must fit in one compact row');
    const values = rows[0].components[0].options.map(option => option.value);
    for (const value of ['add', 'remove', 'refresh', 'close']) {
      assert.ok(values.includes(value), `menu is missing the ${value} option`);
    }
    assert.ok(ui.validateCard(json).componentsOk);
  });

  await test('traps command status and toggles persist in SQLite', async () => {
    const commands = require('../src/systems/commands');
    const settings = require('../src/systems/settings');
    const guildId = 'g-traps-cmd';
    const guild = {
      id: guildId,
      name: 'Traps Server',
      ownerId: 'owner1',
      members: { me: { id: 'bot1', permissions: { has: () => true, toArray: () => [] } } },
      channels: { cache: new Map(), create: async () => ({ id: 'new-chan', name: 'trap-room' }) },
      roles: { cache: new Map() },
    };
    const payloads = [];
    const reply = async cardOrPayload => {
      payloads.push(ui.payloadFromCard(cardOrPayload, {}));
      return { id: 'm1', edit: async () => ({}) };
    };
    const cmd = commands.getCommand('traps');
    const mk = args => ({
      client: { user: { id: 'bot1' } },
      guild,
      member: { id: 'owner1', user: { id: 'owner1', username: 'owner' }, permissions: { has: () => true } },
      channel: { id: 'c1' },
      author: { id: 'owner1' },
      prefix: '.',
      command: cmd,
      rawArgs: args,
      args: args.split(/\s+/),
      reply,
      isOwner: true,
    });
    await cmd.execute(mk('status'));
    await cmd.execute(mk('mrbest on'));
    assert.strictEqual(settings.isTrapEnabled(guildId, 'mrbest'), true);
    await cmd.execute(mk('mrbest off'));
    assert.strictEqual(settings.isTrapEnabled(guildId, 'mrbest'), false);
    await cmd.execute(mk('hackers duration 2h'));
    assert.strictEqual(settings.getHackersBanDurationSeconds(guildId), 7200);
    await cmd.execute(mk('spam name Trap Room'));
    assert.strictEqual(settings.getTrapSpamName(guildId), 'trap-room');
    const text = JSON.stringify(payloads.map(p => JSON.stringify(p)));
    assert.ok(text.includes('Docke Traps Status'));
    assert.ok(text.includes('Docke Traps'));
    await assert.rejects(() => cmd.execute(mk('hackers duration nope')), /duration/i);
    await assert.rejects(() => cmd.execute(mk('bogus')), /Unknown trap option/i);
  });

  await test('steal format command shows and updates the naming format', async () => {
    const commands = require('../src/systems/commands');
    const settings = require('../src/systems/settings');
    const guildId = 'g-steal-format';
    const guild = {
      id: guildId,
      name: 'Arena',
      ownerId: 'owner1',
      members: { me: { id: 'bot1', permissions: { has: () => true, toArray: () => [] } } },
      channels: { cache: new Map() },
      emojis: { cache: new Map() },
    };
    const payloads = [];
    const reply = async cardOrPayload => {
      payloads.push(ui.payloadFromCard(cardOrPayload, {}));
      return { id: 'm1', edit: async () => ({}) };
    };
    const cmd = commands.getCommand('steal');
    const mk = args => ({
      client: { user: { id: 'bot1' }, guilds: { cache: new Map() } },
      guild,
      member: { id: 'owner1', user: { id: 'owner1', username: 'owner' }, permissions: { has: () => true } },
      channel: { id: 'c1' },
      author: { id: 'owner1' },
      prefix: '.',
      command: cmd,
      rawArgs: args,
      args: args.split(/\s+/),
      reply,
      isOwner: true,
    });
    await cmd.execute(mk('format'));
    assert.ok(JSON.stringify(payloads[0]).includes('{server}_{name}'), 'default format must be shown');
    await cmd.execute(mk('format {N}~{name}'));
    assert.strictEqual(settings.getStealFormat(guildId), '{N}~{name}');
    assert.ok(JSON.stringify(payloads[1]).includes('Arena_hiii'), 'the example must show the normalized Discord name');
    await cmd.execute(mk('format reset'));
    assert.strictEqual(settings.getStealFormat(guildId), null);
    await assert.rejects(() => cmd.execute(mk('format {server}')), /\{name\}/);
  });

  await test('traps panel buttons toggle traps and rename the trap room', async () => {
    const traps = require('../src/systems/traps');
    const settings = require('../src/systems/settings');
    const guildId = 'g-panel-buttons';
    const guild = {
      id: guildId,
      name: 'Panel Server',
      ownerId: 'owner',
      members: { me: { id: 'bot', permissions: { has: () => true, toArray: () => [] } } },
      channels: { cache: new Map(), create: async () => ({ id: 'trap-chan', name: 'trap-room', setName: async () => {} }) },
      roles: { cache: new Map() },
    };
    const updates = [];
    const interaction = {
      guild,
      guildId,
      channelId: 'c1',
      user: { id: 'owner', username: 'owner' },
      member: { id: 'owner', permissions: { has: () => true } },
      message: { id: 'msg1' },
      update: async payload => {
        updates.push(payload);
      },
      reply: async payload => {
        updates.push(payload);
      },
      showModal: async modal => {
        updates.push({ modal: modal.toJSON ? modal.toJSON() : modal });
      },
      fields: { getTextInputValue: () => '' },
    };
    await traps._internal.handlePanelButton(interaction, 'mrbest', []);
    assert.strictEqual(settings.isTrapEnabled(guildId, 'mrbest'), true, 'mrbest trap must be toggled on');
    await traps._internal.handlePanelButton(interaction, 'mrbest', []);
    assert.strictEqual(settings.isTrapEnabled(guildId, 'mrbest'), false, 'mrbest trap must toggle off');
    await traps._internal.handlePanelButton(interaction, 'hackers', []);
    assert.strictEqual(settings.isTrapEnabled(guildId, 'hackers'), true);
    // The room-name button opens a modal instead of toggling instantly.
    await traps._internal.handlePanelButton(interaction, 'roomname', []);
    assert.ok(updates.some(entry => entry.modal), 'the room name button must open a modal');
    // Modal submit updates the stored room name.
    interaction.fields = { getTextInputValue: () => 'My Trap Room' };
    interaction.isFromMessage = () => false;
    interaction.replied = false;
    interaction.deferred = false;
    interaction.editReply = async payload => {
      updates.push(payload);
    };
    await traps._internal.handlePanelModal(interaction, 'roomname');
    assert.strictEqual(settings.getTrapSpamName(guildId), 'my-trap-room');
    traps._internal.reset();
  });

  await test('steal copies an emoji using the server-prefixed name', async () => {
    const commands = require('../src/systems/commands');
    const guildId = 'g-steal-e2e';
    const created = [];
    const guild = {
      id: guildId,
      name: 'Arena',
      ownerId: 'owner',
      premiumTier: 0,
      members: { me: { id: 'bot', permissions: { has: () => true, toArray: () => [] } } },
      channels: { cache: new Map() },
      emojis: {
        cache: new Map(),
        create: async payload => {
          created.push(payload);
          return { id: '999999999999999999', name: payload.name, animated: false };
        },
      },
    };
    const payloads = [];
    const reply = async cardOrPayload => {
      payloads.push(ui.payloadFromCard(cardOrPayload, {}));
      return { id: 'm1', edit: async () => ({}) };
    };
    const otherGuild = {
      id: 'g-source',
      name: 'Other Server',
      emojis: { cache: new Map([['777777777777777777', { id: '777777777777777777', name: 'hiii', animated: false }]]) },
    };
    const cmd = commands.getCommand('steal');
    const ctx = {
      client: { user: { id: 'bot' }, guilds: { cache: new Map([[guildId, guild], ['g-source', otherGuild]]) } },
      guild,
      member: { id: 'owner', user: { id: 'owner', username: 'owner' }, permissions: { has: () => true } },
      channel: { id: 'c1' },
      author: { id: 'owner' },
      prefix: '.',
      command: cmd,
      rawArgs: 'hiii',
      args: ['hiii'],
      reply,
      isOwner: true,
    };
    // Stub the CDN download so the test stays offline.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'image/png' },
      arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer,
    });
    try {
      // Fake the message channel (no reply reference needed for name lookup).
      await cmd.execute(ctx);
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.strictEqual(created.length, 1, 'the emoji must be created once');
    assert.ok(/^Other_Server_hiii$/.test(created[0].name), `unexpected emoji name ${created[0].name}`);
    assert.ok(JSON.stringify(payloads[0]).includes('Other_Server_hiii'), 'the result card must show the new name');
  });

  await test('presence rotates through duty, server count and the official server', async () => {
    const presence = require('../src/systems/presence');
    presence._internal.reset();
    const sent = [];
    const client = {
      user: { setPresence: data => sent.push(data) },
      guilds: { cache: new Map([['a', {}], ['b', {}], ['c', {}]]) },
    };
    presence.setClient(client);
    presence._internal.setIdleIndex(0);
    assert.strictEqual(presence.idleText(), 'Docke On Duty • Keeping Your Server Safe');
    presence._internal.setIdleIndex(1);
    assert.strictEqual(presence.idleText(), 'Docke Guarding 3 Servers');
    presence._internal.setIdleIndex(2);
    assert.strictEqual(presence.idleText(), 'Official Server: dsc.gg/dockedock');
    const phases = presence.idlePhases();
    assert.strictEqual(phases.length, 3, 'three status phases');
    assert.ok(phases.every(phase => phase.text.length > 0 && phase.text.length <= 128), 'status texts fit Discord limits');
    assert.strictEqual(phases.reduce((sum, phase) => sum + phase.ms, 0), 60000, 'one full rotation fits within the 60 s rate window');
    presence.restoreIdlePresence();
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].activities[0].state, 'Official Server: dsc.gg/dockedock');
    assert.strictEqual(sent[0].activities[0].name, 'Custom Status');
    assert.strictEqual(sent[0].activities[0].type, 4);
    // Singular server wording.
    presence.setClient({ ...client, guilds: { cache: new Map([['only', {}]]) } });
    assert.strictEqual(presence.serversText(), 'Docke Guarding 1 Server');
    presence._internal.reset();
  });

  await test('presence rotation never uses thinking text in the bot status', async () => {
    const presence = require('../src/systems/presence');
    presence._internal.reset();
    const states = [];
    const client = {
      user: { setPresence: data => states.push(data.activities[0].state) },
      guilds: { cache: new Map([['a', {}]]) },
    };
    presence.setClient(client);
    presence._internal.setIdleIndex(0);
    presence.restoreIdlePresence();
    presence._internal.setIdleIndex(1);
    presence.refreshIdlePresence();
    assert.deepStrictEqual(states, ['Docke On Duty • Keeping Your Server Safe', 'Docke Guarding 1 Server']);
    assert.ok(!states.some(state => /Think/i.test(state)), 'thinking text must not be sent to the bot status');
    assert.strictEqual(presence.beginThinking, undefined, 'beginThinking was removed from the presence system');
    presence._internal.reset();
  });

  await test('thinking card is temporary and shows Docke Think.. once', async () => {
    const thinking = ui.thinkingCard('call', '.');
    const json = thinking.toJSON();
    const text = JSON.stringify(json);
    assert.ok(text.includes('Docke Think..'), 'thinking card must say Docke Think..');
    assert.ok(text.includes('.call'), 'thinking card should name the command');
    assert.ok(!text.includes('DockeDock System'), 'thinking card should not show the footer');
    assert.strictEqual((text.match(/Think/g) || []).length >= 1, true);
  });

  await test('commands resolve the client from the message when the event gives none', async () => {
    // discord.js emits messageCreate with only the message, so handleMessage must
    // not depend on a second `client` argument.
    const commands = require('../src/systems/commands');
    const calls = [];
    commands.registerCommand({
      name: '_clientprobe',
      category: 'Utility',
      description: 'probe',
      execute: async ctx => {
        calls.push(Boolean(ctx.client && ctx.client.user && ctx.client.user.id));
        await ctx.reply(ui.card({ type: 'success', title: 'Docke Finished', body: 'ok' }));
      },
    });
    const client = {
      user: { id: 'bot-probe', username: 'DockeDock', displayAvatarURL: () => 'https://cdn.discordapp.com/x.png' },
      guilds: { cache: new Map() },
      users: { cache: new Map(), fetch: async () => null },
    };
    const sent = [];
    const message = {
      id: 'm-probe',
      client,
      guild: {
        id: 'g-probe',
        name: 'Probe',
        ownerId: 'owner-probe',
        members: { me: { id: 'bot-probe', permissions: { has: () => true, toArray: () => [] }, roles: { highest: { position: 50, comparePositionTo: () => 1 } } } },
        roles: { cache: new Map() },
        channels: { cache: new Map() },
        emojis: { cache: new Map() },
      },
      member: {
        id: 'm1',
        user: { id: 'm1', username: 'probe' },
        permissions: { has: () => true, toArray: () => [] },
        roles: { highest: { position: 99, comparePositionTo: () => 1 } },
      },
      author: { id: 'm1', bot: false },
      channel: { id: 'c-probe' },
      content: '._clientprobe',
      reply: async payload => {
        const record = { payload, edits: [], delete: async () => {} };
        record.edit = async next => {
          record.edits.push(next);
          return record;
        };
        sent.push(record);
        return record;
      },
    };
    const handled = await commands.handleMessage(message, undefined);
    assert.strictEqual(handled, true);
    assert.deepStrictEqual(calls, [true], 'ctx.client must be the real client even without a second argument');
    assert.strictEqual(sent.length, 1, 'only one message may be posted (the thinking card)');
    assert.ok(JSON.stringify(sent[0].payload).includes('Docke Think..'), 'first message must be the thinking card');
    assert.strictEqual(sent[0].edits.length, 1, 'thinking card must be edited with the result');
    const finalText = JSON.stringify(sent[0].edits[0]);
    assert.ok(finalText.includes('Docke Finished'), 'edited card must show the result');
    commands.getCommands().delete('_clientprobe');
  });

  await test('thinking card is edited with the error card when a command fails', async () => {
    const commands = require('../src/systems/commands');
    commands.registerCommand({
      name: '_failprobe',
      category: 'Utility',
      description: 'probe',
      execute: async () => {
        throw new (require('../src/utils/errors').UserError)('Probe failure message');
      },
    });
    const client = { user: { id: 'bot-probe' }, guilds: { cache: new Map() }, users: { cache: new Map(), fetch: async () => null } };
    const sent = [];
    const message = {
      id: 'm-fail',
      client,
      guild: {
        id: 'g-fail',
        name: 'Probe',
        ownerId: 'owner-fail',
        members: { me: { id: 'bot-probe', permissions: { has: () => true, toArray: () => [] }, roles: { highest: { position: 50, comparePositionTo: () => 1 } } } },
        roles: { cache: new Map() },
        channels: { cache: new Map() },
        emojis: { cache: new Map() },
      },
      member: { id: 'm1', user: { id: 'm1', username: 'probe' }, permissions: { has: () => true, toArray: () => [] }, roles: { highest: { position: 99, comparePositionTo: () => 1 } } },
      author: { id: 'm1', bot: false },
      channel: { id: 'c-fail' },
      content: '._failprobe',
      reply: async payload => {
        const record = { payload, edits: [], delete: async () => {} };
        record.edit = async next => {
          record.edits.push(next);
          return record;
        };
        sent.push(record);
        return record;
      },
    };
    await commands.handleMessage(message, undefined);
    assert.strictEqual(sent.length, 1, 'only the thinking card message is posted');
    assert.strictEqual(sent[0].edits.length, 1, 'thinking card must be edited with the error');
    const finalText = JSON.stringify(sent[0].edits[0]);
    assert.ok(finalText.includes('Probe failure message'), 'edited card must carry the user-facing error');
    commands.getCommands().delete('_failprobe');
  });

  await test('a command with no reply still finalizes the thinking card', async () => {
    const commands = require('../src/systems/commands');
    commands.registerCommand({
      name: '_silentprobe',
      category: 'Utility',
      description: 'probe',
      execute: async () => {},
    });
    const client = { user: { id: 'bot-probe' }, guilds: { cache: new Map() }, users: { cache: new Map(), fetch: async () => null } };
    const sent = [];
    const message = {
      id: 'm-silent',
      client,
      guild: {
        id: 'g-silent',
        name: 'Probe',
        ownerId: 'owner-silent',
        members: { me: { id: 'bot-probe', permissions: { has: () => true, toArray: () => [] }, roles: { highest: { position: 50, comparePositionTo: () => 1 } } } },
        roles: { cache: new Map() },
        channels: { cache: new Map() },
        emojis: { cache: new Map() },
      },
      member: { id: 'm1', user: { id: 'm1', username: 'probe' }, permissions: { has: () => true, toArray: () => [] }, roles: { highest: { position: 99, comparePositionTo: () => 1 } } },
      author: { id: 'm1', bot: false },
      channel: { id: 'c-silent' },
      content: '._silentprobe',
      reply: async payload => {
        const record = { payload, edits: [], delete: async () => {} };
        record.edit = async next => {
          record.edits.push(next);
          return record;
        };
        sent.push(record);
        return record;
      },
    };
    await commands.handleMessage(message, undefined);
    assert.strictEqual(sent[0].edits.length, 1, 'thinking card must be finalized even without a reply');
    assert.ok(JSON.stringify(sent[0].edits[0]).includes('Docke Done'));
    commands.getCommands().delete('_silentprobe');
  });

  await test('branding uploads the Docke emoji as an application emoji when missing', async () => {
    const branding = require('../src/systems/branding');
    const ui = require('../src/utils/ui');
    branding._test.resetForTests();
    ui.resetDockeEmojiAvailability();
    let created = null;
    const client = {
      application: {
        id: 'app1',
        emojis: {
          fetch: async () => new Map(),
          create: async payload => {
            created = payload;
            return { id: '777777777777777777', name: payload.name };
          },
        },
      },
      emojis: { cache: new Map() },
      guilds: { cache: new Map() },
    };
    const available = await branding.refreshDockeEmojiAvailability(client);
    assert.strictEqual(available, true);
    assert.ok(created, 'application emoji should be created from the bundled asset');
    assert.strictEqual(created.name, 'Docke');
    assert.ok(Buffer.isBuffer(created.attachment) && created.attachment.length > 0, 'asset bytes must be uploaded');
    assert.ok(ui.titleText('X').includes('777777777777777777'), 'title must use the uploaded emoji');
    branding._test.resetForTests();
    ui.resetDockeEmojiAvailability();
  });

  await test('branding reuses an existing application emoji instead of uploading again', async () => {
    const branding = require('../src/systems/branding');
    branding._test.resetForTests();
    let createCalls = 0;
    const existing = { id: '888888888888888888', name: 'Docke' };
    const client = {
      application: {
        id: 'app1',
        emojis: {
          fetch: async () => new Map([[existing.id, existing]]),
          create: async () => {
            createCalls += 1;
            return existing;
          },
        },
      },
      emojis: { cache: new Map() },
      guilds: { cache: new Map() },
    };
    const available = await branding.refreshDockeEmojiAvailability(client);
    assert.strictEqual(available, true);
    assert.strictEqual(createCalls, 0, 'existing application emoji must be reused');
    branding._test.resetForTests();
    ui.resetDockeEmojiAvailability();
  });

  await test('branding falls back to a guild upload when application emojis are unavailable', async () => {
    const branding = require('../src/systems/branding');
    const baseline = ui.getDockeEmoji();
    branding._test.resetForTests();
    const uploads = [];
    const guild = {
      id: 'guild-emoji-1',
      name: 'Emoji Server',
      premiumTier: 0,
      emojis: {
        cache: new Map(),
        create: async payload => {
          uploads.push(payload);
          return { id: '666666666666666666', name: payload.name };
        },
      },
      members: { me: { permissions: { has: () => true } } },
    };
    const client = { emojis: { cache: new Map() }, guilds: { cache: new Map([[guild.id, guild]]) } };
    const available = await branding.refreshDockeEmojiAvailability(client);
    assert.strictEqual(available, true);
    assert.strictEqual(uploads.length, 1, 'guild upload fallback should run once');
    assert.strictEqual(uploads[0].name, 'Docke');
    assert.ok(ui.titleText('Y').includes('666666666666666666'));
    branding._test.resetForTests();
    ui.resetDockeEmojiAvailability();
    if (baseline) ui.setDockeEmoji(baseline);
  });

  await test('role manager guard blocks @everyone, managed and higher roles', async () => {
    const rolemgr = require('../src/systems/rolemgr');
    const mkRole = (id, name, extra = {}) => ({
      id,
      name,
      managed: false,
      permissions: { has: () => false, toArray: () => [] },
      ...extra,
    });
    const mkHighest = position => ({
      position,
      comparePositionTo: role => (role.position < position ? 1 : role.position === position ? 0 : -1),
    });
    const guild = {
      id: 'g',
      ownerId: 'owner',
      members: {
        me: {
          id: 'bot',
          roles: { highest: mkHighest(5) },
          permissions: { has: () => true, toArray: () => [] },
        },
      },
      roles: { cache: new Map() },
    };
    const actor = {
      id: 'mod',
      guild,
      user: { username: 'mod', id: 'mod' },
      permissions: { has: () => true, toArray: () => [] },
      roles: { highest: mkHighest(4) },
    };
    const target = {
      id: 'target',
      guild,
      user: { username: 'target', id: 'target' },
      roles: { cache: new Map(), highest: mkHighest(2) },
    };
    assert.ok(rolemgr.roleGuardReason(guild, actor, target, mkRole('g', '@everyone', { position: 0 })));
    assert.ok(rolemgr.roleGuardReason(guild, actor, target, mkRole('m', 'Managed', { managed: true, position: 1 })));
    assert.ok(rolemgr.roleGuardReason(guild, actor, target, mkRole('high', 'High', { position: 4 })));
    assert.strictEqual(rolemgr.roleGuardReason(guild, actor, target, mkRole('ok', 'Member', { position: 1 })), null);
  });

  // ----------------------------------------------------------- keepalive
  await test('watchdog reconnects after an unrecoverable shard disconnect', async () => {
    const { createWatchdog } = require('../src/systems/keepalive');
    const created = [];
    const delays = [];
    const timers = {
      setTimeout: (fn, ms) => {
        delays.push(ms);
        const handle = setImmediate(fn);
        return handle;
      },
      clearTimeout: handle => clearImmediate(handle),
      setInterval: () => ({ unref() {} }),
      clearInterval: () => {},
    };
    const makeClient = () => {
      const handlers = new Map();
      const client = {
        destroyed: false,
        ready: false,
        on(event, handler) {
          handlers.set(event, handler);
          return this;
        },
        emit(event, ...args) {
          const handler = handlers.get(event);
          if (handler) handler(...args);
        },
        isReady() {
          return this.ready;
        },
        async destroy() {
          this.destroyed = true;
        },
        async login() {
          this.ready = true;
          return 'token';
        },
      };
      created.push(client);
      return client;
    };
    const initial = makeClient();
    const wd = createWatchdog({
      createClient: makeClient,
      onClient: () => {},
      config: { token: 'x' },
      exitProcess: () => {
        throw new Error('should not exit');
      },
      timers,
    });
    wd.start(initial);
    assert.strictEqual(created.length, 1);
    initial.ready = false;
    initial.emit('shardDisconnect', { code: 4004 }, 0);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.strictEqual(created.length, 2, 'a new client should be created');
    assert.strictEqual(initial.destroyed, true, 'old client should be destroyed');
    assert.ok(delays.includes(2000), 'first reconnect should use a short backoff');
    assert.strictEqual(created[1].ready, true, 'new client should be logged in');
    wd.stop();
  });

  await test('watchdog returns early during the ready grace period', async () => {
    const { createWatchdog } = require('../src/systems/keepalive');
    let createdCount = 0;
    const timers = {
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
      setInterval: () => ({ unref() {} }),
      clearInterval: () => {},
    };
    const client = {
      on: () => {},
      isReady: () => false,
      destroy: async () => {},
      login: async () => 'token',
    };
    const wd = createWatchdog({
      createClient: () => {
        createdCount += 1;
        return client;
      },
      config: { token: 'x' },
      exitProcess: () => {},
      timers,
    });
    wd.start(client);
    await wd.check();
    assert.strictEqual(createdCount, 0, 'should not reconnect while inside the grace window');
    wd.stop();
  });

  await test('watchdog exits with code 1 after repeated reconnect failures', async () => {
    const { createWatchdog, MAX_ATTEMPTS_BEFORE_EXIT } = require('../src/systems/keepalive');
    const exitCodes = [];
    let createdCount = 0;
    const timers = {
      setTimeout: fn => setImmediate(fn),
      clearTimeout: handle => clearImmediate(handle),
      setInterval: () => ({ unref() {} }),
      clearInterval: () => {},
    };
    const makeClient = () => {
      createdCount += 1;
      return {
        on: () => {},
        isReady: () => false,
        destroy: async () => {},
        login: async () => {
          throw new Error('network down');
        },
      };
    };
    const initial = makeClient();
    const wd = createWatchdog({
      createClient: makeClient,
      config: { token: 'x' },
      exitProcess: code => exitCodes.push(code),
      timers,
    });
    wd.start(initial);
    wd.trigger('test');
    for (let i = 0; i < 200 && exitCodes.length === 0; i += 1) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.deepStrictEqual(exitCodes, [1], 'watchdog must exit(1) so the host restarts the process');
    assert.ok(createdCount >= MAX_ATTEMPTS_BEFORE_EXIT, 'should attempt multiple reconnects');
    wd.stop();
  });

  await test('watchdog stop() prevents further reconnects', async () => {
    const { createWatchdog } = require('../src/systems/keepalive');
    let createdCount = 0;
    const timers = {
      setTimeout: fn => setImmediate(fn),
      clearTimeout: handle => clearImmediate(handle),
      setInterval: () => ({ unref() {} }),
      clearInterval: () => {},
    };
    const client = {
      on: () => {},
      isReady: () => true,
      destroy: async () => {},
      login: async () => 'token',
    };
    const wd = createWatchdog({
      createClient: () => {
        createdCount += 1;
        return client;
      },
      config: { token: 'x' },
      exitProcess: () => {},
      timers,
    });
    wd.start(client);
    wd.stop();
    wd.trigger('after-stop');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.strictEqual(createdCount, 0);
  });

  // ------------------------------------------------------------ v1.4: icons + Trap Room
  await test('3D Fluency icon assets are bundled and small enough for Discord', async () => {
    const icons = require('../src/utils/icons');
    const assets = [
      'shield', 'deny', 'trash', 'stats', 'safe',
      'megaphone', 'crown', 'gear', 'info', 'fun', 'clock', 'user',
      'warning', 'lock', 'mute',
    ];
    for (const key of assets) {
      const def = icons.iconDefinition(key);
      assert.ok(def, `icon ${key} must be defined`);
      assert.ok(/^[A-Za-z0-9_]{2,32}$/.test(def.name), `emoji name ${def.name} must be 2-32 word chars`);
      const file = path.join(icons.ICON_DIR, def.file);
      assert.ok(fs.existsSync(file), `${def.file} must exist`);
      const bytes = fs.statSync(file).size;
      assert.ok(bytes > 0 && bytes < 256 * 1024, `${def.file} must fit the 256 KB Discord emoji limit (${bytes} B)`);
    }
    assert.strictEqual(icons.listIcons().length, assets.length, 'every bundled icon must be registered');
    assert.strictEqual(new Set(icons.listIcons().map(i => i.name)).size, assets.length, 'icon names must be unique');
  });

  await test('icon() renders an emoji mention only when the icon was uploaded', async () => {
    const icons = require('../src/utils/icons');
    const ui = require('../src/utils/ui');
    icons.resetIcons();
    assert.strictEqual(icons.icon('shield'), '', 'no mention before upload');
    const title = JSON.stringify(ui.card({ type: 'info', title: 'Docke Trap Room', icon: 'shield', body: 'x' }).toJSON());
    assert.ok(!title.includes('DockeShield'), 'no broken emoji when the icon is unavailable');
    icons.setIcon('shield', '123456789012345678');
    assert.strictEqual(icons.icon('shield'), '<:DockeShield:123456789012345678>');
    const withIcon = JSON.stringify(ui.card({ type: 'info', title: 'Docke Trap Room', icon: 'shield', body: 'x' }).toJSON());
    assert.ok(withIcon.includes('<:DockeShield:123456789012345678>'), 'uploaded icon must be used in the description');
    icons.resetIcons();
  });

  // ------------------------------------------------------------ v1.5: branding + .say + status
  await test('v1.5: titles only carry the Docke emoji; other icons live in the description', async () => {
    const icons = require('../src/utils/icons');
    const ui = require('../src/utils/ui');
    icons.resetIcons();
    icons.setIcon('shield', '111111111111111111');
    icons.setIcon('trash', '222222222222222222');
    for (const key of ['shield', 'trash', 'deny', 'stats', 'safe']) {
      const built = ui.card({ type: 'info', title: 'Docke Test', icon: key, body: '> Line', blocks: ['**Block**'] }).toJSON();
      const titleNode = built.components[0];
      const title = titleNode.content || titleNode.components?.[0]?.content || '';
      assert.ok(title.startsWith('## '), 'title must be a heading');
      // Exactly one custom emoji in the title: the Docke emoji.
      const emojisInTitle = title.match(/<a?:[A-Za-z0-9_]+:\d+>/g) || [];
      assert.strictEqual(emojisInTitle.length, 1, `title must contain only the Docke emoji (got ${title})`);
      assert.ok(emojisInTitle[0].startsWith('<:Docke:'), 'the title emoji must be the Docke emoji');
      const desc = JSON.stringify(built).split('## ')[1] || '';
      if (icons.icon(key)) {
        assert.ok(desc.includes(icons.icon(key)), `${key} icon must appear in the description`);
      }
    }
    // Even a caller that passes the old icon arg never gets a second title emoji.
    const straight = ui.titleText('Docke Help', 'shield', 'g');
    assert.strictEqual((straight.match(/<a?:[A-Za-z0-9_]+:\d+>/g) || []).length, 1, 'titleText must never add a second emoji');
    icons.resetIcons();
  });

  await test('v1.5: .say modal has exactly two textboxes (title + description)', async () => {
    const say = require('../src/systems/say');
    const modal = say.buildSayModal('500000000000000001').toJSON();
    assert.ok(modal.custom_id.startsWith('say:modal:'), `custom_id ${modal.custom_id}`);
    const inputs = [];
    for (const row of modal.components) for (const comp of row.components) inputs.push(comp);
    assert.strictEqual(inputs.length, 2, 'the .say modal must have two textboxes');
    assert.strictEqual(inputs[0].custom_id, 'say_title');
    assert.strictEqual(inputs[0].label, 'Title');
    assert.strictEqual(inputs[0].style, 1, 'title is a short textbox');
    assert.strictEqual(inputs[0].required, true);
    assert.strictEqual(inputs[1].custom_id, 'say_description');
    assert.strictEqual(inputs[1].label, 'Description');
    assert.strictEqual(inputs[1].style, 2, 'description is a paragraph textbox');
    assert.strictEqual(inputs[1].required, true);
  });

  await test('v1.6: .say owner message card has no owner picture, no link, plain owner name and the crown icon', async () => {
    const say = require('../src/systems/say');
    const icons = require('../src/utils/icons');
    icons.resetIcons();
    icons.setIcon('crown', '333333333333333333');
    icons.setIcon('megaphone', '444444444444444444');
    const built = say.buildOwnerMessageCard({
      title: 'Server Update',
      description: 'Hello members, please read the rules.',
      ownerName: 'OwnerName',
      ownerAvatar: 'https://cdn.discordapp.com/avatars/1/a.png',
      guildId: 'g1',
    }).toJSON();
    const title = built.components[0].content || built.components[0].components?.[0]?.content || '';
    assert.ok(title.includes('Server Update'), 'the administrator title must be used');
    const titleEmojis = title.match(/<a?:[A-Za-z0-9_]+:\d+>/g) || [];
    assert.strictEqual(titleEmojis.length, 1, 'only the Docke emoji belongs in the title');
    assert.ok(titleEmojis[0].startsWith('<:Docke:'));
    const text = JSON.stringify(built);
    assert.ok(text.includes('Hello members, please read the rules.'), 'description must be shown');
    assert.ok(text.includes('OwnerName'), 'owner signature must be shown');
    assert.ok(text.includes('— OwnerName'), 'the owner name must be a plain signature line (no bold, no user mention)');
    assert.ok(!text.includes('<@'), 'the owner name must not be a mention');
    assert.ok(!text.includes('https://dsc.gg/dockedock'), 'the official link must not be repeated on the owner message');
    assert.ok(!text.includes('Official Server'), 'no official server block on the owner message');
    assert.ok(!built.components[0].accessory, 'the owner picture (thumbnail) must not be shown');
    assert.ok(!text.includes('avatars/1/a.png'), 'the owner avatar must not appear anywhere');
    assert.ok(text.includes('<:DockeCrown:333333333333333333>'), 'the crown icon must mark the owner signature');
    // The .say panel uses the megaphone and gear icons.
    const panel = JSON.stringify(say.buildSayPanel('c1', { id: 'g1', name: 'Guild' }).toJSON());
    assert.ok(panel.includes('<:DockeMegaphone:444444444444444444>'), 'the panel must use the megaphone icon');
    assert.ok(panel.includes('DockeGear') || panel.includes('Docke'), 'the panel shows its icons in the description');
  });

  await test('v1.5: .say modal submit ACKs first, posts the owner message once, and rejects non-admins', async () => {
    const say = require('../src/systems/say');
    const { PermissionFlagsBits } = require('discord.js');
    const sentMessages = [];
    const channel = {
      id: 'chan-say',
      send: async payload => {
        sentMessages.push(payload);
        return { id: 'posted-1' };
      },
      messages: { fetch: async () => null },
    };
    const guild = {
      id: 'g-say',
      name: 'Say Server',
      ownerId: 'owner-1',
      members: {
        cache: new Map([['owner-1', { user: { username: 'BigBoss', displayAvatarURL: () => 'https://cdn.discordapp.com/e.png' } }]]),
        me: { id: 'bot1', permissions: { has: () => true } },
      },
      channels: { cache: new Map([['chan-say', channel]]), fetch: async () => channel },
      roles: { cache: new Map() },
    };
    const events = [];
    const makeInteraction = (overrides = {}) => {
      const ix = {
        guild,
        guildId: guild.id,
        channel,
        channelId: channel.id,
        user: { id: 'admin-1', username: 'admin' },
        member: { id: 'admin-1', permissions: { has: flag => flag === PermissionFlagsBits.Administrator } },
        memberPermissions: { has: flag => flag === PermissionFlagsBits.Administrator },
        isFromMessage: () => false,
        fields: {
          getTextInputValue: id => (id === 'say_title' ? 'Welcome' : 'Please read the rules and enjoy your stay.'),
        },
        reply: async payload => {
          events.push({ type: 'reply', payload });
          ix.replied = true;
        },
        deferReply: async opts => {
          events.push({ type: 'deferReply', opts });
          ix.deferred = true;
        },
        editReply: async payload => {
          events.push({ type: 'editReply', payload });
        },
        followUp: async payload => {
          events.push({ type: 'followUp', payload });
        },
        ...overrides,
      };
      return ix;
    };
    const ix = makeInteraction();
    await say._internal.handleSayModal(ix, { action: 'modal', rest: ['chan-say'] });
    const ackIndex = events.findIndex(e => e.type === 'reply' && (e.payload.flags & 64));
    assert.ok(ackIndex >= 0, 'the modal must be acknowledged first with an ephemeral reply');
    assert.strictEqual(sentMessages.length, 1, 'exactly one owner message must be posted');
    const posted = JSON.stringify(sentMessages[0]);
    assert.ok(posted.includes('Welcome'), 'the title must be posted');
    assert.ok(posted.includes('Please read the rules'), 'the description must be posted');
    assert.ok(posted.includes('BigBoss'), 'the message must speak as the server owner');
    assert.ok(!posted.includes('https://dsc.gg/dockedock'), 'the official link must not be repeated on the owner message');
    assert.ok(!posted.includes('avatars/'), 'the owner picture must not be included');
    assert.ok(events.some(e => e.type === 'editReply'), 'the ephemeral ACK card is edited with the result');

    // Another administrator title with emoji characters gets only the Docke title emoji.
    const postedTitle = JSON.stringify(sentMessages[0]).match(/## ([^"]+)/);
    assert.ok(postedTitle && (postedTitle[1].match(/<a?:[A-Za-z0-9_]+:\d+>/g) || []).length <= 1);

    // Non-administrator: nothing is posted, an ephemeral error explains why.
    const denied = [];
    const notAdmin = makeInteraction({
      memberPermissions: { has: () => false },
      member: { id: 'member-1', permissions: { has: () => false } },
      reply: async payload => denied.push(payload),
    });
    await say._internal.handleSayModal(notAdmin, { action: 'modal', rest: ['chan-say'] });
    assert.strictEqual(sentMessages.length, 1, 'non-admins must never post owner messages');
    assert.strictEqual(denied.length, 1, 'non-admins get an ephemeral error');
    assert.ok(denied[0].flags & 64, 'the error must be ephemeral');
    assert.ok(JSON.stringify(denied[0]).includes('Administrator'));

    // Empty textboxes are rejected with a clear message.
    const emptyEvents = [];
    const emptyIx = makeInteraction({
      fields: { getTextInputValue: id => (id === 'say_title' ? '' : 'body only') },
      reply: async payload => emptyEvents.push(payload),
    });
    await say._internal.handleSayModal(emptyIx, { action: 'modal', rest: ['chan-say'] });
    assert.strictEqual(sentMessages.length, 1, 'an empty title must not post');
    assert.ok(JSON.stringify(emptyEvents[0]).includes('Title'), 'the error must name the Title textbox');
  });

  await test('v1.5: .say command requires Administrator and replies with the panel', async () => {
    const commands = require('../src/systems/commands');
    const { PermissionFlagsBits } = require('discord.js');
    const cmd = commands.getCommand('say');
    assert.ok(cmd, '.say must be loaded');
    assert.ok(cmd.permissions.includes('Administrator'), '.say must require Administrator');
    assert.ok(cmd.description.toLowerCase().includes('owner'), '.say must describe the owner message');
    const payloads = [];
    const channel = { id: 'c-say', send: async () => ({ id: 'm' }), permissionsFor: () => ({ has: () => true }) };
    const guild = {
      id: 'g-say2', name: 'Say Guild', ownerId: 'ow',
      members: { me: { id: 'bot1', permissions: { has: () => true } } },
      channels: { cache: new Map([['c-say', channel]]), fetch: async () => channel },
      roles: { cache: new Map() },
    };
    const mkCtx = perms => ({
      client: { user: { id: 'bot1' }, guilds: { cache: new Map() } },
      guild, member: { id: 'm1', permissions: { has: perms } },
      channel, author: { id: 'm1' }, prefix: '.', command: cmd,
      rawArgs: '', args: [], isOwner: false,
      reply: async c => { payloads.push(c); return { id: 'x' }; },
    });
    await cmd.execute(mkCtx(flag => flag === PermissionFlagsBits.Administrator));
    assert.strictEqual(payloads.length, 1, 'the command must reply with the panel');
    const text = JSON.stringify(payloads[0].toJSON());
    assert.ok(text.includes('Docke Say'), 'panel title');
    assert.ok(text.includes('say:open:c-say'), 'panel must have the button that opens the modal');
    assert.ok(text.includes('Write Owner Message'));
    assert.ok(!text.includes('https://dsc.gg/dockedock'), 'the official link must not be repeated on the .say panel');
    await assert.rejects(() => cmd.execute(mkCtx(() => false)), /Administrator/, 'members must be refused');
  });

  await test('v1.5: .say panel button opens the two-textbox modal', async () => {
    const say = require('../src/systems/say');
    const { PermissionFlagsBits } = require('discord.js');
    let modal = null;
    const interaction = {
      user: { id: 'a1' },
      member: { id: 'a1', permissions: { has: f => f === PermissionFlagsBits.Administrator } },
      memberPermissions: { has: f => f === PermissionFlagsBits.Administrator },
      showModal: async m => { modal = m; },
    };
    await say._internal.handleSayOpen(interaction, { action: 'open', rest: ['chan-9'] });
    assert.ok(modal, 'the button must open the modal');
    assert.strictEqual(modal.toJSON().custom_id, 'say:modal:chan-9', 'the target channel must travel in the modal id');
    assert.strictEqual(modal.toJSON().components.length, 2, 'two textbox rows');
    // A non-admin pressing the button gets a UserError.
    const bad = { user: { id: 'u' }, member: { id: 'u', permissions: { has: () => false } }, memberPermissions: { has: () => false }, showModal: async () => { throw new Error('must not open'); } };
    await assert.rejects(() => say._internal.handleSayOpen(bad, { action: 'open', rest: ['c'] }), /Administrator/);
  });

  await test('v1.5: official server link is dsc.gg/dockedock everywhere', async () => {
    const links = require('../src/utils/links');
    assert.strictEqual(links.OFFICIAL_INVITE_URL, 'https://dsc.gg/dockedock');
    assert.strictEqual(links.OFFICIAL_INVITE_LABEL, 'dsc.gg/dockedock');
    const presence = require('../src/systems/presence');
    assert.ok(presence.idlePhases().some(p => p.text.includes('dsc.gg/dockedock')), 'status rotation must include the official link');
  });

  await test('v1.6: the official link only appears in .botinfo and the status (not in .help)', async () => {
    const commands = require('../src/systems/commands');
    const guild = {
      id: 'g-link', name: 'Link Server', ownerId: 'o', memberCount: 2, premiumTier: 0,
      roles: { cache: new Map() }, channels: { cache: new Map() }, emojis: { cache: new Map() },
      members: { me: { id: 'bot1', permissions: { has: () => true } } },
    };
    const channel = { id: 'c1', send: async () => ({ id: 'm' }) };
    const runCommand = async name => {
      const cmd = commands.getCommand(name);
      const payloads = [];
      const ctx = {
        client: { user: { id: 'bot1', username: 'DockeDock', displayAvatarURL: () => 'https://cdn.discordapp.com/e.png' }, guilds: { cache: new Map() }, uptime: 1000, ws: { ping: 1 } },
        guild, member: { id: 'm', permissions: { has: () => true } }, channel, author: { id: 'm' }, prefix: '.', command: cmd,
        rawArgs: '', args: [], isOwner: true, reply: async c => { payloads.push(c); return { id: 'x' }; },
      };
      await cmd.execute(ctx);
      return JSON.stringify(payloads.map(p => p.toJSON()));
    };
    const botinfoText = await runCommand('botinfo');
    assert.ok(botinfoText.includes('https://dsc.gg/dockedock'), '.botinfo must show the official server link');
    const helpText = await runCommand('help');
    assert.ok(!helpText.includes('dsc.gg/dockedock'), '.help must not repeat the official server link');
    const presence = require('../src/systems/presence');
    assert.ok(presence.idlePhases().some(p => p.text.includes('dsc.gg/dockedock')), 'the status must show the official link');
  });

  await test('v1.5: .say is listed in the Server Management category', async () => {
    const commands = require('../src/systems/commands');
    const grouped = commands.getCommandsByCategory();
    const list = grouped.get('Server Management') || [];
    assert.ok(list.some(c => c.name === 'say'), '.say must be in Server Management');
  });

  await test('branding uploads the 3D Fluency icon set as application emojis (best effort)', async () => {
    const branding = require('../src/systems/branding');
    const icons = require('../src/utils/icons');
    icons.resetIcons();
    const created = [];
    const client = {
      application: {
        id: 'app1',
        emojis: {
          fetch: async () => new Map(),
          create: async payload => {
            created.push(payload);
            return { id: `90000000000000000${created.length}`, name: payload.name };
          },
        },
      },
      guilds: { cache: new Map() },
    };
    const applied = await branding.refreshDockeIcons(client);
    const totalIcons = require('../src/utils/icons').listIcons().length;
    assert.strictEqual(applied, totalIcons, 'every icon should be uploaded and registered');
    assert.ok(totalIcons >= 12, 'the icon set must include the v1.6 additions');
    assert.deepStrictEqual(
      created.map(c => c.name).sort(),
      require('../src/utils/icons').listIcons().map(i => i.name).sort(),
    );
    assert.ok(created.every(c => Buffer.isBuffer(c.attachment) && c.attachment.length > 0), 'asset bytes must be uploaded');
    assert.ok(icons.icon('shield').includes('900000000000000001'));
    // A second run must reuse the existing application emojis (no new uploads).
    const before = created.length;
    const clientReuse = {
      application: {
        id: 'app1',
        emojis: {
          fetch: async () => new Map(created.map((c, i) => [`id${i}`, { id: `8${i}`, name: c.name }])),
          create: async payload => {
            created.push(payload);
            return { id: '999', name: payload.name };
          },
        },
      },
      guilds: { cache: new Map() },
    };
    icons.resetIcons();
    await branding.refreshDockeIcons(clientReuse);
    assert.strictEqual(created.length, before, 'existing icons must be reused');
    assert.ok(icons.icon('trash').includes('2'), 'reused icons must be registered');
    // A failing upload must never throw.
    const broken = { application: { id: 'app1', emojis: { fetch: async () => { throw new Error('nope'); } } }, guilds: { cache: new Map() } };
    icons.resetIcons();
    assert.strictEqual(await branding.refreshDockeIcons(broken), 0);
    icons.resetIcons();
  });

  await test('Trap Room card shows banned count, deleted messages and the ban log', async () => {
    const traps = require('../src/systems/traps');
    const db = require('../src/utils/db');
    const icons = require('../src/utils/icons');
    const guildId = 'g-trap-card';
    db.resetTrapStats(guildId);
    db.clearTrapLog(guildId);
    const guild = { id: guildId, name: 'Card Server', channels: { cache: new Map() } };
    // Empty state: zeros and "no bans recorded yet".
    const empty = JSON.stringify(traps.buildTrapWarningCard(guild, null).toJSON());
    assert.ok(empty.includes('Docke Trap Room'));
    assert.ok(empty.includes('Members Banned') && empty.includes('0'));
    assert.ok(empty.includes('Messages Deleted'));
    assert.ok(empty.includes('Ban Log'));
    assert.ok(empty.includes('No bans recorded yet'));
    // With data: counters, ban log entries and the icons.
    db.bumpTrapStats(guildId, { bans: 2, messages: 7 });
    db.addTrapLog(guildId, { userId: 'u1', username: 'spammer', action: 'ban', detail: 'Spam trap room' });
    db.addTrapLog(guildId, { userId: 'u2', username: 'other', action: 'failed', detail: 'Missing Ban Members permission' });
    icons.setIcon('shield', '111111111111111111');
    icons.setIcon('trash', '222222222222222222');
    icons.setIcon('deny', '333333333333333333');
    icons.setIcon('stats', '444444444444444444');
    const filled = JSON.stringify(traps.buildTrapWarningCard(guild, null).toJSON());
    assert.ok(filled.includes('Members Banned**: 2'), 'banned count must be shown');
    assert.ok(filled.includes('Messages Deleted**: 7'), 'deleted message count must be shown');
    assert.ok(filled.includes('spammer'), 'ban log must list the banned member');
    assert.ok(filled.includes('Failed'), 'ban log must show failed bans');
    assert.ok(filled.includes('<:DockeShield:111111111111111111>'), 'shield icon must be used');
    assert.ok(filled.includes('<:DockeTrash:222222222222222222>'), 'trash icon must be used');
    const check = ui.validateCard(traps.buildTrapWarningCard(guild, null));
    assert.ok(check.componentsOk && check.textOk, 'Trap Room card must stay within the V2 limits');
    icons.resetIcons();
    db.resetTrapStats(guildId);
    db.clearTrapLog(guildId);
  });

  await test('failed trap ban deletes the messages and posts a Docke failed notice', async () => {
    const traps = require('../src/systems/traps');
    const settings = require('../src/systems/settings');
    const db = require('../src/utils/db');
    const guildId = 'g-trap-fail';
    settings.setTrapEnabled(guildId, 'spam', true);
    settings.setTrapSpamChannelId(guildId, 'chan-trap');
    settings.setTrapSpamActivatedAt(guildId, Date.now() - 5000);
    traps._internal.reset();
    db.resetTrapStats(guildId);
    db.clearTrapLog(guildId);

    const sent = [];
    let deletes = 0;
    const message = {
      guild: {
        id: guildId,
        name: 'Fail Server',
        ownerId: 'owner',
        members: {
          // The bot has Ban Members? No: this permission set lacks it, so the ban fails.
          me: {
            id: 'bot',
            permissions: { has: flag => flag === PermissionFlagsBits.ManageMessages || flag === PermissionFlagsBits.ManageChannels },
            roles: { highest: { position: 50, comparePositionTo: () => 1 } },
          },
        },
        roles: { cache: new Map() },
        channels: { cache: new Map() },
      },
      channelId: 'chan-trap',
      createdTimestamp: Date.now(),
      member: {
        id: 'u9',
        guild: { id: guildId },
        permissions: { has: () => false },
        roles: { highest: { position: 1, comparePositionTo: () => -1 } },
        user: { id: 'u9', username: 'stubborn', bot: false },
        send: async payload => {
          sent.push({ dm: true, payload });
        },
      },
      author: { id: 'u9', username: 'stubborn', bot: false },
      content: 'trap test',
      delete: async () => {
        deletes += 1;
      },
      channel: {
        messages: {
          delete: async () => {},
          fetch: async () => new Map([['m2', { id: 'm2', author: { id: 'u9' }, delete: async () => { deletes += 1; } }]]),
        },
        send: async payload => {
          sent.push({ dm: false, payload });
          return { id: 'notice' };
        },
      },
    };
    const handled = await traps.handleSpamTrapMessage(message);
    assert.strictEqual(handled, true);
    assert.strictEqual(deletes, 2, 'the triggering message and the older one must be deleted');
    const publicNotice = sent.find(item => !item.dm);
    assert.ok(publicNotice, 'a Docke failed notice must be posted in the channel');
    assert.ok(JSON.stringify(publicNotice.payload).includes('Docke Failed'), 'notice title must say Docke Failed');
    assert.ok(JSON.stringify(publicNotice.payload).includes('Docke failed'), 'notice body must say Docke failed');
    assert.ok(JSON.stringify(publicNotice.payload).includes('Messages Deleted'));
    assert.ok(sent.some(item => item.dm), 'the member gets a direct message too when possible');
    const stats = db.getTrapStats(guildId);
    assert.strictEqual(stats.bans, 0, 'no ban happened');
    assert.strictEqual(stats.failed, 1, 'the failed ban must be counted');
    const rows = db.listTrapLog(guildId, 5);
    assert.ok(rows.some(row => row.action === 'failed'), 'the ban log must record the failure');
    db.resetTrapStats(guildId);
    db.clearTrapLog(guildId);
    traps._internal.reset();
  });

  await test('successful trap ban records a temporary ban and the ban log', async () => {
    const traps = require('../src/systems/traps');
    const settings = require('../src/systems/settings');
    const db = require('../src/utils/db');
    const guildId = 'g-trap-banlog';
    settings.setTrapEnabled(guildId, 'spam', true);
    settings.setTrapSpamChannelId(guildId, 'chan-trap');
    settings.setTrapSpamActivatedAt(guildId, Date.now() - 5000);
    db.resetTrapStats(guildId);
    db.clearTrapLog(guildId);
    traps._internal.reset();

    let banCall = null;
    const guild = {
      id: guildId,
      name: 'Ban Server',
      ownerId: 'owner',
      members: {
        me: {
          id: 'bot',
          permissions: { has: () => true },
          roles: { highest: { position: 50, comparePositionTo: () => 1 } },
        },
        ban: async (userId, options) => {
          banCall = { userId, options };
        },
      },
      roles: { cache: new Map() },
      channels: { cache: new Map() },
    };
    const member = {
      id: 'u10',
      guild: { id: guildId },
      permissions: { has: () => false },
      roles: { highest: { position: 1, comparePositionTo: () => -1 } },
      user: { id: 'u10', username: 'raider', bot: false },
    };
    const outcome = await traps.banTrapMember(guild, member, 'DockeDock spam trap: test ban');
    assert.strictEqual(outcome.ok, true, 'the ban must succeed');
    assert.ok(banCall && banCall.userId === 'u10');
    assert.ok(banCall.options.reason.includes('temporary'), 'the ban must be temporary');
    assert.ok(outcome.durationSeconds >= 60);
    const stored = traps.isTempBanned(guildId, 'u10');
    assert.ok(stored, 'the temporary ban must be stored so the watcher lifts it');
    // The same helper refuses a member above the bot or without permission.
    const noPermGuild = { ...guild, members: { me: { id: 'bot', permissions: { has: () => false }, roles: { highest: { position: 1, comparePositionTo: () => 1 } } }, ban: async () => { throw new Error('must not be called'); } } };
    const refused = await traps.banTrapMember(noPermGuild, member, 'test');
    assert.strictEqual(refused.ok, false);
    assert.ok(refused.error.includes('Ban Members'));
    db.removeTempBan(guildId, 'u10');
    db.resetTrapStats(guildId);
    db.clearTrapLog(guildId);
    traps._internal.reset();
  });

  await test('guild-uploaded icons only appear in their own guild (fallback scoping)', async () => {
    const icons = require('../src/utils/icons');
    const ui = require('../src/utils/ui');
    icons.resetIcons();
    icons.setIcon('trash', '555555555555555555', 'guild-A');
    assert.strictEqual(icons.icon('trash'), '', 'guild emoji must not leak outside its guild');
    assert.strictEqual(icons.icon('trash', 'guild-A'), '<:DockeTrash:555555555555555555>');
    assert.strictEqual(icons.icon('trash', 'guild-B'), '');
    const inA = JSON.stringify(ui.card({ type: 'info', title: 'Docke Cleanup', icon: 'trash', iconGuild: 'guild-A', body: 'x' }).toJSON());
    const inB = JSON.stringify(ui.card({ type: 'info', title: 'Docke Cleanup', icon: 'trash', iconGuild: 'guild-B', body: 'x' }).toJSON());
    assert.ok(inA.includes('<:DockeTrash:555555555555555555>'), 'the guild fallback icon must show in its guild');
    assert.ok(!inB.includes('DockeTrash'), 'the guild fallback icon must not show in another guild');
    // An application emoji overrides the guild fallback everywhere.
    icons.setIcon('trash', '666666666666666666');
    assert.strictEqual(icons.icon('trash', 'guild-B'), '<:DockeTrash:666666666666666666>');
    icons.resetIcons();
  });

  await test('branding guild icon fallback registers icons per guild when application emojis fail', async () => {
    const branding = require('../src/systems/branding');
    const icons = require('../src/utils/icons');
    icons.resetIcons();
    const uploads = [];
    const guild = {
      id: 'guild-icons-1',
      name: 'Icon Server',
      premiumTier: 0,
      emojis: {
        cache: new Map(),
        create: async payload => {
          uploads.push(payload.name);
          return { id: String(700000000000000000n + BigInt(uploads.length)), name: payload.name };
        },
      },
      members: { me: { permissions: { has: () => true } } },
    };
    const client = {
      application: { id: 'app1', emojis: { fetch: async () => { throw new Error('application emojis unavailable'); } } },
      guilds: { cache: new Map([[guild.id, guild]]) },
    };
    const applied = await branding.refreshDockeIcons(client);
    assert.strictEqual(applied, require('../src/utils/icons').listIcons().length, 'every icon should be uploaded into the guild as a fallback');
    assert.ok(uploads.includes('DockeShield') && uploads.includes('DockeTrash'));
    assert.strictEqual(icons.icon('shield'), '', 'guild fallback icons must not be global');
    assert.ok(icons.icon('shield', guild.id).includes('DockeShield'), 'guild fallback icons work inside the guild');
    assert.strictEqual(icons.icon('shield', 'other-guild'), '');
    icons.resetIcons();
  });

  // ------------------------------------------------------------ v1.6: grey buttons + icons + link placement
  await test('v1.6: every button is grey (Secondary) and link buttons keep the link style', async () => {
    const ui = require('../src/utils/ui');
    for (const style of [ui.ButtonStyle.Primary, ui.ButtonStyle.Success, ui.ButtonStyle.Danger, ui.ButtonStyle.Secondary, undefined]) {
      const built = ui.button({ id: 'x', label: 'X', style }).toJSON();
      assert.strictEqual(built.style, ui.ButtonStyle.Secondary, `button style must be grey (got ${built.style})`);
    }
    const link = ui.button({ id: 'y', label: 'Docs', url: 'https://example.com' }).toJSON();
    assert.strictEqual(link.style, ui.ButtonStyle.Link, 'link buttons keep the link style');
    assert.strictEqual(ui.BUTTON_STYLE, ui.ButtonStyle.Secondary);
    // Real panel buttons from the bot follow the rule.
    const cleanup = require('../src/systems/cleanup');
    const say = require('../src/systems/say');
    const traps = require('../src/systems/traps');
    const cards = [
      say.buildSayPanel('c1', { id: 'g1', name: 'Guild' }).toJSON(),
      traps.renderTrapPanel({ id: 'g1', name: 'Guild', channels: { cache: new Map() } }, null).toJSON(),
    ];
    for (const built of cards) {
      const styles = [];
      const walk = node => {
        if (!node || typeof node !== 'object') return;
        if (node.type === 2 && node.style !== undefined) styles.push(node.style);
        for (const value of Object.values(node)) {
          if (Array.isArray(value)) value.forEach(walk);
          else if (value && typeof value === 'object') walk(value);
        }
      };
      walk(built);
      assert.ok(styles.length > 0, 'panel must have buttons');
      assert.ok(styles.every(style => style === ui.ButtonStyle.Secondary), `panel buttons must all be grey (got ${styles.join(',')})`);
    }
    void cleanup;
  });

  await test('v1.7: the icon set has 15 icons and every icon is used in commands or panels', async () => {
    const icons = require('../src/utils/icons');
    const names = icons.listIcons().map(def => def.name);
    for (const expected of ['DockeShield', 'DockeDeny', 'DockeTrash', 'DockeStats', 'DockeSafe', 'DockeMegaphone', 'DockeCrown', 'DockeGear', 'DockeInfo', 'DockeFun', 'DockeClock', 'DockeUser', 'DockeWarning', 'DockeLock', 'DockeMute']) {
      assert.ok(names.includes(expected), `${expected} must be registered`);
    }
    assert.strictEqual(names.length, 15, '15 3D icons must be registered');
    // Every icon has a PNG asset in the bundled folder.
    for (const def of icons.listIcons()) {
      const file = path.join(icons.ICON_DIR, def.file);
      assert.ok(fs.existsSync(file), `${def.file} must exist`);
      assert.ok(fs.statSync(file).size < 256 * 1024, `${def.file} must fit Discord's emoji limit`);
    }
    // The new icons are referenced by the command cards.
    const iconKeys = new Set(['shield', 'deny', 'trash', 'stats', 'safe', 'megaphone', 'crown', 'gear', 'info', 'fun', 'clock', 'user', 'warning', 'lock', 'mute']);
    const used = new Set();
    const srcFiles = [];
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) srcFiles.push(full);
      }
    };
    walk(path.join(__dirname, '..', 'src', 'commands'));
    walk(path.join(__dirname, '..', 'src', 'systems'));
    const all = srcFiles.map(file => fs.readFileSync(file, 'utf8')).join('\n');
    for (const match of all.matchAll(/\bicon\(\s*'([a-z]+)'|\bicon:\s*'([a-z]+)'|\biconGuild:/g)) {
      const key = match[1] || match[2];
      if (!key) continue;
      assert.ok(iconKeys.has(key), `unknown icon key ${key}`);
      used.add(key);
    }
    for (const key of ['megaphone', 'crown', 'gear', 'info', 'fun', 'clock', 'user', 'warning', 'lock', 'mute']) {
      assert.ok(used.has(key), `icon ${key} must be used by at least one command or panel`);
    }
    assert.ok(used.size >= 10, `cards should use most of the icon set (used ${used.size})`);
  });

  await test('v1.6: the official link is limited to the status and .botinfo', async () => {
    const say = require('../src/systems/say');
    const icons = require('../src/utils/icons');
    icons.resetIcons();
    const panel = JSON.stringify(say.buildSayPanel('c1', { id: 'g1', name: 'Guild' }).toJSON());
    const owner = JSON.stringify(say.buildOwnerMessageCard({ title: 'T', description: 'D', ownerName: 'O', guildId: 'g1' }).toJSON());
    assert.ok(!panel.includes('dsc.gg/dockedock'), '.say panel must not carry the official link');
    assert.ok(!owner.includes('dsc.gg/dockedock'), '.say owner message must not carry the official link');
    const links = require('../src/utils/links');
    assert.strictEqual(links.OFFICIAL_INVITE_URL, 'https://dsc.gg/dockedock');
    const presence = require('../src/systems/presence');
    assert.ok(presence.idlePhases().some(p => p.text.includes('dsc.gg/dockedock')), 'status keeps the official link');
  });

  await test('v1.6: .say owner message card has no picture and no user mention', async () => {
    const say = require('../src/systems/say');
    const built = say.buildOwnerMessageCard({
      title: 'Title',
      description: 'Body',
      ownerName: 'Boss',
      ownerAvatar: 'https://cdn.discordapp.com/avatars/1/a.png',
      guildId: 'g1',
    }).toJSON();
    const text = JSON.stringify(built);
    assert.ok(!text.includes('avatars/1/a.png'), 'the owner picture must not be used');
    assert.ok(!built.components[0].accessory, 'no thumbnail accessory');
    assert.ok(text.includes('— Boss'), 'owner name is a plain signature');
    assert.ok(!text.includes('<@'), 'no user mention');
  });

  // ------------------------------------------------------------ v1.7: polish pass
  await test('v1.7: inter-block separators are compact (Small) while the header divider stays Large', async () => {
    const json = ui.card({
      type: 'success',
      title: 'Docke Title',
      body: '> Body',
      blocks: ['Block one', 'Block two', 'Block three'],
      timestamp: true,
    }).toJSON();
    const separators = json.components.filter(node => node.type === 14);
    assert.ok(separators.length >= 4, 'expected header divider, inter-block separators and footer separator');
    assert.strictEqual(separators[0].divider, true, 'the header divider must stay visible');
    assert.strictEqual(separators[0].spacing, 2, 'the header divider keeps Large spacing');
    for (const separator of separators.slice(1)) {
      assert.strictEqual(separator.spacing, 1, 'block/footer separators must use Small spacing');
      assert.strictEqual(separator.divider, false, 'block separators are invisible');
    }
    const check = ui.validateCard(json);
    assert.ok(check.componentsOk && check.textOk);
  });

  await test('v1.7: error cards get a Usage hint from the command definition', async () => {
    const commands = require('../src/systems/commands');
    const { UserError } = require('../src/utils/errors');
    commands.registerCommand({
      name: '_usageprobe',
      category: 'Utility',
      description: 'probe',
      usage: '._usageprobe <target>',
      execute: async () => {
        throw new UserError('That target could not be found.');
      },
    });
    const client = { user: { id: 'bot-probe' }, guilds: { cache: new Map() }, users: { cache: new Map(), fetch: async () => null } };
    const sent = [];
    const mkMessage = content => ({
      id: `m-${Math.random()}`,
      client,
      guild: {
        id: 'g-usage', name: 'Probe', ownerId: 'owner-usage',
        members: { me: { id: 'bot-probe', permissions: { has: () => true, toArray: () => [] }, roles: { highest: { position: 50, comparePositionTo: () => 1 } } } },
        roles: { cache: new Map() }, channels: { cache: new Map() }, emojis: { cache: new Map() },
      },
      member: { id: 'm1', user: { id: 'm1', username: 'probe' }, permissions: { has: () => true, toArray: () => [] }, roles: { highest: { position: 99, comparePositionTo: () => 1 } } },
      author: { id: 'm1', bot: false },
      channel: { id: 'c-usage' },
      content,
      reply: async payload => {
        const record = { payload, edits: [], delete: async () => {} };
        record.edit = async next => { record.edits.push(next); return record; };
        sent.push(record);
        return record;
      },
    });
    await commands.handleMessage(mkMessage('._usageprobe'), undefined);
    const finalText = JSON.stringify(sent[0].edits[0]);
    assert.ok(finalText.includes('That target could not be found.'), 'error message must be shown');
    assert.ok(finalText.includes('Usage: `._usageprobe <target>`'), 'the usage hint must be added to the error card');
    // An error that already explains the usage must not repeat it.
    commands.registerCommand({
      name: '_usageprobe2',
      category: 'Utility',
      description: 'probe',
      usage: '._usageprobe2 <target>',
      execute: async () => {
        throw new UserError('Missing target.\n\n**Usage**\n`._usageprobe2 <target>`');
      },
    });
    sent.length = 0;
    await commands.handleMessage(mkMessage('._usageprobe2'), undefined);
    const repeated = JSON.stringify(sent[0].edits[0]);
    assert.strictEqual((repeated.match(/Usage:\s*`/g) || []).length <= 1, true, 'usage must not be repeated twice');
    commands.getCommands().delete('_usageprobe');
    commands.getCommands().delete('_usageprobe2');
  });

  await test('v1.8: result titles are verb-first (Docke Warned Member) and never use a generic Docke Finished', async () => {
    const fs = require('node:fs');
    const srcDir = path.join(__dirname, '..', 'src', 'commands');
    const files = [];
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) files.push(full);
      }
    };
    walk(srcDir);
    const generic = [];
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      if (source.includes("title: 'Docke Finished'") && !file.endsWith('role.js')) generic.push(path.basename(file));
    }
    assert.deepStrictEqual(generic, [], `these commands still use the generic title: ${generic.join(', ')}`);
    // Spot-check the new titles.
    const checks = {
      'ban.js': 'Docke Banned Member',
      'kick.js': 'Docke Kicked Member',
      'timeout.js': 'Docke Timed Out Member',
      'warn.js': 'Docke Warned Member',
      'lock.js': 'Docke Locked Channel',
      'setlogs.js': 'Docke Updated Logs',
      'clearwarns.js': 'Docke Cleared Warnings',
      'shift.js': null,
    };
    for (const [file, title] of Object.entries(checks)) {
      if (!title) continue;
      const full = path.join(srcDir, 'moderation', file);
      const alt = path.join(srcDir, 'server', file);
      const target = fs.existsSync(full) ? full : alt;
      assert.ok(fs.readFileSync(target, 'utf8').includes(title), `${file} must use the title ${title}`);
    }
  });

  await test('v1.7: dropdowns carry 3D icons on their options', async () => {
    const icons = require('../src/utils/icons');
    const traps = require('../src/systems/traps');
    const db = require('../src/utils/db');
    icons.resetIcons();
    for (const key of ['shield', 'warning', 'deny', 'gear', 'stats', 'clock', 'lock']) icons.setIcon(key, String(900 + key.length));
    const guild = { id: 'g-emojis', name: 'Emoji Server', channels: { cache: new Map() } };
    const panel = traps.renderTrapPanel(guild, null).toJSON();
    const selectRow = panel.components.find(node => node.type === 1 && node.components?.[0]?.type === 3);
    assert.ok(selectRow, 'the traps panel must have a dropdown');
    const options = selectRow.components[0].options;
    assert.ok(options.length >= 5, 'expected the trap dropdown options');
    const withEmoji = options.filter(option => option.emoji);
    assert.ok(withEmoji.length === options.length, 'every dropdown option must carry an icon');
    assert.ok(options.some(option => option.emoji.name.startsWith('Docke')), 'the emoji must be a Docke 3D icon');
    // The ui.select helper forwards option.emoji.
    const menu = ui.select({ id: 'x', options: [{ label: 'A', value: 'a', emoji: '<:DockeSafe:123>' }] }).toJSON();
    assert.ok(menu.options[0].emoji, 'ui.select must forward the option emoji');
    // The role manager dropdown uses icons too.
    icons.resetIcons();
    db.closeDatabase();
  });

  await test('v1.7: .help lists aliases and .botinfo shows version, memory, icons and database', async () => {
    const commands = require('../src/systems/commands');
    const icons = require('../src/utils/icons');
    icons.resetIcons();
    for (const key of ['safe', 'deny', 'shield', 'stats', 'info']) icons.setIcon(key, String(500 + key.length));
    const guild = {
      id: 'g-help2', name: 'Help Server', ownerId: 'o', memberCount: 2, premiumTier: 0,
      roles: { cache: new Map() }, channels: { cache: new Map() }, emojis: { cache: new Map() },
      members: { me: { id: 'bot1', permissions: { has: () => true } } },
    };
    const runCommand = async (name, args = '') => {
      const cmd = commands.getCommand(name);
      const payloads = [];
      const ctx = {
        client: { user: { id: 'bot1', username: 'DockeDock', displayAvatarURL: () => 'https://cdn.discordapp.com/e.png' }, guilds: { cache: new Map() }, uptime: 1000, ws: { ping: 1 } },
        guild, member: { id: 'm', permissions: { has: () => true } }, channel: { id: 'c1', send: async () => ({ id: 'm' }) },
        author: { id: 'm' }, prefix: '.', command: cmd, rawArgs: args, args: args ? args.split(' ') : [], isOwner: true,
        reply: async c => { payloads.push(c); return { id: 'x' }; },
      };
      await cmd.execute(ctx);
      return JSON.stringify(payloads.map(p => p.toJSON()));
    };
    const helpText = await runCommand('help');
    assert.ok(helpText.includes('`.ban`'), 'help lists commands');
    assert.ok(/aliases/i.test(helpText), 'help mentions aliases');
    assert.ok(helpText.includes('`.delwarns`') || helpText.includes('delwarns'), 'aliases must be listed for commands that have them');
    const botinfoText = await runCommand('botinfo');
    assert.ok(botinfoText.includes('Version'), 'botinfo must show the version');
    assert.ok(botinfoText.includes('Docke v4'), 'botinfo must show the current version label');
    assert.ok(botinfoText.includes('Memory'), 'botinfo must show memory usage');
    assert.ok(botinfoText.includes('Icons'), 'botinfo must show the icon count');
    assert.ok(botinfoText.includes('Database'), 'botinfo must show the database state');
    assert.ok(botinfoText.includes('https://dsc.gg/dockedock'), 'botinfo keeps the official link');
    icons.resetIcons();
  });

  await test('v1.7: .say owner message includes a relative published time', async () => {
    const say = require('../src/systems/say');
    const built = say.buildOwnerMessageCard({ title: 'T', description: 'D', ownerName: 'O', guildId: 'g1', timestamp: Date.now() }).toJSON();
    const text = JSON.stringify(built);
    assert.ok(/Published <t:\d+:R>/.test(text), 'the owner message must show "Published <t:...:R>"');
  });

  await test('v1.8: no card title uses the old noun-first Docke Member / Channel pattern', async () => {
    const fs = require('node:fs');
    const root = path.join(__dirname, '..', 'src');
    const files = [];
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) files.push(full);
      }
    };
    walk(root);
    const bad = [];
    const verbFirst = new Set([
      'Docke Warned Member', 'Docke Banned Member', 'Docke Kicked Member', 'Docke Timed Out Member',
      'Docke Locked Channel', 'Docke Sent Message', 'Docke Updated Logs', 'Docke Cleared Warnings',
    ]);
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      const re = /title:\s*'([^']+)'/g;
      let m;
      const oldNounFirst = /^Docke (Member (Banned|Kicked|Softbanned|Timed Out|Unbanned|Warned|Count)|Channel (Locked|Unlocked)|Warning Removed|Warnings Cleared|Messages Deleted|Nickname Changed|Slowmode Updated|Call Sent|Message Sent|Logs Updated|Invite (Un)?trusted|Role (Added|Removed)|Protection Updated|Format (Reset|Updated)|Emoji Stolen|Cleanup Complete)/;
      while ((m = re.exec(source))) {
        const title = m[1];
        if (oldNounFirst.test(title)) bad.push(`${path.basename(file)}: ${title}`);
        if (title.includes('Docke Finished')) bad.push(`${path.basename(file)}: ${title}`);
      }
    }
    assert.deepStrictEqual(bad, [], `noun-first titles still present: ${bad.join(' | ')}`);
    // The eight key result titles are verb-first.
    const all = files.map(file => fs.readFileSync(file, 'utf8')).join('\n');
    for (const title of verbFirst) {
      assert.ok(all.includes(`'${title}'`), `verb-first title ${title} must exist`);
    }
    // Mod log event titles are verb-first too.
    const modlog = require('../src/systems/modlog');
    assert.strictEqual(modlog.eventTitle('ban'), 'Banned Member');
    assert.strictEqual(modlog.eventTitle('kick'), 'Kicked Member');
    assert.strictEqual(modlog.eventTitle('warn'), 'Warned Member');
    assert.strictEqual(modlog.eventTitle('timeout'), 'Timed Out Member');
    assert.strictEqual(modlog.eventTitle('unwarn'), 'Removed Warning');
    assert.strictEqual(modlog.eventTitle('message-delete'), 'Deleted Messages');
  });


  // ------------------------------------------------------------ v1.9: new features
  // The v1.7 icon test closed the database; reopen it for the v1.9 tests.
  initDatabase(config);

  await test('v1.9: database round-trips giveaways, entries, polls, votes and reminders', async () => {
    const db = require('../src/utils/db');
    const g = db.createGiveaway('g-v19-db', {
      prize: 'Nitro Classic', winners: 2, endsAt: Date.now() + 60_000,
      channelId: 'c1', messageId: 'm1', hostId: 'h1', requiredRole: 'r1', requiredDays: 7,
    });
    assert.ok(g && g.id, 'giveaway must be created');
    assert.strictEqual(g.status, 'active');
    assert.strictEqual(g.required_days, 7);
    assert.strictEqual(db.addGiveawayEntry(g.id, 'u1', 'alice'), true);
    assert.strictEqual(db.addGiveawayEntry(g.id, 'u1', 'alice'), false, 'duplicate entries are ignored');
    db.addGiveawayEntry(g.id, 'u2', 'bob');
    assert.strictEqual(db.countGiveawayEntries(g.id), 2);
    assert.strictEqual(db.hasGiveawayEntry(g.id, 'u1'), true);
    db.removeGiveawayEntry(g.id, 'u2');
    assert.strictEqual(db.countGiveawayEntries(g.id), 1);
    assert.ok(db.listAllActiveGiveaways().some(row => row.id === g.id));
    const ended = db.updateGiveaway(g.id, { status: 'ended', ended_at: Date.now(), winner_ids: ['u1'] });
    assert.deepStrictEqual(ended.winner_ids, ['u1']);
    assert.strictEqual(db.listGiveaways('g-v19-db', 'ended').length, 1);

    const poll = db.createPoll('g-v19-db', { question: 'Pizza?', options: ['Yes', 'No'], channelId: 'c1', messageId: 'pm1', hostId: 'h1' });
    assert.ok(poll.id);
    assert.deepStrictEqual(poll.options, ['Yes', 'No']);
    db.setPollVote(poll.id, 'u1', 0);
    db.setPollVote(poll.id, 'u1', 1);
    assert.strictEqual(db.getPollVote(poll.id, 'u1').option_index, 1, 'a member has one vote that can change');
    assert.strictEqual(db.listPollVotes(poll.id).length, 1);
    db.clearPollVote(poll.id, 'u1');
    assert.strictEqual(db.getPollVote(poll.id, 'u1'), null);
    const closed = db.updatePoll(poll.id, { status: 'closed', closed_at: Date.now() });
    assert.strictEqual(closed.status, 'closed');

    const rem = db.createReminder('g-v19-db', { channelId: 'c1', userId: 'u1', text: 'Check tickets', remindAt: Date.now() + 1000 });
    assert.ok(rem.id);
    assert.strictEqual(db.listReminders('g-v19-db', 'u1').length, 1);
    assert.strictEqual(db.cancelReminder('g-v19-db', 'u1', rem.id), true);
    assert.strictEqual(db.listReminders('g-v19-db', 'u1').length, 0);
    const rem2 = db.createReminder('g-v19-db', { channelId: 'c1', userId: 'u2', text: 'Send report', remindAt: Date.now() - 10 });
    assert.ok(db.listAllPendingReminders().some(row => row.id === rem2.id));
    db.updateReminder(rem2.id, { status: 'sent', sent_at: Date.now() });
    assert.ok(!db.listAllPendingReminders().some(row => row.id === rem2.id));
  });

  await test('v1.9: giveaway input parsing validates prize, duration and winners', async () => {
    const giveaway = require('../src/systems/giveaway');
    const ok = giveaway.parseGiveawayInput({ prize: '  Nitro  ', duration: '10m', winners: '2' });
    assert.strictEqual(ok.prize, 'Nitro');
    assert.strictEqual(ok.durationSeconds, 600);
    assert.strictEqual(ok.winners, 2);
    assert.throws(() => giveaway.parseGiveawayInput({ prize: '', duration: '10m', winners: '1' }), /prize/i);
    assert.throws(() => giveaway.parseGiveawayInput({ prize: 'X', duration: '10s', winners: '1' }), /duration/i);
    assert.throws(() => giveaway.parseGiveawayInput({ prize: 'X', duration: '40d', winners: '1' }), /duration/i);
    assert.throws(() => giveaway.parseGiveawayInput({ prize: 'X', duration: '10m', winners: '99' }), /winners/i);
    assert.throws(() => giveaway.parseGiveawayInput({ prize: 'X', duration: 'nonsense', winners: '1' }), /duration/i);
  });

  await test('v1.9: giveaway card shows a grey Enter button while active and winners when ended', async () => {
    const giveaway = require('../src/systems/giveaway');
    const base = {
      id: 7, guild_id: 'g1', channel_id: 'c1', message_id: 'm1', host_id: 'h1',
      prize: 'Nitro', winners: 1, ends_at: Date.now() + 60_000, required_role: null, required_days: 0,
      status: 'active', created_at: Date.now(), ended_at: null, winner_ids: [],
    };
    const active = giveaway.buildGiveawayCard(base, { entryCount: 3 }).toJSON();
    const activeText = JSON.stringify(active);
    assert.ok(activeText.includes('Enter Giveaway'), 'active card needs the entry button');
    assert.ok(activeText.includes('giveaway:enter:7'), 'the button is bound to the giveaway id');
    const styles = activeText.match(/\"style\":(\d+)/g) || [];
    assert.ok(styles.length > 0 && styles.every(entry => entry === '\"style\":2'), 'the button must be grey');
    assert.ok(activeText.includes('Entries') && activeText.includes('3'), 'entry count is shown');

    const ended = giveaway.buildGiveawayCard({ ...base, status: 'ended', ended_at: Date.now(), winner_ids: ['u1'] }, { entryCount: 3 }).toJSON();
    const endedText = JSON.stringify(ended);
    assert.ok(!endedText.includes('Enter Giveaway'), 'ended card must not offer the button');
    assert.ok(endedText.includes('<@u1>'), 'ended card names the winners');
    assert.ok(endedText.includes('Docke Giveaway Ended'));
  });

  await test('v1.9: giveaway enter button toggles an entry and draws winners on end', async () => {
    const giveaway = require('../src/systems/giveaway');
    const db = require('../src/utils/db');
    const guildId = 'g-v19-gw';
    const sentEdits = [];
    const channel = {
      id: 'c-gw',
      isTextBased: () => true,
      send: async () => ({ id: 'msg-gw', edit: async payload => { sentEdits.push(payload); return {}; } }),
      messages: { fetch: async () => ({ edit: async payload => { sentEdits.push(payload); return {}; } }) },
    };
    const guild = {
      id: guildId, name: 'GW Server', ownerId: 'o1',
      channels: { cache: new Map([['c-gw', channel]]), fetch: async () => channel },
      members: {
        cache: new Map([
          ['u1', { id: 'u1', user: { id: 'u1', username: 'alice', bot: false }, roles: { cache: new Map() } }],
          ['u2', { id: 'u2', user: { id: 'u2', username: 'bob', bot: false }, roles: { cache: new Map() } }],
        ]),
        fetch: async () => null,
      },
      roles: { cache: new Map() },
    };
    const record = await giveaway.createAndPostGiveaway({
      guild, channel, host: { id: 'h1', username: 'host' },
      prize: 'Nitro', durationSeconds: 600, winners: 1,
    });
    assert.ok(record && record.id, 'giveaway must be saved');
    assert.strictEqual(record.message_id, 'msg-gw');

    // Enter through the interaction handler (ACK → editReply).
    const calls = [];
    const mkIx = (userId, username) => {
      const ix = {
        guild, guildId, channelId: 'c-gw',
        user: { id: userId, username },
        member: guild.members.cache.get(userId),
        values: [],
        deferred: false, replied: false,
        isButton: () => true, isAnySelectMenu: () => false, isModalSubmit: () => false,
        isRepliable: () => true,
        deferUpdate: async () => { calls.push('deferUpdate'); ix.deferred = true; },
        editReply: async payload => { calls.push('editReply'); ix.replied = true; ix.lastPayload = payload; },
        update: async () => { calls.push('update'); ix.replied = true; },
        reply: async payload => { calls.push('reply'); ix.lastPayload = payload; },
        followUp: async payload => { calls.push('followUp'); ix.lastPayload = payload; },
      };
      return ix;
    };
    const ix1 = mkIx('u1', 'alice');
    await giveaway._internal.handleEnter(ix1, { action: 'enter', rest: [String(record.id)] });
    assert.strictEqual(db.hasGiveawayEntry(record.id, 'u1'), true, 'the member is entered');
    assert.ok(calls.includes('deferUpdate'), 'the interaction is acknowledged first');
    assert.ok(JSON.stringify(ix1.lastPayload).includes('1'), 'the card shows the new entry count');
    // Pressing again leaves the giveaway.
    const ix2 = mkIx('u1', 'alice');
    await giveaway._internal.handleEnter(ix2, { action: 'enter', rest: [String(record.id)] });
    assert.strictEqual(db.hasGiveawayEntry(record.id, 'u1'), false, 'pressing again removes the entry');

    // Requirements: role gate refuses a member without the role.
    const gated = db.createGiveaway(guildId, {
      prize: 'Gated', winners: 1, endsAt: Date.now() + 60_000, channelId: 'c-gw', messageId: 'msg-gated',
      hostId: 'h1', requiredRole: 'r-gold',
    });
    const deniedIx = mkIx('u2', 'bob');
    await giveaway._internal.handleEnter(deniedIx, { action: 'enter', rest: [String(gated.id)] });
    assert.strictEqual(db.hasGiveawayEntry(gated.id, 'u2'), false, 'role-gated giveaway refuses members without the role');
    assert.ok(JSON.stringify(deniedIx.lastPayload).includes('role'), 'the refusal explains the missing role');
    db.updateGiveaway(gated.id, { status: 'ended', ended_at: Date.now() });

    // Drawing: two entries, one winner.
    db.addGiveawayEntry(record.id, 'u1', 'alice');
    db.addGiveawayEntry(record.id, 'u2', 'bob');
    const client = { guilds: { cache: new Map([[guildId, guild]]) } };
    const ended = await giveaway.endGiveaway(client, db.getGiveaway(record.id));
    assert.strictEqual(ended.status, 'ended');
    assert.strictEqual(ended.winner_ids.length, 1);
    assert.ok(['u1', 'u2'].includes(ended.winner_ids[0]), 'the winner is one of the entries');
    assert.ok(sentEdits.length > 0, 'the card was edited to its ended state');
    assert.ok(JSON.stringify(sentEdits[sentEdits.length - 1]).includes('Docke Giveaway Ended'));
    assert.strictEqual((await giveaway.endGiveaway(client, ended)).status, 'ended', 'ending twice is a no-op');

    // The watcher picks up expired giveaways.
    const expired = db.createGiveaway(guildId, {
      prize: 'Expired', winners: 1, endsAt: Date.now() - 1000, channelId: 'c-gw', messageId: 'msg-exp',
      hostId: 'h1',
    });
    const processed = await giveaway.processExpiredGiveaways(client);
    assert.ok(processed.some(row => row.id === expired.id), 'expired giveaways end automatically');
    assert.strictEqual(db.getGiveaway(expired.id).status, 'ended');
  });

  await test('v1.9: giveaway creation modal and panel route through the interaction router', async () => {
    const giveaway = require('../src/systems/giveaway');
    const { routeInteraction } = require('../src/systems/interactions');
    const db = require('../src/utils/db');
    const guildId = 'g-v19-modal';
    const posted = [];
    const channel = {
      id: 'c-modal',
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      send: async payload => { posted.push(payload); return { id: 'msg-modal', edit: async () => ({}) }; },
      messages: { fetch: async () => null },
    };
    const guild = {
      id: guildId, name: 'Modal Server', ownerId: 'o1',
      channels: { cache: new Map([['c-modal', channel]]), fetch: async () => channel },
      members: { cache: new Map(), me: { id: 'bot1', permissions: { has: () => true } } },
      roles: { cache: new Map() },
    };
    const { PermissionFlagsBits } = require('discord.js');
    const calls = [];
    const mkIx = overrides => {
      const ix = {
        guild, guildId, channelId: 'c-modal', channel,
        user: { id: 'admin1', username: 'admin' },
        member: { id: 'admin1', permissions: { has: flag => flag === PermissionFlagsBits.ManageGuild } },
        memberPermissions: { has: flag => flag === PermissionFlagsBits.ManageGuild },
        values: [],
        customId: 'giveaway:open:c-modal',
        deferred: false, replied: false,
        isButton: () => true, isAnySelectMenu: () => false, isModalSubmit: () => false,
        isFromMessage: () => false, isRepliable: () => true,
        deferUpdate: async () => { calls.push('deferUpdate'); ix.deferred = true; },
        editReply: async payload => { calls.push('editReply'); ix.replied = true; ix.lastPayload = payload; },
        update: async () => { calls.push('update'); ix.replied = true; },
        reply: async payload => { calls.push('reply'); ix.replied = true; ix.lastPayload = payload; },
        followUp: async payload => { calls.push('followUp'); ix.replied = true; ix.lastPayload = payload; },
        ...overrides,
      };
      return ix;
    };

    // Panel select redraws the panel with the chosen channel.
    const selectIx = mkIx({
      customId: 'giveaway:panel:none',
      isButton: () => false, isAnySelectMenu: () => true,
      values: ['c-modal'],
    });
    await routeInteraction(selectIx);
    assert.ok(calls.includes('deferUpdate'), 'the channel picker ACKs first');
    assert.ok(JSON.stringify(selectIx.lastPayload).includes('c-modal'), 'the panel now carries the chosen channel');
    assert.ok(JSON.stringify(selectIx.lastPayload).includes('giveaway:open:c-modal'), 'the create button targets the chosen channel');

    // Create button opens the modal.
    const opened = [];
    const openIx = mkIx({ showModal: async modal => opened.push(modal) });
    await routeInteraction(openIx);
    assert.strictEqual(opened.length, 1, 'the create button opens a modal');
    const modalJson = opened[0].toJSON();
    assert.ok(modalJson.custom_id.startsWith('giveaway:modal:'));
    const fields = modalJson.components.flatMap(row => row.components);
    assert.strictEqual(fields.length, 4, 'prize, duration, winners, optional channel');
    assert.strictEqual(fields[0].custom_id, 'giveaway_prize');
    assert.strictEqual(fields[0].required, true);
    assert.strictEqual(fields[3].custom_id, 'giveaway_channel');
    assert.strictEqual(fields[3].required, false);

    // Modal submit creates the giveaway and posts the card.
    calls.length = 0;
    const submitIx = mkIx({
      customId: 'giveaway:modal:c-modal',
      isButton: () => false, isModalSubmit: () => true,
      reply: async payload => { calls.push('reply'); submitIx.replied = true; submitIx.replyPayload = payload; submitIx.lastPayload = payload; },
      fields: {
        getTextInputValue: id => ({
          giveaway_prize: 'Steam Key',
          giveaway_duration: '2h',
          giveaway_winners: '3',
          giveaway_channel: '',
        }[id] || ''),
      },
    });
    await routeInteraction(submitIx);
    assert.ok(calls.includes('reply'), 'the modal submit ACKs first with an ephemeral thinking card (type 4)');
    assert.ok(submitIx.replyPayload && (submitIx.replyPayload.flags & 64) === 64, 'the modal ACK is ephemeral');
    assert.ok(JSON.stringify(submitIx.replyPayload).includes('Docke Think'), 'the modal ACK shows the thinking card');
    assert.strictEqual(posted.length, 1, 'one giveaway card is posted');
    assert.ok(JSON.stringify(posted[0]).includes('Steam Key'));
    const saved = db.listGiveaways(guildId, 'active')[0];
    assert.ok(saved, 'the giveaway is stored');
    assert.strictEqual(saved.prize, 'Steam Key');
    assert.strictEqual(saved.winners, 3);
    assert.ok(JSON.stringify(submitIx.lastPayload).includes('Docke Created Giveaway'));
    db.updateGiveaway(saved.id, { status: 'ended', ended_at: Date.now() });

    // Non-managers are refused on the button.
    let modalOpened = [];
    const deniedIx = mkIx({
      member: { id: 'm1', permissions: { has: () => false } },
      memberPermissions: { has: () => false },
      showModal: async modal => modalOpened.push(modal),
    });
    await routeInteraction(deniedIx);
    assert.strictEqual(modalOpened.length, 0, 'non-managers cannot open the modal');
    assert.ok(JSON.stringify(deniedIx.lastPayload).includes('Manage Server'));
  });

  await test('v1.9: poll parsing validates questions and options', async () => {
    const polls = require('../src/systems/polls');
    const parsed = polls.parsePollArgs('Best game? | Minecraft | Terraria | Roblox');
    assert.strictEqual(parsed.question, 'Best game?');
    assert.deepStrictEqual(parsed.options, ['Minecraft', 'Terraria', 'Roblox']);
    const withChannel = polls.parsePollArgs('<#500000000000000001> Tea or coffee? | Tea | Coffee');
    assert.strictEqual(withChannel.channelId, '500000000000000001');
    assert.strictEqual(withChannel.question, 'Tea or coffee?');
    const comma = polls.parsePollArgs('Pizza, Pasta, Salad');
    assert.deepStrictEqual(comma.options, ['Pasta', 'Salad']);
    assert.throws(() => polls.validatePoll({ question: 'Only question', options: [] }), /option/i);
    assert.throws(() => polls.validatePoll({ question: 'One option?', options: ['A'] }), /option/i);
    assert.throws(() => polls.validatePoll({ question: '', options: ['A', 'B'] }), /question/i);
    const max = polls.validatePoll({ question: 'Ten options?', options: Array.from({ length: 10 }, (_, i) => `O${i + 1}`) });
    assert.strictEqual(max.options.length, 10, 'ten options are accepted');
    assert.throws(() => polls.validatePoll({ question: 'Too many?', options: Array.from({ length: 11 }, (_, i) => `O${i + 1}`) }), /at most/i);
  });

  await test('v1.9: poll card renders live vote bars and the dropdown votes through the router', async () => {
    const polls = require('../src/systems/polls');
    const db = require('../src/utils/db');
    const { routeInteraction } = require('../src/systems/interactions');
    const guildId = 'g-v19-poll';
    const guild = {
      id: guildId, name: 'Poll Server', ownerId: 'o1',
      channels: { cache: new Map() }, members: { cache: new Map(), me: { id: 'bot1', permissions: { has: () => true } } },
      roles: { cache: new Map() },
    };
    const poll = db.createPoll(guildId, {
      question: 'Tea or coffee?', options: ['Tea', 'Coffee'], channelId: 'c-p', messageId: 'm-p', hostId: 'h1',
    });
    db.setPollVote(poll.id, 'u1', 0);
    db.setPollVote(poll.id, 'u2', 0);
    db.setPollVote(poll.id, 'u3', 1);
    const active = polls.buildPollCard(poll).toJSON();
    const activeText = JSON.stringify(active);
    assert.ok(activeText.includes('Tea or coffee?'));
    assert.ok(activeText.includes('Tea') && activeText.includes('Coffee'));
    assert.ok(activeText.includes('pull:vote:' + poll.id), 'the dropdown is bound to the poll id');
    assert.ok(activeText.includes('Total Votes') && activeText.includes('3\\n'), 'total votes are shown');
    assert.ok(activeText.includes('67%'), 'the percentage is shown');
    const selectRow = active.components.find(node => node.type === 1 && node.components?.[0]?.type === 3);
    assert.ok(selectRow, 'the poll card has a dropdown');
    assert.strictEqual(selectRow.components[0].options.length, 2);
    assert.strictEqual(selectRow.components[0].options[0].value, `${poll.id}:0`, 'each option carries its poll id and index');
    assert.strictEqual(selectRow.components[0].options[1].value, `${poll.id}:1`);

    // Voting through the router: ACK first, then the new tally.
    const calls = [];
    const ix = {
      guild, guildId, channelId: 'c-p',
      customId: 'pull:vote:' + poll.id,
      values: [poll.id + ':1'],
      user: { id: 'u4', username: 'voter' },
      member: { id: 'u4', user: { id: 'u4', username: 'voter' } },
      deferred: false, replied: false,
      isButton: () => false, isAnySelectMenu: () => true, isModalSubmit: () => false, isRepliable: () => true,
      deferUpdate: async () => { calls.push('deferUpdate'); ix.deferred = true; },
      editReply: async payload => { calls.push('editReply'); ix.lastPayload = payload; },
      update: async () => calls.push('update'),
      reply: async payload => { calls.push('reply'); },
      followUp: async () => calls.push('followUp'),
    };
    await routeInteraction(ix);
    assert.strictEqual(calls[0], 'deferUpdate', 'the vote interaction is acknowledged first');
    assert.strictEqual(db.getPollVote(poll.id, 'u4').option_index, 1, 'the vote is saved');
    assert.ok(JSON.stringify(ix.lastPayload).includes('4\\n'), 'the card shows the updated total');
    assert.ok(JSON.stringify(ix.lastPayload).includes('Your vote for'));

    // A closed poll refuses votes ephemerally.
    db.updatePoll(poll.id, { status: 'closed', closed_at: Date.now() });
    const closedCalls = [];
    const closedIx = {
      guild, guildId, channelId: 'c-p',
      customId: 'pull:vote:' + poll.id,
      values: [poll.id + ':0'],
      user: { id: 'u5', username: 'late' }, member: { id: 'u5' },
      deferred: false, replied: false,
      isButton: () => false, isAnySelectMenu: () => true, isModalSubmit: () => false, isRepliable: () => true,
      deferUpdate: async () => { closedCalls.push('deferUpdate'); closedIx.deferred = true; },
      editReply: async payload => { closedIx.lastPayload = payload; closedCalls.push('editReply'); },
      update: async () => closedCalls.push('update'),
      reply: async payload => { closedCalls.push('reply'); closedIx.lastPayload = payload; },
      followUp: async () => closedCalls.push('followUp'),
    };
    await routeInteraction(closedIx);
    assert.strictEqual(db.getPollVote(poll.id, 'u5'), null, 'closed polls accept no votes');
    assert.ok(JSON.stringify(closedIx.lastPayload).includes('closed'));
  });

  await test('v1.9: .pull command creates a poll, lists and closes it', async () => {
    const commands = require('../src/systems/commands');
    const db = require('../src/utils/db');
    const pollChannel = {
      id: 'c-cmd-poll',
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      send: async () => ({ id: 'msg-cmd-poll', edit: async () => ({}) }),
      messages: { fetch: async () => ({ edit: async () => ({}) }) },
    };
    const guild = {
      id: 'g-v19-cmd-poll', name: 'Cmd Poll Server', ownerId: 'o1',
      channels: { cache: new Map([['c-cmd-poll', pollChannel]]), fetch: async () => pollChannel },
      members: { cache: new Map(), me: { id: 'bot1', permissions: { has: () => true, toArray: () => [] } } },
      roles: { cache: new Map() },
    };
    const replies = [];
    const ctx = {
      client: { user: { id: 'bot1', username: 'DockeDock' }, guilds: { cache: new Map() } },
      guild,
      member: { id: 'm1', user: { id: 'm1', username: 'tester' }, permissions: { has: () => true, toArray: () => [] } },
      channel: pollChannel,
      author: { id: 'm1' }, prefix: '.', command: commands.getCommand('pull'),
      rawArgs: '', args: [], isOwner: false,
      reply: async card => { replies.push(card); return { id: 'r1' }; },
    };
    const pull = commands.getCommand('pull');
    await pull.execute({ ...ctx, rawArgs: '', args: [] });
    assert.ok(JSON.stringify(replies[0].toJSON()).includes('pull create'), 'no-argument usage card');

    await pull.execute({ ...ctx, rawArgs: 'create Favourite colour? | Blue | Green | Red', args: ['create', 'Favourite', 'colour?'] });
    const created = db.listPolls('g-v19-cmd-poll', 'open')[0];
    assert.ok(created, 'the poll is stored');
    assert.strictEqual(created.question, 'Favourite colour?');
    assert.deepStrictEqual(created.options, ['Blue', 'Green', 'Red']);
    assert.ok(JSON.stringify(replies[1].toJSON()).includes('Docke Created Poll'));
    db.setPollVote(created.id, 'u1', 2);

    replies.length = 0;
    await pull.execute({ ...ctx, rawArgs: 'list', args: ['list'] });
    assert.ok(JSON.stringify(replies[0].toJSON()).includes('Favourite colour?'), 'list shows the poll');
    assert.ok(JSON.stringify(replies[0].toJSON()).includes('leading'), 'list shows the leading option');

    replies.length = 0;
    await pull.execute({ ...ctx, rawArgs: `results ${created.id}`, args: ['results', String(created.id)] });
    assert.ok(JSON.stringify(replies[0].toJSON()).includes('1 vote'), 'results show the tally');

    replies.length = 0;
    await pull.execute({ ...ctx, rawArgs: `close ${created.id}`, args: ['close', String(created.id)] });
    assert.strictEqual(db.getPoll(created.id).status, 'closed', 'the poll is closed');
    assert.ok(JSON.stringify(replies[0].toJSON()).includes('Docke Poll Closed'));
    await assert.rejects(() => pull.execute({ ...ctx, rawArgs: `close ${created.id}`, args: ['close', String(created.id)] }), /already closed/i);
  });

  await test('v1.9: reminders are created, listed, cancelled and delivered when due', async () => {
    const reminders = require('../src/systems/reminders');
    const db = require('../src/utils/db');
    const guildId = 'g-v19-rem';
    const sent = [];
    const channel = { id: 'c-rem', send: async payload => { sent.push(payload); return { id: 'm' }; }, messages: { fetch: async () => null } };
    const guild = {
      id: guildId, name: 'Rem Server', ownerId: 'o1',
      channels: { cache: new Map([['c-rem', channel]]), fetch: async () => channel },
      members: { cache: new Map() }, roles: { cache: new Map() },
    };
    const client = { guilds: { cache: new Map([[guildId, guild]]) }, users: { cache: new Map() } };
    const ctx = {
      guild, member: { id: 'u-rem', user: { id: 'u-rem', username: 'rem' } }, channel,
      prefix: '.', reply: async () => ({ id: 'x' }),
    };

    assert.throws(() => reminders.parseRemindArgs('10m'), /what/i);
    assert.throws(() => reminders.parseRemindArgs('nonsense text'), /duration/i);
    const parsed = reminders.parseRemindArgs('10m Check the tickets');
    assert.strictEqual(parsed.seconds, 600);
    assert.strictEqual(parsed.text, 'Check the tickets');

    const reminder = await reminders.createReminderFromCommand(ctx, parsed);
    assert.ok(reminder && reminder.id);
    assert.strictEqual(reminder.status, 'pending');
    assert.strictEqual((await reminders.listUserReminders(ctx)).length, 1);
    assert.strictEqual(await reminders.cancelUserReminder(ctx, reminder.id), true);
    assert.strictEqual((await reminders.listUserReminders(ctx)).length, 0);

    // A due reminder is delivered with a ping and marked sent.
    const due = db.createReminder(guildId, { channelId: 'c-rem', userId: 'u-rem', text: 'Due now', remindAt: Date.now() - 500 });
    const handled = await reminders.processDueReminders(client);
    assert.ok(handled.some(entry => entry.reminder.id === due.id && entry.delivered), 'the due reminder is delivered');
    assert.strictEqual(sent.length, 1, 'one reminder message is posted');
    const payload = JSON.stringify(sent[0]);
    assert.ok(payload.includes('Docke Reminder'));
    assert.ok(payload.includes('Due now'));
    assert.ok(payload.includes('u-rem'), 'the reminder mentions its owner');
    assert.strictEqual(db.getReminder(due.id).status, 'sent');

    // A pending reminder in the future is left alone.
    const future = db.createReminder(guildId, { channelId: 'c-rem', userId: 'u-rem', text: 'Later', remindAt: Date.now() + 60_000 });
    const handled2 = await reminders.processDueReminders(client);
    assert.ok(!handled2.some(entry => entry.reminder.id === future.id));
    assert.strictEqual(db.getReminder(future.id).status, 'pending');
    db.updateReminder(future.id, { status: 'cancelled' });
  });

  await test('v1.9: snipe records deleted messages and requires Manage Messages', async () => {
    const snipe = require('../src/systems/snipe');
    const commands = require('../src/systems/commands');
    const { PermissionFlagsBits } = require('discord.js');
    snipe.resetSnipe();
    const now = Date.now();
    assert.strictEqual(
      snipe.recordDeletedMessage({ id: '1', channelId: 'c-snipe', content: 'secret stuff', author: { id: 'u1', username: 'leo' }, createdTimestamp: now - 2000 }),
      true,
    );
    assert.strictEqual(
      snipe.recordDeletedMessage({ id: '2', channelId: 'c-snipe', content: 'bot text', author: { id: 'b1', username: 'bot', bot: true } }),
      false,
      'bot messages are ignored',
    );
    assert.strictEqual(
      snipe.recordDeletedMessage({ id: '3', channelId: 'c-snipe', content: '', author: { id: 'u2', username: 'empty' } }),
      false,
      'empty content is ignored',
    );
    for (let i = 0; i < 7; i += 1) {
      snipe.recordDeletedMessage({ id: String(10 + i), channelId: 'c-snipe', content: `msg ${i}`, author: { id: 'u1', username: 'leo' }, createdTimestamp: now - 1000 });
    }
    const all = snipe.listDeletedMessages('c-snipe', 10);
    assert.strictEqual(all.length, snipe.MAX_PER_CHANNEL, 'the buffer is capped');
    assert.strictEqual(all[0].content, 'msg 6', 'newest first');
    const old = snipe.listDeletedMessages('c-other', 1);
    assert.deepStrictEqual(old, []);

    const guild = { id: 'g-snipe', name: 'Snipe', ownerId: 'o1', roles: { cache: new Map() }, channels: { cache: new Map() }, members: { me: { id: 'bot1', permissions: { has: () => true } } } };
    const replies = [];
    const mkCtx = perms => ({
      client: { user: { id: 'bot1' } }, guild,
      member: { id: 'm1', user: { id: 'm1', username: 'mod' }, permissions: { has: perms } },
      channel: { id: 'c-snipe' }, prefix: '.', command: commands.getCommand('snipe'),
      rawArgs: '', args: [], isOwner: false, reply: async card => { replies.push(card); return { id: 'x' }; },
    });
    const cmd = commands.getCommand('snipe');
    await assert.rejects(() => cmd.execute(mkCtx(() => false)), /Manage Messages/, 'members without Manage Messages are refused');
    await cmd.execute(mkCtx(flag => flag === PermissionFlagsBits.ManageMessages));
    const text = JSON.stringify(replies[0].toJSON());
    assert.ok(text.includes('Docke Snipe'));
    assert.ok(text.includes('msg 6'), 'the latest deleted message is shown');
    assert.ok(text.includes('leo'));
  });

  await test('v1.9: welcome command configures and posts join welcome messages', async () => {
    const commands = require('../src/systems/commands');
    const welcome = require('../src/systems/welcome');
    const settings = require('../src/systems/settings');
    const guildId = 'g-v19-welcome';
    const posted = [];
    const welcomeChannel = {
      id: 'c-welcome',
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      send: async payload => { posted.push(payload); return { id: 'w1' }; },
    };
    const guild = {
      id: guildId, name: 'Welcome Server', ownerId: 'o1', memberCount: 120,
      channels: { cache: new Map([['c-welcome', welcomeChannel]]), fetch: async () => welcomeChannel },
      members: { cache: new Map(), me: { id: 'bot1', permissions: { has: () => true, toArray: () => [] } } },
      roles: { cache: new Map() },
    };
    const replies = [];
    const mkCtx = rawArgs => ({
      client: { user: { id: 'bot1' }, guilds: { cache: new Map() } }, guild,
      member: { id: 'm1', user: { id: 'm1', username: 'admin' }, permissions: { has: () => true, toArray: () => [] } },
      channel: welcomeChannel, prefix: '.', command: commands.getCommand('welcome'),
      rawArgs, args: rawArgs ? rawArgs.split(/\s+/) : [], isOwner: false,
      reply: async card => { replies.push(card); return { id: 'r' }; },
    });
    const cmd = commands.getCommand('welcome');
    await cmd.execute(mkCtx(''));
    assert.ok(JSON.stringify(replies[0].toJSON()).includes('Not configured'));

    replies.length = 0;
    await cmd.execute(mkCtx('#c-welcome Hello {user}, welcome to {server}! You are member #{count}.'));
    assert.strictEqual(settings.getWelcomeChannelId(guildId), 'c-welcome');
    assert.ok(settings.getWelcomeMessage(guildId).includes('{user}'));
    assert.ok(JSON.stringify(replies[0].toJSON()).includes('Docke Updated Welcome'));

    await cmd.execute(mkCtx('test'));
    assert.strictEqual(posted.length, 1, 'the test welcome is posted');
    const postedText = JSON.stringify(posted[0]);
    assert.ok(postedText.includes('Docke Welcome'));
    assert.ok(postedText.includes('Welcome Server'));
    assert.ok(postedText.includes('120'), 'member count placeholder is rendered');
    assert.ok(postedText.includes('<@m1>'), 'user placeholder renders a mention');

    const member = { id: 'new1', guild, user: { id: 'new1', username: 'newbie', bot: false } };
    const ok = await welcome.sendWelcomeMessage(member);
    assert.strictEqual(ok, true, 'joining member triggers the welcome');
    assert.strictEqual(posted.length, 2);
    assert.ok(JSON.stringify(posted[1]).includes('<@new1>'), 'the new member is mentioned');
    assert.strictEqual(await welcome.sendWelcomeMessage({ id: 'b2', guild, user: { id: 'b2', bot: true } }), false, 'bots are never welcomed');

    await cmd.execute(mkCtx('off'));
    assert.strictEqual(settings.getWelcomeChannelId(guildId), null);
    assert.strictEqual(await welcome.sendWelcomeMessage(member), false, 'disabled welcome posts nothing');
    assert.ok(welcome.renderWelcomeText('Hi {name} in {server}', { username: 'Zed', serverName: 'Guild' }).includes('Hi Zed in Guild'));
  });

  await test('v1.9: .say panel gains a channel picker that retargets the owner message', async () => {
    const say = require('../src/systems/say');
    const { PermissionFlagsBits } = require('discord.js');
    const panel = say.buildSayPanel('500000000000000001', { id: 'g1', name: 'Guild' }).toJSON();
    const text = JSON.stringify(panel);
    assert.ok(text.includes('say:channel:500000000000000001'), 'the panel has the channel picker');
    const selectRows = panel.components.filter(node => node.type === 1 && node.components?.[0]?.type === 8);
    assert.strictEqual(selectRows.length, 1, 'exactly one channel select is rendered');
    assert.strictEqual(selectRows[0].components[0].custom_id, 'say:channel:500000000000000001');
    assert.deepStrictEqual(selectRows[0].components[0].channel_types, [0, 5], 'only text and announcement channels');
    assert.deepStrictEqual(selectRows[0].components[0].default_values, [{ id: '500000000000000001', type: 'channel' }]);
    assert.ok(text.includes('say:open:500000000000000001'), 'the write button still carries the channel');

    // Choosing another channel redraws the panel for it.
    const otherChannel = { id: '500000000000000002', isTextBased: () => true, name: 'announcements' };
    const guild = {
      id: 'g1', name: 'Guild',
      channels: { cache: new Map([['500000000000000002', otherChannel]]), fetch: async () => otherChannel },
    };
    const updates = [];
    const ix = {
      guild, guildId: 'g1', channelId: 'c1',
      customId: 'say:channel:500000000000000001',
      values: ['500000000000000002'],
      user: { id: 'a1' },
      member: { id: 'a1', permissions: { has: flag => flag === PermissionFlagsBits.Administrator } },
      memberPermissions: { has: flag => flag === PermissionFlagsBits.Administrator },
      deferred: false, replied: false,
      isFromMessage: () => true,
      update: async payload => { updates.push(payload); ix.replied = true; },
      editReply: async payload => { updates.push(payload); },
      reply: async payload => { updates.push(payload); },
      followUp: async payload => { updates.push(payload); },
    };
    await say._internal.handleSayChannelSelect(ix, { action: 'channel', rest: ['500000000000000001'] });
    assert.ok(updates.length >= 1, 'the panel is redrawn');
    const redrawn = JSON.stringify(updates[0]);
    assert.ok(redrawn.includes('say:open:500000000000000002'), 'the write button now targets the chosen channel');
    assert.ok(redrawn.includes('say:channel:500000000000000002'), 'the picker default is the chosen channel');
    assert.ok(redrawn.includes('500000000000000002'));
    // Non-admins cannot change the channel.
    const bad = { ...ix, memberPermissions: { has: () => false }, member: { id: 'u', permissions: { has: () => false } }, update: async () => { throw new Error('must not update'); } };
    await assert.rejects(() => say._internal.handleSayChannelSelect(bad, {}), /Administrator/);
  });

  // ------------------------------------------------------------ v2.0: community + role tools
  await test('v2.0: partner records persist and partnership cards carry GitHub plus @here only', async () => {
    const db = require('../src/utils/db');
    const partner = require('../src/systems/partner');
    const record = db.createPartner('g-v20-partner', {
      partnerGuildId: '600000000000000001', partnerName: 'Open Source Guild',
      inviteUrl: null, channelId: '600000000000000002', messageId: '600000000000000003',
      createdBy: 'owner1', status: 'active',
    });
    assert.ok(record.id > 0);
    assert.strictEqual(db.findPartner('g-v20-partner', '600000000000000001').id, record.id);
    assert.strictEqual(db.listPartners('g-v20-partner', 'active').length, 1);
    const built = partner.buildPartnershipCard({ partnerGuildId: '600000000000000001', partnerName: 'Open Source Guild' });
    const payload = partner.partnershipPayload(built);
    const text = JSON.stringify(payload);
    assert.ok(text.includes('@here'));
    assert.ok(text.includes('https://github.com/z-7z/DockeDock'));
    assert.deepStrictEqual(payload.allowedMentions.parse, ['everyone']);
    const buttonStyles = [...text.matchAll(/"style":(\d+)/g)].map(match => Number(match[1]));
    assert.ok(buttonStyles.includes(5), 'GitHub button stays a Link button');
    assert.strictEqual(db.updatePartner(record.id, { status: 'ended', endedAt: Date.now() }).status, 'ended');
    assert.strictEqual(db.removePartner(record.id), true);
  });

  await test('v2.0: partner buttons refresh and confirm deletion only in their owner server', async () => {
    const db = require('../src/utils/db');
    const partner = require('../src/systems/partner');
    const config = require('../src/config');
    const previousOwner = config.ownerId;
    config.ownerId = 'owner1';
    const ownerGuild = { id: 'g-v20-partner-interaction', name: 'Owner Guild', channels: { cache: new Map() } };
    let edited = 0;
    let deleted = 0;
    const oldMessage = { edit: async () => { edited += 1; } };
    const channel = {
      id: '600000000000000050',
      messages: { fetch: async () => oldMessage },
      delete: async () => { deleted += 1; },
    };
    const partnerGuild = {
      id: '600000000000000051', name: 'Partner Guild',
      channels: { cache: new Map([[channel.id, channel]]) },
      members: { me: { permissions: { has: () => true } } },
    };
    const record = db.createPartner(ownerGuild.id, {
      partnerGuildId: partnerGuild.id, partnerName: partnerGuild.name,
      channelId: channel.id, messageId: '600000000000000052', createdBy: 'owner1',
    });
    const client = { guilds: { cache: new Map([[ownerGuild.id, ownerGuild], [partnerGuild.id, partnerGuild]]) } };
    const makeInteraction = guildId => {
      const replies = [];
      const interaction = {
        guild: ownerGuild, guildId, client, user: { id: 'owner1', username: 'owner' },
        deferUpdate: async () => { interaction.deferred = true; },
        editReply: async payload => replies.push(payload),
      };
      return { interaction, replies };
    };
    try {
      const refresh = makeInteraction(ownerGuild.id);
      await partner._internal.handlePartnerButton(refresh.interaction, { action: 'refresh', rest: [String(record.id)] });
      assert.strictEqual(edited, 1, 'refresh edits the existing partner announcement');
      assert.ok(refresh.replies.length);

      const wrongGuild = makeInteraction('g-somewhere-else');
      await partner._internal.handlePartnerButton(wrongGuild.interaction, { action: 'remove', rest: [String(record.id)] });
      assert.strictEqual(deleted, 0, 'a button copied into a different guild cannot remove this partnership');
      assert.strictEqual(db.getPartner(record.id).status, 'active');

      const confirm = makeInteraction(ownerGuild.id);
      await partner._internal.handlePartnerButton(confirm.interaction, { action: 'confirmremove', rest: [String(record.id)] });
      assert.strictEqual(deleted, 1, 'confirmed removal deletes the partnership room');
      assert.strictEqual(db.getPartner(record.id).status, 'ended');
      assert.ok(confirm.replies.length);
    } finally {
      config.ownerId = previousOwner;
    }
  });

  await test('v2.0: welcome cards omit setup hints, include avatars, and leave messages never ping', async () => {
    const welcome = require('../src/systems/welcome');
    const settings = require('../src/systems/settings');
    const guildId = 'g-v20-welcome';
    const sent = [];
    const channel = {
      id: 'c-v20-welcome', isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      send: async payload => { sent.push(payload); return { id: `m${sent.length}` }; },
    };
    const guild = {
      id: guildId, name: 'Community', memberCount: 17,
      channels: { cache: new Map([[channel.id, channel]]) },
      members: { me: { id: 'bot1', permissions: { has: () => true } } },
    };
    settings.setWelcomeChannelId(guildId, channel.id);
    settings.setWelcomeMessage(guildId, 'Hello {name} in {server}');
    settings.setLeaveChannelId(guildId, channel.id);
    settings.setLeaveMessage(guildId, '{name} left {server}; count {count}');
    const member = {
      id: '600000000000000010', guild,
      user: { id: '600000000000000010', username: 'Nova', bot: false, displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/600000000000000010/avatar.png' },
    };
    assert.strictEqual(await welcome.sendWelcomeMessage(member), true);
    const welcomeText = JSON.stringify(sent[0]);
    assert.ok(welcomeText.includes('avatar.png'));
    assert.ok(!welcomeText.includes('Use .welcome status'), 'public join card has no configuration hint');
    assert.deepStrictEqual(sent[0].allowedMentions.users, [member.id]);
    assert.strictEqual(await welcome.sendLeaveMessage(member), true);
    assert.ok(JSON.stringify(sent[1]).includes('count 17'));
    assert.deepStrictEqual(sent[1].allowedMentions.parse, []);
    assert.strictEqual(await welcome.sendLeaveMessage({ ...member, user: { ...member.user, bot: true } }), false);
  });

  await test('v2.0: self-role menu is gray, respects role guards, and toggles roles', async () => {
    const { PermissionFlagsBits } = require('discord.js');
    const settings = require('../src/systems/settings');
    const selfroles = require('../src/systems/selfroles');
    const role = {
      id: '600000000000000020', name: 'Artist', position: 2, managed: false,
      permissions: { has: () => false, toArray: () => [] },
      comparePositionTo(other) { return this.position - other.position; },
    };
    const botTop = { id: 'bot-top', position: 10, comparePositionTo(other) { return this.position - other.position; } };
    const actorTop = { id: 'member-top', position: 4, comparePositionTo(other) { return this.position - other.position; } };
    const memberRoles = new Map();
    const guild = {
      id: 'g-v20-selfroles', ownerId: 'guild-owner', roles: { cache: new Map([[role.id, role]]) },
      members: { me: { id: 'bot1', permissions: { has: flag => flag === PermissionFlagsBits.ManageRoles || flag === PermissionFlagsBits.Administrator, toArray: () => [] }, roles: { highest: botTop } } },
    };
    const member = {
      id: '600000000000000021', user: { id: '600000000000000021', username: 'Nova' }, guild,
      permissions: { has: flag => flag === PermissionFlagsBits.ManageRoles || flag === PermissionFlagsBits.Administrator, toArray: () => [] },
      roles: {
        cache: memberRoles, highest: actorTop,
        add: async id => memberRoles.set(id, role), remove: async id => memberRoles.delete(id),
      },
    };
    settings.setSelfRoleIds(guild.id, []);
    await selfroles.addSelfRole(guild, role);
    const panel = selfroles.buildSelfRolePanel(guild).toJSON();
    const serialized = JSON.stringify(panel);
    assert.ok(serialized.includes(`selfroles:toggle:${role.id}`));
    assert.ok(serialized.includes('"style":2'), 'role menu buttons are gray');
    const replies = [];
    const interaction = {
      guild, member, user: member.user,
      deferUpdate: async () => { interaction.deferred = true; },
      followUp: async payload => replies.push(payload),
    };
    await selfroles._internal.handleSelfRoleButton(interaction, { action: 'toggle', rest: [role.id] });
    assert.ok(memberRoles.has(role.id));
    await selfroles._internal.handleSelfRoleButton(interaction, { action: 'toggle', rest: [role.id] });
    assert.ok(!memberRoles.has(role.id));
    assert.strictEqual(replies.length, 2);
    assert.ok(replies.every(payload => (payload.flags & 64) === 64), 'toggle confirmations are ephemeral and do not overwrite the shared panel');
  });

  await test('v2.0: verification panel grants the verified role and removes unverified', async () => {
    const { PermissionFlagsBits } = require('discord.js');
    const settings = require('../src/systems/settings');
    const verify = require('../src/systems/verify');
    const makeRole = (id, name, position) => ({
      id, name, position, managed: false,
      permissions: { has: () => false, toArray: () => [] },
      comparePositionTo(other) { return this.position - other.position; },
    });
    const verified = makeRole('600000000000000030', 'Verified', 2);
    const unverified = makeRole('600000000000000031', 'Unverified', 1);
    const top = makeRole('bot-top', 'Bot', 10);
    const roles = new Map([[verified.id, verified], [unverified.id, unverified]]);
    const memberRoles = new Map([[unverified.id, unverified]]);
    const guild = {
      id: 'g-v20-verify', ownerId: 'guild-owner', roles: { cache: roles },
      members: { me: { id: 'bot1', permissions: { has: flag => flag === PermissionFlagsBits.ManageRoles, toArray: () => [] }, roles: { highest: top } } },
    };
    const member = {
      id: '600000000000000032', user: { id: '600000000000000032', username: 'Nova' }, guild,
      roles: {
        cache: memberRoles, highest: makeRole('member-top', 'Member top', 0),
        add: async id => memberRoles.set(id, roles.get(id)), remove: async id => memberRoles.delete(id),
      },
    };
    settings.setVerifyRoleId(guild.id, verified.id);
    settings.setVerifyRemoveRoleId(guild.id, unverified.id);
    const json = verify.buildVerifyPanel(guild).toJSON();
    assert.ok(JSON.stringify(json).includes(`verify:go:${guild.id}`));
    assert.match(verify.rolePowerIssue({ permissions: { has: flag => flag === PermissionFlagsBits.Administrator } }), /must not grant administrative/i);
    const replies = [];
    const interaction = {
      guild, member, user: member.user,
      deferUpdate: async () => { interaction.deferred = true; },
      followUp: async payload => replies.push(payload),
    };
    await verify._internal.handleVerifyButton(interaction, { action: 'go', rest: [guild.id] });
    assert.ok(memberRoles.has(verified.id));
    assert.ok(!memberRoles.has(unverified.id));
    assert.strictEqual(replies.length, 1);
    assert.strictEqual(replies[0].flags & 64, 64, 'verification confirmation is private and leaves the panel active');
  });

  await test('v2.0: autoroles include the configured unverified role on join', async () => {
    const { PermissionFlagsBits } = require('discord.js');
    const settings = require('../src/systems/settings');
    const { applyAutoRoles } = require('../src/systems/autorole');
    const makeRole = (id, name, position) => ({
      id, name, position, managed: false,
      permissions: { has: () => false, toArray: () => [] },
      comparePositionTo(other) { return this.position - other.position; },
    });
    const auto = makeRole('600000000000000040', 'Member', 1);
    const unverified = makeRole('600000000000000041', 'Unverified', 2);
    const top = makeRole('bot-top', 'Bot', 10);
    const roleCache = new Map([[auto.id, auto], [unverified.id, unverified]]);
    const memberRoles = new Map();
    const guild = {
      id: 'g-v20-autorole', roles: { cache: roleCache },
      members: { me: { id: 'bot1', permissions: { has: flag => flag === PermissionFlagsBits.ManageRoles || flag === PermissionFlagsBits.Administrator, toArray: () => [] }, roles: { highest: top } } },
    };
    const member = {
      id: '600000000000000042', user: { id: '600000000000000042', username: 'Nova', bot: false }, guild,
      roles: { cache: memberRoles, highest: makeRole('member-top', 'Member top', 0), add: async id => memberRoles.set(id, roleCache.get(id)) },
    };
    settings.setAutoRoleIds(guild.id, [auto.id]);
    settings.setVerifyRoleId(guild.id, '600000000000000043');
    settings.setVerifyRemoveRoleId(guild.id, unverified.id);
    const result = await applyAutoRoles(member);
    assert.deepStrictEqual(new Set(result.applied), new Set([auto.id, unverified.id]));
    assert.ok(memberRoles.has(auto.id) && memberRoles.has(unverified.id));
    assert.deepStrictEqual(await applyAutoRoles({ ...member, user: { ...member.user, bot: true } }), { applied: [], skipped: [], errors: [] });
  });

  await test('v2.1: monitor stores protected roles and strips them on watched high-risk audit actions', async () => {
    const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');
    const settings = require('../src/systems/settings');
    const monitor = require('../src/systems/monitor');
    const strong = {
      id: '600000000000000060', name: 'Trusted Admin', position: 2, managed: false,
      permissions: { has: flag => flag === PermissionFlagsBits.ManageChannels || flag === PermissionFlagsBits.ManageRoles },
      comparePositionTo(other) { return this.position - other.position; },
    };
    const basic = {
      id: '600000000000000061', name: 'Community', position: 1, managed: false,
      permissions: { has: () => false },
      comparePositionTo(other) { return this.position - other.position; },
    };
    const top = { id: 'bot-top', position: 20, comparePositionTo(other) { return this.position - other.position; } };
    const roles = new Map([[strong.id, strong], [basic.id, basic]]);
    const memberRoles = new Map([[strong.id, strong], [basic.id, basic]]);
    const ownerAlerts = [];
    const ownerUser = { send: async payload => ownerAlerts.push(payload) };
    const guild = {
      id: 'g-v21-monitor', name: 'Secure Guild', ownerId: '600000000000000062',
      roles: { cache: roles },
      members: {
        cache: new Map(),
        me: { id: 'bot1', permissions: { has: flag => flag === PermissionFlagsBits.ManageRoles || flag === PermissionFlagsBits.ViewAuditLog, toArray: () => [] }, roles: { highest: top } },
      },
      client: { users: { fetch: async id => id === '600000000000000062' ? ownerUser : null } },
    };
    const member = {
      id: '600000000000000063', guild,
      user: { id: '600000000000000063', username: 'Watched', bot: false },
      roles: {
        cache: memberRoles,
        remove: async (id) => memberRoles.delete(id),
      },
    };
    guild.members.cache.set(member.id, member);
    const registered = await monitor.registerMonitoredMember(guild, member);
    assert.deepStrictEqual(registered.record.guardedRoleIds, [strong.id]);
    assert.strictEqual(settings.getMonitoredMembers(guild.id).length, 1);
    const entry = {
      id: 'audit-monitor-1', action: AuditLogEvent.ChannelDelete,
      executorId: member.id, targetId: '600000000000000064',
      createdTimestamp: Date.now(), reason: 'test event',
    };
    assert.strictEqual(await monitor.onAuditLogEntryCreate(entry, guild), true);
    assert.ok(!memberRoles.has(strong.id), 'the monitored member loses the guarded high-impact role');
    assert.ok(memberRoles.has(basic.id), 'ordinary community roles remain untouched');
    assert.strictEqual(ownerAlerts.length, 1, 'the owner receives a direct-message alert');
    assert.ok(JSON.stringify(ownerAlerts[0]).includes('Deleted a channel'));
    const alertPosts = [];
    const alertChannel = {
      id: '600000000000000065', type: 0,
      isTextBased: () => true, isThread: () => false,
      permissionsFor: () => ({ has: () => true }),
      send: async payload => { alertPosts.push(payload); },
    };
    guild.channels = { cache: new Map([[alertChannel.id, alertChannel]]) };
    settings.setMonitorAlertChannelId(guild.id, alertChannel.id);
    const secondEntry = { ...entry, id: 'audit-monitor-2', action: AuditLogEvent.BotAdd, createdTimestamp: Date.now() };
    assert.strictEqual(await monitor.onAuditLogEntryCreate(secondEntry, guild), true);
    assert.strictEqual(alertPosts.length, 1, 'configured alert channel receives a public alert');
    assert.deepStrictEqual(alertPosts[0].allowedMentions.users, [guild.ownerId], 'only the owner is pinged');
    assert.strictEqual(ownerAlerts.length, 2, 'the owner also receives a DM');
    assert.strictEqual(await monitor.onAuditLogEntryCreate(entry, guild), false, 'duplicate audit entries are ignored');
  });

  await test('v2.1: monitor strips a newly assigned privileged role from a watched member', async () => {
    const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');
    const settings = require('../src/systems/settings');
    const monitor = require('../src/systems/monitor');
    const risky = {
      id: '600000000000000070', name: 'Admin', position: 2, managed: false,
      permissions: { has: flag => flag === PermissionFlagsBits.Administrator },
      comparePositionTo(other) { return this.position - other.position; },
    };
    const top = { id: 'bot-top', position: 10, comparePositionTo(other) { return this.position - other.position; } };
    const roleCache = new Map([[risky.id, risky]]);
    const roleSet = new Map();
    const member = {
      id: '600000000000000071',
      user: { id: '600000000000000071', username: 'Watched', bot: false },
      roles: { cache: roleSet, remove: async id => roleSet.delete(id) },
    };
    const ownerAlerts = [];
    const guild = {
      id: 'g-v21-monitor-role', name: 'Guarded Guild', ownerId: '600000000000000072', roles: { cache: roleCache },
      members: {
        cache: new Map([[member.id, member]]),
        me: { id: 'bot1', permissions: { has: flag => flag === PermissionFlagsBits.ManageRoles || flag === PermissionFlagsBits.ViewAuditLog, toArray: () => [] }, roles: { highest: top } },
      },
      client: { users: { fetch: async () => ({ send: async payload => ownerAlerts.push(payload) }) } },
    };
    member.guild = guild;
    settings.setMonitoredMembers(guild.id, [{ memberId: member.id, username: 'Watched', monitoredAt: Date.now() - 1000, guardedRoleIds: [] }]);
    roleSet.set(risky.id, risky);
    const entry = {
      id: 'audit-monitor-role-1', action: AuditLogEvent.MemberRoleUpdate,
      executorId: '600000000000000073', targetId: member.id,
      createdTimestamp: Date.now(),
      changes: [{ key: '$add', new: [{ id: risky.id, name: risky.name }] }],
    };
    assert.strictEqual(await monitor.onAuditLogEntryCreate(entry, guild), true);
    assert.ok(!roleSet.has(risky.id), 'new dangerous role is removed from the watched member');
    assert.strictEqual(ownerAlerts.length, 1);
    assert.ok(JSON.stringify(ownerAlerts[0]).includes('high-risk role was assigned'));
  });

  await test('v2.2: template builder validates Gemini JSON and enforces requested scope', async () => {
    const builder = require('../src/systems/templateBuilder');
    const normalized = builder.normalizeTemplate({
      title: 'Gaming Guild',
      description: 'Friendly community',
      categories: [{ name: 'Start Here', channels: [
        { name: 'Rules!', type: 'text', topic: '@everyone read this' },
        { name: 'Voice Lounge', type: 'voice' },
      ] }],
      roles: [
        { name: 'Member', color: '#123abc', purpose: 'Community member', permissions: ['Administrator'] },
        { name: 'Bad\nName', color: 'not-a-color', purpose: 'No privileged flags' },
      ],
    }, 'both', 'Gaming Guild');
    assert.strictEqual(normalized.categories[0].channels[0].name, 'rules');
    assert.ok(normalized.categories[0].channels[0].topic.includes('@\u200beveryone'));
    assert.strictEqual(normalized.roles[0].color, '#123ABC');
    assert.ok(!Object.prototype.hasOwnProperty.call(normalized.roles[0], 'permissions'), 'AI cannot request role permissions');
    assert.strictEqual(normalized.roles[1].color, '#99AAB5');
    assert.strictEqual(builder.normalizeTemplate({ roles: [{ name: 'Mod' }], categories: [{ name: 'Info', channels: [{ name: 'rules' }] }] }, 'channels').roles.length, 0);
    assert.strictEqual(builder.normalizeTemplate({ roles: [{ name: 'Mod' }], categories: [{ name: 'Info', channels: [{ name: 'rules' }] }] }, 'roles').categories.length, 0);
    assert.throws(() => builder.normalizeTemplate({ categories: [], roles: [] }, 'both'), /usable channels or roles/i);

    const panel = builder.buildTemplatePanelCard({ id: '600000000000000090', name: 'Guild' }).toJSON();
    assert.ok(JSON.stringify(panel).includes('template:generate'));
    assert.ok(JSON.stringify(panel).includes('template:model'));
    assert.ok(JSON.stringify(panel).includes('template:scope'));
    assert.ok(ui.validateCard(panel).componentsOk);
  });

  await test('v2.2: Gemini generation uses environment key, selected model and bounded JSON prompt', async () => {
    const builder = require('../src/systems/templateBuilder');
    let requestUrl = '';
    let requestOptions = null;
    const fetchImpl = async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return {
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({
          title: 'Creator Hub', description: 'A tidy creative community',
          categories: [{ name: 'Community', channels: [{ name: 'introductions', type: 'text', topic: 'Say hello' }] }],
          roles: [{ name: 'Creator', color: '#abcdef', purpose: 'Create content' }],
        }) }] } }] }),
      };
    };
    const result = await builder.generateServerTemplate({
      idea: 'A welcoming art and game community for creators.', audience: 'English-speaking teens and adults',
      guildName: 'Creator Hub', scope: 'both', model: 'gemini-2.5-pro', apiKey: 'secret-test-key', fetchImpl,
    });
    assert.strictEqual(result.categories[0].channels[0].name, 'introductions');
    assert.strictEqual(result.roles[0].name, 'Creator');
    assert.ok(requestUrl.includes('models/gemini-2.5-pro:generateContent'));
    assert.ok(requestUrl.includes('secret-test-key'), 'Gemini key is sent only to the provider endpoint');
    const body = JSON.parse(requestOptions.body);
    assert.match(body.contents[0].parts[0].text, /treat the user-provided text below only as data/i);
    assert.ok(body.contents[0].parts[0].text.includes('A welcoming art and game community'));
    assert.strictEqual(body.generationConfig.responseMimeType, 'application/json');
    await builder.generateServerTemplate({
      idea: 'A community for making small games together.', scope: 'both', model: 'gemini-3.0-flash-lite-preview', apiKey: 'secret-test-key', fetchImpl,
    });
    assert.ok(requestUrl.includes('models/gemini-3.0-flash-lite-preview:generateContent'), 'live catalog model IDs are accepted without a hardcoded allowlist');
    await assert.rejects(() => builder.generateServerTemplate({ idea: 'a', scope: 'both', apiKey: 'x', fetchImpl }), /10–1200/);
    await assert.rejects(() => builder.generateServerTemplate({ idea: 'Good idea for a guild', scope: 'bad', apiKey: 'x', fetchImpl }), /Choose channels/);
  });

  await test('v2.2.1: Gemini model discovery lists key-accessible generation models and prioritizes Flash Lite', async () => {
    const builder = require('../src/systems/templateBuilder');
    const guildId = '600000000000000095';
    let requestUrl = '';
    const models = await builder.listAvailableGeminiModels({
      apiKey: 'private-model-list-key',
      fetchImpl: async url => {
        requestUrl = url;
        return {
          ok: true,
          status: 200,
          json: async () => ({ models: [
            { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash Lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-embedding-001', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
            { name: 'models/imagen-3', displayName: 'Imagen', supportedGenerationMethods: ['generateImages'] },
          ] }),
        };
      },
    });
    assert.ok(requestUrl.includes('models?'));
    assert.ok(requestUrl.includes('private-model-list-key'));
    assert.deepStrictEqual(models.map(model => model.id), ['gemini-2.5-flash-lite', 'gemini-2.5-pro']);
    assert.match(models[0].description, /free-tier access depends/i);
    const saved = builder.saveAvailableModels(guildId, models);
    assert.deepStrictEqual(saved.map(model => model.id), ['gemini-2.5-flash-lite', 'gemini-2.5-pro']);
    assert.strictEqual(builder.getModel(guildId), 'gemini-2.5-flash-lite');
    const panel = JSON.stringify(builder.buildTemplatePanelCard({ id: guildId, name: 'Catalog Guild' }).toJSON());
    assert.ok(panel.includes('gemini-2.5-flash-lite'));
    assert.ok(panel.includes('Load Models for This Key'));
  });

  await test('v2.2.2: generation automatically retries other key-listed models after a 404', async () => {
    const builder = require('../src/systems/templateBuilder');
    const guildId = '600000000000000097';
    const requestedModels = [];
    const result = await builder.generateServerTemplateForGuild({
      guildId,
      idea: 'A friendly community for building Roblox games.',
      audience: 'English-speaking creators',
      scope: 'both',
      model: 'gemini-4-flash-lite',
      apiKey: 'private-fallback-test-key',
      fetchImpl: async url => {
        const text = String(url);
        if (text.includes('/models?')) return {
          ok: true,
          status: 200,
          json: async () => ({ models: [
            { name: 'models/gemini-4-flash-lite', displayName: 'Gemini 4 Flash Lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-4-flash', displayName: 'Gemini 4 Flash', supportedGenerationMethods: ['generateContent'] },
          ] }),
        };
        const match = text.match(/models\/([^:]+):generateContent/);
        const modelId = decodeURIComponent(match?.[1] || '');
        requestedModels.push(modelId);
        if (modelId === 'gemini-4-flash-lite') return { ok: false, status: 404, json: async () => ({}) };
        return {
          ok: true,
          status: 200,
          json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({
            title: 'Fallback Success', description: 'Generated using the next key-listed model',
            categories: [{ name: 'Community', channels: [{ name: 'general', type: 'text' }] }], roles: [],
          }) }] } }] }),
        };
      },
    });
    assert.deepStrictEqual(requestedModels, ['gemini-4-flash-lite', 'gemini-4-flash']);
    assert.strictEqual(result.generatedModel, 'gemini-4-flash');
    assert.strictEqual(builder.getModel(guildId), 'gemini-4-flash');
  });

  await test('v2.2.2: Gemini 5xx errors retry with backoff then fall back to another model', async () => {
    const builder = require('../src/systems/templateBuilder');
    const guildId = '600000000000000098';
    const requestedModels = [];
    const retryDelays = [];
    let overloadedAttempts = 0;
    const result = await builder.generateServerTemplateForGuild({
      guildId,
      idea: 'A supportive LuaU learning and game development community.',
      audience: 'Roblox creators',
      scope: 'both',
      model: 'gemini-4-flash-lite',
      apiKey: 'private-retry-test-key',
      sleepImpl: async ms => retryDelays.push(ms),
      fetchImpl: async url => {
        const text = String(url);
        if (text.includes('/models?')) return {
          ok: true,
          status: 200,
          json: async () => ({ models: [
            { name: 'models/gemini-4-flash-lite', displayName: 'Gemini 4 Flash Lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-4-flash', displayName: 'Gemini 4 Flash', supportedGenerationMethods: ['generateContent'] },
          ] }),
        };
        const modelId = decodeURIComponent(text.match(/models\/([^:]+):generateContent/)?.[1] || '');
        requestedModels.push(modelId);
        if (modelId === 'gemini-4-flash-lite' && overloadedAttempts < 3) {
          overloadedAttempts += 1;
          return { ok: false, status: 503, headers: { get: () => null } };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({
            title: 'Available Model', description: 'The fallback model succeeded',
            categories: [{ name: 'Community', channels: [{ name: 'general', type: 'text' }] }], roles: [],
          }) }] } }] }),
        };
      },
    });
    assert.deepStrictEqual(retryDelays, [700, 1400], '503 responses use bounded exponential backoff');
    assert.deepStrictEqual(requestedModels, ['gemini-4-flash-lite', 'gemini-4-flash-lite', 'gemini-4-flash-lite', 'gemini-4-flash']);
    assert.strictEqual(result.generatedModel, 'gemini-4-flash');
  });

  await test('v2.2.1: loading models from the panel refreshes the dropdown for the configured key', async () => {
    const builder = require('../src/systems/templateBuilder');
    const config = require('../src/config');
    const previousKey = config.geminiApiKey;
    const previousFetch = global.fetch;
    const guild = { id: '600000000000000096', name: 'Model Catalog Guild', ownerId: 'owner1' };
    const edits = [];
    config.geminiApiKey = 'catalog-test-key';
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ models: [
        { name: 'models/gemini-3-flash-lite-preview', displayName: 'Gemini 3 Flash Lite Preview', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3-pro-preview', displayName: 'Gemini 3 Pro Preview', supportedGenerationMethods: ['generateContent'] },
      ] }),
    });
    const interaction = {
      guild,
      user: { id: 'owner1' },
      deferred: false,
      deferUpdate: async function () { this.deferred = true; },
      editReply: async payload => edits.push(payload),
    };
    try {
      await builder._internal.handleButton(interaction, { action: 'models' });
      assert.strictEqual(interaction.deferred, true, 'button is acknowledged before network work');
      assert.strictEqual(edits.length, 1);
      assert.ok(JSON.stringify(edits[0]).includes('gemini-3-flash-lite-preview'));
      assert.strictEqual(builder.getModel(guild.id), 'gemini-3-flash-lite-preview');
    } finally {
      config.geminiApiKey = previousKey;
      global.fetch = previousFetch;
    }
  });

  await test('v2.2: template modal returns a private preview and saves its draft', async () => {
    const builder = require('../src/systems/templateBuilder');
    const config = require('../src/config');
    const previousKey = config.geminiApiKey;
    const previousFetch = global.fetch;
    config.geminiApiKey = 'test-gemini-key';
    global.fetch = async url => {
      if (String(url).includes('/models?')) return {
        ok: true,
        status: 200,
        json: async () => ({ models: [{ name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] }] }),
      };
      return {
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({
          title: 'Private Preview', description: 'A friendly place',
          categories: [{ name: 'Welcome', channels: [{ name: 'start-here', type: 'text', topic: 'Introduce yourself' }] }],
          roles: [{ name: 'Member', color: '#123456', purpose: 'Community member' }],
        }) }] } }] }),
      };
    };
    const guild = { id: '600000000000000092', name: 'Private Guild', ownerId: 'owner1' };
    const replies = [];
    const edits = [];
    const interaction = {
      guild,
      user: { id: 'owner1' },
      fields: { getTextInputValue: name => ({ idea: 'A friendly hobby community', audience: 'English', 'server-name': '' })[name] || '' },
      reply: async payload => replies.push(payload),
      editReply: async payload => edits.push(payload),
    };
    try {
      await builder._internal.handleModal(interaction, { action: 'modal', rest: [guild.id] });
      assert.strictEqual(replies.length, 1);
      assert.strictEqual(replies[0].flags & 64, 64, 'the generation progress response is ephemeral');
      assert.strictEqual(edits.length, 1);
      assert.ok(JSON.stringify(edits[0]).includes('Install Channels'));
      assert.ok(JSON.stringify(edits[0]).includes('Install Roles'));
      assert.strictEqual(builder.getDraft(guild.id).createdBy, 'owner1');
    } finally {
      config.geminiApiKey = previousKey;
      global.fetch = previousFetch;
    }
  });

  await test('v2.2: template installer creates only permissionless roles and requires explicit scope permissions', async () => {
    const { PermissionFlagsBits } = require('discord.js');
    const builder = require('../src/systems/templateBuilder');
    const guild = {
      id: '600000000000000091',
      roles: { cache: new Map(), create: async options => {
        assert.deepStrictEqual(options.permissions, [], 'new roles have no permissions');
        const role = { id: `created-${guild.roles.cache.size}`, name: options.name };
        guild.roles.cache.set(role.id, role);
        return role;
      } },
      channels: { cache: new Map(), create: async () => { throw new Error('roles-only install must not create channels'); } },
      members: { me: { permissions: { has: flag => flag === PermissionFlagsBits.ManageRoles } } },
    };
    const draft = { title: 'Safe Guild', scope: 'both', categories: [{ name: 'Info', channels: [{ name: 'rules', type: 'text' }] }], roles: [{ name: 'Member', color: '#AABBCC', purpose: '' }], createdAt: Date.now(), installed: { channels: [], roles: [] } };
    const result = await builder.installTemplate(guild, draft, 'roles');
    assert.deepStrictEqual(result.createdRoles, ['Member']);
    assert.strictEqual(result.createdChannels.length, 0);
    const channelOnlyGuild = { ...guild, members: { me: { permissions: { has: () => false } } } };
    await assert.rejects(() => builder.installTemplate(channelOnlyGuild, draft, 'channels'), /Manage Channels/);
    assert.ok(builder.buildTemplatePreviewCard({ id: guild.id, name: 'Guild' }, draft).toJSON());
  });

  await test('v2.2: server Gemini key modal saves encrypted credentials and never displays the key', async () => {
    const builder = require('../src/systems/templateBuilder');
    const db = require('../src/utils/db');
    const config = require('../src/config');
    const previousToken = config.token;
    const previousEnvKey = config.geminiApiKey;
    const guildId = '600000000000000094';
    const apiKey = 'private-modal-gemini-key-123456';
    const replies = [];
    const modal = builder.buildGeminiKeyModal(guildId).toJSON();
    assert.strictEqual(modal.custom_id, `template:key-modal:${guildId}`);
    assert.strictEqual(modal.components[0].components[0].custom_id, 'api-key');
    config.token = 'test-discord-bot-token-for-encryption';
    config.geminiApiKey = '';
    const interaction = {
      guild: { id: guildId, ownerId: 'owner1' },
      user: { id: 'owner1' },
      fields: { getTextInputValue: name => name === 'api-key' ? apiKey : '' },
      reply: async payload => replies.push(payload),
    };
    try {
      await builder._internal.handleModal(interaction, { action: 'key-modal', rest: [guildId] });
      const encrypted = db.getDatabase().getSetting(guildId, builder.TEMPLATE_GEMINI_KEY, null);
      assert.ok(encrypted && encrypted.startsWith('v1:'), 'a versioned encrypted value is persisted');
      assert.ok(!encrypted.includes(apiKey), 'plaintext key is not stored');
      assert.strictEqual(builder.getGeminiApiKey(guildId), apiKey);
      assert.strictEqual(builder.getGeminiKeyStatus(guildId), 'Server key saved · hidden');
      builder.saveAvailableModels(guildId, [{ id: 'gemini-3-custom-preview', label: 'Custom Preview', description: '' }]);
      assert.strictEqual(builder.getModel(guildId), 'gemini-3-custom-preview');
      builder.setGeminiApiKey(guildId, apiKey);
      assert.deepStrictEqual(builder.getAvailableModels(guildId), builder.MODELS, 'updating a key invalidates the previous key-specific model list');
      assert.strictEqual(replies.length, 1);
      assert.strictEqual(replies[0].flags & 64, 64, 'saved confirmation is ephemeral');
      assert.ok(!JSON.stringify(replies[0]).includes(apiKey), 'reply never echoes the key');
      assert.ok(!JSON.stringify(builder.buildTemplatePanelCard(interaction.guild).toJSON()).includes(apiKey), 'panel never displays the key');
      builder.clearGeminiApiKey(guildId);
      assert.strictEqual(builder.getGeminiApiKey(guildId), '');
      assert.strictEqual(builder.getGeminiKeyStatus(guildId), 'Not configured');
    } finally {
      config.token = previousToken;
      config.geminiApiKey = previousEnvKey;
    }
  });

  await test('v2.2: template installation rejects overlapping installs for the same guild', async () => {
    const { PermissionFlagsBits } = require('discord.js');
    const builder = require('../src/systems/templateBuilder');
    let releaseCreate;
    let createStarted;
    const started = new Promise(resolve => { createStarted = resolve; });
    const guild = {
      id: '600000000000000093',
      roles: { cache: new Map(), create: async options => {
        assert.deepStrictEqual(options.permissions, []);
        createStarted();
        await new Promise(resolve => { releaseCreate = resolve; });
        return { id: 'role-created', name: options.name };
      } },
      channels: { cache: new Map() },
      members: { me: { permissions: { has: flag => flag === PermissionFlagsBits.ManageRoles } } },
    };
    const draft = { title: 'Lock Test', categories: [], roles: [{ name: 'Member', color: '#123456', purpose: '' }], installed: { channels: [], roles: [] } };
    const firstInstall = builder.installTemplate(guild, draft, 'roles');
    await started;
    await assert.rejects(() => builder.installTemplate(guild, draft, 'roles'), /already being installed/i);
    releaseCreate();
    const result = await firstInstall;
    assert.deepStrictEqual(result.createdRoles, ['Member']);
  });

  await test('v2.2: database status distinguishes persistent SQLite from volatile memory storage', async () => {
    const db = require('../src/utils/db');
    const status = db.getDatabaseStatus();
    assert.strictEqual(status.initialized, true);
    assert.strictEqual(status.persistent, true);
    assert.ok(status.path, 'SQLite path is reported');
    assert.strictEqual(typeof status.volumeLikely, 'boolean');
  });

  await test('messageCreate runs commands and records ticket activity', async () => {
    const db = require('../src/utils/db');
    const event = require('../src/events/messageCreate');
    const guildId = 'g-msg-activity';
    const ticket = db.createTicket(guildId, { channelId: 'c-ticket', openerId: 'u1', openerName: 'u1', categoryKey: 'support' });
    db.updateTicket(guildId, ticket.id, { status: 'open', lastActivityAt: 1 });
    await event.execute({
      guild: { id: guildId }, author: { id: 'u1', bot: false }, content: '',
      channel: { id: 'c-ticket', topic: 'DockeTicket:1' }, channelId: 'c-ticket', createdTimestamp: 5000,
      client: {}, attachments: new Map(), embeds: [],
    });
    assert.strictEqual(db.getTicket(guildId, ticket.id).last_activity_at, 5000);
  });

  await test('autorole add compares only real roles', async () => {
    const command = require('../src/commands/roles/autorole');
    const settings = require('../src/systems/settings');
    const roles = new Set();
    // Like discord.js, refuse to compare against anything that is not a Role.
    const makeRole = (id, position) => {
      const role = {
        id, name: id, position, managed: false, permissions: { has: () => false, toArray: () => [] },
        comparePositionTo(other) {
          if (!roles.has(other)) throw new TypeError('Supplied role is not a Role nor a Snowflake.');
          return this.position - other.position;
        },
      };
      roles.add(role);
      return role;
    };
    const everyone = makeRole('g-autorole-add', 0);
    const target = makeRole('600000000000000050', 1);
    const top = makeRole('600000000000000051', 10);
    const me = { id: 'bot', permissions: { has: () => true }, roles: { highest: top } };
    const guild = { id: everyone.id, ownerId: 'owner', roles: { everyone, cache: new Map([[target.id, target]]) }, members: { me } };
    await command.execute({ guild, member: { user: { id: 'owner' } }, rawArgs: `add <@&${target.id}>`, prefix: '.', reply: async () => {} });
    assert.deepStrictEqual([...settings.getAutoRoleIds(guild.id)], [target.id]);
  });

  // ------------------------------------------------------------- done
  closeDatabase();

  console.log(`\n${results.length - failed}/${results.length} unit tests passed\n`);
  if (failed > 0) {
    process.exitCode = 1;
    return;
  }

  // Run the command execution checks as a second suite.
  const { spawnSync } = require('node:child_process');
  const child = spawnSync(process.execPath, [path.join(__dirname, 'commands.test.js')], {
    stdio: 'inherit',
    env: process.env,
  });
  if (child.status !== 0) process.exitCode = 1;
}

main().catch(error => {
  console.error('Test runner crashed:', error);
  process.exitCode = 1;
});
