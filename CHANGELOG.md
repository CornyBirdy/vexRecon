# Changelog

All notable changes to Recon (made by Invictus 52111A). Newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The version shown on the About screen is `APP.version` in
`public/app.js`.

## [Unreleased]

## [1.17.0] - 2026-12-24: Laptop layout, arrow keys and a double tap fix

### Added
- **A layout for laptops.** On a wide window the tabs move to the left side, the top bar is one line, matches and teams sit side by side, rankings open as a table, and a team's Auto Scout notes, the picklist and the livestream use both halves of the screen. It turns itself on by the width of the window. Team settings → Layout on this device can fix it to Phone or Laptop. Phones look the same as before.
- **Arrow keys in the video player.** Left and right skip 5 seconds, in the livestream, the match jumper and clips, without clicking the video first. Space plays and pauses, M mutes, F is fullscreen.

### Fixed
- **Double tap to skip didn't work on some phones.** The player waited for the browser's click, which iPhones can hold back or drop on a quick second tap. It now follows the finger itself.
- **Several quick skips add up properly**, and skipping back inside a clip still stops at the clip's end.

## [1.16.0] - 2026-12-24: Match clips play from the livestream

### Changed
- **Match clips now play from the livestream itself.** Tap a clip and the stream's own player opens at that moment, with a line saying which robot to watch (alliance, start wall and what it looks like). Nothing has to be uploaded or stored for it. On VEX TV this works once that day's stream has ended; until then the newest clips, and those of the teams we meet next, are short video files as before.

## [1.15.0] - 2026-12-24: Auto Scout notes, clips and briefs, match lists open at the current match

### Added
- **Auto Scout notes on teams and matches.** Our laptops watch the matches and send what they wrote. A team's page shows its notes match by match; an opened match shows what happened, robot by robot, and the brief we had before it. Only our team sees it, never spectators.
- **Match clips on every team.** Full autons from every match, plus scoring, Toggle play, defense, highlights and fails, each a tap away and sorted by kind. The videos have free storage of their own, apart from Recon's main data (see the README).
- **Suggested top 10 on the Picklist tab.** Auto Scout's suggestion with the reasons, updated as it watches more. Our own picklist sits below it, empty until we add teams (one tap from the suggestion).

### Changed
- **Match lists open at the match being played.** Our matches, All matches and By team now go straight to the match on the field (or the next one up) when you open them, and a **Back to top** button floats above the tab bar. Before an event starts, or once it is over, they open at the top. Live updates never move the list while you're reading it.

## [1.14.0] - 2026-12-07: Team names on the bracket, current match marker, bracket fixes

### Added
- **Team names on the Finals bracket.** A Team names button at the top of the bracket shows each team's name under its number. It is the same setting as the Matches tab, so your choice is shared and remembered.
- **The match list marks where the event is up to.** The match on the field now gets a green "On the field" tag (or "Up next" between matches). When that match isn't in the list you're looking at (for example in Our matches), a line shows where it falls between your matches. Current match jumps to it.

### Changed
- **Removed the Next match button.** The marker in the list does its job, and Current match is still there.

### Fixed
- **The bracket no longer jumps back to the round of 16 while you scroll it sideways.** Every live update redrew the bracket and threw it back to the first round. It now keeps its place, and opens at the round being played.
- **Finals times were wrong.** VEX Events gives elimination matches no scheduled time, and Recon showed that blank time as 9:30 am (midnight UTC on 1 Jan 1970 in Adelaide). Elimination matches now show when they started, an estimated time once the eliminations are under way (from the gap between matches so far), or "Time not set yet".
- **Finals in the match list said the field twice** (for example "IFI · IFI") when there was no time.

## [1.13.0] - 2026-12-07: Next match, smoother Event tab, bracket colours

### Added
- **Next match button on the Matches tab.** Next to Current match, it jumps to the next match that has not started yet (in Our matches, our next match; in All matches and By team, the next one in that list).

### Changed
- **The Finals bracket shows red and blue alliance colours** on each side of every matchup.

### Fixed
- **The jump buttons now highlight the card after the scroll finishes.** The highlight used to start on a timer, so on a long smooth scroll it could play before the card arrived. It now waits until the scroll has stopped.
- **The Event tab no longer replays everything each time you go back to it.** The rank and wins numbers used to count up from zero and the dot charts flew in again on every tab switch. Now a page you've already opened comes back as it was: numbers only count when they actually change, and the cards only animate the first time you open the page.
- **Switching to the Event tab is smoother on phones.** Sorting the team list (done on every redraw) was made about three times faster, and the page no longer repaints for a fifth of a second while the new tab slides in. In a 4x slowed-down test, the rendering work in the second after tapping Event fell from about 310 ms to about 140 ms (and from about 475 ms to about 255 ms at 6x).

## [1.12.0] - 2026-12-07: Disqualification fix

### Fixed
- **A disqualified team now counts as a loss, and the other alliance as a win.** VEX Events does not mark a disqualification in the match data, only in the official records. When a team's official wins are one fewer than its scores give it, Recon finds the match, shows a DQ tag on that team, gives the other alliance a win too (the DQ'd team's partner keeps the result by score), so Our matches, the win bar, team pages and team filters match the official standings (for example Q70 at Nationals, 108–107 for red but red was DQ'd).

## [1.11.0] - 2026-12-06: Livestream clips, player gestures, Current match

