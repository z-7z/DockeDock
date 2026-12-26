# DockeDock

DockeDock is a prefix-command Discord system bot for a Deobfuscation community: moderation, roles, protection, information, utility and a controlled server cleanup flow. As of v4 it provides **105 distinct commands** (aliases are not counted as separate commands).

- **Prefix commands only**: default prefix `.` (configurable with `PREFIX`).
- **Components V2 only**: every bot response is a V2 container with text displays, buttons and select menus. No classic embeds, no content messages.
- **Branding**: every card uses one fixed Docke yellow accent `#FFD427` — no per-type colors, so the look stays consistent across the bot. The single custom Docke emoji appears only at the start of card titles, exactly once, and is omitted automatically if no emoji is available. **Titles never contain any other emoji** — the 3D Fluency icons are shown inside the description instead (each card type gets a default icon: `safe` for success, `deny` for error, `shield` for warning, `info` for info, and the thinking card shows a clock). Titles are verb-first: `Docke Warned Member`, `Docke Banned Member`, `Docke Locked Channel`, `Docke Sent Message`. Footer: `DockeDock System • Docke v4`.
- **3D Fluency icons**: the bot ships **15 icons** in `assets/icons/` (from the icons8 *3D Fluency* style): `shield` (protection / banned members), `deny` (blocked / failed bans), `trash` (deleted messages), `stats` (reports), `safe` (clean / success), `megaphone` (announcements / `.say`), `crown` (server owner), `gear` (settings), `info` (information / help), `fun` (fun commands), `clock` (time / latency), `user` (members), `warning` (warnings), `lock` (channel locks) and `mute` (timeouts). On startup they are uploaded as **application emojis** named `DockeShield`, `DockeDeny`, `DockeTrash`, `DockeStats`, `DockeSafe`, `DockeMegaphone`, `DockeCrown`, `DockeGear`, `DockeInfo`, `DockeFun`, `DockeClock`, `DockeUser`, `DockeWarning`, `DockeLock` and `DockeMute` (reusing existing ones, with a guild upload fallback) and used inside card **descriptions** (never in titles). If an icon is unavailable it is simply omitted.
- **Buttons**: every interactive button is **grey** (`ButtonStyle.Secondary`) — blue, green and red styles are ignored so the whole bot looks uniform. Link buttons keep the link style.
- **Automatic Docke emoji**: on startup the bot looks for a `Docke` emoji. If none exists it uploads `assets/docke-emoji.png` as an **application emoji** (available in every server the bot is in). If application emojis are unavailable it uploads it into each server where it has **Manage Expressions** (including servers it joins later). No manual emoji upload is needed.
- **Presence**: the bot status rotates through three short texts — **`Docke On Duty • Keeping Your Server Safe`**, **`Docke Guarding <N> Servers`** and **`Official Server: dsc.gg/dockedock`**. Thinking feedback is never written to the bot status (it would flicker with many servers/commands and hit Discord's presence rate limit).
- **Official server**: https://dsc.gg/dockedock — intentionally shown in only **two** places: the bot status rotation and `.botinfo`.
- **Thinking card**: when a command starts, the bot replies with a temporary **`Docke Think..`** card and then **edits that same message** with the result (or the error card), so every command leaves exactly one message behind.
- **Persistence**: SQLite at `/data/dockedock.sqlite` on Railway (automatically falls back to `./data/dockedock.sqlite` locally).
- **Reliability**: every destructive action re-checks permissions and role hierarchy, never reports fake success, and reports real results.

## Commands

### Moderation

| Command | Description |
| --- | --- |
| `.ban @user [reason]` | Ban a member after hierarchy and permission checks, with DM notification and logging. |
| `.kick @user [reason]` | Kick a member after hierarchy and permission checks. |
| `.warn @user <reason>` | Store a warning in SQLite and notify the member. |
| `.warnings @user` | List stored warnings with IDs. |
| `.unwarn @user <id>` | Remove a stored warning by ID. |
| `.timeout @user <duration> [reason]` | Timeout a member (30s–28d; durations like `10m`, `1h30m`, `2d`). |
| `.delete <count> [@user]` | Delete up to 100 recent messages, skipping messages older than 14 days. |
| `.softban @user [reason]` | Ban and immediately unban to delete the member's recent messages, then notify them. |
| `.unban <user-id> [reason]` | Remove a ban so the user can rejoin. |
| `.slowmode [channel] <duration|off>` | Set slowmode (up to 6 hours) or turn it off. |
| `.lock [channel]` | Lock a channel so members cannot send messages (previous permissions are saved). |
| `.unlock [channel]` | Unlock a channel and restore its previous permissions. |
| `.nick @user [new nickname]` | Change or reset a member nickname. |
| `.clearwarns @user` | Remove every warning from a member. |
| `.call @user <message>` | Send a private staff notification to a user (per-user cooldown). |
| `.topic [new topic]` | View or set this channel’s topic; changing it needs **Manage Channels**. |
| `.announce [#channel] <message>` | **Manage Messages.** Post a non-pinging Components V2 announcement in a text channel. |
| `.pin [message ID]` / `.unpin [message ID]` | **Manage Messages.** Pin or unpin the replied-to message or a message ID. |
| `.purgeuser @user [count]` / `.purgebots [count]` | **Manage Messages.** Delete matching recent messages (1–100; Discord’s 14-day bulk-delete limit applies). |

### Roles

| Command | Description |
| --- | --- |
| `.role @user @role [reason]` | Add a role with hierarchy and escalation protection. |
| `.unrole @user @role [reason]` | Remove a role with hierarchy protection. |
| `.mange-r @user` | Interactive Components V2 role manager panel for a member. |
| `.roles add @role` / `.roles remove @role` | Configure roles members may self-assign from a grey-button menu. |
| `.roles list` / `.roles reset` / `.roles panel [#channel]` | Review, clear or post the self-role menu (up to 25 roles). |
| `.verify setup @verified-role [@unverified-role]` | Configure the Verify button; it grants the verified role and removes the optional unverified role. |
| `.verify remove @unverified-role` / `.verify remove off` | Set or clear the role removed after verification. |
| `.verify panel [#channel]` / `.verify status` / `.verify off` | Post, review or disable the verification panel. |
| `.autorole add @role` / `.autorole remove @role` | Configure roles assigned to new human members. |
| `.autorole list` / `.autorole reset` | Review or clear join autoroles. When verification is enabled, new members also receive its configured unverified role. |

### Protection

| Command | Description |
| --- | --- |
| `.automode <on|off|status>` | Invite-only mode: deletes invite links that are not trusted. |
| `.trustinvite <add|remove|list> [invite]` | Manage trusted invite codes for automode. |
| `.nsfw <on|off|status|channel #ch>` | Image moderation settings and review channel. |
| `.antiraid <status|on|off|allow|remove|list|limit|endraid>` | Anti-raid settings and trusted-bot allowlist for kicks on unauthorized bot joins. |
| `.traps [status|spam on|off|name <name>|mrbest on|off|hackers on|off|duration <time>]` | Decoy protection traps (see below). `.traps` with no arguments opens the interactive trap panel. |

### Information

`.infouser [@user]`, `.infoserver`, `.avatar [@user]`, `.servericon`, `.membercount`, `.botinfo`, `.uptime`, `.ping`, `.prefix`, `.roleinfo @role`, `.channelinfo [channel]`, `.banner [@user|server]`.

More focused lookups: `.accountage [@user]`, `.joined [@user]`, `.servercreated`, `.serverowner`, `.serverid`, `.channelcount`, `.rolecount`, `.botcount`, `.humancount`, `.boostcount`, `.emojicount`, and `.stickercount`. Member bot/human totals are based on the members currently cached by Discord.

`.servers [page]` is restricted to configured DockeDock project owners: it privately DMs a paginated list of the guilds DockeDock has joined, including the current count and available invite links. Server names, IDs and links are not posted in the command channel. It reuses vanity/existing invites when available; otherwise it creates a 24-hour invite in a public channel if the bot has **Create Instant Invite** there. Servers where the bot cannot get an invite are still listed as unavailable.

### Utility

`.help [command]` (category overview or details for one command).

Text and format helpers: `.wordcount`, `.charcount`, `.uppercase`, `.lowercase`, `.reverse`, `.clap`, `.morse`, `.unmorse`, `.binary`, `.unbinary`, `.base64 encode|decode`, and `.timestamp <date|Unix seconds>`. Base64 is encoding, not encryption.

`.steal` copies a custom emoji into the server: mention it, write its name, or reply to a message containing it (up to 5 emojis at once, with size and slot checks). Every stolen emoji is renamed with the source server prefix (`<server>_<emoji>`, for example `arena_hiii`) so the original owner's name and credit are replaced instead of copied. The server owner (or a member with **Manage Server**) can change the pattern:

| Command | Description |
| --- | --- |
| `.steal format` | Show the current naming format and an example. |
| `.steal format {server}-{name}` | Use the source server name and the emoji name. |
| `.steal format {N}~{name}` | Short tokens: `{N}` = server name, `{E}`/`{name}` = emoji name, `{id}` = emoji id. |
| `.steal format reset` | Go back to the default `{server}_{name}`. |

Discord only allows letters, digits and underscores in emoji names, so separators like `-` or `~` are stored as `_` (`arena_hiii`). A format without `{name}` is rejected so the emoji never loses its own name; if a name is already taken, `_2`, `_3` is appended automatically.

`.pull` — **public polls** (v1.9). Create a poll everyone can vote on; the card shows live bars, counts and percentages, and the dropdown records the member's single vote:

| Command | Description |
| --- | --- |
| `.pull create <question> \| <option> \| <option>` | Post a public poll in this channel (2–10 options). |
| `.pull create #channel <question> \| <option> \| <option>` | Post the poll in another text channel. |
| `.pull list` / `.pull list all` | List open polls (or every poll) with the leading option. |
| `.pull results <id>` | Show a poll and its tally again. |
| `.pull close <id>` | End a poll (the author or a member with **Manage Messages**). |

Aliases: `.poll`, `.vote`. One vote per member (picking another option replaces the previous vote); closed polls refuse new votes.

`.remind <duration> <text>` — set a personal reminder in this channel (10 seconds to 1 year, up to 20 pending per member). `.remind list` shows pending reminders, `.remind cancel <id>` removes one. Reminders persist in SQLite, so they survive restarts; the reminder card pings its owner when due (a direct message is used when the channel is gone).

`.snipe [count]` — **Manage Messages** — show the last deleted message(s) in this channel (up to 5, kept for 10 minutes) recorded by the `messageDelete` event.

### Fun

`.8ball <question>`, `.coinflip`, `.dice [count]`, `.compliment [@user]`, `.giveaway [#channel]` (v1.9), `.fast`, `.faststats [@user]`, `.randomuser`, `.rps <rock|paper|scissors>`, `.randomnumber [min] [max]`, `.choose a | b | c`, `.rate <thing>`, `.ship @user @user`, `.hug [@user]`, `.highfive [@user]`, `.joke`, `.fact`, `.truth`, `.dare`, and `.wouldyourather`.

`.fast` starts a reaction race with a random wait: the button is disabled until the round begins, then the first human to press it wins. One round runs per channel; it ends after a winner or a 20-second timeout. Wins and best reaction times persist in SQLite and `.faststats` shows the server leaderboard or one member’s record.

### Server Management

| Command | Description |
| --- | --- |
| `.setlogs #channel` | Set the moderation log channel. |
| `.protect <list|add|remove> <type> <resource>` | Protect channels, roles, emojis and stickers from `.kill`. |
| `.kill` | Administrator-only controlled cleanup flow with previews and typed confirmation. |
| `.say [#channel]` | **Administrator only.** Speak on behalf of the server owner: opens a Docke Say panel with a **channel picker** (text/announcement channels), the **Write Owner Message** button opens a two-textbox modal (**Title** + **Description**) and the submitted card is posted in the picked channel with the owner's name (no picture) and a megaphone/crown icon. |
| `.welcome [#channel] <message>` | Set the welcome channel and message posted when a human member joins (placeholders `{user}`, `{name}`, `{server}`, `{count}`; includes the member avatar). `.welcome status`, `.welcome test`, `.welcome off`. **Manage Server**. |
| `.leave [#channel] <message>` | Set a leave channel/message with the same placeholders; leave messages never ping the departed member. `.leave status`, `.leave test`, `.leave off`. **Manage Server**. |
| `.partner add <guild id \| invite> [room]` | **Bot owner only.** Create a partnership room in a server the bot is already in and post an `@here` card linking the open-source GitHub repository. Does not invite people to the owner's locked server. |
| `.partner list [all]` / `.partner refresh <id>` / `.partner remove <id>` | Manage partnerships; ending one asks for confirmation and removes its partnership room. **Bot owner only.** |
| `.partner text [message \| reset]` / `.partner panel [#channel]` | Customize the partnership card or post the owner's control panel. **Bot owner only.** |
| `.monit @member [@role]` | **Server owner or configured DockeDock project owner.** Monitor high-impact audit-log actions, ping the owner and remove guarded/high-risk roles when possible. An optional role is also guarded. |
| `.monit list` / `.monit remove @member` / `.monit off` | View or manage the monitored-member watchlist. |
| `.monit channel #channel` / `.monit channel off` | Configure a private alert channel that pings the server owner; owner DMs are also attempted. |
| `.templete` (`.template`) | **Server owner or bot owner.** Opens a Components V2 Gemini builder panel. Describe your server privately in a modal, review the proposed layout, then choose to install channels only, roles only, or both. |
| `.ticket setup` | Open the support-team dashboard and configure roles, categories, log destination, limits and inactivity auto-close with dropdowns and modals. |
| `.ticket panel [#channel]` | Publish the public ticket topic dropdown in a text channel. |
| `.ticket status` | List recent open tickets. All ticket actions are managed from their per-ticket dropdowns. |
| `.ggs @member` | Works in any server the bot has joined except server `1562196937506295928`, where it is disabled. The server owner, a configured DockeDock project owner, or designated account `1568317536465068124` can choose a member by mention or ID. The bot DMs a private panel to grant role `.` with **Administrator** in this server or select another server where the bot is present. Cross-server selection is limited to project owners and the designated account. Bot recipients are rejected. The bot requires **Manage Roles** and must outrank `.`. Administrator grants full control of that server. |

`.monit` requires the bot to have **View Audit Log** and **Manage Roles**. It watches bot additions, bans, kicks, channel/role changes, permission overrides, webhooks, integrations, AutoMod, invite changes and bulk deletions. The server owner or a configured DockeDock project owner can configure it.

## `.say` — owner messages

`.say` is restricted to members with the **Administrator** permission (and the server owner); regular members are refused with an ephemeral error. Because Discord modals can only be opened from an interaction, the command posts a small **Docke Say** panel whose **Write Owner Message** button opens the modal. Since **v1.9** the panel also carries a **channel dropdown** (Discord's channel select, text and announcement channels only): picking another channel redraws the panel for that channel, so the message can be sent anywhere without re-running the command:

1. **Title** — a short textbox (the card title, up to 80 characters). Only the Docke emoji is added to the title (v1.5 branding rule); any other emoji the administrator types is kept as written in the title text.
2. **Description** — a paragraph textbox (the message body, up to 2000 characters).

Submitting the modal acknowledges the interaction first (ephemeral), posts the owner message card in the target channel and then edits the ephemeral card with a **Docke Sent Message** result. The posted card shows the title, the description and the owner's name as a plain signature line with the crown icon — **no owner picture** and **no official link**. Every `.say` message is recorded in the moderation log (`Sent Owner Message`).

## `.traps` protection traps

`.traps` opens a Components V2 panel with **one dropdown** (`Choose a trap or setting to change`) that holds every trap toggle and setting, plus a single `Refresh Panel` button. Each trap only acts on members **without** moderator permissions (Manage Messages / Administrator), and the server owner's account is never touched.

| Trap | What it does |
| --- | --- |
| **A spams trap** | Creates **one** open decoy room (only one trap room ever exists) and posts the simple **Trap Room** card inside it: **Members Banned**, **Messages Deleted** and the recent **Ban Log**. Anyone who writes there gets a **temporary ban** (lifted automatically) and their **new** message is deleted. Messages that existed before the trap was enabled are left untouched. A flagged account's new messages are removed for 30 minutes. **If the bot cannot ban** (missing **Ban Members** or its role is not high enough), it deletes the offender's messages and posts a **`Docke Failed`** notice instead (in the channel and by direct message when possible). The owner or a **Manage Server** member can pick the room name from the `Trap Room Name` dropdown option or `.traps spam name <name>`. Turning the trap off deletes the room. |
| **A mrbest trap** | Watches accounts that spam **4 images** in a burst (12 seconds) or 4 images scattered across rooms (3 minutes) — the usual fake receipt / fake money proof spam. The images are deleted and the account gets a **temporary ban** (or the `Docke Failed` fallback when a ban is not possible). |
| **A hackers trap** | Watches compromised accounts posting other servers' invites (validated against Discord, trusted invites exempt) or NSFW links. The message is deleted and the account receives a **temporary ban** (default 24 hours, configurable 1 minute – 7 days with `.traps hackers duration 6h` or the `Temp Ban Duration` dropdown option) that is **lifted automatically** by the bot. Anyone who rejoins while the temporary ban is still active is banned again. |

Temporary bans are stored in SQLite (`temp_bans` table) and survive bot restarts. The `Active Temp Bans` dropdown option lists the bans currently running and when each one ends. Every trap action is written to the moderation log channel.

**Trap Room stats**: the Trap Room message is rebuilt by v1.4 into a simple stats card — **Members Banned**, **Messages Deleted** (plus Failed Bans when any) and a **Ban Log** of the latest actions. The counters and the log live in SQLite (`trap_stats` and `trap_log` tables, 100 log rows kept per server) and the message is re-rendered automatically after every trap action, so it always shows the current numbers. The `Trap Room Stats` dropdown option refreshes it on demand and `.traps status` shows the same counters in one line.

## `.kill` cleanup flow

`.kill` cleanup requires Administrator. It never deletes anything until the final confirmation:

1. Choose a resource type: **Rooms**, **Categories**, **Roles**, or **Emojis & Stickers**.
2. Choose a mode: **Select Specific** or **Delete All**.
3. Select resources across pages (up to 25 per page) or review the full Delete All list.
4. Review a preview listing targets and protected resources (the active channel, `@everyone`, managed roles, roles/channels the bot cannot manage, and anything added with `.protect`).
5. Final confirmation:
   - **Select Specific**: press `Confirm Delete`.
   - **Delete All**: press `Confirm Delete`, then type the exact phrase in the modal (`DELETE ALL ROOMS`, `DELETE ALL CATEGORIES`, `DELETE ALL ROLES`, `DELETE ALL EMOJIS`, or the `... AND CHILDREN` / `... AND STICKERS` variants).
6. Results report what was actually deleted, failed and skipped. Confirmation windows expire after 2 minutes and panels after 3 minutes; `Cancel` works at every stage.

## `.giveaway` — giveaways

`.giveaway` (alias `.gw`, **Manage Server**) opens a small Components V2 panel with a **channel picker**, **Create Giveaway** and **Cancel** buttons. The button opens a modal with four fields: **Prize**, **Duration** (`10m`, `2h`, `1d`, 30 seconds to 30 days), **Winners** (1–20) and an optional **Channel ID** (the picked channel is used when it is empty).

The giveaway card is posted in the channel with a single grey **Enter Giveaway** button that toggles the member's entry (press again to leave); every press redraws the card with the fresh entry count. Entries live in SQLite (`giveaways`, `giveaway_entries`), one entry per member. A watcher runs every 15 seconds (and once shortly after startup, so giveaways that ended while the bot was offline still finish): it re-checks eligibility (member still in the server, required role still held, account age), picks random winners, edits the card to its ended state (winners listed, button removed) and writes `Started Giveaway` / `Ended Giveaway` to the moderation log. Pressing the button on an ended giveaway answers privately that it has ended.

| Command | Description |
| --- | --- |
| `.giveaway [#channel]` | Open the creation panel (optionally preselecting a channel). |
| `.giveaway list` | List active giveaways with their ID, prize, end time and entry count. |
| `.giveaway end <id>` | End a giveaway now and draw the winners. |
| `.giveaway reroll <id>` | Draw fresh winners among every entry. |

## `.pull` — public polls

`.pull` (aliases `.poll`, `.vote`) posts a public poll card: the question as a heading, one vote bar per option (`14`-cell bar, count and percentage), the totals and a dropdown of the options. Choosing an option records the member's single vote (a new choice replaces the old one) and redraws the card so everyone sees the live tally. Votes are stored in SQLite (`polls`, `poll_votes`) with a single row per `(poll, member)`. `.pull close <id>` removes the dropdown and edits the original card; a vote on a closed poll is answered privately without being saved.

## `.remind`, `.snipe` and `.welcome`

- **`.remind`** stores a personal reminder in SQLite (`reminders`) and the watcher delivers it when due — the reminder card pings its owner (with `allowed_mentions` naming only that member), falling back to a direct message if the channel is gone.
- **`.snipe`** keeps a small in-memory buffer of the last deleted messages per channel (`messageDelete` event, bots and empty messages ignored, 5 per channel, 10 minutes).
- **`.welcome`** stores the welcome channel and message in `settings`. When a human member joins, `guildMemberAdd` posts a **Docke Welcome** card with `{user}`, `{name}`, `{server}` and `{count}` replaced. Bots are never welcomed.

## Setup

### 1. Discord Developer Portal

1. Create an application at <https://discord.com/developers/applications> and add a bot.
2. On the **Bot** tab enable the privileged intents:
   - **Message Content Intent** (prefix commands, invite and image moderation)
   - **Server Members Intent** (join/leave events, anti-raid, role manager)
3. Copy the bot token.
4. Invite the bot with the `bot` scope and the permissions it needs (Administrator is simplest; otherwise View Channels, Send Messages, Manage Messages, Manage Roles, Kick Members, Ban Members, Moderate Members, Manage Channels, Manage Expressions, Manage Guild, Read Message History, Embed Links, Attach Files).

### 2. Environment variables

Set these in Railway **Variables** (or a local `.env` copied from `.env.example`):

| Variable | Required | Description |
| --- | --- | --- |
| `DISCORD_TOKEN` | Yes | Bot token from the Developer Portal. |
| `PREFIX` | No | Command prefix. Default `.`. |
| `OWNER_ID` | No | Primary Discord project-owner ID; project owners bypass command cooldowns and control `.partner`. `OWNER_IDS` accepts additional comma-separated owner IDs. User `1266041555865571410` is included as the project partner. |
| `GEMINI_API_KEY` | No | Optional global fallback for `.templete`; set privately in Railway Variables or `.env`. A server owner can instead save a per-server key through the private panel form. |
| `GEMINI_MODEL` | No | Default Gemini model for `.templete` (default `gemini-2.5-flash`; per-server panel selection can override it). |
| `SIGHTENGINE_API_USER` | No | Sightengine API user from https://dashboard.sightengine.com/api-credentials. Empty disables image moderation. |
| `SIGHTENGINE_API_SECRET` | No | Sightengine API secret. Required together with `SIGHTENGINE_API_USER`. |
| `SIGHTENGINE_MODEL` | No | Sightengine model. Default `nudity-2.1`. |
| `NSFW_API_URL` | No | Default `https://api.sightengine.com/1.0/check.json`. |
| `NSFW_HIGH_THRESHOLD` | No | Automatic deletion threshold. Default `0.85`. |
| `NSFW_REVIEW_THRESHOLD` | No | Review threshold. Default `0.5`. |
| `DATABASE_PATH` | No | Override SQLite path. Railway uses `/data/dockedock.sqlite` automatically when `/data` exists. |
| `RAID_MODE_MINUTES` | No | Raid mode duration after a join spike. Default `10`. |
| `LOG_LEVEL` | No | `debug`, `info`, `warn`, `error`. Default `info`. |

Never commit a real `.env` or token. `.gitignore` already excludes `.env` files and SQLite data.

### 3. Railway

1. Push this repository to GitHub and create a new Railway project from the repo (or run `railway up`).
2. Railway detects Node.js (`package.json`, Node 22 via `.node-version`). Builder Railpack, build command `npm install`, start command `npm start` (`node index.js`). Leave Root Directory, Custom Build Command and Custom Start Command empty.
3. Optional: in the **Installation** / **Bot** settings, application emojis (`Application Emoji`) work automatically for bots — no extra toggle is needed. The bot uploads its Docke emoji itself, so you never need to add an emoji to your server by hand.
4. Add a **Volume** mounted at `/data` so the SQLite database survives redeploys: right-click the project canvas -> **Add Volume** (or `Ctrl/Cmd+K` -> "volume") -> attach it to the DockeDock service -> mount path `/data`. The bot automatically writes `/data/dockedock.sqlite` when `/data` exists and is writable. **Without a volume every redeploy wipes settings, warnings, trusted invites/bots, protection settings and saved `.templete` previews.**
5. Add `DISCORD_TOKEN` (and optionally the other variables above) under **Variables**.
6. Do not generate a public domain or TCP proxy: the bot only makes outbound connections. Leave **Serverless / App Sleeping** off and **Healthcheck Path** empty.
7. Deploy. The logs should show `SQLite database ready`, `Loaded ... commands`, `Logged in as ...` and `DockeDock is ready`.

#### Staying online 24/7

- The bot holds a Discord WebSocket gateway connection, which discord.js keeps alive with heartbeats and automatic resume. A built-in watchdog in `src/systems/keepalive.js` recreates the client if Discord sends an unrecoverable close or the connection stays dead, and exits with code 1 after repeated failures so the platform restart policy can restart the process.
- Railway **Restart Policy**: on paid plans set it to **Always**; on Trial/Free the maximum is **On Failure** with 10 retries, which is enough as long as the process actually exits (the watchdog guarantees that).
- **Never add a `replicas` count or a second replica.** With a volume attached Railway forbids replicas (the bot would fight itself over the SQLite file). Leave Replicas at 1.
- Railway **plans**: the 30-day Trial has a one-time $5 credit and stops deployments when the time or credit runs out; the Free plan gives a small monthly credit and sleeps services that have no outbound traffic after a few minutes (a bot's WebSocket keeps it awake while it has credit); the **Hobby** plan ($5/month, includes $5 usage) is the reliable option for an always-on bot. When the bot stops, run `.uptime` or `.ping` to check whether it is online, and check the Railway **Deployments** tab for restart status.
- `SIGTERM`/`SIGINT` trigger a graceful shutdown that closes the Discord client and the SQLite database cleanly.

Local run:

```bash
npm install
cp .env.example .env   # fill DISCORD_TOKEN
npm start
```

## Image moderation

Image moderation is opt-in per server (`.nsfw on`) and requires Sightengine credentials (`SIGHTENGINE_API_USER` and `SIGHTENGINE_API_SECRET` from <https://dashboard.sightengine.com/api-credentials>). The bot:

- Downloads images from attachments and image URLs safely (public hosts only, size cap, content-type check).
- Sends each image to Sightengine `POST https://api.sightengine.com/1.0/check.json` with model `nudity-2.1` (`media`, `models`, `api_user`, `api_secret`).
- Reads the explicit intensity classes (`sexual_activity`, `sexual_display`, `erotica`) and uses the highest of them as the moderation score. Suggestive classes (swimwear, cleavage, very_suggestive, ...) are logged for context but never trigger deletion on their own.
- Score at or above `NSFW_HIGH_THRESHOLD`: deletes the message and logs the action with class breakdown.
- Score between `NSFW_REVIEW_THRESHOLD` and `NSFW_HIGH_THRESHOLD`: posts a review card to the configured review channel with a **dropdown** offering **Delete Message** and **Allow Message** for moderators with Manage Messages (the v1.2 buttons still work on old cards).
- API failures (bad credentials, quota/usage limit, network, 5xx) or missing configuration never delete anything; the image is left untouched and the failure is logged once per 5 minutes per server. Rate limiting (HTTP 429 / `usage_limit`) pauses calls for 30 seconds.

Sightengine free accounts include a monthly operation quota; check the plan on the dashboard if moderation stops responding.

## Persistence

SQLite tables: `settings` (per-guild configuration), `warnings`, `trusted_bots`, `trusted_invites`, `protected_resources`, `trap_stats` / `trap_log`, `tickets` / `ticket_participants`, and since v1.9 `giveaways`, `giveaway_entries`, `polls`, `poll_votes` and `reminders`, plus v2.0 `partners`. If SQLite cannot be opened (for example a read-only filesystem without `/data`), the bot falls back to an in-memory store and logs a warning so it still runs.

## Emoji and branding

- `assets/docke-emoji.png` (128×128) is the Docke emoji that gets uploaded automatically.
- The title emoji is resolved in this order: application emoji named `Docke` → server emoji named `Docke` → legacy emoji ID `1582400428161630248` → upload to each server where the bot can manage expressions. If none works, titles are sent without the emoji.
- The bot only ever adds the emoji once, at the start of the title; nothing else in a card adds emojis.

## Tests

```bash
npm test
```

Runs offline checks for parsing, Components V2 limits and command loading (including 100+ distinct commands), the unified card accent color, title emoji behavior, emoji/icon assets, button rules, moderation protections and role hierarchy, SQLite persistence (including warnings, giveaways, polls, reminders, trap logs and Fast game scores), invite validation, NSFW thresholds and URL safety, cleanup logic, interaction routing, v1.9–v2.2 template/monitor/partnership features, the `.fast` race and SQL leaderboard, `.servers` ownership/paging/invite links, and the new utility and moderation commands.

## Version

**Docke v4** — 105 distinct commands, interactive support tickets, and hardened Components V2 size handling.

### v4 changes

- **`.ggs @member`**: works in any guild the bot has joined except `1562196937506295928`, where it is blocked. After choosing a member by mention or ID, the bot DMs a private panel. Choose **In this server** or, for project owners and designated account `1568317536465068124`, select another server from the bot’s guild list. The recipient must belong to the selected guild and cannot be a bot. The bot needs Manage Roles and must outrank the Administrator role.
- **Project partner**: `1266041555865571410` is treated as a DockeDock owner alongside `OWNER_ID`, including access to `.servers` and other bot-owner controls.
- **Components V2 limits**: cards reserve subtitles and footers before truncation, bullet lists honor their exact budget, and overfull layouts compact paragraphs and reduce optional media before interactive controls.
- **Version label**: `Docke v4` in card footers and `.botinfo`.

**Docke v3** — 104 distinct commands, a persistent Fast leaderboard, expanded server utilities, and interactive support tickets.

### v3 changes

- **Interactive ticket system**: `.ticket setup` opens the support dashboard; use its dropdowns to select staff roles, ticket/archive categories, log channel, open limits and inactivity auto-close. Syncing staff access also applies new roles and revokes removed-role overwrites on open tickets. `.ticket panel [#channel]` publishes the public topic picker, and `.ticket status` lists open tickets. Members choose a topic and fill out a modal; private tickets support claiming, adding/removing participants, transcript export, rename, close, reopen, and confirmed deletion through component menus—not pipe-separated command options.
- **Ticket persistence and safeguards**: ticket records, participants and per-guild configuration are stored in SQLite. Ticket creation checks bot permissions and per-member limits, ticket channels are private by default, staff actions are permission-checked, and inactivity auto-close tracks message activity. Staff access comes from configured support roles, the server owner or Administrators (Manage Server alone does not bypass private channel overwrites). For Railway, use a persistent volume mounted at `/data` or set `DATABASE_PATH` to a durable path; SQLite alone does not make an ephemeral filesystem durable.
- **Command count**: Docke now loads 104 distinct command names; aliases are not counted.
- **Version label**: `Docke v3` in card footers and `.botinfo`.

### v2.7 changes

- **100+ unique commands**: v2.7 shipped 103 distinct command names, grouped by purpose rather than counting aliases toward the total.
- **New information commands**: account age, member join date, server creation/owner/ID, channel and role totals, cached bot/human counts, boosts, emojis and stickers.
- **New fun commands**: Rock-Paper-Scissors, random number and choice tools, ratings, ship/hug/high-five, offline jokes/facts, truth/dare, Would You Rather, random member, plus `.faststats`.
- **New text utilities**: word/character counts, case conversion, reverse/clap, Morse and binary encode/decode, Base64 and Discord timestamp conversion.
- **New moderation tools**: channel topic, safe announcements, pin/unpin by reply or ID, and recent-message cleanup by member or bot. Permission checks and Discord’s 14-day bulk-delete limit apply.
- **SQLite Fast leaderboard**: `.faststats` reports wins and best/average reaction time; results persist in the `fast_scores` table across restarts when SQLite is persistent.
- **Version label**: `Docke v2.7` in card footers and `.botinfo`.

**Docke v2.4.2** — server-list pages include available invite links.

### v2.4.2 changes

- **`.servers [page]`**: adds vanity/existing invite links where accessible, or generates a 24-hour invite in a public channel when the bot has **Create Instant Invite** permission. If invite permissions are unavailable, the server still appears without a link. The list remains project-owner-only and is delivered by DM.
- **Version label**: `Docke v2.4.2` in card footers and `.botinfo`.

**Docke v2.4.1** — removed the `.kill banall` bulk-ban option.

### v2.4.1 changes

- **`.kill banall` removed**: the command is no longer available; `.ki no longer available; `.kill` remains Administrator-only controlled cleanup with typed confirmations.
- **Version label**: `Docke v2.4.1` in card footers and `.botinfo`.

**Docke v2.4** — introduced the reviewed, confirmation-gated bulk-ban option in `.kill`.

### v2.4 changes

- **`.kill banall`**: the v2.4 release added a target preview and exact count-specific confirmation for banning targetable members and bots. The option was removed in v2.4.1.
- **Existing `.kill` cleanup**: requires **Administrator** and retains its typed delete confirmations.
- **Version label**: `Docke v2.4` in card footers and `.botinfo`.

**Docke v2.2** — Gemini-powered server template planning and reviewed installation.

### v2.2 changes

- **`.templete` / `.template`**: a server-owner / bot-owner Components V2 panel for turning a server idea into a proposed server layout. The modal keeps the idea private in Discord; it is sent to Google Gemini for generation, and the result is shown privately as a preview before anything changes.
- **Model choices**: the panel starts with common Flash/Flash Lite candidates, then **Load Models for This Key** fetches models that support content generation for that exact Google API key. Flash models are prioritized because free-tier quota may be available; free access, pricing, and quota depend on Google account, region, and current limits. A server can choose channels only, roles only, or both.
- **Safe, explicit installation**: the owner must click the matching Install button after reviewing the preview. The bot creates only missing categories/channels/roles, never deletes or edits existing items, uses normal channel permission defaults, and creates roles with **no permissions**. Installation needs **Manage Channels** and/or **Manage Roles** for the chosen scope.
- **Credentials**: server owners can set a server-specific Gemini key using the private Textbox modal opened from the Components V2 panel. After submission, the modal closes and the key is never displayed in the panel or reply. The key is AES-256-GCM encrypted in SQLite using a key derived from the bot token; rotating `DISCORD_TOKEN` means the Gemini key must be entered again. A persistent `/data` Volume retains this encrypted value. `GEMINI_API_KEY` in Railway Variables or `.env` remains an optional global fallback; keys are never logged or shown in public messages. Set optional `GEMINI_MODEL` for the default model.
- **Persistent drafts and server settings**: templates are stored in the SQLite settings table. For Railway, attach a persistent Volume mounted at `/data`; without a volume, deployment restarts can reset every SQLite-backed setting and saved template. `.botinfo` now distinguishes memory-only/local SQLite from a database path under `/data`, and production startup warns when the database is not under `/data`.
- **v2.2.1 model fix**: load the live catalog for the server key and choose a model listed for that key. Flash/Flash Lite models are prioritized, but free quota varies by Google account and region.
- **v2.2.2 reliability fix**: Gemini 5xx/503 responses are retried with bounded backoff; if a model remains unavailable, Docke tries other models listed for the key before returning a clear temporary-outage message. The footer for v2.2 releases was `Docke v2.2`.

**Docke v2.1** — released on GitHub as the `v2.1` tag/release: owner-controlled member security monitoring.

### v2.1 changes

- **`.monit @member [@role]`**: the server owner or a configured DockeDock project owner can monitor a human member's high-impact audit-log actions. It covers bot additions, bans/kicks, channel and role changes/deletions, permission overrides, webhooks, integrations, AutoMod, invites, message deletions, scheduled events and more.
- **Automatic containment**: on a monitored action, Docke attempts to remove the member's guarded and currently held high-risk roles, subject to **Manage Roles** and role hierarchy. If another moderator assigns a privileged role to a watched member, that role is removed and the owner is alerted.
- **Owner alerts**: alerts are sent by DM; `.monit channel #channel` additionally pings the server owner there, and `.monit channel off` returns to DM-only alerts.
- **Watchlist controls**: `.monit list`, `.monit remove @member` and `.monit off`. Watch settings persist across restarts; the server owner or a configured DockeDock project owner can configure them.
- **Version label**: `Docke v2.1` in card footers and `.botinfo`.

**Docke v2.0** — released on GitHub as the `v2.0` tag/release: partnership, role self-service, verification and join/leave automation.

### v2.0 changes

- **`.partner` (bot owner only)**: maintain partnerships in servers where the bot is present. The bot creates/reuses a `partnership` text room and posts an `@here` announcement with the DockeDock GitHub repository link; it never relies on inviting people to the owner's locked/incomplete Discord server. Supports adding by guild ID or invite, list/refresh/remove with confirmation, customized copy and an owner control panel.
- **`.roles`**: configure up to 25 self-assignable roles and post a grey-button menu. Members toggle their own roles; every click rechecks role existence, bot hierarchy and role permission safety.
- **`.verify`**: configure a verified role and optional unverified role, then post a one-click panel. Verification grants the configured role and removes the unverified role; roles with administrative or moderation permissions are rejected. Disabling verification removes the latest panel and clears its settings.
- **`.autorole`**: configure roles granted to human members on join. If verification is enabled, the configured unverified role is assigned on join as well; administrative, moderation and server-management roles are refused for automatic assignment.
- **`.leave` and welcome improvements**: configure and test leave messages with the same `{user}`, `{name}`, `{server}` and `{count}` placeholders; bots are skipped, leave messages do not ping, welcome cards no longer expose setup instructions and show the joining member's avatar.
- **Storage and security**: partnership records persist in SQLite (with in-memory fallback); partner controls are restricted to configured DockeDock project owners, and role-changing panels recheck permissions and hierarchy at click time.
- **Version label**: `Docke v2.0` in card footers and `.botinfo`.

**Docke v1.9** — released on GitHub as the `v1.9` tag/release.

### v1.9 changes

- **`.say` channel picker**: the Docke Say panel now carries a channel dropdown (text and announcement channels with the current channel preselected). Picking a channel redraws the panel with that channel baked into the **Write Owner Message** button, so the modal posts to the chosen channel. The `.say [#channel]` command form is unchanged and the modal still has exactly two textboxes.
- **`.giveaway`** (`.gw`): new giveaway system with a creation panel (channel picker + Create/Cancel), a four-field modal, a grey **Enter Giveaway** button that toggles an entry, SQLite persistence, an expiry watcher every 15 seconds, eligibility checks (required role / account age), automatic winner drawing, `.giveaway list`, `.giveaway end <id>` and `.giveaway reroll <id>`, plus `Started Giveaway` / `Ended Giveaway` logs.
- **`.pull`** (`.poll`, `.vote`): public poll system — `.pull create Question? | Option A | Option B` posts a poll card with vote bars, percentages, totals and a voting dropdown; one vote per member (a new choice replaces the old vote); `.pull list`, `.pull results <id>` and `.pull close <id>`.
- **`.remind`**: personal reminders with `.remind <duration> <text>`, `.remind list` and `.remind cancel <id>`; delivered by a watcher with a ping to the owner.
- **`.snipe [count]`**: shows the last deleted messages in the channel (in-memory, 5 per channel, 10 minutes, Manage Messages).
- **`.welcome`**: welcome channel and message with `{user}`, `{name}`, `{server}` and `{count}` placeholders, `.welcome status`, `.welcome test` and `.welcome off`.
- **Storage**: new SQLite tables `giveaways`, `giveaway_entries`, `polls`, `poll_votes` and `reminders` (with matching in-memory fallbacks when SQLite is unavailable).
- **Version label**: `Docke v1.9` in card footers and `.botinfo`.

**Docke v1.8** — released on GitHub as the `v1.8` tag/release.

### v1.8 changes

- **One fixed embed color**: all card types share Docke yellow `#FFD427` again — the v1.7 per-status accents (green/red/orange) were removed because mixed colors looked inconsistent. `accentColor` still overrides, and `accentColor: false` still sends a colorless container.
- **Verb-first titles**: every result title now reads as an action — `Docke Warned Member`, `Docke Banned Member`, `Docke Kicked Member`, `Docke Timed Out Member`, `Docke Softbanned Member`, `Docke Unbanned Member`, `Docke Locked Channel`, `Docke Unlocked Channel`, `Docke Removed Warning`, `Docke Cleared Warnings`, `Docke Deleted Messages`, `Docke Changed Nickname`, `Docke Updated Slowmode`, `Docke Sent Call`, `Docke Sent Message`, `Docke Updated Logs`, `Docke Trusted Invite`, `Docke Untrusted Invite`, `Docke Added Role`, `Docke Removed Role`, `Docke Updated Protection`, `Docke Reset Format`, `Docke Updated Format`, `Docke Stole Emoji`, `Docke Counted Members`, `Docke Completed Cleanup`, `Docke Cancelled Cleanup`, `Docke Ended Cleanup`.
- **Verb-first log titles**: moderation logs and system notices follow the same pattern — `Banned Member`, `Kicked Member`, `Warned Member`, `Timed Out Member`, `Removed Warning`, `Updated Roles`, `Added Emoji`, `Removed Emoji`, `Added Sticker`, `Removed Sticker`, `Created Channel`, `Deleted Channel`, `Created Role`, `Deleted Role`, `Bulk Deleted Messages`, `Triggered Spam Trap`, `Triggered Spam Trap Again`, `Triggered Mrbest Trap`, `Triggered Hackers Trap`, `Lifted Temporary Ban`, `Activated Raid Mode`, `Ended Raid Mode`, `Detected Unauthorized Bot`, `Moderated Image`, `Could Not Moderate Image`, `Needs Image Review`, `Completed Review`, `Decided On Image`, `Blocked Invite`, `Changed Configuration`, `Prepared Cleanup`, `Started Cleanup`, `Confirmed Cleanup`, `Finished Cleanup`, `Reported Cleanup Details`.

**Docke v1.7** — released on GitHub as the `v1.7` tag/release.

### v1.7 changes

- **Automatic 3D icons per card type**: every card now carries its own icon inside the description — success gets `DockeSafe`, error gets `DockeDeny`, warning gets `DockeShield`, info gets `DockeInfo`, and neutral cards stay clean. Pass `icon: null` to opt out, or `icon: 'key'` to choose another.
- **Status colors**: accents now follow the card type (`#3BA55D` success, `#ED4245` error, `#FAA61A` warning, `#FFD427` info/neutral). `accentColor` still overrides everything, and `accentColor: false` still removes the bar.
- **Tighter layout**: separators between body blocks and before the footer are compact (`Small`), while the header divider keeps its `Large` spacing so titles stay crisp.
- **Usage hints on errors**: failed commands now append a subtle `-# Usage: \`…\`` line when the command defines a usage string, without repeating it when the error body already explains the usage.
- **Clearer titles**: commands finish with specific titles — `Docke Member Banned`, `Docke Channel Locked`, `Docke Message Sent`, `Docke Call Sent`, `Docke Logs Updated`, `Docke Warnings Cleared`, and more. The silent-command fallback is now `Docke Done`.
- **Three new 3D icons** (15 total): `DockeWarning` (warning), `DockeLock` (lock), `DockeMute` (mute). Icons also appear on dropdown options in `.traps`, the role manager and NSFW review, plus the new panel icon for the role manager.
- **Thinking card clock**: the "thinking" placeholder now shows the `DockeClock` icon.
- **`.botinfo` upgrade**: now shows the Docke version, memory usage, ready/total icon count and the database state alongside the existing fields.
- **`.help` upgrade**: the overview lists every command's aliases in parentheses, and a footer hint explains how to get usage and permissions for one command.
- **Cosmetics**: the `.say` owner message now shows a relative `Published <t:…:R>` timestamp.

**Docke v1.6** — released on GitHub as the `v1.6` tag/release.

### v1.6 changes
- **Official link kept in a few places only**: `https://dsc.gg/dockedock` is no longer repeated everywhere. It now appears only in the **bot status** and **`.botinfo`**; `.say` (panel, owner message, result card) and `.help` no longer include it.
- **All buttons are grey**: `ui.button()` always uses `ButtonStyle.Secondary` (blue/green/red styles are ignored), so every panel — `.say`, `.traps`, `.kill`, `.mange-r` — has the same grey buttons. `ui.BUTTON_STYLE` exports the rule.
- **`.say` owner message without a picture**: the owner avatar/thumbnail was removed; the owner name is a plain signature line (`— Name`) marked with the crown icon. The `.say` panel uses the megaphone and gear icons, and the result card uses the safe icon.
- **Seven more 3D Fluency icons**: `megaphone` (DockeMegaphone), `crown` (DockeCrown), `gear` (DockeGear), `info` (DockeInfo), `fun` (DockeFun), `clock` (DockeClock) and `user` (DockeUser) — 12 icons in total, all uploaded automatically as application emojis (with the guild fallback).
- **Icons on more cards**: `.ping`, `.uptime` (clock), `.prefix`, `.setlogs` (gear), `.membercount`, `.infouser` (user), `.infoserver`, `.help` (info), `.8ball`, `.coinflip`, `.dice`, `.compliment` (fun), `.softban` (shield), `.timeout`, `.slowmode` (clock), `.warn` (info), `.unban` (safe), `.lock` (gear), `.call` (megaphone), and the `.say` cards (megaphone / crown / safe) — always inside the description, never in the title.

### v1.5 changes
- **New `.say` command (Administrator only)**: speak on behalf of the server owner. It opens a modal with **two textboxes** — **Title** and **Description** — and posts the written card in the channel (or in the `#channel` given to the command) with the owner's name and avatar. Regular members and non-administrators are refused.
- **Branding rule enforced in code**: card **titles only ever carry the Docke emoji**. The 3D Fluency icons moved from titles into the **descriptions** (v1.4 had them next to the title). `ui.titleText()` now ignores any icon argument so a second title emoji can never slip in.
- **Official server link**: https://dsc.gg/dockedock is now shown in the bot status, the `.say` owner message and panel, `.botinfo`, `.help` and the result cards.
- **Status refresh**: the presence rotation was replaced with three clearer lines — `Docke On Duty • Keeping Your Server Safe`, `Docke Guarding <N> Servers` (singular/plural aware) and `Official Server: dsc.gg/dockedock` — still inside Discord's 5 updates / 60 s presence limit.
- **Description polish**: the `.say` panel, owner message and result cards use the compact key/value layout, the owner signature and the shield icon inside the description.
- New helpers: `src/utils/links.js` (official links), `src/systems/say.js` (modal, panel, owner card, delivery) and the `say:*` interaction namespace (button + modal).

### v1.4 changes
- **Support New Icons**: five icons from the icons8 **3D Fluency** style now ship with the bot (`assets/icons/`: `shield.png`, `deny.png`, `trash.png`, `stats.png`, `safe.png`, 128×128 transparent PNG). At startup they are uploaded as application emojis (`DockeShield`, `DockeDeny`, `DockeTrash`, `DockeStats`, `DockeSafe`) — existing ones are reused, and a guild upload fallback runs when application emojis are unavailable. They appear on the Trap Room card, the `.traps` panel, `.traps status`, moderation results (`.ban`, `.kick`, `.delete`) and the `.kill` cleanup cards. Icons are omitted automatically if an upload fails, so cards never show a broken emoji.
- **Fixed Trap Embed**: the Trap Room message is now a simple, reliable card with **stats** — **Members Banned**, **Messages Deleted** — and a **Ban Log** of recent actions (ban / failed / deleted, newest first). Counters and log are stored in SQLite (`trap_stats`, `trap_log`) and the card is refreshed after every trap action or from the new `Trap Room Stats` dropdown option.
- **Trap bans instead of kicks**: the spam trap, flagged-spammer follow-up and mrbest trap now apply a **temporary ban** (same auto-lift watcher as the hackers trap) instead of a kick.
- **`Docke Failed` fallback**: when the bot cannot ban (missing **Ban Members**, role not high enough, or a Discord error), it deletes the offender's messages, records the failure in the stats/log, and posts a **`Docke Failed`** card in the channel (and DMs the member when possible) explaining why.
- New helpers: `src/utils/icons.js` (icon registry), `branding.refreshDockeIcons` / `ensureGuildIcons`, `traps.banTrapMember` / `banOrFail` / `recordTrapAction` / `refreshTrapRoomCard`.

### v1.3 changes
- **Fixed the `.traps` panel "didn't respond in time" error.** The panel's click handlers were registered with the wrong shape, so every click was silently ignored and never acknowledged Discord's 3 second window. They now unpack the router payload correctly, and every panel (`.traps`, `.kill`, `.mange-r`, NSFW image review) acknowledges the interaction **first** (`deferUpdate()`) and only then does slow Discord work, painting the result with `editReply()`.
- **Explicit fallback if the first fix ever fails**: when a deferred update cannot be completed the bot falls back to `interaction.message.edit()`, then to an ephemeral follow-up card. A router-level safety net also answers any handler that returns without acknowledging, so Discord never shows "didn't respond in time" again.
- **Dropdowns instead of walls of buttons**: `.traps` uses one select menu for every trap/setting, `.mange-r` uses one select menu for Add / Remove / Refresh / Close, and the NSFW review card uses one select menu for Delete / Allow. Component order is tidied (dropdown first, then small action rows, then Cancel/exit).
- **Modal fixes**: `Trap Room Name` and `Temp Ban Duration` modals now resolve their setting correctly (`traps:modal:<setting>`) and acknowledge before renaming the room or saving the duration.
- **Legacy buttons still work**: panels posted by v1.2 keep responding (their `traps:*`, `kill:*`, `rolemgr:*` and `nsfwreview:*` buttons are still routed).
- New helpers: `src/utils/interact.js` (ack-first helpers + fallback chain) and `ui.select()` (string select menu builder).

### v1.2 changes
- **New `.traps` command and protection system**: **A spams trap** (one decoy room; writing there gets you kicked and your new message deleted, old messages kept), **A mrbest trap** (kicks accounts that dump 4+ images in a burst — fake receipts / fake money proof), and **A hackers trap** (deletes other-server invites and NSFW links, then applies a **temporary** ban that is lifted automatically and blocks rejoin while active).
- **`.traps` interactive panel** with buttons for each trap, trap room name (modal), temporary ban duration (modal), active temp bans and refresh.
- **`.steal` naming**: stolen emojis are now named `<server>_<emoji>` by default (for example `arena_hiii`); the owner or a **Manage Server** member can change the format with `.steal format {N}~{name}` (tokens `{server}`/`{N}`, `{name}`/`{E}`, `{id}`) and reset it with `.steal format reset`.
- **Embed style refresh**: the card layout is airier — a Large-spacing divider under the title, grouped body blocks, compact `label  value` rows in key/value blocks and an optional small subtitle line. All cards stay Components V2 with the same Docke yellow.
- New SQLite table `temp_bans` for temporary bans that survive restarts.

### v1.1 changes
- Fixed commands that crashed when discord.js emitted `messageCreate` without a `client` argument (`.call`, `.avatar`, `.banner`, `.infouser`, `.infoserver`, `.botinfo`, `.ping`, `.uptime`, `.antiraid allow`, `.steal` by name, invite validation). The client is now always resolved from `message.client`.
- `Docke Think..` moved out of the bot status into the command's card: the card is edited with the final result or error.

## License

MIT
