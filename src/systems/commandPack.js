'use strict';

/** A set of small, real utility commands that share a consistent card style. */
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { UserError, friendlyDiscordError } = require('../utils/errors');
const { card, escapeText, kvLines, payloadFromCard } = require('../utils/ui');
const { extractUserTarget, extractChannelTarget, parseCount } = require('../utils/parse');
const { resolveMember, resolveUser, hasPermission } = require('../utils/discord');
const { fullTimestamp, relativeTimestamp } = require('../utils/time');

function reply(ctx, title, body, type = 'info') {
  return ctx.reply(card({ type, title, body, iconGuild: ctx.guild?.id, timestamp: true }));
}

function cachedMembers(guild) {
  return [...(guild?.members?.cache?.values?.() || [])];
}

function requireText(value, usage, maxLength = 1500) {
  const text = String(value || '').trim();
  if (!text) throw new UserError(`Give me some text.\n\n**Usage**\n\`${usage}\``);
  if (text.length > maxLength) throw new UserError(`Keep the text under **${maxLength} characters**.`);
  return text;
}

async function resolveTarget(ctx, allowDefault = true) {
  const { id } = extractUserTarget(ctx.rawArgs, ctx.guild);
  const userId = id || (allowDefault ? ctx.author.id : null);
  if (!userId) throw new UserError('Mention a user or provide their ID.');
  const member = await resolveMember(ctx.guild, userId);
  const user = member?.user || await resolveUser(ctx.client, userId);
  if (!user) throw new UserError('That user could not be found.');
  return { member, user };
}

