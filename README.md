<p align="center"><img src="public/icon.svg" width="88" alt="Recon"></p>
<h1 align="center">Recon</h1>
<p align="center">Scouting for VEX V5 teams.<br>Made by <b>Invictus 52111A</b>.</p>

Recon is a phone-first scouting app. A team signs up once with its VEX team number, shares its team code, and
everyone on the team scouts together, live: match notes, scouting forms, rankings, OPR and a finals picklist.
It keeps working on bad venue wifi and installs to the home screen like an app.

Every team's scouting is private to that team. Event lists, matches and rankings come from VEX Events.

## For teams
1. Open Recon and tap **Set up a new team**. Enter your team number; Recon checks it on VEX Events.
2. You get a **team code** (like `G5TS-3M3X`). Share it with your team.
3. Teammates open Recon, tap **Join your team** and enter your team number and the code.
4. On the Event tab, use **Find an event** (your team's events, what's coming up, or earlier this season; search by name,
   city or code) and tap **Add**. Or type an event code (e.g. `RE-V5RC-26-5068` or `VE-V5-26-66510`) or paste the event page link, and press **Import**.

**Spectators.** Parents, friends and other teams can choose **Spectator** on the sign-in screen and enter a team number, no code,
to follow that team: matches with times and fields, rankings, OPR and skills, view-only. They never get the team's scouting
notes, scout names or picklist, and the server rejects anything that would change data. The team has to be on Recon already.
A team can turn this off in Team settings → Spectators.

Lost the code? Anyone already signed in can see it in **Team settings** (Event tab → More), and can make a
new one there; the old one then stops working on every phone.

**Recovery key.** Setting up a team also gives a recovery key (like `ABCD-EFGH-JKMN-PQRS`). The coach or mentor keeps it
somewhere safe, not in the team chat. If **nobody** is signed in and nobody has the team code, tap **Lost the code?** on
the sign-in screen, enter the team number and recovery key, and get a new team code (the old one stops working). Teams
without a key (set up before keys existed) make one in Team settings → Recovery key. If the key is lost too, the app's owner
can reset the code (see Admin).

## What's in it
- **Agenda** (switched off for now, `AGENDA_ON` in `public/app.js`): on the Event home, the day's schedule as a timeline with a **Now** marker (registration, inspection, matches begin ...). The team types it in (Add / Edit on the card); it's shared live, works offline and spectators can read it. Stored on the event as `agenda`.
- **Matches**: your matches or all of them, when each is scheduled and which field it's on, scores, W/L, and strategy / partner / opposition notes per match.
- **Event tab**: one place for the event. The picker sits on top, then **Teams** (searchable, with rank, skills and OPR on
  each row), **Rankings**, **Skills** and **More** (event notes, import another event, team settings).
- **Scouting**: the Scout tab is the one place to write it (a team's page has a **Scout this team** button that opens it).
  One overall entry per scout per team, plus one per match watched; averages on each team's page. The list opens on
  **To scout** so you can see what's left. The form is split into titled sections (Autonomous, Driver, Robot, Scoring,
  Toggle, Overall); every field keeps its label once filled in, ratings say what 1 and 5 mean, and **Toggle mechanism**
  is a text box for describing how they toggle. Saved entries are shown grouped and labelled.
- **Rankings & OPR**: official rankings from VEX Events (refreshed with the scores), OPR / DPR / CCWM worked out
  from qualification scores, calculated standings until the official ones exist. Average and high score per match too.