### Added
- **Clip the livestream and attach it to a team.** The livestream player has a scissors button. It opens a Save a clip panel under the video: pick the last 10, 20, 30 or 60 seconds, or set the start and end yourself (Now, −5 s, +5 s), Preview it, choose the team (the teams in the match that was on come up as buttons, or type another), add an optional note, and Save. Nothing is recorded; Recon remembers which stream video and which seconds, so clips cost nothing to store and sync to your team like other scouting notes. Saved clips are in the team's page (Clips) and on its scouting form (Livestream clips). Tap one to replay it in Recon's player, where it pauses at the end; Replay, Open on YouTube and Delete are there too. Only YouTube streams Recon can control can be clipped.
- **Current match button on the Matches tab.** A button next to Team names scrolls the list to the match being played right now (or the next one up) and gives it a quick highlight. In Our matches it goes to the first of our matches from that point on.
- **Livestream gestures.** In the player, double-tap to skip 5 seconds forward (double-tap the left third to go back 5; keep tapping to keep skipping), and press and hold to play at 2x until you let go. A small pill shows what happened. Single tap still shows or hides the controls. Vimeo and Twitch streams keep their own controls.

## [1.10.0] - 2026-12-06: Custom player controls, multiple streams per event, 12-hour clock

### Fixed
- **Switching to the Event tab is smoother on a phone.** The green dot in “Live now” pulsed by redrawing a glow around it, which made the phone repaint the whole page on every frame, both while the tab slid in and for as long as you stayed on it. It is now a ring the graphics chip scales and fades, so it looks the same without the cost. The big rank and match numbers also count up without re-laying-out the whole card, and the rank graph’s dots animate by column instead of one by one.

### Changed
- Skills: Season best / This event is back as a switch under the description. The corner button now only sorts.

### Added
- **12-hour or 24-hour clock.** Event → More has a Time format card (Device, 12-hour, 24-hour). It changes every clock time in Recon on that device (match times, the Synced time, stream times, notes) and is kept per device.
- **Events with more than one stream.** Some multi-day events stream a different video each day, or one per division or field. Recon now keeps every link VEX Events lists for an event, and reads the videos behind all of them.
- **Pick a stream in Watch livestream.** When an event has more than one stream, a Streams card shows each one (Day 1, Day 2…, or the label your team gave it) with when it started. Searching for a match, and each match's Watch button, pick the right day's video on their own by when the match was played. If streams overlap (one per field), the one whose label or title names the match's field wins.
- **Add more than one stream link** in More → Livestream, each with an optional label like "Day 2". Your links replace the ones VEX Events lists; there's a button to start from the VEX Events links and add to them. One link works as before.
- Team streams looks through all of an event's streams, so a team's matches on every day jump to the right video.

- The livestream player in Watch livestream and Team streams has its own clean controls instead of YouTube's: play and pause, a seek bar with the time, a Live button that jumps to the live edge (live streams), mute and fullscreen. The controls fade away while it plays and come back when you tap the video. Match jumping works as before.
- Fullscreen turns the phone to landscape on its own and keeps Recon's controls on screen. On iPhone, which has no fullscreen for web video, the player fills the screen instead.
- Vimeo and Twitch streams keep their own controls. If YouTube's player can't start, the stream falls back to YouTube's own controls.

### Fixed
- **Resetting a scouting entry now removes it.** Reset used to save a blank entry, so the team stayed in the Scouted tab and still counted as scouted (and hid from scouting order). It now deletes the entry, so the team goes back to To scout.

## [1.9.0] - 2026-12-05: One Watch livestream button, Find a match by team or match number

### Changed
- **One Watch livestream button.** The Livestream card on the Event home is gone (its Find a match and Watch live buttons did the same thing). A single **Watch livestream** button sits at the top right of the Event home, beside your name, and wraps under it on a narrow phone with a long name.
- **The livestream screen is redesigned.** The player is on top, with a **Find a match** section below it: switch between **By team** and **By match**, type a team number (52111A) or a match number (Q12, or just 12), and tap a result to jump the video to that match. Team search also offers that team's streams at other events.
- Opening the stream from a match's Watch button shows that match in the search.
- Team streams (Event → More) stays as it was: it finds a team's streams across every event it entered, which the livestream screen (one event) doesn't.

## [1.8.0] - 2026-12-05: The livestream plays inside Recon

### Changed
- **Watch live, Watch, Find a match and each match's Watch button no longer open VEX Match Jumper.** They open the stream in a player inside Recon: YouTube videos, a YouTube channel's live stream (Recon works out the channel from an @handle link on the server), Vimeo and Twitch. Facebook and other pages that can't be embedded still open in a new tab.
- **When Recon can't skip to a match** (Vimeo streams, or YouTube streams on a server without a YouTube key), the stream still plays here from the live point, with a short note saying why (and the match's start time when you came from a match), and an **Open on YouTube / Vimeo** button. Find a match only shows when Recon can skip to matches.
- **Team streams** plays every event's stream in the same player. A match that Recon can't skip to plays from the live point with a note instead of opening another site.
- **The Scout form shows the team's school** under its name.
- VEX Match Jumper is now only a small outside link (**Jumper ↗**) in Team streams, under events VEX Events lists no stream for.

## [1.7.0] - 2026-12-05: Livestreams, match jumping, notification fixes

