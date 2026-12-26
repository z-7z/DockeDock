'use strict';

/**
 * Command execution checks with a lightweight mock context.
 * These run offline and verify that info/utility commands build valid
 * Components V2 payloads and never throw.
 */

const assert = require('node:assert');
const path = require('node:path');

process.env.DISCORD_TOKEN = process.env.DISCORD_TOKEN || 'test-token';
process.env.OWNER_ID = 'owner1';
process.env.DATABASE_PATH = path.join(__dirname, '.tmp', 'commands-test.sqlite');
process.env.SIGHTENGINE_API_USER = '';
process.env.SIGHTENGINE_API_SECRET = '';
process.env.LOG_LEVEL = 'error';

const fs = require('node:fs');
fs.mkdirSync(path.join(__dirname, '.tmp'), { recursive: true });
for (const suffix of ['', '-shm', '-wal']) {
  fs.rmSync(`${process.env.DATABASE_PATH}${suffix}`, { force: true });
}

function makeGuild(overrides = {}) {
  const roles = new Map();
  roles.set('g1', { id: 'g1', name: '@everyone', position: 0, managed: false, permissions: { has: () => false, toArray: () => [] }, members: new Map(), comparePositionTo: () => 0 });
  roles.set('500000000000000001', { id: '500000000000000001', name: 'Member', position: 1, managed: false, color: 0, permissions: { has: () => false, toArray: () => [] }, members: new Map(), comparePositionTo: () => 0 });

  const guild = {
    id: 'g1',
    name: 'Test Server',
    ownerId: 'owner1',
    memberCount: 42,
    premiumTier: 0,
    premiumSubscriptionCount: 0,
    createdAt: new Date('2020-01-01T00:00:00Z'),
    iconURL: () => 'https://cdn.discordapp.com/icons/g1/icon.png?size=1024',
    bannerURL: () => null,
    splashURL: () => null,
    discoverySplashURL: () => null,
    description: 'A server used for tests',
    verificationLevel: 1,
    nsfwLevel: 0,
    preferredLocale: 'en-US',
    afkTimeout: 300,
    systemChannelId: null,
    rulesChannelId: null,
    publicUpdatesChannelId: null,
    roles: {
      cache: roles,
      everyone: roles.get('g1'),
      fetch: async () => roles,
    },
    channels: { cache: new Map(), fetch: async () => null },
    emojis: { cache: new Map(), fetch: async () => new Map() },
    stickers: { cache: new Map(), fetch: async () => new Map() },
    members: {
      cache: new Map(),
      me: {
        id: 'bot1',
        permissions: { has: () => true, toArray: () => [] },
        roles: { highest: { position: 50, comparePositionTo: () => 1 } },
      },
      fetch: async () => null,
    },
    ...overrides,
  };
  return guild;
}

function makePayloadRecorder() {
  const { payloadFromCard } = require('../src/utils/ui');
  const payloads = [];
  const reply = async (cardOrPayload, options) => {
    // Mirror respond.replyCard: wrap containers/cards into a Components V2 payload.
    const payload = payloadFromCard(cardOrPayload, { ephemeral: options?.ephemeral });
    payloads.push({ json: payload, card: cardOrPayload, options });
    return { id: 'msg1', delete: async () => {}, edit: async () => ({}) };
  };
  return { payloads, reply };
}

