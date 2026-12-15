# DockeDock

DockeDock is a prefix-command Discord system bot for a Deobfuscation community: moderation, roles, protection, information, utility and a controlled server cleanup flow.

- **Prefix commands only**: default prefix `.` (configurable with `PREFIX`).
- **Components V2 only**: every bot response is a V2 container with text displays, buttons and select menus. No classic embeds, no content messages.
- **Branding**: one unified accent color for every card, the Docke yellow `#FFD427`. The single custom Docke emoji appears only at the start of card titles, exactly once, and is omitted automatically if no emoji is available. Footer: `DockeDock System • Docke v1.1`.
- **Automatic Docke emoji**: on startup the bot looks for a `Docke` emoji. If none exists it uploads `assets/docke-emoji.png` as an **application emoji** (available in every server the bot is in). If application emojis are unavailable it uploads it into each server where it has **Manage Expressions** (including servers it joins later). No manual emoji upload is needed.
- **Presence**: the bot status only rotates between **`Docke Working In Your Job`** and **`Docke Run In: <server count>`**. Thinking feedback is never written to the bot status (it would flicker with many servers/commands and hit Discord's presence rate limit).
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

### Roles

| Command | Description |
| --- | --- |
| `.role @user @role [reason]` | Add a role with hierarchy and escalation protection. |
| `.unrole @user @role [reason]` | Remove a role with hierarchy protection. |
| `.mange-r @user` | Interactive Components V2 role manager panel for a member. |

### Protection

| Command | Description |
| --- | --- |
| `.automode <on|off|status>` | Invite-only mode: deletes invite links that are not trusted. |
| `.trustinvite <add|remove|list> [invite]` | Manage trusted invite codes for automode. |
| `.nsfw <on|off|status|channel #ch>` | Image moderation settings and review channel. |
| `.antiraid <status|on|off|allow|remove|list|limit|endraid>` | Anti-raid settings and trusted-bot allowlist for kicks on unauthorized bot joins. |

### Information

`.infouser [@user]`, `.infoserver`, `.avatar [@user]`, `.servericon`, `.membercount`, `.botinfo`, `.uptime`, `.ping`, `.prefix`, `.roleinfo @role`, `.channelinfo [channel]`, `.banner [@user|server]`.

### Utility

`.help [command]` (category overview or details for one command), `.steal` (copy a custom emoji into the server: mention it, write its name, or reply to a message containing it; up to 5 emojis at once, with size and slot checks).

### Fun

`.8ball <question>`, `.coinflip`, `.dice [count]`, `.compliment [@user]`.

### Server Management

| Command | Description |
| --- | --- |
| `.setlogs #channel` | Set the moderation log channel. |
| `.protect <list|add|remove> <type> <resource>` | Protect channels, roles, emojis and stickers from `.kill`. |
| `.kill` | Controlled cleanup flow with select menus, previews and typed confirmation. |

## `.kill` cleanup flow

`.kill` requires Administrator and is the only destructive bulk command. It never deletes anything until the final confirmation:

1. Choose a resource type: **Rooms**, **Categories**, **Roles**, or **Emojis & Stickers**.
2. Choose a mode: **Select Specific** or **Delete All**.
3. Select resources across pages (up to 25 per page) or review the full Delete All list.
4. Review a preview listing targets and protected resources (the active channel, `@everyone`, managed roles, roles/channels the bot cannot manage, and anything added with `.protect`).
5. Final confirmation:
   - **Select Specific**: press `Confirm Delete`.
   - **Delete All**: press `Confirm Delete`, then type the exact phrase in the modal (`DELETE ALL ROOMS`, `DELETE ALL CATEGORIES`, `DELETE ALL ROLES`, `DELETE ALL EMOJIS`, or the `... AND CHILDREN` / `... AND STICKERS` variants).
6. Results report what was actually deleted, failed and skipped. Confirmation windows expire after 2 minutes and panels after 3 minutes; `Cancel` works at every stage.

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
| `OWNER_ID` | No | Your Discord user ID; bypasses command cooldowns. |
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
4. Add a **Volume** mounted at `/data` so the SQLite database survives redeploys: right-click the project canvas -> **Add Volume** (or `Ctrl/Cmd+K` -> "volume") -> attach it to the DockeDock service -> mount path `/data`. The bot automatically writes `/data/dockedock.sqlite` when `/data` exists and is writable. **Without a volume every redeploy wipes settings, warnings, trusted invites/bots and protected resources.**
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
- Score between `NSFW_REVIEW_THRESHOLD` and `NSFW_HIGH_THRESHOLD`: posts a review card to the configured review channel with **Delete Message** and **Allow Message** buttons for moderators with Manage Messages.
- API failures (bad credentials, quota/usage limit, network, 5xx) or missing configuration never delete anything; the image is left untouched and the failure is logged once per 5 minutes per server. Rate limiting (HTTP 429 / `usage_limit`) pauses calls for 30 seconds.

Sightengine free accounts include a monthly operation quota; check the plan on the dashboard if moderation stops responding.

## Persistence

SQLite tables: `settings` (per-guild configuration), `warnings`, `trusted_bots`, `trusted_invites`, and `protected_resources`. If SQLite cannot be opened (for example a read-only filesystem without `/data`), the bot falls back to an in-memory store and logs a warning so it still runs.

## Emoji and branding

- `assets/docke-emoji.png` (128×128) is the Docke emoji that gets uploaded automatically.
- The title emoji is resolved in this order: application emoji named `Docke` → server emoji named `Docke` → legacy emoji ID `1582400428161630248` → upload to each server where the bot can manage expressions. If none works, titles are sent without the emoji.
- The bot only ever adds the emoji once, at the start of the title; nothing else in a card adds emojis.

## Tests

```bash
npm test
```

Runs offline checks for parsing, Components V2 limits, the unified card accent color, title emoji behavior, the automatic application/guild emoji upload, presence rotation and the in-card thinking flow, invite validation, SQLite persistence, NSFW thresholds and URL safety, cleanup protection and deletion logic, command loading and role hierarchy rules.

## Version

**Docke v1.1** — released on GitHub as the `v1.1` tag/release.

### v1.1 changes
- Fixed commands that crashed when discord.js emitted `messageCreate` without a `client` argument (`.call`, `.avatar`, `.banner`, `.infouser`, `.infoserver`, `.botinfo`, `.ping`, `.uptime`, `.antiraid allow`, `.steal` by name, invite validation). The client is now always resolved from `message.client`.
- `Docke Think..` moved out of the bot status into the command's card: the card is edited with the final result or error.

## License

MIT