### Added
- **Watch the livestream.** When an event is streamed, the Event home shows a **Livestream** card (YouTube, Twitch and so on, with **Live now** while the event is on) and a **Watch live** button. The link comes from the event partner's listing on VEX Events (its Webcasts page; the VEX Events data Recon imports has no stream field). Recon checks it on import and every 15 minutes until the event ends, and keeps it after the event drops off that list. If VEX Events doesn't list one, anyone on the team can paste a link under Event → More → **Livestream**, and spectators see it too. The card is hidden when there's no stream.
- **Jump straight to a match in the stream, with VEX Match Jumper.** For YouTube and Vimeo streams the Livestream card has **Find a match**, and every match that has been played gets a **Watch** button. Both open the stream in [VEX Match Jumper](https://jumper.robostem.org) (by RoboSTEM), which skips to the match. It opens with the event, our team and the stream already loaded. Match **Watch** buttons appear after the event's next update from VEX Events.
- **Recon jumps to matches in YouTube streams itself.** For a YouTube stream, **Find a match** and each match's **Watch** button now open Recon's own player instead of another site. Pick a team (ours is picked first) and tap any of its matches to skip straight to it; the player stays at the top while you scroll, and **Open on YouTube** opens the same spot in YouTube. Nothing has to be set up per stream: Recon takes the time each match started on VEX Events and the time the stream went live on YouTube. It works with a link to one video or to a whole channel, and finds each day's stream on a multi-day event. Vimeo streams still use VEX Match Jumper, and so does everything if the server has no YouTube key (`YOUTUBE_KEY`, a free YouTube Data API key, set in Cloudflare).
- **Team streams: find every livestream of a team playing this season.** Type a team number (Event → More → **Team streams**, **Streams from all their events** under Matches on any team's page, or **at other events** in the Livestream player) and Recon lists every V5 event the team entered this season with that event's stream and the team's played matches. Tap a match to watch it: YouTube streams play right inside Recon and skip straight to the match, Vimeo streams (or everything, if the server has no YouTube key) open VEX Match Jumper at that match. The list fills in one event at a time and waits whenever VEX Events asks Recon to slow down. Streams come from the VEX Events Webcasts page; Recon now remembers every stream it sees there, so events keep their stream after they drop off that page. Events with no listed stream are grouped under **No stream found**, each with a link to try in VEX Match Jumper.

### Fixed
- **Notifications say what's wrong instead of failing quietly.** Team settings → Notifications now tells you if the server has no push keys yet (for example the secrets were added but Recon wasn't deployed again), if the keys are wrong or don't match, or why this phone couldn't sign up, with a **Try again** button.
- **Send a test** now always goes through the server to your phone (signing the phone up first if needed), so it tests the real thing, and shows the push service's answer if it fails. A phone signed up with old keys signs up again by itself.
- The server reads the push keys more forgivingly: a pasted `VAPID_PRIVATE_KEY=` prefix, quotes, spaces, line breaks, plain base64, or a JWK or PEM private key all work.

## [1.6.1] - 2026-12-05: Back button

### Changed
- **The Back button works inside Recon.** On Android (and the browser's back arrow), Back now closes the top thing open (a menu, a dialog, a team's page, an open scouting form), then returns to the Event tab, and only leaves Recon from there.

## [1.6.0] - 2026-12-05: Scouting jobs, a scouting order, notifications, smoother motion

### Added
- **Ask a teammate to scout a team.** On the Scout tab (**Assign a team**) or a team's page (**Assign to a scout**), pick the team, who should scout it (or anyone on the team) and add a note if you like. It shows at the top of their Scout tab, with a badge on the Scout tab and a **Scouting for you** card on the Event home. It clears by itself once they save a scouting entry for that team, or they can tap **Done**. **Team scouting jobs** on the Scout tab lists every open job, and anyone can remove one.
- **Scout ASAP.** Tick ASAP when assigning (or tap **Scout ASAP** on a team's page) and the team jumps to the top of that scout's list, or everyone's, with a red ASAP tag.
- **Your scouting order.** The Scout tab now shows each scout which teams to scout next, in order: ASAP jobs first, then the teams in our upcoming matches, soonest match first, with our alliance partner before the opposition when one match has a few teams to scout, then any other jobs. Teams already scouted, or that another scout has as a job or dibs, are left out.
- **Notifications.** Turn them on in Team settings → Notifications (each phone on its own). You get one when someone asks you to scout a team or flags a team ASAP, and a heads-up about 10 minutes before a team in your order plays (that one can be switched off). They arrive even when Recon is closed once the server has push keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, see README); otherwise, and in browsers without push, they show inside Recon. On iPhone, add Recon to the Home Screen first. **Send a test** checks it works.
- **Hidden admin menu.** Tap the Invictus logo 11 times (welcome screen or About) to open a small admin dialog: enter the admin code and a team number, then give that team a **New code** (shown and copied) or **Remove team**. The code is never stored, and the server now blocks the admin endpoint for 10 minutes after 5 wrong codes.

### Fixed
- **Season best now loads at big events (it was missing for teams like 52111A at the Nationals).** VEX Events only allows about 100 requests a minute, and each team's season takes 3, so a 40-team event ran out part way through and the last teams showed **couldn't load**. A team's season is the same at every event, so Recon now remembers each team once it has loaded and reuses it at the next event (teams you've already seen cost nothing). When VEX Events does say "slow down", Recon waits as long as it asks ("VEX Events is busy, carrying on in 20s…") and carries on with the same teams instead of giving up on them. If one event's copy of a team still failed, its season best from another event is shown in the meantime.
- **A team no longer shows "no skills" just because VEX Events didn't answer.** If VEX Events was busy or timed out while loading a team's season, that team used to look like it had never run skills. Failed requests are now tried again, a team that still didn't load is marked **couldn't load** instead of a plain dash, and tapping **Refresh** retries only those teams (even within 10 minutes of the last load).