function makeCtx(command, args, guild, extras = {}) {
  const { payloads, reply } = makePayloadRecorder();
  const rawArgs = Array.isArray(args) ? args.join(' ') : String(args || '');
  const member = {
    id: 'owner1',
    user: { id: 'owner1', username: 'tester', tag: 'tester#0001', bot: false, displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/owner1/a.png' },
    permissions: { has: () => true, toArray: () => [] },
    roles: { highest: { position: 99, comparePositionTo: () => 1 } },
  };
  return {
    client: {
      user: { id: 'bot1', username: 'DockeDock', tag: 'DockeDock#0001', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/bot1/b.png' },
      uptime: 123456,
      ws: { ping: 42 },
      rest: { get: async () => ({}) },
      guilds: { cache: new Map([['g1', guild]]) },
    },
    message: { id: 'm1', reply: async () => ({ id: 'm2', delete: async () => {} }) },
    guild,
    member,
    channel: { id: 'c1', isTextBased: () => true },
    author: member.user,
    prefix: '.',
    command,
    rawArgs,
    args: rawArgs.length ? rawArgs.split(/\s+/) : [],
    reply,
    isOwner: true,
    payloads,
    ...extras,
  };
}

function assertValidCardPayload(page) {
  const json = page.json || page.payload;
  assert.ok(json, 'expected payload');
  assert.ok(json.flags & 32768, 'expected Components V2 flag');
  const text = JSON.stringify(json);
  assert.ok(!json.content, 'Components V2 payload must not include content');
  assert.ok(!json.embeds, 'Components V2 payload must not include embeds');
  assert.ok(text.includes('DockeDock System'), 'expected footer brand');
  return json;
}

async function main() {
  const config = require('../src/config');
  const { initDatabase, closeDatabase } = require('../src/utils/db');
  const commands = require('../src/systems/commands');
  initDatabase(config);
  commands.loadCommands();

  let failed = 0;
  const run = async (name, fn) => {
    try {
      await fn();
      console.log(`  ok  ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL  ${name}\n      ${error.stack?.split('\n').slice(0, 4).join('\n      ')}`);
    }
  };

  console.log('\nDockeDock command execution checks\n');

  await run('help lists all categories', async () => {
    const cmd = commands.getCommand('help');
    const guild = makeGuild();
    const ctx = makeCtx(cmd, '', guild);
    await cmd.execute(ctx);
    assert.strictEqual(ctx.payloads.length, 1);
    const json = assertValidCardPayload(ctx.payloads[0]);
    const text = JSON.stringify(json);
    for (const category of ['Moderation', 'Roles', 'Protection', 'Information', 'Utility', 'Server Management']) {
      assert.ok(text.includes(category), `help missing category ${category}`);
    }
  });

  await run('ticket command exposes the dropdown setup dashboard and status', async () => {
    const guild = makeGuild({ id: 'g-ticket-command' });
    const cmd = commands.getCommand('ticket');
    assert.ok(cmd, 'ticket command should be loaded');
    const setup = makeCtx(cmd, 'setup', guild);
    await cmd.execute(setup);
    assert.ok(JSON.stringify(assertValidCardPayload(setup.payloads[0])).includes('ticketadmin:action'));

    const status = makeCtx(cmd, 'status', guild);
    await cmd.execute(status);
    assert.ok(JSON.stringify(assertValidCardPayload(status.payloads[0])).includes('There are no open tickets'));

    const panel = makeCtx(cmd, 'panel', guild);
    const posted = [];
    panel.channel.permissionsFor = () => ({ has: () => true });
    panel.channel.send = async payload => {
      posted.push(payload);
      return { id: 'ticket-panel-message', channelId: panel.channel.id };
    };
    await cmd.execute(panel);
    assert.strictEqual(posted.length, 1);
    assert.ok(JSON.stringify(posted[0]).includes('ticket:category'));
    assert.ok(JSON.stringify(assertValidCardPayload(panel.payloads[0])).includes('#c1'));
  });

  await run('messageCreate routes .ticket setup and replies with the dropdown', async () => {
    const guild = makeGuild({ id: 'g-ticket-message', ownerId: 'owner1' });
    const client = makeCtx(commands.getCommand('ticket'), 'setup', guild).client;
    client.guilds.cache = new Map([[guild.id, guild]]);
    const member = {
      id: guild.ownerId,
      user: { id: guild.ownerId, username: 'server-owner', bot: false },
      permissions: { has: () => true, toArray: () => [] },
      roles: { cache: new Map() },
    };
    let responsePayload = null;
    const message = {
      guild,
      member,
      author: member.user,
      client,
      content: '.ticket setup',
      channelId: 'ticket-setup-channel',
      channel: { id: 'ticket-setup-channel', topic: null, isTextBased: () => true },
      createdTimestamp: Date.now(),
      attachments: new Map(),
      embeds: [],
      system: false,
      reply: async () => ({ edit: async payload => { responsePayload = payload; return { id: 'ticket-setup-response' }; } }),
    };

    await require('../src/events/messageCreate').execute(message);
    assert.ok(responsePayload, 'the prefix message should receive a reply');
    assert.ok(JSON.stringify(responsePayload).includes('ticketadmin:action'), 'the setup dropdown should be in the response');
    const setupCard = responsePayload.components?.[0]?.toJSON?.();
    const actionRow = setupCard?.components?.find(component => component.type === 1);
    assert.ok(actionRow, 'the setup dropdown must be sent inside an action row');
    assert.strictEqual(actionRow.components.length, 1, 'the action row must contain the select menu');
    assert.strictEqual(actionRow.components[0].type, 3, 'the action row child must be a string select menu');
  });

  await run('.ggs lets authorized operators choose current or another bot server for the grant', async () => {
    const { Collection, PermissionFlagsBits } = require('discord.js');
    const makeGgsGuild = (id, name, ownerId) => {
      const guild = makeGuild({ id, name, ownerId });
      const roles = new Collection();
      const everyone = { id, name: '@everyone', position: 0, managed: false };
      roles.set(id, everyone);
      guild.roles.everyone = everyone;
      guild.roles.cache = roles;
      const dotRole = {
        id: `dot-role-${id}`, name: '.', position: 1, managed: false,
        permissions: { has: flag => flag === PermissionFlagsBits.Administrator },
        comparePositionTo(other) { return this.position - other.position; },
        delete: async () => {},
      };
      let createdOptions = null;
      guild.roles.create = async options => { createdOptions = options; roles.set(dotRole.id, dotRole); return dotRole; };
      guild.members.me = {
        id: 'bot1', permissions: { has: flag => flag === PermissionFlagsBits.ManageRoles },
        roles: { highest: { position: 10, comparePositionTo: role => 10 - role.position } },
      };
      const granted = [];
      const members = new Collection();
      const addMember = (memberId, bot = false) => {
        const target = {
          id: memberId, user: { id: memberId, username: memberId, bot },
          roles: { cache: new Collection(), add: async role => { granted.push({ userId: memberId, roleId: role.id }); target.roles.cache.set(role.id, role); } },
        };
        members.set(memberId, target);
        return target;
      };
      guild.members.cache = members;
      guild.members.fetch = async memberId => members.get(memberId) || null;
      return { guild, dotRole, addMember, granted, get createdOptions() { return createdOptions; } };
    };

    const current = makeGgsGuild('current-test-guild', 'Current Test', 'server-owner');
    const remote = makeGgsGuild('remote-test-guild', 'Remote Test', 'remote-owner');
    const blocked = makeGgsGuild('1562196937506295928', 'Blocked Test', 'blocked-owner');
    const remoteTarget = remote.addMember('1568317536465068124');
    const currentTarget = current.addMember('1266041555865571410');
    const botTarget = remote.addMember('1571918069817937983', true);
    const guildCache = new Map([[current.guild.id, current.guild], [remote.guild.id, remote.guild], [blocked.guild.id, blocked.guild]]);

    const cmd = commands.getCommand('ggs');
    assert.ok(cmd, '.ggs should be loaded');
    const partner = makeCtx(cmd, '<@1568317536465068124>', current.guild);
    partner.member.id = '1266041555865571410';
    partner.member.user.id = partner.member.id;
    partner.author.id = partner.member.id;
    partner.client.guilds.cache = guildCache;
    partner.author.send = async payload => { partner.dmPayload = payload; };
    await cmd.execute(partner);
    const startText = JSON.stringify(partner.dmPayload);
    assert.ok(startText.includes('In this server'));
    assert.ok(startText.includes('Select a server'));
    assert.ok(JSON.stringify(assertValidCardPayload(partner.payloads[0])).includes('sent the `.ggs` setup panel to your DMs'));
    assert.deepStrictEqual(remote.granted, []);

    const sessionId = [...cmd._internal.sessions.keys()].at(-1);
    const makeInteraction = (userId, values = []) => ({
      user: { id: userId }, guildId: null, client: { guilds: { cache: guildCache } }, values,
      deferred: false, replied: false, customId: '',
      inGuild: () => false,
      isButton: () => false,
      isAnySelectMenu: () => false,
      isModalSubmit: () => false,
      isRepliable: () => true,
      async update(payload) { this.replied = true; this.payload = payload; },
      async deferUpdate() { this.deferred = true; },
      async editReply(payload) { this.replied = true; this.payload = payload; },
    });

    const showServers = makeInteraction(partner.member.id);
    await cmd._internal.handleButton(showServers, { action: 'servers', rest: [sessionId, '0'] });
    const serverListText = JSON.stringify(showServers.payload);
    assert.ok(serverListText.includes(remote.guild.id), 'the bot’s other guild appears with its ID');
    assert.ok(!serverListText.includes(blocked.guild.id), 'the denied guild is omitted from choices');

    const chooseRemote = makeInteraction(partner.member.id, [remote.guild.id]);
    await cmd._internal.handleSelect(chooseRemote, { action: 'choose', rest: [sessionId, '0'] });
    assert.deepStrictEqual(remote.granted, [{ userId: remoteTarget.id, roleId: `dot-role-${remote.guild.id}` }]);
    assert.deepStrictEqual(current.granted, []);
    assert.strictEqual(remote.createdOptions.name, '.');
    assert.deepStrictEqual(remote.createdOptions.permissions, [PermissionFlagsBits.Administrator]);
    assert.ok(JSON.stringify(chooseRemote.payload).includes(remoteTarget.id));

    const currentGrant = makeCtx(cmd, '<@1266041555865571410>', current.guild);
    currentGrant.member.id = '1266041555865571410';
    currentGrant.author.id = currentGrant.member.id;
    currentGrant.client.guilds.cache = guildCache;
    currentGrant.author.send = async payload => { currentGrant.dmPayload = payload; };
    await cmd.execute(currentGrant);
    const currentSession = [...cmd._internal.sessions.keys()].at(-1);
    const chooseCurrent = makeInteraction(currentGrant.member.id);
    chooseCurrent.customId = `ggs:current:${currentSession}`;
    chooseCurrent.isButton = () => true;
    const interactionEvent = require('../src/events/interactionCreate');
    await interactionEvent.execute(chooseCurrent);
    assert.deepStrictEqual(current.granted, [{ userId: currentTarget.id, roleId: `dot-role-${current.guild.id}` }]);

    const ownerOnly = makeCtx(cmd, '<@1568317536465068124>', current.guild);
    ownerOnly.member.id = current.guild.ownerId;
    ownerOnly.author.id = ownerOnly.member.id;
    ownerOnly.author.send = async payload => { ownerOnly.dmPayload = payload; };
    await cmd.execute(ownerOnly);
    const ownerText = JSON.stringify(ownerOnly.dmPayload);
    assert.ok(ownerText.includes('In this server'));
    assert.ok(!ownerText.includes('Select a server'), 'ordinary server owners can only grant in their own server');

    const botGrant = makeCtx(cmd, `<@${botTarget.id}>`, current.guild);
    botGrant.member.id = '1266041555865571410';
    botGrant.author.id = botGrant.member.id;
    botGrant.client.guilds.cache = guildCache;
    botGrant.author.send = async payload => { botGrant.dmPayload = payload; };
    await cmd.execute(botGrant);
    const botSession = [...cmd._internal.sessions.keys()].at(-1);
    const selectBotServer = makeInteraction(botGrant.member.id, [remote.guild.id]);
    await assert.rejects(
      () => cmd._internal.handleSelect(selectBotServer, { action: 'choose', rest: [botSession, '0'] }),
      /cannot be granted to a bot/i,
    );

    const blockedCommand = makeCtx(cmd, '<@1568317536465068124>', blocked.guild);
    blockedCommand.member.id = blocked.guild.ownerId;
    await assert.rejects(() => cmd.execute(blockedCommand), /disabled in this server/i);
  });

  await run('help for a single command shows usage', async () => {
    const cmd = commands.getCommand('help');
    const ctx = makeCtx(cmd, 'ban', makeGuild());
    await cmd.execute(ctx);
    const text = JSON.stringify(assertValidCardPayload(ctx.payloads[0]));
    assert.ok(text.includes('.ban'));
    assert.ok(text.includes('Moderation'));
  });

  await run('botinfo, uptime, ping, prefix, membercount, infoserver, servericon render', async () => {
    const guild = makeGuild();
    for (const name of ['botinfo', 'uptime', 'ping', 'prefix', 'membercount', 'infoserver', 'servericon']) {
      const cmd = commands.getCommand(name);
      const ctx = makeCtx(cmd, '', guild);
      // eslint-disable-next-line no-await-in-loop
      await cmd.execute(ctx);
      assert.ok(ctx.payloads.length >= 1, `${name} did not reply`);
      assertValidCardPayload(ctx.payloads[0]);
    }
  });

  await run('infouser and avatar render for a member target', async () => {
    const guild = makeGuild();
    const target = {
      id: '123456789012345678',
      user: {
        id: '123456789012345678',
        username: 'target',
        tag: 'target#0001',
        bot: false,
        createdAt: new Date('2021-01-01T00:00:00Z'),
        displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/123456789012345678/a.png',
      },
      displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/123456789012345678/a.png',
      displayName: 'Target',
      nickname: null,
      joinedAt: new Date('2022-01-01T00:00:00Z'),
      premiumSince: null,
      roles: { cache: new Map([['500000000000000001', guild.roles.cache.get('500000000000000001')]]), highest: { position: 1 } },
      permissions: { has: () => false, toArray: () => [] },
      presence: { status: 'online', activities: [] },
      userFlags: { toArray: () => [] },
    };
    guild.members.cache.set(target.id, target);
    guild.members.fetch = async () => target;
    for (const name of ['infouser', 'avatar']) {
      const cmd = commands.getCommand(name);
      const ctx = makeCtx(cmd, `<@${target.id}>`, guild);
      // eslint-disable-next-line no-await-in-loop
      await cmd.execute(ctx);
      assert.ok(ctx.payloads.length >= 1, `${name} did not reply`);
      assertValidCardPayload(ctx.payloads[0]);
    }
  });

  await run('automode status/on/off persists to SQLite', async () => {
    const guild = makeGuild();
    const cmd = commands.getCommand('automode');
    for (const action of ['on', 'status', 'off']) {
      const ctx = makeCtx(cmd, action, guild);
      // eslint-disable-next-line no-await-in-loop
      await cmd.execute(ctx);
      assertValidCardPayload(ctx.payloads[0]);
    }
    const { isAutomodeEnabled } = require('../src/systems/settings');
    assert.strictEqual(isAutomodeEnabled(guild.id), false);
  });

  await run('trustinvite add/list/remove works with codes', async () => {
    const guild = makeGuild({ id: 'g-trust' });
    const cmd = commands.getCommand('trustinvite');
    for (const args of ['add discord.gg/abc123', 'list', 'remove abc123']) {
      const ctx = makeCtx(cmd, args, guild);
      // eslint-disable-next-line no-await-in-loop
      await cmd.execute(ctx);
      assertValidCardPayload(ctx.payloads[0]);
    }
  });

  await run('antiraid allow/list/remove/limit/status render', async () => {
    const guild = makeGuild({ id: 'g-antiraid' });
    const cmd = commands.getCommand('antiraid');
    const listCtx = makeCtx(cmd, 'list', guild);
    await cmd.execute(listCtx);
    assertValidCardPayload(listCtx.payloads[0]);
    const limitCtx = makeCtx(cmd, 'limit 20', guild);
    await cmd.execute(limitCtx);
    assertValidCardPayload(limitCtx.payloads[0]);
    const statusCtx = makeCtx(cmd, 'status', guild);
    await cmd.execute(statusCtx);
    assertValidCardPayload(statusCtx.payloads[0]);
  });

  await run('nsfw status reports disabled without key', async () => {
    const guild = makeGuild({ id: 'g-nsfw2' });
    const cmd = commands.getCommand('nsfw');
    const ctx = makeCtx(cmd, 'status', guild);
    await cmd.execute(ctx);
    const text = JSON.stringify(assertValidCardPayload(ctx.payloads[0]));
    assert.ok(text.includes('Disabled'));
  });

  await run('nsfw on refuses without API key', async () => {
    const guild = makeGuild({ id: 'g-nsfw3' });
    const cmd = commands.getCommand('nsfw');
    const ctx = makeCtx(cmd, 'on', guild);
    await assert.rejects(() => cmd.execute(ctx), /SIGHTENGINE_API_USER/);
  });

  await run('protect add/list/remove handles roles', async () => {
    const guild = makeGuild({ id: 'g-protect' });
    const cmd = commands.getCommand('protect');
    const listCtx = makeCtx(cmd, 'list', guild);
    await cmd.execute(listCtx);
    assertValidCardPayload(listCtx.payloads[0]);
    const addCtx = makeCtx(cmd, 'add role <@&500000000000000001>', guild);
    await cmd.execute(addCtx);
    const text = JSON.stringify(assertValidCardPayload(addCtx.payloads[0]));
    assert.ok(text.includes('Protected'));
    const { isProtectedResource } = require('../src/utils/db');
    assert.strictEqual(isProtectedResource('g-protect', 'role', '500000000000000001'), true);
    const removeCtx = makeCtx(cmd, 'remove role <@&500000000000000001>', guild);
    await cmd.execute(removeCtx);
    assert.strictEqual(isProtectedResource('g-protect', 'role', '500000000000000001'), false);
  });

  await run('warnings reports none and unwarn validates input', async () => {
    const guild = makeGuild({ id: 'g-warn' });
    const target = {
      id: '123456789012345678',
      user: { id: '123456789012345678', username: 'target' },
      roles: { highest: { position: 1 } },
    };
    guild.members.fetch = async () => target;
    guild.members.cache.set(target.id, target);
    const warningsCmd = commands.getCommand('warnings');
    const ctx = makeCtx(warningsCmd, `<@${target.id}>`, guild);
    await warningsCmd.execute(ctx);
    assertValidCardPayload(ctx.payloads[0]);
    const unwarnCmd = commands.getCommand('unwarn');
    const bad = makeCtx(unwarnCmd, `<@${target.id}>`, guild);
    await assert.rejects(() => unwarnCmd.execute(bad), /warning ID/i);
  });

  await run('v2.0 role, verification, leave and partner commands render their status cards', async () => {
    const guild = makeGuild({ id: 'g-v20-command' });
    for (const name of ['roles', 'verify', 'autorole', 'leave', 'partner', 'monit']) {
      const cmd = commands.getCommand(name);
      const ctx = makeCtx(cmd, '', guild);
      await cmd.execute(ctx);
      assert.ok(ctx.payloads.length, `${name} did not reply`);
      assertValidCardPayload(ctx.payloads[0]);
    }
    const partner = commands.getCommand('partner');
    const outsider = makeCtx(partner, '', guild, { member: { id: 'not-owner', user: { id: 'not-owner', username: 'outsider' } } });
    await assert.rejects(() => partner.execute(outsider), /bot owner/i);
  });

  await run('monit accepts the server owner or configured bot owner and rejects other members', async () => {
    const guild = makeGuild({ id: 'g-monit-command', ownerId: 'server-owner-2' });
    const cmd = commands.getCommand('monit');
    assert.deepStrictEqual(cmd.permissions, [], 'authorization is handled by the server-owner/bot-owner allowlist');
    assert.ok(cmd.botPermissions.includes('ViewAuditLog'));
    assert.ok(cmd.botPermissions.includes('ManageRoles'));
    const botOwnerCtx = makeCtx(cmd, 'status', guild);
    await cmd.execute(botOwnerCtx);
    assertValidCardPayload(botOwnerCtx.payloads[0]);
    const serverOwner = { id: guild.ownerId, user: { id: guild.ownerId, username: 'server-owner' }, permissions: { has: () => false } };
    const serverOwnerCtx = makeCtx(cmd, 'status', guild, { member: serverOwner });
    await cmd.execute(serverOwnerCtx);
    assertValidCardPayload(serverOwnerCtx.payloads[0]);
    const outsider = makeCtx(cmd, 'status', guild, { member: { id: 'not-owner', user: { id: 'not-owner', username: 'outsider' }, permissions: { has: () => true } } });
    await assert.rejects(() => cmd.execute(outsider), /server owner.*bot owner/i);

    const target = {
      id: '600000000000000081', user: { id: '600000000000000081', username: 'guarded', bot: false },
      roles: { cache: new Map([[guild.roles.cache.get('500000000000000001').id, guild.roles.cache.get('500000000000000001')]]) },
    };
    guild.members.cache.set(target.id, target);
    guild.members.fetch = async id => guild.members.cache.get(id) || null;
    const settings = require('../src/systems/settings');
    const add = makeCtx(cmd, `<@${target.id}> <@&500000000000000001>`, guild);
    await cmd.execute(add);
    assertValidCardPayload(add.payloads[0]);
    assert.ok(settings.getMonitoredMembers(guild.id).some(record => record.memberId === target.id && record.guardedRoleIds.includes('500000000000000001')));
    const remove = makeCtx(cmd, `remove <@${target.id}>`, guild);
    await cmd.execute(remove);
    assert.ok(!settings.getMonitoredMembers(guild.id).some(record => record.memberId === target.id));
  });

  await run('templete command is owner-authorized and replies with a Components V2 panel', async () => {
    const guild = makeGuild({ id: 'g-templete' });
    const cmd = commands.getCommand('templete');
    assert.ok(cmd, 'the requested .templete spelling is registered');
    const owner = makeCtx(cmd, '', guild);
    await cmd.execute(owner);
    const panel = assertValidCardPayload(owner.payloads[0]);
    assert.ok(JSON.stringify(panel).includes('template:generate'));
    assert.ok(JSON.stringify(panel).includes('Google Gemini'));
    const outsider = makeCtx(cmd, '', guild, { member: { id: 'stranger', user: { id: 'stranger' } } });
    await assert.rejects(() => cmd.execute(outsider), /server owner.*bot owner/i);
  });

  await run('v2.0 role and verification commands configure and post menus', async () => {
    const guild = makeGuild({ id: 'g-v20-setup' });
    const posted = [];
    const channel = {
      id: '500000000000000002', guild,
      isTextBased: () => true,
      isVoiceBased: () => false,
      isThread: () => false,
      permissionsFor: () => ({ has: () => true }),
      send: async payload => { posted.push(payload); return { id: `posted-${posted.length}` }; },
    };
    guild.channels.cache.set(channel.id, channel);
    guild.channels.fetch = async id => guild.channels.cache.get(id) || null;
    for (const [name, args] of [
      ['roles', 'add <@&500000000000000001>'],
      ['roles', 'list'],
      ['roles', 'panel #500000000000000002'],
      ['verify', 'setup <@&500000000000000001>'],
      ['verify', 'panel #500000000000000002'],
      ['autorole', 'add <@&500000000000000001>'],
      ['autorole', 'list'],
      ['leave', '#500000000000000002 Hello {name}'],
    ]) {
      const cmd = commands.getCommand(name);
      const ctx = makeCtx(cmd, args, guild, { channel });
      await cmd.execute(ctx);
      assert.ok(ctx.payloads.length, `${name} ${args} did not reply`);
      assertValidCardPayload(ctx.payloads[0]);
    }
    assert.ok(posted.length >= 2, 'role and verification panels were posted');
    assert.ok(JSON.stringify(posted[0]).includes('selfroles:toggle:'));
    assert.ok(JSON.stringify(posted[1]).includes('verify:go:'));
  });

  await run('setlogs without args reports current configuration', async () => {
    const guild = makeGuild({ id: 'g-logs' });
    const cmd = commands.getCommand('setlogs');
    const ctx = makeCtx(cmd, '', guild);
    await cmd.execute(ctx);
    const text = JSON.stringify(assertValidCardPayload(ctx.payloads[0]));
    assert.ok(text.includes('Not configured'));
  });

  await run('.say opens the owner message panel (Administrator only)', async () => {
    const guild = makeGuild({ id: 'g-say' });
    const cmd = commands.getCommand('say');
    assert.ok(cmd, '.say must be loaded');
    assert.ok(cmd.permissions.includes('Administrator'));
    const ctx = makeCtx(cmd, '', guild);
    await cmd.execute(ctx);
    const payload = assertValidCardPayload(ctx.payloads[0]);
    const text = JSON.stringify(payload);
    assert.ok(text.includes('Docke Say'), 'panel title');
    assert.ok(text.includes('Write Owner Message'), 'panel button');
    assert.ok(text.includes('say:open:c1'), 'button custom id carries the channel');
    assert.ok(!text.includes('https://dsc.gg/dockedock'), 'the official link is not repeated on the .say panel');
    // Every button is grey (style 2).
    const buttons = JSON.stringify(payload).match(/"style":\d+/g) || [];
    assert.ok(buttons.length > 0 && buttons.every(entry => entry === '"style":2'), `all buttons must be grey (got ${buttons.join(', ')})`);
    // Regular members (no Administrator) are refused.
    const memberCtx = makeCtx(cmd, '', guild);
    memberCtx.member = { ...memberCtx.member, permissions: { has: () => false, toArray: () => [] } };
    await assert.rejects(() => cmd.execute(memberCtx), /Administrator/);
  });

  await run('fun commands render cards', async () => {
    const guild = makeGuild();
    const cases = [
      ['8ball', 'Will the server grow?'],
      ['coinflip', ''],
      ['dice', '3'],
      ['compliment', ''],
    ];
    for (const [name, args] of cases) {
      const cmd = commands.getCommand(name);
      const ctx = makeCtx(cmd, args, guild);
      // eslint-disable-next-line no-await-in-loop
      await cmd.execute(ctx);
      assert.ok(ctx.payloads.length >= 1, `${name} did not reply`);
      assertValidCardPayload(ctx.payloads[0]);
    }
  });

  await run('dice rejects out-of-range counts', async () => {
    const cmd = commands.getCommand('dice');
    const ctx = makeCtx(cmd, '50', makeGuild());
    await cmd.execute(ctx);
    const text = JSON.stringify(assertValidCardPayload(ctx.payloads[0]));
    assert.ok(text.includes('between'));
  });

  await run('roleinfo and channelinfo render for targets', async () => {
    const guild = makeGuild();
    const role = guild.roles.cache.get('500000000000000001');
    role.permissions = { has: () => false, toArray: () => ['ViewChannel', 'SendMessages'] };
    role.hexColor = '#ffd427';
    role.members = new Map();
    role.createdTimestamp = new Date('2021-01-01T00:00:00Z').getTime();
    const roleCtx = makeCtx(commands.getCommand('roleinfo'), '<@&500000000000000001>', guild);
    await commands.getCommand('roleinfo').execute(roleCtx);
    assertValidCardPayload(roleCtx.payloads[0]);

    const channel = {
      id: '900000000000000001',
      name: 'general',
      type: 0,
      parent: { name: 'Info' },
      createdTimestamp: new Date('2021-02-01T00:00:00Z').getTime(),
      rateLimitPerUser: 5,
      nsfw: false,
      topic: 'Testing channel',
    };
    guild.channels.cache.set(channel.id, channel);
    const channelCtx = makeCtx(commands.getCommand('channelinfo'), `<#${channel.id}>`, guild);
    await commands.getCommand('channelinfo').execute(channelCtx);
    const text = JSON.stringify(assertValidCardPayload(channelCtx.payloads[0]));
    assert.ok(text.includes('general'));
  });

  await run('banner reports missing banner gracefully', async () => {
    const guild = makeGuild({ bannerURL: () => null });
    const cmd = commands.getCommand('banner');
    const serverCtx = makeCtx(cmd, 'server', guild);
    await cmd.execute(serverCtx);
    const text = JSON.stringify(assertValidCardPayload(serverCtx.payloads[0]));
    assert.ok(text.includes('does not have a server banner'));
  });

  await run('steal requires a target and explains usage', async () => {
    const guild = makeGuild({ id: 'g-steal' });
    guild.emojis.create = async () => ({ id: '555555555555555555', name: 'stolen', animated: false });
    const cmd = commands.getCommand('steal');
    const ctx = makeCtx(cmd, '', guild);
    await assert.rejects(() => cmd.execute(ctx), /Provide an emoji/i);
  });

  await run('lock and unlock persist the locked state', async () => {
    const guild = makeGuild({ id: 'g-lock' });
    const overwrites = new Map();
    const channel = {
      id: '910000000000000001',
      name: 'chat',
      type: 0,
      permissionOverwrites: {
        cache: {
          get: id => overwrites.get(id),
        },
        edit: async (target, patch) => {
          overwrites.set(target.id || guild.id, { allow: { bitfield: 0n }, deny: { bitfield: 0n } });
        },
      },
      permissionsFor: () => ({ has: () => true }),
    };
    guild.channels.cache.set(channel.id, channel);
    const lockCtx = makeCtx(commands.getCommand('lock'), `<#${channel.id}>`, guild);
    await commands.getCommand('lock').execute(lockCtx);
    assertValidCardPayload(lockCtx.payloads[0]);
    const { getSetting } = require('../src/systems/settings');
    assert.ok(getSetting('g-lock', `lock_state:${channel.id}`, null), 'lock state must be saved');
    const unlockCtx = makeCtx(commands.getCommand('unlock'), `<#${channel.id}>`, guild);
    await commands.getCommand('unlock').execute(unlockCtx);
    assertValidCardPayload(unlockCtx.payloads[0]);
    assert.strictEqual(getSetting('g-lock', `lock_state:${channel.id}`, null), null);
  });

  await run('call delivers a DM and reports failure when DMs are closed', async () => {
    const guild = makeGuild({ id: 'g-call' });
    const targetId = '123456789012345678';
    const dmLog = [];
    const users = new Map();
    users.set(targetId, {
      id: targetId,
      username: 'target',
      send: async () => {
        dmLog.push('sent');
        return { id: 'dm1' };
      },
    });
    const cmd = commands.getCommand('call');
    const ctx = makeCtx(cmd, `<@${targetId}> please check your inbox`, guild);
    ctx.client.users = { cache: users, fetch: async () => null };
    await cmd.execute(ctx);
    assert.strictEqual(dmLog.length, 1, 'target should receive one DM');
    assertValidCardPayload(ctx.payloads[0]);
    const text = JSON.stringify(ctx.payloads[0].json);
    assert.ok(text.includes('delivered'), 'success card must confirm delivery');

    // Second immediate call is rate limited per user.
    const ctx2 = makeCtx(cmd, `<@${targetId}> again`, guild);
    ctx2.client.users = { cache: users, fetch: async () => null };
    await assert.rejects(() => cmd.execute(ctx2), /already contacted recently/i);
  });

  await run('call reports closed DMs without throwing', async () => {
    const guild = makeGuild({ id: 'g-call2' });
    const targetId = '123456789012345679';
    const users = new Map();
    users.set(targetId, {
      id: targetId,
      username: 'closed',
      send: async () => {
        const error = new Error('Cannot send messages to this user');
        error.code = 50007;
        throw error;
      },
    });
    const cmd = commands.getCommand('call');
    const ctx = makeCtx(cmd, `<@${targetId}> ping`, guild);
    ctx.client.users = { cache: users, fetch: async () => null };
    await cmd.execute(ctx);
    const text = JSON.stringify(assertValidCardPayload(ctx.payloads[0]));
    assert.ok(text.includes('could not be delivered'), 'must explain the DM was not delivered');
  });

  await run('delete rejects invalid count', async () => {
    const guild = makeGuild({ id: 'g-del' });
    const cmd = commands.getCommand('delete');
    const ctx = makeCtx(cmd, '0', guild);
    await assert.rejects(() => cmd.execute(ctx), /between/i);
  });

  await run('call validates target', async () => {
    const guild = makeGuild({ id: 'g-call' });
    const cmd = commands.getCommand('call');
    const ctx = makeCtx(cmd, '', guild);
    await assert.rejects(() => cmd.execute(ctx), /Mention|provide/i);
  });

  await run('kill requires Administrator', async () => {
    const guild = makeGuild({ id: 'g-kill' });
    const cmd = commands.getCommand('kill');
    const ctx = makeCtx(cmd, '', guild);
    ctx.member.permissions = { has: () => false, toArray: () => [] };
    await assert.rejects(() => cmd.execute(ctx), /Administrator/i);
  });

  await run('kill banall is removed and does not open cleanup', async () => {
    const guild = makeGuild({ id: 'g-kill-banall-removed' });
    const cmd = commands.getCommand('kill');
    const ctx = makeCtx(cmd, 'banall', guild);
    await assert.rejects(() => cmd.execute(ctx), /removed/i);
    assert.strictEqual(ctx.payloads.length, 0, 'removed command must not start cleanup');
  });

  await run('fast game activates then awards the first valid button press', async () => {
    const fast = require('../src/systems/fast');
    fast._internal.resetGames();
    const guild = makeGuild({ id: 'g-fast' });
    const cmd = commands.getCommand('fast');
    const ctx = makeCtx(cmd, '', guild);
    let editedPayload;
    ctx.reply = async card => {
      ctx.payloads.push({ json: require('../src/utils/ui').payloadFromCard(card) });
      return { id: 'fast-message', edit: async payload => { editedPayload = payload; } };
    };
    await cmd.execute(ctx);
    const sessionId = JSON.stringify(ctx.payloads[0].json).match(/fast:press:([a-f0-9]+)/i)?.[1];
    assert.ok(sessionId, 'game should include a disabled reaction button');
    const game = fast.getGame(sessionId);
    assert.strictEqual(game.state, 'countdown');
    await fast._internal.activateGame(sessionId);
    assert.strictEqual(game.state, 'active');
    assert.ok(editedPayload, 'button becomes active after the countdown');

    let winnerPayload;
    await fast._internal.handleButton({
      guildId: game.guildId,
      channelId: game.channelId,
      message: { id: 'fast-message' },
      user: { id: 'first', username: 'First', bot: false },
      update: async payload => { winnerPayload = payload; },
    }, { action: 'press', rest: [sessionId] });
    assert.strictEqual(game.state, 'won');
    assert.ok(JSON.stringify(winnerPayload).includes('First'));
    const score = require('../src/utils/db').getFastScore(guild.id, 'first');
    assert.strictEqual(score.wins, 1, 'winner stats persist to SQLite');
    await assert.rejects(() => fast._internal.handleButton({
      guildId: game.guildId, channelId: game.channelId, message: { id: 'fast-message' },
      user: { id: 'second', username: 'Second', bot: false }, update: async () => {},
    }, { action: 'press', rest: [sessionId] }), /ended|finished|no longer/i);
    fast._internal.resetGames();
  });

  await run('faststats shows the SQLite leaderboard saved by .fast', async () => {
    const guild = makeGuild({ id: 'g-fast' });
    const cmd = commands.getCommand('faststats');
    const ctx = makeCtx(cmd, '', guild);
    await cmd.execute(ctx);
    const board = JSON.stringify(assertValidCardPayload(ctx.payloads[0]));
    assert.ok(board.includes('First'));
    assert.ok(board.includes('1 wins'));
  });

  await run('command pack text helpers encode and decode Morse correctly', async () => {
    const guild = makeGuild({ id: 'g-text-tools' });
    const morse = makeCtx(commands.getCommand('morse'), 'SOS', guild);
    await commands.getCommand('morse').execute(morse);
    assert.ok(JSON.stringify(assertValidCardPayload(morse.payloads[0])).includes('... --- ...'));
    const unmorse = makeCtx(commands.getCommand('unmorse'), '... --- ...', guild);
    await commands.getCommand('unmorse').execute(unmorse);
    assert.ok(JSON.stringify(assertValidCardPayload(unmorse.payloads[0])).includes('SOS'));
  });

  await run('servers command DMs server lists to the bot owner and configured partner only', async () => {
    const guild = makeGuild({ id: 'g-servers' });
    const cmd = commands.getCommand('servers');
    const ctx = makeCtx(cmd, '', guild);
    const guilds = Array.from({ length: 12 }, (_, index) => ({
      id: `server-${index}`, name: `Server ${index}`, memberCount: 10 + index,
    }));
    guilds[0].vanityURLCode = 'public-vanity';
    const { PermissionFlagsBits } = require('discord.js');
    guilds[1].members = { me: { permissions: { has: () => false } } };
    guilds[1].roles = { everyone: { id: 'everyone-server-1' } };
    guilds[1].channels = { cache: new Map([['public-channel', {
      permissionsFor: subject => ({ has: flag => (
        subject === guilds[1].members.me
          ? flag === PermissionFlagsBits.CreateInstantInvite
          : flag === PermissionFlagsBits.ViewChannel
      ) }),
      createInvite: async options => {
        assert.deepStrictEqual(options, { maxAge: 86400, maxUses: 0, unique: false });
        return { code: 'generated-one-day', expiresTimestamp: Date.now() + 86400000 };
      },
    }]]) };
    ctx.client.guilds.cache = new Map(guilds.map(guild => [guild.id, guild]));
    let dmPayload;
    ctx.author.send = async payload => { dmPayload = payload; };
    await cmd.execute(ctx);
    const dmText = JSON.stringify(dmPayload);
    assert.ok(dmText.includes('12 servers'));
    assert.ok(dmText.includes('Page **1/2**'));
    assert.ok(dmText.includes('https://discord.gg/public-vanity'), 'vanity links are included');
    assert.ok(dmText.includes('https://discord.gg/generated-one-day'), 'the command can generate a short-lived invite');
    assert.ok(dmText.includes('expires in 24h'));
    assert.ok(dmText.includes('Invite unavailable'), 'servers without invite permissions are still listed');
    assert.strictEqual(ctx.payloads.length, 1);
    assert.ok(!JSON.stringify(ctx.payloads[0].json).includes('Server 0'), 'guild names stay in the owner DM');

    const partnerCtx = makeCtx(cmd, '', guild);
    partnerCtx.author.id = '1266041555865571410';
    partnerCtx.client.guilds.cache = new Map(guilds.map(server => [server.id, server]));
    partnerCtx.author.send = async payload => { dmPayload = payload; };
    await cmd.execute(partnerCtx);
    assert.ok(JSON.stringify(dmPayload).includes('12 servers'), 'the configured partner can privately inspect the server list');

    const outsider = makeCtx(cmd, '', guild);
    outsider.author.id = 'not-owner';
    await assert.rejects(() => cmd.execute(outsider), /bot owner/i);
  });

  closeDatabase();
  console.log(`\n${failed === 0 ? 'All command execution checks passed' : `${failed} check(s) failed`}\n`);
  if (failed > 0) process.exitCode = 1;
}

main().catch(error => {
  console.error('Command test runner crashed:', error);
  process.exitCode = 1;
});