- **Skills & season stats** (Event tab → Skills, and each team's page): works with no matches being played. For every team
  at the event: highest and average driver and autonomous (programming) skills, the combined score and who leads the field,
  for the whole season or just this event. A team's page adds its season record and win rate, average and high score, every
  event it has played and its awards. It comes from VEX Events for the whole season, so the event must be imported with its
  event code. The server loads it a few teams at a time (about a minute for a full event, 3 requests per team) the first
  time an event is opened and again once it is 6 hours old; **Refresh** on the Skills page loads it now.
- **Robot photos**: added while scouting (Robot section of the form) and shown on each team's page; up to 3 photos per team per event (camera or gallery), shared with your team. The phone
  shrinks each to about 150 KB before sending, and with no signal they wait and upload later. They sit in D1 in their own
  `photos` collection (no extra table or storage service, nothing to set up), are fetched only when a team's page opens, and are
  never shown to spectators. A team keeps photos for its 5 most recent events (by start date); older ones are deleted automatically.
- **Bracket**: once the finals begin, a **Finals bracket is out** notice on the Matches tab opens every elimination round with the scores and winners, and empty slots for what's still to come.
- **Scouting jobs and order**: anyone on the team can ask a teammate (or anyone) to scout a team, from the Scout tab (**Assign a team**) or a team's page (**Assign to a scout**, **Scout ASAP**), with an optional note. The Scout tab shows each scout **Your scouting order**: ASAP jobs first, then the teams in our upcoming matches (soonest match first; in one match our partner before the opposition), then other jobs. Teams someone already scouted, or that another scout has as a job or dibs, are left out of your order. A job clears when its scout saves a scouting entry for that team (or taps Done). **Team scouting jobs** lists every open job. Jobs for you also show as a badge on the Scout tab and a card on the Event home. Scouts are identified by the name picked on each phone (Team settings → Scouts), so two people using the same name share jobs.
- **Notifications** (Team settings → Notifications, per device): a notification for a new job or ASAP request, and a heads-up about 10 minutes before a team in your order plays. With the VAPID keys set (see below) they come as Web Push even when Recon is closed; without them, or where push isn't available, they show inside the app. On iPhone and iPad push only works once Recon is added to the Home Screen (iOS 16.4 or later). Heads-ups for assigned teams are pushed by the server; the rest of your order only reminds you while Recon is open.
- **Livestream and match jumping**: when an event is streamed, the Event home has a **Watch livestream** button beside your name. It opens the stream in Recon with a **Find a match** search by team number or match number; for YouTube streams Recon jumps to the exact moment of any played match (or tap **Watch** on a match); Vimeo, Twitch and YouTube channels play in Recon too, from the live point. **Team streams** (Event → More) lists every livestream of a team this season. Needs the optional `YOUTUBE_KEY` below for automatic jumping.
- **Auto Scout** (testing, the **Auto** tab; `ON` in `public/auto.js`): Claude watches the event's YouTube livestream and writes
  down what each robot did in each match (robot, autonomous, driver control, end of match, contact with other robots, problems),
  then keeps a written report on every team it has watched (with strengths, weaknesses and what to watch for). Facts and plain
  writing only: no ratings, grades or numbers out of ten. It's kept apart from the team's own scouting: its data lives in its
  own `auto` collection, never touches notes, scouting, the picklist or `/state`, and spectators can't see it. See
  [Auto Scout](#auto-scout-testing) below.
- **Picklist**: drag or use the arrows; rank and OPR shown on each row. Alliance requests live here too, with an **Add to picklist** button.
- **Live and offline**: teammates' changes show up within seconds; with no signal, changes are kept on the phone
  and sent when it's back (the header shows `Offline · 3 unsaved`).
- Light and dark mode, animations that respect "reduce motion", installable (PWA).

## Hosting it (Invictus 52111A)
Recon runs on Cloudflare Pages: the page in `public/`, one Pages Function (`functions/api/[[path]].js`) that answers
`/api/*` and holds the VEX Events API key, and a D1 database (`schema.sql`) that stores every team's data, kept apart per team.
The live site is **https://vexrecon.pages.dev**.

### Deploy to vexrecon.pages.dev
Needs Node.js and a free Cloudflare account.

1. Sign in and create the database (once):
   ```
   npm install
   npx wrangler login
   npx wrangler d1 create vexrecon
   ```
   (Already done for this project: `wrangler.toml` has the `vexrecon` database id.) Otherwise copy the `database_id` it prints into `wrangler.toml`.
2. Create the table:
   ```
   npm run db:remote
   ```
3. Create the Pages project (once) and deploy. The project name `vexrecon` is what makes the address `vexrecon.pages.dev`:
   ```
   npx wrangler pages project create vexrecon --production-branch main
   npm run deploy
   ```
   (Or in the dashboard: Workers & Pages → Create → Pages → connect the GitHub repo, build command empty, output
   directory `public`, then Settings → Bindings → add a D1 binding named `DB` pointing at `vexrecon`.)
4. Add the secrets: Workers & Pages → vexrecon → Settings → Variables and Secrets (or `npx wrangler pages secret put ROBOTEVENTS_KEY`).
5. Deploy again so the variables take effect (`npm run deploy`, or retry the latest deployment in the dashboard).

| Variable | |
|---|---|
| `ROBOTEVENTS_KEY` | VEX Events API key (secret). Needed to import events and to check team numbers at sign-up. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Optional, secret. Turn on push notifications (see below). Without them notifications only show while Recon is open. |
| `YOUTUBE_KEY` | Optional, secret. A free YouTube Data API v3 key. Lets Recon work out where each match is in a YouTube stream and jump to it. Without it streams still play in Recon, but from the live point instead of the match. |
| `ANTHROPIC_API_KEY` | Optional, secret. An Anthropic API key (console.anthropic.com). Turns on Auto Scout; each match it watches is billed to this key. |
| `AUTO_DAILY_LIMIT` | Optional. The most matches each team can send to Auto Scout in a day (default 300), to cap spending. |
| `AUTO_MODEL` | Optional. The Claude model Auto Scout uses (default `claude-opus-5-5`). |
| `VAPID_SUBJECT` | Optional. Contact for the push services, `https://…` or `mailto:…` (default `https://vexrecon.pages.dev`). |
| `ADMIN_CODE` | Optional, secret. Lets the owner reset or remove a team (see below). |
| `TEAM_CODE` | Only for the original single-team install: the old Invictus code. The first time 52111A signs in with it, 52111A is set up as a team (its data space is `scout`). Can be removed afterwards. |
| `LEGACY_TEAM`, `LEGACY_TEAM_NAME` | Optional overrides for that original team (default `52111A`, `Invictus`). |

**Moving over from Netlify.** Data kept in Netlify Blobs is not copied across: teams set up again (or sign in with their
old code, for 52111A) and re-import their events. Scouting notes made on Netlify have to be exported from the old site first.

**Free plan limits.** A request may make at most 50 calls to VEX Events and uses about 10 ms of CPU. A full event import
makes 1 + (team pages) + (one per division) calls (24 for a 10-division, 700-team event) and gets the rankings on the next
quick refresh if there are too many calls left. The team code check is kept light for the CPU limit (see Security notes).
The phones check for changes every 10 seconds, which stays well inside D1's free reads.

### Push notifications (optional)
Push needs a VAPID key pair, made once. On your PC with Node.js:
```
node -e "const c=require('crypto'),k=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'jwk'});console.log('VAPID_PUBLIC_KEY='+Buffer.concat([Buffer.from([4]),Buffer.from(k.x,'base64url'),Buffer.from(k.y,'base64url')]).toString('base64url'));console.log('VAPID_PRIVATE_KEY='+k.d)"
```
Add both values as secrets (Workers & Pages → vexrecon → Settings → Variables and Secrets, or `npx wrangler pages secret put VAPID_PUBLIC_KEY` and the same for `VAPID_PRIVATE_KEY`), then deploy again. Keep the private key secret. If you ever change the keys, every phone signs up again by itself the next time Recon opens.

Paste only the part after `=` (Recon also copes with the `VAPID_…=` prefix, quotes and stray spaces). Add them to the **Production**
environment (and Preview too if you test on `beta`). Cloudflare Pages only gives secrets to deployments made **after** they were added,
so a secret added on its own does nothing until the next deploy (Deployments → … → Retry deployment, or push a commit).
To check: Team settings → Notifications says whether the server can send push and why not, and **Send a test** sends a real push
to that phone through the server.

### Auto Scout (testing)
Claude reads pictures, not video, so one **computer** does the watching: open Recon in Chrome or Edge on a laptop at the
event (or at home), go to **Auto → Run** and press **Start**. The browser asks what to share: pick **This tab**. Recon then
plays each played match of the stream in its own player (at 2x by default), takes 12 to 24 pictures through the match (more
in the 15-second autonomous), crops them to the player and sends them to the server, which asks Claude to write the match up
for all four teams, then rebuilds those four teams' reports. It works through the played matches oldest first, then waits for
new ones. Keep the tab in front (other windows on top are fine) and the computer plugged in; it pauses when the tab is hidden.
Two computers can run it at once: each claims a match before watching it. Phones can't share their screen with a web page,
so they only read the results (Auto → Teams and Matches).

It needs the event's stream to be a YouTube stream Recon can skip in (the same as **Watch** on a match: `YOUTUBE_KEY` set),
and the `ANTHROPIC_API_KEY` secret. Each match is one request with the pictures (about 700 tokens each, so roughly 13,000 tokens
in at 16 pictures, plus Claude's write-up) and one shorter text request for the reports. `AUTO_DAILY_LIMIT` caps it per team.
Requests use structured output (so the write-ups always have the same parts), adaptive thinking and server-side fallbacks.

**Teaching it** (Auto → Teach, and a team's page): a **game guide** for the season (field, game pieces, scoring), **how to spot**
a team's robot on the stream, and **corrections** to anything it got wrong. All three go into every request, and corrections
win over Auto Scout's own notes. **Download training data** gives a JSON file with everything it was taught and wrote, at every
event, including the video and the second each match starts at, so the frames can be found again. **Start this event over**
deletes the write-ups for one event (the teaching stays).

The pictures go to Anthropic to be read and aren't stored by Recon; nothing from the team's own scouting is sent. The server
code is `lib/autoscout.js` (loaded only for `/api/auto/*`); the tab is `public/auto.js`. It uses the npm package
`@anthropic-ai/sdk`, so run `npm install` before `npm run deploy` (Cloudflare's Git builds install it from `package.json`).

### Admin
If someone sets up a team number that isn't theirs, or a team has lost both its code and its recovery key, give it a new code
or remove it. Easiest: on the welcome screen or About, tap the Invictus logo 11 times. A dialog asks for the admin code and a
team number, then gives a new code or removes the team. Or from a terminal:

```
curl -X POST https://vexrecon.pages.dev/api/admin -H "content-type: application/json" \
  -d '{"adminCode":"<ADMIN_CODE>","team":"1234B","action":"reset"}'
```

`reset` returns a new team code; `remove` deletes the team's sign-up (its data is kept, so it can be
restored).

### Security notes
- Team codes are generated (8 characters, about 40 bits), stored only as salted PBKDF2 hashes, and checked in
  constant time. The recovery key (16 characters, about 80 bits) is stored the same way. After 10 wrong codes or
  wrong recovery keys a team number is locked for 10 minutes.
- The VEX Events key never reaches the browser.

## Preview on your PC
Needs Node.js. Create `.dev.vars` in this folder:
```
ROBOTEVENTS_KEY=your-key
ADMIN_CODE=anything
```
(Add `ANTHROPIC_API_KEY=…` to try Auto Scout.)
Then:
```
npm install
npm run dev
```
Open http://localhost:8888 (or `http://<your PC's IP>:8888` on a phone on the same wifi). The data is kept in a local D1
database under `.wrangler/`. Without a real API key, team numbers aren't checked and event import won't work; add events,
teams and matches by hand instead.

## Licence
Proprietary. Copyright © 2026 Invictus 52111A. All rights reserved. See [`LICENSE`](LICENSE).
Recon is not affiliated with or endorsed by VEX Robotics or the REC Foundation.