### Changed
- **Skills tab: Season best / This event and the sort options are now behind a small corner button** on the card (same as Rankings), so the table starts higher up. Your picks are remembered.
- **Rankings layouts moved into a small button.** The four layouts (Cards like VEX Events, Compact, Table, Bars) are now behind the small sliders button in the corner of the Rankings card instead of a big row in the middle. The choice is remembered on the device.
- **Folding sections ease open and shut.** Tapping a section such as Add another event, Team settings or anything on a team's page used to make it jump open and snap shut, with everything below it jumping too. It now grows and shrinks smoothly, its content fades, and a second tap half-way turns it around. A match's notes open and close the same way. With the phone's reduce-motion setting it still just opens.
- **Softer motion everywhere, at the same speed.** One gentler curve for all movement: things start moving smoothly instead of with a jolt, and nothing overshoots and bounces back (the sliding highlight on switches used to). The team page slides up a shorter distance. Durations are unchanged.
- **A team's page says where it's from.** Under the team name: the school, and on the line below it the suburb or town, state and country (for example Templestowe College, then Templestowe Lower, Victoria, Australia). Season stats no longer repeats the place under its heading, which made it look like a second, different school name. Events get the place on their next update from VEX Events; until then it comes from season stats when those are loaded.
- **Find an event opens on Coming up** instead of Our events, every time.

## [1.5.0] - 2026-11-22: Finals bracket, team page "This event", AP and SP, Rankings like VEX Events