const COMMAND_DEFS = {
  accountage: {
    category: 'Information', description: 'Show when your Discord account or another user account was created.', usage: '.accountage [@user]',
    async execute(ctx) {
      const { user } = await resolveTarget(ctx);
      await reply(ctx, 'Docke Account Age', `**${escapeText(user.username, 80)}**\nCreated: ${fullTimestamp(user.createdTimestamp)} (${relativeTimestamp(user.createdTimestamp)})\nUser ID: \`${user.id}\``);
    },
  },
  joined: {
    category: 'Information', description: 'Show when a member joined this server.', usage: '.joined [@user]',
    async execute(ctx) {
      const { member, user } = await resolveTarget(ctx);
      if (!member?.joinedTimestamp) throw new UserError('That user is not currently in this server.');
      await reply(ctx, 'Docke Member Join Date', `**${escapeText(member.displayName || user.username, 80)}** joined ${fullTimestamp(member.joinedTimestamp)} (${relativeTimestamp(member.joinedTimestamp)}).`);
    },
  },
  servercreated: {
    category: 'Information', description: 'Show this server’s creation date.', usage: '.servercreated',
    async execute(ctx) {
      const created = ctx.guild.createdTimestamp;
      await reply(ctx, 'Docke Server Created', `**${escapeText(ctx.guild.name, 100)}** was created ${fullTimestamp(created)} (${relativeTimestamp(created)}).`);
    },
  },
  serverowner: {
    category: 'Information', description: 'Show this server’s owner.', usage: '.serverowner',
    async execute(ctx) {
      let owner = null;
      try { owner = await ctx.guild.fetchOwner(); } catch { /* use ID fallback */ }
      const name = owner?.user?.username ? escapeText(owner.user.username, 80) : 'Server owner';
      await reply(ctx, 'Docke Server Owner', `**${name}**\nUser ID: \`${ctx.guild.ownerId}\``);
    },
  },
  serverid: {
    category: 'Information', description: 'Show this server’s ID and its Discord channel link.', usage: '.serverid',
    async execute(ctx) {
      await reply(ctx, 'Docke Server ID', `**${escapeText(ctx.guild.name, 100)}**\nID: \`${ctx.guild.id}\`\n[Open server](https://discord.com/channels/${ctx.guild.id})`);
    },
  },
  channelcount: {
    category: 'Information', description: 'Count cached text, voice, category and other channels.', usage: '.channelcount',
    async execute(ctx) {
      const channels = [...ctx.guild.channels.cache.values()];
      const text = channels.filter(ch => [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia].includes(ch.type)).length;
      const voice = channels.filter(ch => [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(ch.type)).length;
      const categories = channels.filter(ch => ch.type === ChannelType.GuildCategory).length;
      await ctx.reply(card({ type: 'info', title: 'Docke Channel Counts', icon: 'info', iconGuild: ctx.guild.id, body: kvLines([
        ['Text / Forum', `${text}`], ['Voice / Stage', `${voice}`], ['Categories', `${categories}`], ['Other', `${Math.max(0, channels.length - text - voice - categories)}`], ['Total cached', `${channels.length}`],
      ]), timestamp: true }));
    },
  },
  rolecount: {
    category: 'Information', description: 'Show how many roles are configured in this server.', usage: '.rolecount',
    async execute(ctx) { await reply(ctx, 'Docke Role Count', `**${ctx.guild.roles.cache.size.toLocaleString()} roles** are cached in this server.`); },
  },
  botcount: {
    category: 'Information', description: 'Count bot accounts currently in the member cache.', usage: '.botcount',
    async execute(ctx) {
      const members = cachedMembers(ctx.guild);
      const bots = members.filter(member => member.user?.bot).length;
      await reply(ctx, 'Docke Bot Count', `**${bots.toLocaleString()} bots** are in the member cache (${members.length.toLocaleString()} cached of ${Number(ctx.guild.memberCount || 0).toLocaleString()} total members).`);
    },
  },
  humancount: {
    category: 'Information', description: 'Count human accounts currently in the member cache.', usage: '.humancount',
    async execute(ctx) {
      const members = cachedMembers(ctx.guild);
      const humans = members.filter(member => !member.user?.bot).length;
      await reply(ctx, 'Docke Human Member Count', `**${humans.toLocaleString()} humans** are in the member cache (${members.length.toLocaleString()} cached of ${Number(ctx.guild.memberCount || 0).toLocaleString()} total members).`);
    },
  },
  boostcount: {
    category: 'Information', description: 'Show this server’s boost count and Nitro level.', usage: '.boostcount',
    async execute(ctx) { await reply(ctx, 'Docke Server Boosts', `**${Number(ctx.guild.premiumSubscriptionCount || 0).toLocaleString()} boosts** · Level **${ctx.guild.premiumTier || 0}**.`); },
  },
  emojicount: {
    category: 'Information', description: 'Count static and animated custom emojis.', usage: '.emojicount',
    async execute(ctx) {
      const emojis = [...ctx.guild.emojis.cache.values()];
      const animated = emojis.filter(emoji => emoji.animated).length;
      await reply(ctx, 'Docke Emoji Count', `**${emojis.length.toLocaleString()} custom emojis** · ${emojis.length - animated} static · ${animated} animated.`);
    },
  },
  stickercount: {
    category: 'Information', description: 'Count custom stickers in this server.', usage: '.stickercount',
    async execute(ctx) { await reply(ctx, 'Docke Sticker Count', `**${ctx.guild.stickers.cache.size.toLocaleString()} stickers** are available in this server.`); },
  },
  randomuser: {
    category: 'Fun', description: 'Pick a random human from the member cache.', usage: '.randomuser',
    async execute(ctx) {
      const humans = cachedMembers(ctx.guild).filter(member => !member.user?.bot);
      if (!humans.length) throw new UserError('No human members are currently in my member cache.');
      const chosen = humans[Math.floor(Math.random() * humans.length)];
      await reply(ctx, 'Docke Random Member', `🎲 **${escapeText(chosen.displayName || chosen.user.username, 80)}** was picked from the cached human members.\nID: \`${chosen.id}\``);
    },
  },
  rps: {
    category: 'Fun', description: 'Play Rock, Paper, Scissors against Docke.', usage: '.rps <rock|paper|scissors>',
    async execute(ctx) {
      const choices = ['rock', 'paper', 'scissors'];
      const player = String(ctx.rawArgs || '').trim().toLowerCase();
      if (!choices.includes(player)) throw new UserError('Choose rock, paper or scissors.\n\n**Usage**\n`.rps rock`');
      const bot = choices[Math.floor(Math.random() * choices.length)];
      const outcome = player === bot ? 'It is a tie.' : (player === 'rock' && bot === 'scissors') || (player === 'paper' && bot === 'rock') || (player === 'scissors' && bot === 'paper') ? 'You win!' : 'Docke wins this round.';
      await reply(ctx, 'Docke Rock Paper Scissors', `You chose **${player}**. Docke chose **${bot}**.\n\n**${outcome}**`, outcome === 'You win!' ? 'success' : 'neutral');
    },
  },
  randomnumber: {
    category: 'Fun', description: 'Pick a random whole number in a range.', usage: '.randomnumber [min] [max]',
    async execute(ctx) {
      const values = (ctx.rawArgs || '').trim().split(/\s+/).filter(Boolean).map(Number);
      const min = values.length ? values[0] : 1;
      const max = values.length > 1 ? values[1] : 100;
      if (values.length > 2 || !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max || max - min > 1_000_000_000) throw new UserError('Use a valid integer range with a maximum width of one billion.\n\n**Usage**\n`.randomnumber 1 100`');
      await reply(ctx, 'Docke Random Number', `🎲 **${min + Math.floor(Math.random() * (max - min + 1))}**`);
    },
  },
  choose: {
    category: 'Fun', description: 'Choose one option from a pipe-separated list.', usage: '.choose option one | option two | option three',
    async execute(ctx) {
      const options = String(ctx.rawArgs || '').split('|').map(value => value.trim()).filter(Boolean);
      if (options.length < 2 || options.length > 20) throw new UserError('Give me between **2 and 20** options separated by `|`.\n\n**Usage**\n`.choose pizza | tacos | noodles`');
      await reply(ctx, 'Docke Picked', `> ${escapeText(options[Math.floor(Math.random() * options.length)], 400)}`);
    },
  },
  rate: {
    category: 'Fun', description: 'Give a harmless random rating to an idea or item.', usage: '.rate <thing>',
    async execute(ctx) {
      const text = requireText(ctx.rawArgs, '.rate best game ever');
      const score = Math.floor(Math.random() * 101);
      await reply(ctx, 'Docke Rating', `**${escapeText(text, 220)}**\n\nDocke rates it **${score}/100**.`);
    },
  },
  ship: {
    category: 'Fun', description: 'Generate a playful compatibility score for two users.', usage: '.ship @user [@another-user]',
    async execute(ctx) {
      const ids = [...String(ctx.rawArgs || '').matchAll(/<@!?(\d{15,25})>|\b(\d{15,25})\b/g)].map(match => match[1] || match[2]);
      const firstId = ids[0] || ctx.author.id;
      const secondId = ids[1] || (firstId === ctx.author.id ? null : ctx.author.id);
      if (!secondId) throw new UserError('Mention another member to compare.\n\n**Usage**\n`.ship @user @another-user`');
      const first = await resolveMember(ctx.guild, firstId) || await resolveUser(ctx.client, firstId);
      const second = await resolveMember(ctx.guild, secondId) || await resolveUser(ctx.client, secondId);
      if (!first || !second) throw new UserError('I could not find both users.');
      const name = value => value.displayName || value.user?.username || value.username || 'Unknown';
      const score = Math.floor(Math.random() * 101);
      await reply(ctx, 'Docke Compatibility Meter', `**${escapeText(name(first), 64)} + ${escapeText(name(second), 64)}**\n\nCompatibility: **${score}%** · just for fun, not a real compatibility test.`);
    },
  },
  hug: {
    category: 'Fun', description: 'Send a friendly virtual hug to a member.', usage: '.hug [@user]',
    async execute(ctx) {
      const { member, user } = await resolveTarget(ctx);
      await reply(ctx, 'Docke Hug', `🤗 **${escapeText(member?.displayName || user.username, 80)}** gets a friendly virtual hug.`);
    },
  },
  highfive: {
    category: 'Fun', description: 'Give a member a friendly high-five.', usage: '.highfive [@user]',
    async execute(ctx) {
      const { member, user } = await resolveTarget(ctx);
      await reply(ctx, 'Docke High Five', `🙌 **${escapeText(member?.displayName || user.username, 80)}** gets a high-five!`);
    },
  },
  joke: {
    category: 'Fun', description: 'Tell a short, family-friendly offline joke.', usage: '.joke',
    async execute(ctx) {
      const jokes = [
        'Why did the computer go to the doctor? It had a virus.',
        'Why was the math book sad? It had too many problems.',
        'What do you call a sleeping dinosaur? A dino-snore.',
        'Why did the scarecrow win an award? It was outstanding in its field.',
        'Why did the cookie visit the doctor? It felt crummy.',
        'What do clouds wear under their shorts? Thunderwear.',
      ];
      await reply(ctx, 'Docke Joke', jokes[Math.floor(Math.random() * jokes.length)]);
    },
  },
  fact: {
    category: 'Fun', description: 'Share a short general-knowledge fact.', usage: '.fact',
    async execute(ctx) {
      const facts = [
        'Octopuses have three hearts.',
        'A day on Venus is longer than its year.',
        'Honey can remain edible for a very long time when sealed and stored properly.',
        'The Moon is slowly moving away from Earth by a few centimeters each year.',
        'Bananas are botanically berries, while strawberries are not true berries.',
        'A group of flamingos is often called a flamboyance.',
      ];
      await reply(ctx, 'Docke Quick Fact', facts[Math.floor(Math.random() * facts.length)]);
    },
  },
  truth: {
    category: 'Fun', description: 'Get a light, friendly truth question.', usage: '.truth',
    async execute(ctx) {
      const prompts = ['What is a skill you would love to learn?', 'Which song always improves your mood?', 'What is a small win you had this week?', 'What fictional place would you visit for a day?', 'What is your favorite comfort food?'];
      await reply(ctx, 'Docke Truth', prompts[Math.floor(Math.random() * prompts.length)]);
    },
  },
  dare: {
    category: 'Fun', description: 'Get a safe, optional chat-friendly dare.', usage: '.dare',
    async execute(ctx) {
      const prompts = ['Share a fun fact about yourself.', 'Describe your day using only three emojis.', 'Give someone in the chat a genuine compliment.', 'Type your favorite movie title backwards.', 'Share a song recommendation.'];
      await reply(ctx, 'Docke Dare', `${prompts[Math.floor(Math.random() * prompts.length)]}\n\n-# Keep it kind and only do what you are comfortable with.`);
    },
  },
  wouldyourather: {
    category: 'Fun', description: 'Ask a light “would you rather” question.', usage: '.wouldyourather',
    async execute(ctx) {
      const prompts = [
        'Would you rather explore the ocean or outer space?',
        'Would you rather always arrive 10 minutes early or 10 minutes late?',
        'Would you rather have a pause button or a rewind button for your life?',
        'Would you rather be able to speak every language or play every instrument?',
        'Would you rather live in a treehouse or a houseboat?',
      ];
      await reply(ctx, 'Docke Would You Rather', prompts[Math.floor(Math.random() * prompts.length)]);
    },
  },
  wordcount: {
    category: 'Utility', description: 'Count words, lines and non-whitespace characters.', usage: '.wordcount <text>',
    async execute(ctx) {
      const text = requireText(ctx.rawArgs, '.wordcount some text here', 2500);
      const words = text.match(/\S+/g) || [];
      const lines = text.split(/\r?\n/).length;
      await ctx.reply(card({ type: 'info', title: 'Docke Word Count', icon: 'info', iconGuild: ctx.guild?.id, body: kvLines([
        ['Words', `${words.length}`], ['Characters', `${text.length}`], ['Non-whitespace', `${text.replace(/\s/g, '').length}`], ['Lines', `${lines}`],
      ]), timestamp: true }));
    },
  },
  charcount: {
    category: 'Utility', description: 'Count characters, letters, digits and spaces in text.', usage: '.charcount <text>',
    async execute(ctx) {
      const text = requireText(ctx.rawArgs, '.charcount Count this sentence', 2500);
      await ctx.reply(card({ type: 'info', title: 'Docke Character Count', icon: 'info', iconGuild: ctx.guild?.id, body: kvLines([
        ['Characters', `${text.length}`], ['Letters', `${(text.match(/[\p{L}]/gu) || []).length}`], ['Digits', `${(text.match(/[0-9]/g) || []).length}`], ['Whitespace', `${(text.match(/\s/g) || []).length}`],
      ]), timestamp: true }));
    },
  },
  uppercase: {
    category: 'Utility', description: 'Convert text to uppercase.', usage: '.uppercase <text>',
    async execute(ctx) { await reply(ctx, 'Docke Uppercase', escapeText(requireText(ctx.rawArgs, '.uppercase hello there', 1500).toLocaleUpperCase(), 1700)); },
  },
  lowercase: {
    category: 'Utility', description: 'Convert text to lowercase.', usage: '.lowercase <text>',
    async execute(ctx) { await reply(ctx, 'Docke Lowercase', escapeText(requireText(ctx.rawArgs, '.lowercase HELLO THERE', 1500).toLocaleLowerCase(), 1700)); },
  },
  reverse: {
    category: 'Utility', description: 'Reverse a line of text by Unicode character.', usage: '.reverse <text>',
    async execute(ctx) { await reply(ctx, 'Docke Reversed Text', escapeText(Array.from(requireText(ctx.rawArgs, '.reverse hello', 1500)).reverse().join(''), 1700)); },
  },
  clap: {
    category: 'Utility', description: 'Add claps between words for emphasis.', usage: '.clap <text>',
    async execute(ctx) { await reply(ctx, 'Docke Clap Text', escapeText(requireText(ctx.rawArgs, '.clap good work', 800).split(/\s+/).join(' 👏 '), 1800)); },
  },
  morse: {
    category: 'Utility', description: 'Encode letters and digits as Morse code.', usage: '.morse <text>',
    async execute(ctx) {
      const text = requireText(ctx.rawArgs, '.morse hello', 250);
      const map = { A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..', '0': '-----', '1': '.----', '2': '..---', '3': '...--', '4': '....-', '5': '.....', '6': '-....', '7': '--...', '8': '---..', '9': '----.' };
      const unsupported = [...text.toUpperCase()].find(char => char !== ' ' && !map[char]);
      if (unsupported) throw new UserError(`Morse supports A–Z, digits and spaces; unsupported character: ${escapeText(unsupported, 4)}.`);
      const encoded = text.toUpperCase().split(/\s+/).map(word => [...word].map(char => map[char]).join(' ')).join(' / ');
      await reply(ctx, 'Docke Morse Code', `\`${encoded}\``);
    },
  },
  unmorse: {
    category: 'Utility', description: 'Decode standard letter/number Morse code.', usage: '.unmorse <morse code>',
    async execute(ctx) {
      const text = requireText(ctx.rawArgs, '.unmorse .... . .-.. .-.. --- / .-- --- .-. .-.. -..', 500);
      const pairs = Object.entries({ A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..', '0': '-----', '1': '.----', '2': '..---', '3': '...--', '4': '....-', '5': '.....', '6': '-....', '7': '--...', '8': '---..', '9': '----.' });
      const map = new Map(pairs.map(([letter, code]) => [code, letter]));
      const words = text.trim().split(/\s*\/\s*/).map(word => word.trim().split(/\s+/).map(code => map.get(code) || '?').join(''));
      await reply(ctx, 'Docke Morse Decoded', escapeText(words.join(' '), 1200));
    },
  },
  binary: {
    category: 'Utility', description: 'Encode UTF-8 text as 8-bit binary groups.', usage: '.binary <text>',
    async execute(ctx) {
      const text = requireText(ctx.rawArgs, '.binary hello', 250);
      const encoded = [...Buffer.from(text, 'utf8')].map(byte => byte.toString(2).padStart(8, '0')).join(' ');
      await reply(ctx, 'Docke Binary Encoder', `\`${encoded}\``);
    },
  },
  unbinary: {
    category: 'Utility', description: 'Decode groups of eight binary bits as UTF-8 text.', usage: '.unbinary <8-bit groups>',
    async execute(ctx) {
      const bits = requireText(ctx.rawArgs, '.unbinary 01101000 01101001', 2400).replace(/\s+/g, '');
      if (!/^[01]+$/.test(bits) || bits.length % 8) throw new UserError('Give binary bits in complete groups of eight.');
      const bytes = Buffer.from(bits.match(/.{8}/g).map(part => Number.parseInt(part, 2)));
      await reply(ctx, 'Docke Binary Decoder', escapeText(bytes.toString('utf8'), 1400));
    },
  },
  base64: {
    category: 'Utility', description: 'Encode or decode Base64 text. Base64 is encoding, not encryption.', usage: '.base64 <encode|decode> <text>',
    async execute(ctx) {
      const match = String(ctx.rawArgs || '').trim().match(/^(encode|decode)\s+([\s\S]+)$/i);
      if (!match) throw new UserError('Choose `encode` or `decode` and provide text.\n\n**Usage**\n`.base64 encode hello`');
      const mode = match[1].toLowerCase();
      const input = match[2];
      if (input.length > 1800) throw new UserError('Input is too long. Keep it under 1,800 characters.');
      let output;
      if (mode === 'encode') output = Buffer.from(input, 'utf8').toString('base64');
      else {
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(input.replace(/\s/g, '')) || input.replace(/\s/g, '').length % 4 === 1) throw new UserError('That does not look like valid Base64.');
        output = Buffer.from(input.replace(/\s/g, ''), 'base64').toString('utf8');
      }
      await reply(ctx, `Docke Base64 ${mode}`, `\`${escapeText(output, 3000)}\`\n\n-# Base64 is not encryption and does not protect secrets.`);
    },
  },
  timestamp: {
    category: 'Utility', description: 'Convert a date or Unix timestamp into Discord timestamp tags.', usage: '.timestamp <date or Unix seconds>',
    async execute(ctx) {
      const input = requireText(ctx.rawArgs, '.timestamp 2027-01-01', 100);
      const numeric = /^\d{9,13}$/.test(input) ? Number(input) * (input.length <= 10 ? 1000 : 1) : null;
      const parsed = numeric || Date.parse(input);
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 8.64e15) throw new UserError('Give a valid date or Unix timestamp.');
      const seconds = Math.floor(parsed / 1000);
      await reply(ctx, 'Docke Discord Timestamp', `Date: <t:${seconds}:F>\nRelative: <t:${seconds}:R>\nShort date: <t:${seconds}:d>\n\nCopy: \`<t:${seconds}:F>\``);
    },
  },
  topic: {
    category: 'Moderation', description: 'View or update the current text channel topic.', usage: '.topic [new topic]', cooldown: 3,
    async execute(ctx) {
      const channel = ctx.channel;
      if (!channel || typeof channel.setTopic !== 'function') throw new UserError('This command needs a server text channel.');
      const text = String(ctx.rawArgs || '').trim();
      if (!text) return reply(ctx, 'Docke Channel Topic', channel.topic ? escapeText(channel.topic, 1024) : 'This channel has no topic.');
      if (!hasPermission(ctx.member, PermissionFlagsBits.ManageChannels)) throw new UserError('You need **Manage Channels** to change the topic.');
      if (!hasPermission(ctx.guild.members.me, PermissionFlagsBits.ManageChannels)) throw new UserError('I need **Manage Channels** to change the topic.');
      if (text.length > 1024) throw new UserError('A channel topic can be up to 1,024 characters.');
      try { await channel.setTopic(text, `Topic updated by ${ctx.author.id}`); }
      catch (error) { throw new UserError(`The topic could not be updated: ${friendlyDiscordError(error)}`); }
      await reply(ctx, 'Docke Updated Channel Topic', escapeText(text, 1024), 'success');
    },
  },
  announce: {
    category: 'Moderation', description: 'Post a non-pinging announcement in this or another text channel.', usage: '.announce [#channel] <message>', permissions: ['ManageMessages'], botPermissions: ['SendMessages'], cooldown: 5,
    async execute(ctx) {
      const { id: channelId, rest } = extractChannelTarget(ctx.rawArgs);
      const target = channelId ? await ctx.guild.channels.fetch(channelId).catch(() => null) : ctx.channel;
      const text = channelId ? rest : String(ctx.rawArgs || '').trim();
      if (!target || typeof target.send !== 'function' || !target.isTextBased?.()) throw new UserError('Choose a text channel where I can post.');
      const announcement = requireText(text, '.announce #news Server maintenance begins at 8 PM.', 1800);
      try {
        await target.send(payloadFromCard(card({ type: 'info', title: 'Docke Announcement', icon: 'megaphone', iconGuild: ctx.guild.id, body: escapeText(announcement, 1900), timestamp: true })));
      } catch (error) { throw new UserError(`The announcement could not be posted: ${friendlyDiscordError(error)}`); }
      await reply(ctx, 'Docke Posted Announcement', `Announcement sent to <#${target.id}> without pings.`, 'success');
    },
  },
  pin: {
    category: 'Moderation', description: 'Pin a message by ID or by replying to it.', usage: '.pin [message ID]', permissions: ['ManageMessages'], botPermissions: ['ManageMessages'], cooldown: 3,
    async execute(ctx) {
      const message = await resolveMessage(ctx);
      if (message.pinned) throw new UserError('That message is already pinned.');
      try { await message.pin(`Pinned by ${ctx.author.id}`); }
      catch (error) { throw new UserError(`The message could not be pinned: ${friendlyDiscordError(error)}`); }
      await reply(ctx, 'Docke Pinned Message', `Pinned message \`${message.id}\` in <#${ctx.channel.id}>.`, 'success');
    },
  },
  unpin: {
    category: 'Moderation', description: 'Unpin a message by ID or by replying to it.', usage: '.unpin [message ID]', permissions: ['ManageMessages'], botPermissions: ['ManageMessages'], cooldown: 3,
    async execute(ctx) {
      const message = await resolveMessage(ctx);
      if (!message.pinned) throw new UserError('That message is not pinned.');
      try { await message.unpin(`Unpinned by ${ctx.author.id}`); }
      catch (error) { throw new UserError(`The message could not be unpinned: ${friendlyDiscordError(error)}`); }
      await reply(ctx, 'Docke Unpinned Message', `Unpinned message \`${message.id}\` in <#${ctx.channel.id}>.`, 'success');
    },
  },
  purgeuser: {
    category: 'Moderation', description: 'Bulk-delete recent messages from one member in this channel.', usage: '.purgeuser @user [count]', permissions: ['ManageMessages'], botPermissions: ['ManageMessages'], cooldown: 5,
    async execute(ctx) { await purgeMatching(ctx, message => message.author?.id === extractUserTarget(ctx.rawArgs, ctx.guild).id, 'member'); },
  },
  purgebots: {
    category: 'Moderation', description: 'Bulk-delete recent bot messages in this channel.', usage: '.purgebots [count]', permissions: ['ManageMessages'], botPermissions: ['ManageMessages'], cooldown: 5,
    async execute(ctx) { await purgeMatching(ctx, message => Boolean(message.author?.bot), 'bot'); },
  },
};

async function resolveMessage(ctx) {
  if (!ctx.channel?.messages?.fetch) throw new UserError('This command needs a text channel with message history.');
  const id = String(ctx.rawArgs || '').trim().match(/\d{15,25}/)?.[0] || ctx.message?.reference?.messageId;
  if (!id) throw new UserError('Reply to a message or provide its ID.');
  try { return await ctx.channel.messages.fetch(id); }
  catch (error) { throw new UserError(`I could not find that message: ${friendlyDiscordError(error)}`); }
}

async function purgeMatching(ctx, predicate, label) {
  if (!ctx.channel?.messages?.fetch || typeof ctx.channel.bulkDelete !== 'function') throw new UserError('This command needs a server text channel with message history.');
  const args = String(ctx.rawArgs || '').trim();
  let amount = 20;
  if (label === 'member') {
    const { id, reason } = extractUserTarget(args, ctx.guild);
    if (!id) throw new UserError('Mention a member to clean up.');
    const parsed = reason ? parseCount(reason, { min: 1, max: 100 }) : 20;
    if (!parsed) throw new UserError('Count must be between 1 and 100.');
    amount = parsed;
  } else if (args) {
    amount = parseCount(args, { min: 1, max: 100 });
    if (!amount) throw new UserError('Count must be between 1 and 100.');
  }
  const botPerms = ctx.channel.permissionsFor?.(ctx.guild.members.me);
  if (!botPerms?.has?.([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages])) {
    throw new UserError('I need **View Channel**, **Read Message History** and **Manage Messages** here.');
  }
  const fetched = await ctx.channel.messages.fetch({ limit: 100, cache: false }).catch(error => {
    throw new UserError(`I could not read channel history: ${friendlyDiscordError(error)}`);
  });
  const threshold = Date.now() - 14 * 24 * 60 * 60 * 1000;
  const candidates = [...fetched.values()].filter(message => message.id !== ctx.message.id && message.createdTimestamp >= threshold && predicate(message)).slice(0, amount);
  if (!candidates.length) throw new UserError(`No recent messages from the selected ${label}s were found.`);
  try {
    if (candidates.length === 1) await candidates[0].delete();
    else await ctx.channel.bulkDelete(candidates, true);
  } catch (error) { throw new UserError(`Messages could not be deleted: ${friendlyDiscordError(error)}`); }
  await reply(ctx, 'Docke Deleted Messages', `Deleted **${candidates.length}** recent messages from ${label}s in <#${ctx.channel.id}>.`, 'success');
}

function createCommand(name) {
  const definition = COMMAND_DEFS[name];
  if (!definition) throw new Error(`Unknown command pack entry: ${name}`);
  return { name, cooldown: definition.cooldown ?? 2, ...definition };
}

module.exports = { createCommand, COMMAND_DEFS };
