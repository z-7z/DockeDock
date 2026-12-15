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

  await test('bulletList truncates long lists cleanly', async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `item number ${i}`);
    const out = ui.bulletList(lines, { maxChars: 400 });
    assert.ok(out.length <= 420);
    assert.ok(/\.\.\. and \d+ more/.test(out));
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
    const expected = [
      'ban', 'kick', 'warn', 'warnings', 'unwarn', 'timeout', 'delete',
      'softban', 'unban', 'slowmode', 'lock', 'unlock', 'nick', 'clearwarns',
      'steal', 'automode', 'nsfw', 'role', 'unrole', 'mange-r',
      'infouser', 'infoserver', 'avatar', 'servericon', 'membercount', 'botinfo', 'uptime', 'ping', 'prefix',
      'roleinfo', 'channelinfo', 'banner',
      'antiraid', 'call', 'kill', 'setlogs', 'help', 'protect', 'trustinvite',
      '8ball', 'coinflip', 'dice', 'compliment',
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
    assert.ok(categories.get('Protection').length >= 3);
    assert.ok(categories.get('Fun').length >= 4);
  });

  await test('all command cards share the unified Docke yellow accent', async () => {
    const types = ['success', 'error', 'warning', 'info', 'neutral'];
    const colors = new Set();
    for (const type of types) {
      const json = ui.card({ type, title: 'T', body: 'B' }).toJSON();
      assert.strictEqual(json.accent_color, 0xffd427, `${type} card must use the brand yellow`);
      colors.add(json.accent_color);
    }
    assert.strictEqual(colors.size, 1, 'every card type must share one accent color');
    const colorless = ui.card({ type: 'info', title: 'T', body: 'B', accentColor: false }).toJSON();
    assert.strictEqual(colorless.accent_color, undefined, 'accentColor:false must produce a colorless container');
  });

  await test('card footer carries the version label and the title uses the Docke emoji once', async () => {
    const json = ui.card({ type: 'info', title: 'Docke Help', body: 'Body', timestamp: true }).toJSON();
    const text = JSON.stringify(json);
    assert.ok(text.includes('DockeDock System'), 'footer brand missing');
    assert.ok(text.includes('Docke v1.1'), 'version label missing from footer');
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

  await test('presence rotates between "Docke Working In Your Job" and the server count', async () => {
    const presence = require('../src/systems/presence');
    presence._internal.reset();
    const sent = [];
    const client = {
      user: { setPresence: data => sent.push(data) },
      guilds: { cache: new Map([['a', {}], ['b', {}], ['c', {}]]) },
    };
    presence.setClient(client);
    presence._internal.setIdleIndex(0);
    assert.strictEqual(presence.idleText(), 'Docke Working In Your Job');
    presence._internal.setIdleIndex(1);
    assert.strictEqual(presence.idleText(), 'Docke Run In: 3');
    presence.restoreIdlePresence();
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].activities[0].state, 'Docke Run In: 3');
    assert.strictEqual(sent[0].activities[0].name, 'Custom Status');
    assert.strictEqual(sent[0].activities[0].type, 4);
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
    assert.deepStrictEqual(states, ['Docke Working In Your Job', 'Docke Run In: 1']);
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
    assert.ok(JSON.stringify(sent[0].edits[0]).includes('Docke Finished'));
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