### Added
- **Bracket.** When the finals bracket is out, a **Finals bracket is out** notice appears at the top of the Matches tab (beside the Team names button); tap it for the whole elimination bracket, with a **‹ Matches** link back. One column per round (quarterfinals, semifinals, final), each matchup with both alliances, the scores, who won, and "Done / In progress / Up next", and **arrows** from each matchup to the one its winner plays next (the winners' arrows are brighter). Rounds that haven't been played show as empty slots that fill in as winners are decided; a matchup with our team in it is tinted. The final shows its best-of-three score. The match data now also carries each matchup's slot number so the bracket can be rebuilt.
- **A "This event" section on every team's page.** Their rank (tap it to jump to them in the Rankings list), record, win points with AP and SP, and their skills at this event (driver and auton scores, runs, and combined rank). An **Advanced stats** fold-out has OPR, DPR, CCWM, average and high score, and SP.
- **AP and SP, with an explanation.** **AP** is autonomous points and **SP** is strength of schedule points, the two tiebreakers after win points (WP). They show on each team's Rankings card and on the team's page, with a short note on what WP, AP and SP mean. They only show once VEX Events has official rankings.

### Changed
- **Teams in the match lists are plain pills.** The green and red colouring (ally or opponent of ours) is gone, so there is no red team on a blue alliance; our own team keeps its soft highlight.
- **A team's page shows its robot photos at the top** (tap one for full size; adding and deleting stay in the scouting form), **Scouting entries now fold out inside the Scouting card**, and **Matches says it in words:** the next match (when, and whether it is with or against us), how many they have won and lost of those played, and which matches are with or against us. The full list of match numbers is behind **All matches**.
- **Rankings has four layouts to try** (VEX, Compact, Table, Bars) under the sort buttons, so the best one can be kept.
- **Rankings are laid out like the VEX Events app.** One card per team: number and name, then rank with record, then WP, AP, SP, OPR, DPR and CCWM. **Rank, OPR, DPR and CCWM** along the top choose how the list is sorted (DPR lowest first, since lower is better). Average and high score are on each team's page under Advanced stats.
- **The winning alliance's box is a solid, stronger colour instead of a gradient**, with the winner's score bigger, on every match list.
- **A team's page is organised into folding sections.** This event and Scouting averages are open; Scouting entries, Matches, Season stats and Alliance requests are folded away, with counts, and each remembers whether you opened it. **Robot photos are no longer shown on the team's page;** you add and see them in the Robot section of the scouting form.
- **Match cards line up.** The two alliance boxes now keep the same header height, so the teams sit side by side whichever alliance won. The lines under a match (time and field, how late it started, who plays with and against whom) sit in one tidy block, each starting at the same place.

### Fixed
- **Switching tabs is faster, especially to and from Matches.** Cards had a blur effect that did nothing visible on their solid background but was slow to draw, and the page slide copied the whole old page even though only the visible part moves. Both are gone, and off-screen match cards are skipped until you scroll near. Switching to the Event tab takes about 60% less time and to Matches about 35% less in a slowed-down test.

## [1.4.0] - 2026-11-16: Skills runs, jump to matches, animated team names

### Added
- **Skills show how many runs each team did.** Under each driver and autonomous score on the Skills tab (This event) it says "2 runs", and a line under the table gives the totals so far, like the VEX Events app.
- **Tap a match on a team's page to see it in the match list.** The match chips on a team's page now open Matches → By team with that team already picked, scrolled to the match you tapped.

### Changed
- **The Team names button animates.** The names open downward under each team number (the chip keeps its width and only grows taller, over about a quarter of a second) and close the same way, instead of the chips jumping wider. Reduced-motion users get it instantly.
- **The winning alliance no longer glows.** Instead its box fades in its colour up from the bottom, so the teams and scores at the top stay easy to read, and the winner's score is bigger than the loser's.
- **Match times sit on two lines.** The scheduled time and field are on the first line; the second line says when the match started and how late (green, amber or red), or when to expect it if the event is running behind. Long lines no longer wrap awkwardly.

## [1.3.0] - 2026-11-16: Live skills, match delays, winner glow

### Added
- **Target and actual match times.** Each match shows when it was scheduled and, once VEX Events says it started, when it really started and how late: "10:00 am · started 10:14 am · +14 min". Green is on time (within 2 min), amber a few minutes late, red 10 or more. For matches still to come, if the event is running behind, they show "expect about 10:57 am · running 30 min behind" worked out from the latest match that started.
- **Winners glow.** In every match list, the winning alliance's box now has a gradient and a soft glow in its colour, replacing the W / L chip. A tie or an unplayed match has no glow.

### Changed
- **Scores sit in their own alliance box**, top right, instead of "32–28" in the header, so it's obvious whose score is whose.
- **Our team's highlight is softer.** Our team number is a soft teal ring and tint instead of a solid bright teal block.

### Fixed
- **Skills now show and update during the event.** They only came from a per-team season crawl that refreshes every 6 hours, so a skills run at the event didn't appear for hours. Recon now also reads the event's own live skills from VEX Events with every refresh (a single request), and these take over the season figures as soon as a team has a run. The Skills tab works even before the season stats are loaded.

## [1.2.1] - 2026-11-16: Scores and match times fixed

### Fixed
- **Scores now show, and "Next match" is right.** Some events (this one included) never tick VEX Events' "scored" flag even though the scores are there, so Recon hid every score and kept saying an old match was next. A match now counts as played when it has started and has points, so scores, W/L, rank, OPR and the Next match card all update as the matches finish.
- **Match times are right again.** VEX Events gives each time with a US time-zone label even for events elsewhere (Q1 at an Adelaide event arrives as "18:30" with a US offset, which is really 10:00 am local). Times are now converted to your device's own time zone, so they match the VEX Events app.

### Removed
- **The Agenda card is hidden for now.** VEX Events doesn't give us the agenda, so it had to be typed in by hand. Anything already typed in is kept and will show again if the card is turned back on.

## [1.2.0] - 2026-11-16: Robot photos, Agenda, team names

### Added
- **Team names on the match lists.** A new **Team names** button on the Matches tab shows each team's name under its number on every match card (and on the Next match card). It remembers your choice.
- **Agenda.** The Event home now has an **Agenda** card: the day's schedule as a timeline (registration, inspection, opening ceremony, matches begin, lunch, awards...) with a **Now** marker on whatever is happening, and finished items dimmed. Tap **Add** (or **Edit**) to fill it in: pick the day and time, then type what happens or choose a suggestion, with an optional note. It's shared live with your whole team, works offline, and spectators can see it too (they can't change it). Multi-day events list each day. VEX Events doesn't give us the agenda, so your team types it in once.
- **Robot photos.** When you scout a team, the **Robot** section of the scouting form has **Take photo** and **From gallery** buttons, so you can add a picture of their robot as you scout. The same photos also show on the team's page, in a new **Robot photos** card. Up to 3 photos per team per event, shared with your whole team. Tap a photo to see it full size; the × deletes it (needs a connection). Photos are shrunk on the phone first (a 5 MB picture becomes about 180 KB), so they use very little of the free database space. With no signal a photo waits on the phone ("Waiting to send") and uploads when you're back online. Spectators never see them.
- **Photos clear themselves.** A team keeps photos for its **5 most recent events**; when a sixth event is added, the oldest event's photos are removed. Deleting an event removes its photos too.

### Changed
- **The awkward gap under the event bar on the Event home is gone.** The greeting ("Live now", your name) now sits snug under it, about the same spacing as the other tabs.
- **The picklist's "Still to pick" teams now show their team name under the number**, so you can tell who's who without opening each team.

## [1.1.0] - 2026-11-15: Spectator mode, match times and fields

### Fixed
- **The bottom bar no longer wanders around the screen on iPhone while you scroll.** The page itself was set to clip sideways overflow, which iPhone Safari applies to the whole screen and which made the fixed tab bar drift. The clipping now happens on the app column only (the page-to-page slide looks the same), and the bar sits on its own layer pinned to the bottom. This was found from a screen recording and fixed without an iPhone to test on, so it needs checking on one.

### Added
- **Spectator mode.** On the sign-in screen there is a new **Spectator** tab: enter a team number (no team code) to follow that team's event. Spectators see matches (with times and fields), rankings, OPR / DPR / CCWM, skills and each team's season stats, view-only, with only the Event and Matches tabs. They never see scouting notes, scout names, the picklist or Team settings, can't change anything, and **Stop watching** (Event → More) takes them back to sign-in. The team has to be on Recon already. A team can switch spectators off in **Team settings → Spectators**.
- **Match times and fields.** Every match shows when it's scheduled and which field it's on (like "Sat 9:30 am · Field 2") under its number in the match list, and on the Next match card. The time is the venue's own, taken from VEX Events. Existing events fill them in on the next automatic refresh.

### Changed
- **The header no longer overlaps the logo on narrower or busier screens.** The logo keeps its space, and on screens under about 480 px wide the status pill shows just the time ("5:38 pm") instead of "Synced 5:38 pm". The time no longer has a leading zero.
- Closing the filter panel no longer snaps back for a moment at the end, and the sign-in card no longer fades in at all (it just appears with the logo animating in), so it can't blink.
- **The filter panel eases open and closed** instead of snapping.
- **Event filters no longer cut off their text.** The row of small dropdowns is now one **Filters** button that opens a panel with each filter full-width and labelled. Active filters show as chips you can tap to remove.
- **Fixed the sign-in card blinking.** On the welcome screen the card (team number, code, Open) could vanish for a moment and fade back in while you were typing. It now only animates in the first time, and tapping **Open** with a wrong code no longer redraws the screen behind it.
- **Better event filters.** The event finder now filters by **country**, then **state / region** (only the ones in that country, so South Australia no longer sits next to Thailand), then **city**. Picking a state fills in its country, and each box only appears when there's something to choose.
- **About Recon moved out of Team settings** to a quiet link at the bottom of the More page, next to a new **What’s new** link that lists recent changes in plain words.
- The sign-in screen no longer shows an empty status dot next to the light/dark button.
- **Moved from Netlify to Cloudflare Pages + D1** (vexrecon.pages.dev). The app looks and works the same. Data now lives in a D1 database, so teams on the old site need to set up again and re-import their events (52111A can still sign in with its old code). Team codes are now stored with PBKDF2 instead of scrypt, and a full event import is kept under Cloudflare's free-plan limit of 50 requests.
- Phones now check for teammates' changes every 10 seconds instead of every 3.

### Added
- **Dibs.** Each team on the Scout list has a **Dibs** button (replacing "I'll scout this" in the form): tap it and everyone sees "Alex has dibs". **Release** gives it up, **Take** takes it from someone else. It clears when the person saves an entry, or after 6 hours.
- **Scouted tab.** The Scout list now has **To scout**, **Scouted** and **All**.
- **Team box colours.** On the Scout list the team number box goes **orange** when a team is partly scouted and **green** when it's fully scouted (every rating and choice on the form filled in, across all scouts' entries; the free-text boxes are optional).
- **Scoring speed and cycle time.** The Scoring section has a new **Scoring speed** rating and **Approximate cycle time (seconds)**: how long to score one load, from the loader. Both show in saved entries and as averages on the team page.
- **Suggested overall rating.** The Overall section shows the average of your other ratings, with a **Use 4** button to apply it. The team page shows the average suggested overall next to the scouts' overall.
- **Matches by team.** The Matches tab has a third option, **By team**: pick any team and see every match they play, who they play **with** and who **against**, their score and win/loss, and their record so far.
- **Shared scouting.** The Scout list now shows who on your team has scouted each team ("Scouted by Sam, you"). **To scout** is the teams nobody has scouted yet, not just you, and the count is the whole team's. The scouting form tells you if teammates already scouted that team, and a new **Team activity** list shows who scouted or claimed what, and when.
- **Claim a team.** In a team's scouting form, **I'll scout this** tells everyone you're on it ("Alex is scouting" on the list). **Release** gives it up, **Take over** takes it from someone else, and a claim clears itself once the claimer saves an entry (or after 6 hours).
- **Event finder filters and a faster finder.** Under the search box you can now narrow events by **region**, **level** and **date** (next 7 / 30 days, this month, or last 7 / 30 days on the Earlier tab), and **Hide added** hides events already in Recon. Event lists are now remembered for 10 minutes, so switching between Our events, Coming up and Earlier is instant, and searching a list you already loaded no longer asks the server again. While it loads you see a spinner and placeholder rows.
- **Remove a scout.** Team settings now lists the team's scouts with a **Remove** button (tap twice to confirm), and an **Add a scout** box. Their saved notes stay.
- **Home tells you what's happening.** The greeting is now a status line: **Live now · Day 2 of 3**, **Starts in 3 days · Sat 15 Nov**, or **Ended 2 days ago**. (Your next match has its own card, so it isn't repeated in the status.) **Change** (the scout name) is next to your name at the top. The rank card jumps to the Rankings tab and highlights your team, and the next-match card jumps to that match.
- **A new Home on the Event tab.** The Event tab now opens on a greeting, your team's rank as one big number (with your record, OPR and CCWM, and how your last few matches went), the next match you play with your alliance on the left. Team rows are now soft tiles with the team number as a badge, match scores are bigger, and the selected tab and switch buttons are raised pills.
- **Event browser.** You no longer need an event link to add an event. On the Event tab, the event picker's last option
  (**＋ Add another event…**), **More → Add another event** and the first-time "Pick your event" screen now have **Find an
  event**: **Our events** (everything your team is signed up for this season), **Coming up** (the next two months) and
  **Earlier** (this season, already played). Search by name, city, region or code, then tap **Add** (or **Open** if it's already in Recon).
  Pasting a code or link still works.
- **Recovery key.** Setting up a team now also gives a **recovery key**, a second secret for the coach or mentor to keep
  (not for the team chat). If everyone is logged out and nobody has the team code, **Lost the code?** on the sign-in
  screen takes the team number and recovery key and gives a new team code straight away; the old code stops working.
  Nobody can get in from a team number alone. The key is shown once, and you tick "I've saved the recovery key" before
  you can start. Teams set up earlier (including Invictus) make one in **Team settings → Recovery key**, where you can also
  make a new one (the old key stops working). Until now only the app's owner could fix a lost code.
- Logging out now reminds you that you need the team code to get back in, and shows it.
- **Recon's own pop-ups.** Dropdowns (event picker, "What are you scouting?", and the scouting form's answers), the team
  suggestions in the manual match and alliance-request forms, and the "log out with unsent changes" question now use
  menus and dialogs that match the app, in light and dark, with keyboard support, instead of the browser's.
- **Skills & season stats.** Event tab → **Skills** shows every team's highest and average driver and autonomous
  (programming) skills scores and the combined score, for the whole season or just this event, sortable, with the
  field's highest and average at the top. It works with no matches being played.
- **Season card on each team's page**: combined / driver / auton skills (with its rank among the teams at the event),
  skills by event, season W-L-T and win rate, average and high score, every event the team has played, and its awards.
- Rankings table: **average score** and **high score** per match, and a sort by average score.
- Server: new `/api/stats` endpoint. It loads each team's season skills, rankings and awards from VEX Events a few teams
  at a time (3 requests per team), retries when rate limited, and tells the other phones only once the last teams are in.
  The stats load the first time an event is opened and again once they are 6 hours old; **Refresh** loads them now.

### Changed
- **Pages slide like a carousel.** Changing tab or switching (Teams / Rankings / Skills / More, Our matches / All matches, To scout / All teams and so on) now moves the old page out and the new page in side by side at the same speed, with no fading, while the header and tab bar stay put. Going the other way slides the other way.
- **Slides stay inside the app column on wide screens.** On a computer the old and new page no longer travel across the empty margins beside the app; they slide within the column. Matches' single stat card also spans the full width on a computer instead of leaving half of it empty.
- **Alliance blocks read red and blue.** Your own alliance's block is a clear red or blue (it had a green cast), with the coloured top bar on both.
- **Old wordmark back, green tint gone.** The italic RECON lettering is back next to the new viewfinder mark. The alliance blocks and your match cards no longer have a greenish tint: red alliance is red, blue is blue, and cards are neutral.
- **Glassy controls.** Buttons, pills, round icon buttons, the chosen item in switches and tabs, and floating bars now look like frosted acrylic: a translucent sheen, a lit top edge and a soft blur over whatever is behind them, in both dark and light. The main action is a glassy accent button.
- **New logo and no outlines.** The Recon mark is now a bare turquoise viewfinder (corner brackets and a centre dot) next to a plain **Recon** wordmark in the app's own font, and the app icon, favicon and install icons match it. Outlines are gone from cards, chips, buttons and fields: shapes are told apart by soft fills instead (your own match cards and your alliance get a light tint). Keyboard focus rings stay.
- **New look, modelled on a fleet-dashboard design.** Near-black surfaces with a soft sheen, one big **Event overview** panel with nested stat cards, light-weight type (Inter) with big numbers like **2/8**, small delta chips (**↑ CCWM +3.0**, **↑ 50% won**), and **dot-matrix charts**: OPR of the top teams with yours lit, and your score in each match (green win, red loss, amber tie). The header has a status pill and round buttons, switches are pill tracks, the tab bar is one big floating pill where the current tab is simply brighter, and team rows are a tile on the left with a coloured dot and OPR on the right. Corners are bigger. Everything works the same.
- **A flatter, quieter look.** The frosted glass, colour glows and gradients are gone. Surfaces are plain neutral greys (dark) or soft whites (light) in steps with thin outlines, the accent colour is used only for the main action and the current selection, buttons are a solid accent, and nothing bounces or lifts on hover any more. The rank card gets small viewfinder corners (from the Recon icon). Layout, text and what each button does are unchanged.
- **The event picker moved up into the header.** It is on every tab now, with **Update** and **Event page** buttons beside it, and the team line under the wordmark is one short line. A long event name is cut off with "…" instead of running over the logo, on phones as well as desktop. The event card on the Event tab and the three shortcut tiles on Home are gone (the tab bar does that).
- **Toggles now move with you.** Switching **Our matches / All matches**, **To scout / All teams**, **Teams / Rankings / Skills / More**, **Season best / This event** and the finder's **Our events / Coming up / Earlier** glides the highlight across and slides the list under it in the direction you went (to the right item, the list comes in from the right), instead of fading the whole page. The Join / Set up switch on the welcome screen does the same without replaying the logo.
- **Picklist dragging is live.** While you drag a team by its ≡ handle the other teams slide out of the way to open the gap where it will land, the dragged row lifts, and on drop it settles into place with no second jump.
- **Smoother, more specific animations.** Pages now slide the way you are going (forward to the right, back to the left), lists arrive one row after another, the selected tab's highlight glides between tabs, the big numbers count up, and tapping a card gives a press effect. Everything is switched off if your device asks for reduced motion.
- **Better welcome screen.** One brand bar instead of two, a glowing icon, and the sign-in card in glass.
- **Recon now follows your phone's light/dark setting** until you press the sun/moon button (it used to start in light). This also fixes dark logos on a dark page in browsers that force dark mode.
- **Softer corners, and heroes on Matches and Scout.** Matches now opens on your record (with rank and OPR), and Scout opens on how many teams you've scouted with a progress bar, matching the new Home. Corners are softer everywhere: cards are less round, buttons are rounded rectangles instead of pills, chips and tabs are small rounded tags. Everything works the same as before.
- **New look: Rack Glass.** Recon now sits on a soft turquoise colour background with frosted header, cards and tab bar, much rounder corners and pill-shaped buttons. The main button uses a very light turquoise gradient. Text is now Plus Jakarta Sans (team numbers and scores stay in a code font), and both fonts are bundled so Recon still opens offline. Light and dark match, and the red and blue alliance colours are unchanged. Menus, pop-ups and the team sheet stay solid so they are always easy to read.
- **Colour instead of words on the Scout and Matches tabs.** The Scout list shows each team's matches as small coloured
  tags (green = plays with us, red = plays against us, with a one-line key) instead of "With us Q13 / Against Q5". On
  Matches the "We're red / We're blue" badge is gone. **Our matches** always puts our alliance in the left column (still
  coloured red or blue) with the other alliance on the right, and shows the score as us–them. **All matches** keeps red
  on the left and frames our alliance in its colour. Team chips on that tab have solid backgrounds so they stay easy to read.
- **The Event and Teams tabs are now one Event tab.** The event picker stays on top, then **Teams** (search, with rank,
  skills and OPR on each row), **Rankings**, **Skills** and **More** (event notes, import or add another event, event link,
  team settings, delete event).
- **Scout form.** Every field keeps a visible label and a hint after you type in it, so a bare "20" is now "Auto points
  scored". Ratings say what 1 and 5 mean (for example "1 = Slow, 5 = Very fast"). The form is split into titled sections:
  Autonomous, Driver, Robot, Scoring, Toggle, Overall.
- **Toggle mechanism is now a text box** where scouts describe how a team does the toggle, instead of a 1-5 score.
  Entries saved with the old rating still show it, labelled "Mechanism rating (old form)".
- **Saved scouting entries** (on a team's page) are shown grouped by section with every value labelled; empty fields are
  left out. The averages are shown as labelled tiles.

### Fixed
- Switching between Teams, Rankings, Skills, More (and Our matches / All matches, To scout / All teams) no longer jumps back to the top of the page. It stays where you were. Changing the main tab still starts at the top.
- When the page you switch to is shorter than how far you had scrolled, the page now glides up to its bottom instead of snapping.
- The tab bar's sliding highlight no longer shows a second, overlapping shape behind it while you hover the tab you are switching to (the same for the switches).
- The page's entrance animation no longer replays on every redraw (a new note or a sync used to make the team list's rows re-appear).
- **Importing newer event codes.** Codes like `VE-V5-26-66510` (not just `RE-V5RC-26-5068`) are now accepted, and you
  can paste the whole event page link (even with `#general-info` on the end); the code is picked out of it. If there's
  no code in what you typed, the box now says so.
- **Long event names no longer run off the header card.** They wrap onto a second line instead.
- Deleting an event now also removes its rankings from the phones straight away (they were only removed after the next
  sync).

## [1.0.0] - 2026-11-08: Recon

### Added
- **Recon: one site for every team.** A team signs up with its VEX team number (checked on VEX Events) and gets a
  generated team code to share. Each team's data lives in its own private store; codes are stored only as salted hashes
  and a team is locked for 10 minutes after 10 wrong codes. The original Invictus 52111A install is adopted as team
  52111A on first sign-in.
- Welcome screen with **Set up a new team** / **Join your team**, an About screen crediting Invictus 52111A, and a
  proprietary licence.
- New Recon wordmark and icon (light and dark versions) and an owner-only `/api/admin` endpoint to reset or remove a team.

### Changed
- The red / blue alliance stripe in the header is softer and blends through purple.
- **One way to scout**: the Scout tab is the one place to write scouting (a team's page has a **Scout this team**
  button). The list opens on **To scout** with an "X of Y done" count.
- Alliance requests moved to the Picklist, with an **Add to picklist** button.

## Before Recon: the Invictus 52111A scouting app

### Added
- Rankings with OPR, DPR and CCWM, worked out on the phone from scored qualification matches, plus official rankings
  from VEX Events.
- Offline mode: changes are queued on the phone and sent when back online, and the app and last data open with no
  signal (installable as an app).
- Match scouting per match, **Our matches / All matches** switch, notes on every match, and ▲/▼ buttons on the picklist.
- Rack Suite design system with a turquoise accent, light and dark mode, calmer animations that respect "reduce motion",
  team code preview, and a field-grid app icon.

### Changed
- Team number and scout names are settings instead of being hard-coded.
- Polling slowed from 1 s / 5 s to 3 s / 15 s to stay inside Netlify's free allowance.
- The code is split into `app.js`, `app.css` and SVG logos instead of one big `index.html`.

### Fixed
- The last edit before tapping **Done** on a scouting form is no longer lost.
- Deleting an event now deletes its teams, matches and notes on the server.
- Failed saves no longer pop up alerts, and the match score no longer wraps onto two lines.
