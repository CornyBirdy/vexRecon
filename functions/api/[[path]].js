// Recon API: a Cloudflare Pages Function that answers everything under /api/*.
// Data lives in one D1 table, docs(collection, id, json) (see schema.sql). Bindings: DB (D1), ROBOTEVENTS_KEY,
// TEAM_CODE, ADMIN_CODE, LEGACY_TEAM, LEGACY_TEAM_NAME, YOUTUBE_KEY (optional: match jumping in YouTube streams),
// VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY (optional: push notifications; secrets only apply after the next deploy), VAPID_SUBJECT (optional).

const COLS = ["events", "teams", "matches", "notes", "config", "rankings", "stats"];
const IDOK = /^[A-Za-z0-9_.\-]{1,200}$/;
// Robot photos live in their own collection "<store>/photos" of the same table (not in COLS, so they never ride along with /state).
// Each is a small JPEG/WebP the phone has already shrunk, kept as a data URL. Only the team's 5 most recent events keep theirs.
const PHOTO = /^data:image\/(jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const PHOTO_MAX = 220000, PHOTO_PER_TEAM = 3, PHOTO_EVENTS = 5, PHOTO_TOTAL = 600;
// Event codes: RE-V5RC-26-5068, VE-V5-26-66510 ... The box may also hold a pasted event page link, so pull the code out of it.
const SKU = /^[A-Z]{2,4}-[A-Z0-9]{2,8}-\d{2}-\d{3,7}$/;
const SKU_IN = /(?<![A-Z0-9])[A-Z]{2,4}-[A-Z0-9]{2,8}-\d{2}-\d{3,7}(?![0-9])/i;
const BASE = { 1: 0, 2: 1000, 6: 2000, 3: 3000, 4: 4000, 5: 5000 };
const PRE = { 1: "P", 2: "Q", 3: "QF", 4: "SF", 5: "F", 6: "R16-" };
const RE = "https://events.vex.com/api/v2";

const json = (o, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const same = (a, b) => {
  a = String(a || ""); b = String(b || "");
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
};

// ---------- D1 storage ----------
// One table holds everything. `collection` is "<store>/<kind>" (store = "team-52111a", or "scout" for the original
// install; kind = events, teams, matches ...), so each team's rows are separate. Keys without a slash ("_v", "_mh_x")
// go in "<store>/_meta". The team registry lives in the collection "_registry".
class Store {
  constructor(db, ns, fixed) { this.db = db; this.ns = ns; this.fixed = fixed; }
  loc(key) {
    if (this.fixed) return [this.fixed, key];
    const i = key.indexOf("/");
    return i < 0 ? [this.ns + "/_meta", key] : [this.ns + "/" + key.slice(0, i), key.slice(i + 1)];
  }
  async get(key) {
    const [c, id] = this.loc(key);
    const j = await this.db.prepare("SELECT json FROM docs WHERE collection = ?1 AND id = ?2").bind(c, id).first("json");
    return j == null ? null : JSON.parse(j);
  }
  async getMany(keys) { // one query, results in the order asked (null where missing)
    const [c] = this.loc(keys[0]);
    const { results } = await this.db.prepare(`SELECT id, json FROM docs WHERE collection = ?1 AND id IN (${keys.map((_, i) => "?" + (i + 2)).join(",")})`).bind(c, ...keys.map((k) => this.loc(k)[1])).all();
    const m = new Map(results.map((r) => [r.id, JSON.parse(r.json)]));
    return keys.map((k) => m.get(this.loc(k)[1]) || null);
  }
  put(key, val) { // a statement, for batching
    const [c, id] = this.loc(key);
    return this.db.prepare("INSERT INTO docs (collection, id, json) VALUES (?1, ?2, ?3) ON CONFLICT (collection, id) DO UPDATE SET json = excluded.json").bind(c, id, JSON.stringify(val));
  }
  drop(key) { const [c, id] = this.loc(key); return this.db.prepare("DELETE FROM docs WHERE collection = ?1 AND id = ?2").bind(c, id); }
  set(key, val) { return this.put(key, val).run(); }
  delete(key) { return this.drop(key).run(); }
  async setMany(pairs) { // D1 batches are one round trip each; keep them modest
    for (let i = 0; i < pairs.length; i += 50) await this.db.batch(pairs.slice(i, i + 50).map(([k, v]) => this.put(k, v)));
  }
}

// The events whose photos are kept: this team's PHOTO_EVENTS most recent by start date (an event with no date counts as newest).
async function photoEvents(db, rec) {
  const { results } = await db.prepare("SELECT id, json FROM docs WHERE collection = ?1").bind(rec.store + "/events").all();
  return results.map((r) => ({ id: r.id, start: String(JSON.parse(r.json).start || "9999") }))
    .sort((a, b) => (a.start < b.start ? 1 : a.start > b.start ? -1 : 0)).slice(0, PHOTO_EVENTS).map((e) => e.id);
}
// Remove photos of events that are no longer among the kept ones. Returns the kept event ids.
async function photoCleanup(db, rec) {
  const keep = await photoEvents(db, rec), col = rec.store + "/photos";
  if (keep.length) await db.prepare(`DELETE FROM docs WHERE collection = ?1 AND json_extract(json, '$.eventId') NOT IN (${keep.map((_, i) => "?" + (i + 2)).join(",")})`).bind(col, ...keep).run();
  else await db.prepare("DELETE FROM docs WHERE collection = ?1").bind(col).run();
  return keep;
}

// ---------- VEX Events (RobotEvents) client ----------
// Cloudflare's free plan allows 50 external subrequests (fetch calls) per request. Each request builds its own client
// that counts its fetches and stops with a clear message before the platform would cut it off with an opaque error.
const FETCH_MAX = 48;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// where a team is from, as VEX Events lists it (city is the suburb or town)
const teamPlace = (t) => { const l = t.location || {}; return { city: l.city || "", region: l.region || "", country: l.country || "" }; };
const placeText = (p) => [p.city, p.region, p.country].filter(Boolean).join(", ");

function client(env) {
  let used = 0, limited = 0; // limited = seconds VEX Events asked us to wait (it allows about 100 requests a minute)
  async function re(p, tries = 0) {
    const key = env.ROBOTEVENTS_KEY;
    if (!key) throw new Error("ROBOTEVENTS_KEY is not set in Cloudflare");
    if (limited > 3) throw new Error("RobotEvents said 429"); // already told to wait: don't spend more requests
    if (used >= FETCH_MAX) throw new Error("That needs more VEX Events requests than one call can make. Try again; if it keeps happening the event is too big for the free plan.");
    used++;
    const r = await fetch(RE + p, { headers: { Authorization: "Bearer " + key, Accept: "application/json" } });
    // rate limited: wait a moment and try again (the season stats make a lot of requests)
    if (r.status === 429) {
      const wait = +r.headers.get("retry-after") || tries + 1;
      if (wait > 3 || tries >= 3) { limited = Math.max(limited, Math.min(wait, 90)); throw new Error("RobotEvents said 429"); } // a long wait: tell the phone to come back later
      await sleep(wait * 1000); return re(p, tries + 1);
    }
    if (!r.ok) throw new Error("RobotEvents said " + r.status);
    return r.json();
  }
  async function all(p) {
    const out = [];
    for (let page = 1; ; page++) {
      const j = await re(p + (p.includes("?") ? "&" : "?") + "per_page=250&page=" + page);
      out.push(...(j.data || []));
      if (!j.meta || page >= j.meta.last_page) break;
    }
    return out;
  }
  async function page(url) { // a plain web page (no API key), counted like the API calls
    if (used >= FETCH_MAX) throw new Error("Out of requests for this call");
    used++;
    const r = await fetch(url, { headers: { Accept: "text/html" } });
    if (!r.ok) throw new Error(url + " said " + r.status);
    return r.text();
  }
  async function yt(p) { // the YouTube Data API (free key in YOUTUBE_KEY), counted like the rest
    if (!env.YOUTUBE_KEY) throw new Error("YOUTUBE_KEY is not set in Cloudflare");
    if (used >= FETCH_MAX) throw new Error("Out of requests for this call");
    used++;
    const r = await fetch(YT + p + (p.includes("?") ? "&" : "?") + "key=" + encodeURIComponent(env.YOUTUBE_KEY), { headers: { Accept: "application/json" } });
    if (!r.ok) throw new Error("YouTube said " + r.status);
    return r.json();
  }
  return { re, all, page, yt, limited: () => limited, left: () => FETCH_MAX - used, hasKey: !!env.ROBOTEVENTS_KEY, hasYt: !!env.YOUTUBE_KEY };
}

// ---------- Livestreams ----------
// The VEX Events API has no webcast field, but VEX Events publishes every event partner's webcast link on one public page,
// https://events.vex.com/webcasts (a table: event with its code, start, end, webcast link; events that haven't ended yet).
// One fetch covers every event, so the parsed list is shared by all teams in "_cache/webcasts" and fetched again at most every
// WEBCAST_TTL. An event drops off that page once it is over, so each event keeps the link it was last given (e.webcast).
const WEBCASTS = "https://events.vex.com/webcasts", MAX_LINKS = 5; // MAX_LINKS: most streams Recon looks through for one event
const WEBCAST_TTL = 20 * 60000, WEBCAST_RETRY = 5 * 60000, WEBCAST_EVERY = 15 * 60000;
const unent = (s) => s.replace(/&amp;/g, "&").replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const webUrl = (u) => { try { const x = new URL(String(u || "").trim()); return /^https?:$/.test(x.protocol) && x.href.length <= 600 ? x.href : ""; } catch (err) { return ""; } };
// An event can have several streams (one per day, or per division or field): every link in the cell, and every row with the same
// event code, is kept, in page order. map = the first link of each event, all = the full list for the events that have more than one.
function parseWebcasts(html) {
  const lists = {};
  for (const row of html.split(/<tr[\s>]/i).slice(1)) {
    const td = row.split(/<td[\s>]/i).slice(1);
    if (td.length < 4) continue;
    const sku = (td[0].match(SKU_IN) || [])[0]; if (!sku) continue;
    const l = lists[sku.toUpperCase()] || (lists[sku.toUpperCase()] = []);
    for (const m of td[3].matchAll(/href="([^"]+)"/gi)) { const u = webUrl(unent(m[1])); if (u && !l.includes(u) && l.length < MAX_LINKS) l.push(u); }
  }
  const map = {}, all = {};
  for (const [k, l] of Object.entries(lists)) { if (!l.length) continue; map[k] = l[0]; if (l.length > 1) all[k] = l; }
  return { map, all };
}
// An event's links from a { map, all } pair (the Webcasts list or its history): [] when it has none
const wcList = (d, sku) => (d && d.all && Array.isArray(d.all[sku]) ? d.all[sku] : d && d.map && d.map[sku] ? [d.map[sku]] : []);
// The webcasts list (refetched when stale). Every good read is also merged into "_cache/wchist", which never forgets an event,
// so a team's streams can still be found after its events are over and have dropped off the page.
async function webcastDoc(db, x) {
  const cache = new Store(db, "", "_cache");
  let doc = await cache.get("webcasts");
  if (!doc || Date.now() - doc.t > (doc.ok ? WEBCAST_TTL : WEBCAST_RETRY)) {
    try {
      const { map, all } = parseWebcasts(await x.page(WEBCASTS));
      if (!Object.keys(map).length) throw new Error("no webcasts found on the page");
      doc = { t: Date.now(), ok: true, map, all };
      const h = (await cache.get("wchist")) || { map: {} }, ha = { ...(h.all || {}) };
      for (const k of Object.keys(map)) delete ha[k]; // what the page lists now replaces what was kept
      if (Object.entries(map).some(([k, v]) => h.map[k] !== v) || JSON.stringify(all) !== JSON.stringify(Object.fromEntries(Object.entries(h.all || {}).filter(([k]) => map[k])))) await cache.set("wchist", { t: Date.now(), map: { ...h.map, ...map }, all: { ...ha, ...all } });
    } catch (err) { doc = { t: Date.now(), ok: false, map: (doc && doc.map) || {}, all: (doc && doc.all) || {} }; } // keep the last good list, try again in a few minutes
    await cache.set("webcasts", doc);
  }
  return doc;
}
// The webcast links VEX Events lists for this event: a list of URLs ([] when it isn't listed), or null when the list couldn't be read.
async function webcastFor(db, x, sku) {
  const doc = await webcastDoc(db, x), l = wcList(doc, sku);
  return l.length ? l : doc.ok ? [] : null;
}
// An event's streams, as the app uses them: the links a team pasted for it ({ u, l: label }, e.streams, or the old single e.stream)
// win over the ones VEX Events lists (e.webcasts, or the old single e.webcast).
function linksOf(e, listed) {
  const clean = (a) => a.map((x) => ({ u: webUrl(x && x.u), l: String((x && x.l) || "").trim().slice(0, 30) })).filter((x, i, arr) => x.u && arr.findIndex((y) => ((ytLink(y.u) || {}).video || y.u) === ((ytLink(x.u) || {}).video || x.u)) === i).slice(0, MAX_LINKS);
  const own = Array.isArray(e.streams) ? clean(e.streams) : [];
  if (own.length) return own;
  if (webUrl(e.stream)) return [{ u: webUrl(e.stream), l: "" }];
  const w = Array.isArray(listed) && listed.length ? listed : Array.isArray(e.webcasts) && e.webcasts.length ? e.webcasts : e.webcast ? [e.webcast] : [];
  return clean(w.map((u) => ({ u })));
}

// ---------- Match jumping ----------
// Recon jumps to a match in a YouTube stream the same way VEX Match Jumper does: YouTube records when a live stream actually
// started (liveStreamingDetails.actualStartTime), VEX Events records when each match started, and the stream runs in real time,
// so a match sits (match start - stream start) seconds into the recording. No calibration per stream. The webcast link is often a
// channel rather than one video (and multi-day events stream one video per day), so for a channel Recon reads its uploads and keeps
// every live stream that started around the event. Needs a free YouTube Data API key (YOUTUBE_KEY); each look-up costs about 3 of
// its 10,000 free daily units, and the result is shared by every team in "_cache" for VOD_TTL. Vimeo isn't covered: it doesn't say
// when a live stream started without an owner's API access, so Vimeo events keep the VEX Match Jumper link.
const YT = "https://www.googleapis.com/youtube/v3";
const VOD_TTL = 10 * 60000, VOD_RETRY = 5 * 60000, VOD_EVERY = 10 * 60000, VOD_KEEP = 7 * 864e5;
// What a YouTube link points at: one video, a channel (by id, @handle or old username), a playlist, or a custom /c/ page
function ytLink(u) {
  let x; try { x = new URL(u); } catch (err) { return null; }
  const h = x.hostname.replace(/^(www|m)\./, ""), p = x.pathname;
  if (h === "youtu.be") { const v = p.slice(1, 12); return /^[\w-]{11}$/.test(v) ? { video: v } : null; }
  if (!/(^|\.)youtube\.com$/.test(h)) return null;
  const v = x.searchParams.get("v") || (p.match(/^\/(?:live|embed|shorts)\/([\w-]{11})/) || [])[1];
  if (v && /^[\w-]{11}$/.test(v)) return { video: v };
  const list = x.searchParams.get("list"); if (list && /^[\w-]{10,64}$/.test(list)) return { list };
  let m;
  if ((m = p.match(/^\/channel\/(UC[\w-]{22})/))) return { channel: m[1] };
  if ((m = p.match(/^\/(@[\w.\-%]{2,100})/))) return { handle: decodeURIComponent(m[1]) };
  if ((m = p.match(/^\/user\/([\w.\-]{1,100})/))) return { user: m[1] };
  if ((m = p.match(/^\/(c\/)?([\w.\-]{1,100})\/?/)) && !/^(watch|feed|results|playlist|live|embed|shorts)$/.test(m[2])) return { page: "https://www.youtube.com/" + (m[1] || "") + m[2] };
  return null;
}
// The live streams behind a YouTube link that started between the day before the event and two days after it, oldest first:
// [{ v: video id, s: actual start (ms), e: actual end (ms, null while live), t: title }]. Throws if YouTube can't be read.
async function ytVods(x, link, start, end) {
  const l = ytLink(link); if (!l) return [];
  const lo = Date.parse(start) - 864e5, hi = Date.parse(end || start) + 3 * 864e5;
  const ids = new Set(); let list = l.list || null;
  if (l.video) {
    ids.add(l.video);
    const it = ((await x.yt("/videos?part=snippet&id=" + l.video)).items || [])[0]; // its channel, for the other days' streams
    if (it && it.snippet && it.snippet.channelId) list = "UU" + it.snippet.channelId.slice(2);
  } else if (l.channel || l.handle || l.user) {
    const q = l.channel ? "id=" + l.channel : l.handle ? "forHandle=" + encodeURIComponent(l.handle) : "forUsername=" + encodeURIComponent(l.user);
    const it = ((await x.yt("/channels?part=contentDetails&" + q)).items || [])[0];
    list = it && it.contentDetails && it.contentDetails.relatedPlaylists && it.contentDetails.relatedPlaylists.uploads;
  } else if (l.page) { // an old custom URL (/c/name): usually the same as the channel's @handle, else read the channel page for its id
    const it = ((await x.yt("/channels?part=contentDetails&forHandle=" + encodeURIComponent("@" + l.page.split("/").pop()))).items || [])[0];
    list = it && it.contentDetails && it.contentDetails.relatedPlaylists && it.contentDetails.relatedPlaylists.uploads;
    if (!list) {
      const html = await x.page(l.page), id = (html.match(/"externalId":"(UC[\w-]{22})"/) || html.match(/\/channel\/(UC[\w-]{22})/) || [])[1];
      if (id) list = "UU" + id.slice(2);
    }
  }
  if (list) { // a channel's uploads come newest first: stop paging once they're older than the event
    let tok = "";
    for (let i = 0; i < 3; i++) {
      const j = await x.yt(`/playlistItems?part=contentDetails&maxResults=50&playlistId=${encodeURIComponent(list)}${tok ? "&pageToken=" + encodeURIComponent(tok) : ""}`);
      const items = j.items || [];
      for (const it of items) if (it.contentDetails && it.contentDetails.videoId) ids.add(it.contentDetails.videoId);
      const last = items.length && Date.parse((items[items.length - 1].contentDetails || {}).videoPublishedAt || "");
      tok = j.nextPageToken; if (!tok || (last && last < lo - 7 * 864e5)) break;
    }
  }
  const all = [...ids].slice(0, 150), out = [];
  for (let i = 0; i < all.length; i += 50) {
    for (const it of (await x.yt("/videos?part=snippet,liveStreamingDetails&id=" + all.slice(i, i + 50).join(","))).items || []) {
      const d = it.liveStreamingDetails || {}, s = Date.parse(d.actualStartTime || "");
      if (s && s >= lo && s <= hi) out.push({ v: it.id, s, e: Date.parse(d.actualEndTime || "") || null, t: String((it.snippet && it.snippet.title) || "").slice(0, 140) });
    }
  }
  return out.sort((a, b) => a.s - b.s);
}
// The channel id behind a YouTube @handle, username or custom link, so the app can embed that channel's live stream
// (youtube.com/embed/live_stream?channel=UC...). Uses the YouTube key when there is one, else the channel page. "" if it can't be
// found; a miss is remembered for 30 minutes, a hit for good. Shared by every team in "_cache".
async function ytChannelFor(db, x, link) {
  const l = ytLink(link); if (!l) return "";
  if (l.channel) return l.channel;
  if (!(l.handle || l.user || l.page)) return "";
  const cache = new Store(db, "", "_cache"), key = "ytch_" + hashStr(link), doc = await cache.get(key);
  if (doc && (doc.id || Date.now() - doc.t < 30 * 60000)) return doc.id || "";
  let id = "";
  try {
    if (x.hasYt && (l.handle || l.user)) {
      const it = ((await x.yt("/channels?part=id&" + (l.handle ? "forHandle=" + encodeURIComponent(l.handle) : "forUsername=" + encodeURIComponent(l.user)))).items || [])[0];
      id = (it && it.id) || "";
    }
    if (!id) {
      const html = await x.page(l.page || (l.handle ? "https://www.youtube.com/@" + encodeURIComponent(l.handle.slice(1)) : "https://www.youtube.com/user/" + encodeURIComponent(l.user)));
      id = (html.match(/"externalId":"(UC[\w-]{22})"/) || html.match(/"channelId":"(UC[\w-]{22})"/) || html.match(/\/channel\/(UC[\w-]{22})/) || [])[1] || "";
    }
  } catch (err) { /* best effort: the app then offers a link out instead of an embedded channel */ }
  await cache.set(key, { t: Date.now(), id });
  return id;
}
const hashStr = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33) ^ s.charCodeAt(i); return (h >>> 0).toString(36); };
// ytVods through the shared cache: the list, or null when YouTube couldn't be read (the last good list is kept and retried soon)
async function vodsFor(db, x, sku, link, start, end) {
  const cache = new Store(db, "", "_cache"), key = "vods_" + sku + "_" + hashStr(link);
  let doc = await cache.get(key);
  const over = end && Date.now() - Date.parse(end) > 3 * 864e5; // a finished event's videos don't change: keep them for a week
  if (!doc || Date.now() - doc.t > (doc.ok ? (over ? VOD_KEEP : VOD_TTL) : VOD_RETRY)) {
    try { doc = { t: Date.now(), ok: true, list: await ytVods(x, link, start, end) }; }
    catch (err) { doc = { t: Date.now(), ok: false, list: (doc && doc.list) || null, err: String(err.message || err).slice(0, 200) }; }
    await cache.set(key, doc);
  }
  return doc.list;
}

// vodsFor across all of an event's streams: one list with every video found, oldest first. Each video says which link it came from
// (k = its place in the list) when there is more than one link, so the app can name it. null when none of the YouTube links could be read.
async function vodsForLinks(db, x, sku, links, start, end) {
  const lists = []; let any = false;
  for (let i = 0; i < links.length; i++) {
    lists[i] = ytLink(links[i].u) ? await vodsFor(db, x, sku, links[i].u, start, end) : null;
    if (lists[i] !== null) any = true;
  }
  if (!any) return null;
  // a link to one video owns that video; the channel's other streams that its look-up turned up go to whichever link found them first
  const by = new Map(), tag = (v, i) => (links.length > 1 ? { ...v, k: i } : v);
  links.forEach((l, i) => { const id = (ytLink(l.u) || {}).video, hit = id && (lists[i] || []).find((v) => v.v === id); if (hit && !by.has(id)) by.set(id, tag(hit, i)); });
  lists.forEach((list, i) => { for (const v of list || []) if (!by.has(v.v)) by.set(v.v, tag(v, i)); });
  return [...by.values()].sort((a, b) => a.s - b.s);
}
const linkKey = (links) => links.map((l) => l.u).join(" "); // what a list of links is stored as in e.vodsrc (one link: just the link)

// A match counts as played when VEX Events marks it scored, or, because some events never set that flag, when it has started and
// either alliance has points (a match that hasn't started yet reads 0-0).
const done = (m) => !!m.scored || (!!m.started && (m.alliances || []).some((a) => a.score > 0));

const mLabel = (m) => { const r = m.round, n = m.matchnum; return r === 1 || r === 2 ? PRE[r] + n : r === 5 ? "F" + n : (PRE[r] || "M") + m.instance + "-" + n; };
// One request per division for matches (a division's matches fit in one page of 250).
async function matchDocs(x, eid, reid, divs) {
  const docs = [];
  for (const d of divs) {
    const ms = await x.all(`/events/${reid}/divisions/${d}/matches`);
    for (const m of ms) {
      const al = (c) => (m.alliances || []).find((a) => a.color === c);
      const tm = (a) => ((a && a.teams) || []).map((t) => t.team && (t.team.name || t.team.code)).filter(Boolean);
      const r = m.round, n = m.matchnum, label = mLabel(m);
      docs.push([`matches/${eid}_${d}_${r}_${m.instance}_${n}`, {
        eventId: eid, mid: m.id || null, label, round: r, inst: m.instance || 0, n, order: (BASE[r] ?? 9000) + (m.instance || 0) * 100 + n, // mid = the match's VEX Events id (VEX Match Jumper links use it), inst = the bracket slot in an elimination round (QF #2), n = which match of that series
        red: tm(al("red")), blue: tm(al("blue")),
        field: m.field ? String(m.field) : "", sched: m.scheduled || null, ran: m.started || null, // field name, scheduled time, time it actually started (as VEX Events gives them, with the venue's UTC offset)
        rs: done(m) && al("red") ? al("red").score : null, bs: done(m) && al("blue") ? al("blue").score : null,
      }]);
    }
  }
  return docs;
}

// Live skills for the event: one row per team with its best driver and programming run here (scores and attempts). Unlike the
// per-team season stats (refreshed every few hours) this is one request and is current as soon as VEX Events has the run.
async function skillList(x, reid) {
  const by = new Map();
  for (const r of await x.all(`/events/${reid}/skills`)) {
    const team = r.team && (r.team.name || r.team.code);
    if (!team) continue;
    const e = by.get(team) || { team, d: null, p: null, da: null, pa: null };
    const sc = num(r.score), at = num(r.attempts);
    if (r.type === "driver") { if (e.d == null || sc > e.d) { e.d = sc; e.da = at; } }
    else if (r.type === "programming") { if (e.p == null || sc > e.p) { e.p = sc; e.pa = at; } }
    by.set(team, e);
  }
  return [...by.values()];
}

// official rankings for every division, plus the event's live skills, one doc per event
async function rankDoc(x, eid, reid, divs) {
  const list = [];
  for (const d of divs) {
    for (const r of await x.all(`/events/${reid}/divisions/${d}/rankings`)) {
      const team = r.team && (r.team.name || r.team.code);
      if (team) list.push({ team, div: d, rank: r.rank, w: r.wins, l: r.losses, t: r.ties, wp: r.wp, ap: r.ap, sp: r.sp, high: r.high_score, avg: r.average_points });
    }
  }
  let sk = [];
  try { sk = await skillList(x, reid); } catch (err) { sk = []; }
  return ["rankings/" + eid, { eventId: eid, list, sk, t: Date.now() }];
}

// ---------- teams ----------
// Every team gets its own private set of rows. The registry holds each team's number, name and a salted hash of its
// team code. Team codes are generated (XXXX-XXXX, no look-alike characters) and only ever shown once, to the person
// who set the team up, or when someone makes a new one in Team settings.
const TEAM_NUM = /^[0-9]{1,6}[A-Z]?$/;
const ALPHA = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const tid = (n) => String(n || "").trim().toUpperCase().replace(/\s+/g, "");
function rnd(n) { // unbiased random integer in [0, n)
  const lim = 256 - (256 % n), b = new Uint8Array(1);
  for (;;) { crypto.getRandomValues(b); if (b[0] < lim) return b[0] % n; }
}
const newCode = () => Array.from({ length: 8 }, (_, i) => ALPHA[rnd(ALPHA.length)] + (i === 3 ? "-" : "")).join("");
const normCode = (c) => String(c || "").toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/^(.{4})(.{4})$/, "$1-$2");

// Codes are hashed with PBKDF2-SHA256 (Web Crypto). The free plan gives each request about 10 ms of CPU, so the cost is
// kept modest (the iteration count is stored with each hash, so it can be raised later) and a code that has just been
// checked is remembered by this server instance for a while, so the many requests a signed-in phone makes stay cheap.
const ITER = 10000;
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function pbkdf2(code, salt, it) {
  const k = await crypto.subtle.importKey("raw", enc.encode(code), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: it }, k, 256));
}
async function hashCode(code) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return { salt, hash: await pbkdf2(code, salt, ITER), it: ITER };
}
const VERIFIED = new Map();
async function checkCode(code, rec) {
  if (!rec.salt || !rec.hash || !rec.it) return false; // not one of ours (e.g. an old scrypt hash)
  const ck = rec.salt + rec.hash, quick = hex(await crypto.subtle.digest("SHA-256", enc.encode(rec.salt + "|" + code)));
  const hit = VERIFIED.get(ck);
  if (hit && hit.until > Date.now() && same(hit.quick, quick)) return true;
  if (!same(await pbkdf2(code, rec.salt, rec.it), rec.hash)) return false;
  if (VERIFIED.size > 200) VERIFIED.delete(VERIFIED.keys().next().value);
  VERIFIED.set(ck, { quick, until: Date.now() + 10 * 60000 });
  return true;
}
const pub = (rec) => ({ number: rec.number, name: rec.name || "", org: rec.org || "" });

// The original single-team install (Invictus 52111A, data in the "scout" store, code in TEAM_CODE) is adopted as a
// team the first time it signs in, so its data carries over untouched.
const LEGACY_TEAM = (env) => tid(env.LEGACY_TEAM || "52111A");

async function lookupTeam(x, number) {
  if (!x.hasKey) return null; // local preview without a key: skip the check
  const j = await x.re("/teams?number%5B%5D=" + encodeURIComponent(number));
  const list = (j.data || []).filter((t) => tid(t.number) === number);
  const t = list.find((y) => y.program && y.program.code === "V5RC") || list[0];
  return t ? { number, name: t.team_name || "", org: t.organization || "", program: (t.program && t.program.code) || "" } : false;
}

// returns { rec, reg, store } or a Response to send back
async function auth(req, env, db) {
  const number = tid(req.headers.get("x-team")), code = req.headers.get("x-code") || "";
  if (!TEAM_NUM.test(number) || !code) return json({ error: "Wrong team or code" }, 401);
  const reg = new Store(db, "", "_registry");
  const [r0, f0] = await reg.getMany([number, "_fail_" + number]);
  const fails = f0 || { n: 0, t: 0 };
  let rec = r0;
  if (fails.n >= 10 && Date.now() - fails.t < 10 * 60000) return json({ error: "Too many wrong codes. Try again in a few minutes." }, 429);
  if (!rec && number === LEGACY_TEAM(env) && env.TEAM_CODE && same(code, env.TEAM_CODE)) {
    rec = { number, name: env.LEGACY_TEAM_NAME || "Invictus", org: "", store: "scout", norm: false, created: Date.now(), ...(await hashCode(code)) };
    await reg.set(number, rec);
  }
  if (!rec || !(await checkCode(rec.norm === false ? code : normCode(code), rec))) {
    await reg.set("_fail_" + number, { n: Date.now() - fails.t < 10 * 60000 ? fails.n + 1 : 1, t: Date.now() });
    return json({ error: "Wrong team or code" }, 401);
  }
  if (fails.n) await reg.delete("_fail_" + number);
  return { rec, reg, store: new Store(db, rec.store) };
}

// Spectators: a team number and no code. They get a read-only view of what already comes from VEX Events (events, teams,
// matches, rankings, season stats), never the scouting notes, scout names or picklist, and can't change anything.
// A team can turn this off in Team settings.
async function watchAuth(req, env, db) {
  const number = tid(req.headers.get("x-team"));
  if (!TEAM_NUM.test(number)) return json({ error: "That doesn't look like a VEX team number (e.g. 52111A)" }, 400);
  const reg = new Store(db, "", "_registry");
  let rec = await reg.get(number);
  if (!rec && number === LEGACY_TEAM(env) && env.TEAM_CODE) rec = { number, name: env.LEGACY_TEAM_NAME || "Invictus", org: "", store: "scout" }; // not signed in to yet, but its data is there
  if (!rec) return json({ error: "Team " + number + " isn’t on Recon yet. Spectator mode shows a team that already uses Recon, so a teammate needs to set it up first." }, 404);
  if (rec.nospec) return json({ error: "Team " + number + " has turned spectator mode off." }, 403);
  return { rec, reg, store: new Store(db, rec.store), spec: true };
}

// ---------- Auto Scout ----------
// The team's own laptops watch the matches and send what they wrote: notes per match and per team, clips, briefs and a suggested
// top 10. It has its own collection ("auto", ids "<event>~<doc>") and version ("_av"), and is never part of /state: a day of notes
// is far too big to re-download on every change. Phones ask for the summary, then for one team or match when it is opened.
// Spectators never get here (they are limited to a short list of paths).
const AUTO_KINDS = ["sum", "team", "match", "brief"], AUTO_ID = /^[A-Za-z0-9_-]{1,40}$/, AUTO_MAX = 300000;
async function autoDocs(path, body, db, rec, store) {
  if (path === "/auto/get") {
    const eid = String(body.eventId || ""), ids = (Array.isArray(body.ids) ? body.ids : []).slice(0, 10).map(String);
    if (!IDOK.test(eid) || !ids.length || !ids.every((i) => AUTO_ID.test(i))) return json({ error: "Bad request" }, 400);
    const got = await store.getMany(ids.map((i) => "auto/" + eid + "~" + i));
    return json({ ok: true, docs: Object.fromEntries(ids.map((i, n) => [i, got[n]])) });
  }
  const sku = String(body.sku || "").toUpperCase(), docs = Array.isArray(body.docs) ? body.docs : [];
  if (!docs.length || docs.length > 25 || !docs.every((d) => d && AUTO_ID.test(d.id || "") && d.data && AUTO_KINDS.includes(d.data.kind) && JSON.stringify(d.data).length <= AUTO_MAX)) return json({ error: "Bad request" }, 400);
  const eid = await autoEvent(db, rec, sku);
  if (!eid) return json({ error: "Add the event " + sku + " in Recon first (Event tab), then send again." }, 404);
  await store.setMany([...docs.map((d) => ["auto/" + eid + "~" + d.id, { ...d.data, eventId: eid, at: Date.now() }]), ["_av", { v: Date.now() }]]);
  return json({ ok: true, eventId: eid, saved: docs.length });
}
const autoEvent = (db, rec, sku) => db.prepare("SELECT id FROM docs WHERE collection = ?1 AND json_extract(json, '$.sku') = ?2").bind(rec.store + "/events", sku).first("id");
// Robot clips normally play in the stream's own player: the notes carry the video and the second each moment starts, nothing is stored here.
// While a VEX TV stream is still live its player can't jump to a time. Until then the laptops send small video files (about 0.45 MB), most
// useful first, and take them off again afterwards. Those can live in D1 databases of their own, bound as CLIPS1 to CLIPS9 (free, no
// payment card; about 800 clips in each 500 MB database), so videos can never fill up Recon's main database.
// An R2 bucket bound as MEDIA is used instead when there is one. With neither, up to CLIPS_D1 clips per team go in the main database.
// Kept as base64 text: D1 hands raw bytes over as a list of numbers, too slow for the free plan. Private to the team, like everything here.
const CLIP_ID = /^[a-f0-9]{16}$/, CLIP_BYTES = 1400000, CLIPS_D1 = 300, clipKey = (rec, eid, id) => rec.store + "/" + eid + "/" + id + ".mp4";
async function mediaPurge(env, rec, eid) {
  let l; do { l = await env.MEDIA.list({ prefix: rec.store + "/" + eid + "/" }); if (l.objects.length) await env.MEDIA.delete(l.objects.map((o) => o.key)); } while (l.truncated);
}
const clipDbs = (env) => [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((n) => env["CLIPS" + n]), clipRow = (rec, eid, id) => rec.store + "/" + eid + "/" + id;
const CLIP_FULL = /exceeded.*(size|storage)|SQLITE_FULL|is full/i;
async function clipSave(env, k, id, b) { // which database took it, or 0 when they are all full
  const ns = clipDbs(env), from = parseInt(id.slice(0, 6), 16) % ns.length;
  for (let i = 0; i < ns.length; i++) {
    const n = ns[(from + i) % ns.length], db = env["CLIPS" + n], put = () => db.prepare("INSERT OR REPLACE INTO clips (k, b) VALUES (?1, ?2)").bind(k, b).run();
    try {
      try { await put(); }
      catch (e) { if (!/no such table/i.test(String(e))) throw e; await db.prepare("CREATE TABLE IF NOT EXISTS clips (k TEXT PRIMARY KEY, b TEXT NOT NULL)").run(); await put(); } // a new database
      return n;
    } catch (e) { if (!CLIP_FULL.test(String(e))) throw e; }
  }
  return 0;
}
async function clipsPurge(env, rec, eid) { // an event's videos, some at a time ("0" is the character after "/")
  const a = rec.store + "/" + eid + "/", z = rec.store + "/" + eid + "0";
  await Promise.all(clipDbs(env).map(async (n) => {
    const db = env["CLIPS" + n];
    try { for (let i = 0; i < 60; i++) { const { results } = await db.prepare("DELETE FROM clips WHERE k IN (SELECT k FROM clips WHERE k >= ?1 AND k < ?2 LIMIT 50) RETURNING 1 AS x").bind(a, z).all(); if (results.length < 50) return; } }
    catch (e) { if (!/no such table/i.test(String(e))) throw e; }
  }));
}
async function clipsDrop(env, db, rec, eid, ids) { // videos the laptops don't need here any more (the stream's own player shows them now)
  const q = ids.map((_, i) => "?" + (i + 1)).join(","), rows = ids.map((i) => clipRow(rec, eid, i));
  await Promise.all(clipDbs(env).map(async (n) => {
    try { await env["CLIPS" + n].prepare(`DELETE FROM clips WHERE k IN (${q})`).bind(...rows).run(); } catch (e) { if (!/no such table/i.test(String(e))) throw e; }
  }));
  if (env.MEDIA) await env.MEDIA.delete(ids.map((i) => clipKey(rec, eid, i)));
  await db.prepare(`DELETE FROM docs WHERE collection = ?${ids.length + 1} AND id IN (${q})`).bind(...ids.map((i) => eid + "~" + i), rec.store + "/clips").run();
}
async function autoHave(body, env, db, rec) { // which of these clips are already here, and how to send the others
  const ids = (Array.isArray(body.ids) ? body.ids : []).slice(0, 80).map(String), eid = await autoEvent(db, rec, String(body.sku || "").toUpperCase());
  if (!eid) return json({ error: "Add the event in Recon first (Event tab), then send again." }, 404);
  if (!ids.length || !ids.every((i) => CLIP_ID.test(i))) return json({ error: "Bad request" }, 400);
  const lots = env.MEDIA || clipDbs(env).length > 0;
  if (body.drop) { await clipsDrop(env, db, rec, eid, ids); return json({ ok: true }); }
  const { results } = await db.prepare(`SELECT id FROM docs WHERE collection = ?1 AND id IN (${ids.map((_, i) => "?" + (i + 2)).join(",")})`).bind(rec.store + "/clips", ...ids.map((i) => eid + "~" + i)).all();
  return json({ ok: true, store: env.MEDIA ? "r2" : "d1", room: lots ? null : CLIPS_D1 - 10, have: results.map((r) => r.id.split("~")[1]) });
}
async function autoClip(req, env, rec, store) {
  const id = req.headers.get("x-clip") || "", put = req.method === "POST", col = rec.store + "/clips", db = store.db;
  if (!CLIP_ID.test(id)) return json({ error: "Bad request" }, 400);
  const eid = put ? await autoEvent(db, rec, String(req.headers.get("x-sku") || "").toUpperCase()) : String(req.headers.get("x-event") || "");
  if (!eid || !IDOK.test(eid)) return json({ error: "Event not found" }, 404);
  const key = "clips/" + eid + "~" + id;
  if (put && env.MEDIA) {
    const b = await req.arrayBuffer();
    if (b.byteLength > CLIP_BYTES || b.byteLength < 12 || String.fromCharCode(...new Uint8Array(b, 4, 4)) !== "ftyp") return json({ error: "That isn't a clip Recon can keep" }, 400);
    await env.MEDIA.put(clipKey(rec, eid, id), b, { httpMetadata: { contentType: "video/mp4" } });
    await store.set(key, { eventId: eid });
    return json({ ok: true });
  }
  if (put) { // no bucket: base64 text in D1 (the video databases, or else the main one)
    const b = await req.text();
    if (b.length > CLIP_BYTES * 4 / 3 || !/^AAAA[A-Za-z0-9+/]{2}Z0eXB/.test(b.slice(0, 12)) || !/^[A-Za-z0-9+/]+={0,2}$/.test(b)) return json({ error: "That isn't a clip Recon can keep" }, 400);
    if (clipDbs(env).length) {
      const n = await clipSave(env, clipRow(rec, eid, id), id, b);
      if (!n) return json({ ok: true, full: true });
      await store.set(key, { eventId: eid, n });
      return json({ ok: true });
    }
    if (await db.prepare("SELECT COUNT(*) AS n FROM docs WHERE collection = ?1").bind(col).first("n") >= CLIPS_D1) return json({ ok: true, full: true });
    await store.set(key, { eventId: eid, b });
    return json({ ok: true });
  }
  const d = await store.get(key), head = { "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" };
  if (!d) return json({ error: "This clip isn't here yet." }, 404);
  if (d.n && env["CLIPS" + d.n]) d.b = await env["CLIPS" + d.n].prepare("SELECT b FROM clips WHERE k = ?1").bind(clipRow(rec, eid, id)).first("b");
  if (d.b) return new Response(d.b, { headers: { ...head, "content-type": "text/plain" } });
  const o = env.MEDIA ? await env.MEDIA.get(clipKey(rec, eid, id)) : null;
  return o ? new Response(o.body, { headers: { ...head, "content-type": "video/mp4", "content-length": String(o.size) } }) : json({ error: "This clip isn't here any more." }, 404);
}

// ---------- recovery key ----------
// A second secret, made when the team is set up (or later in Team settings) and kept by the coach or mentor, not shared
// with everyone like the team code. If every phone is logged out, it is the only thing that gets a new team code without
// the Recon owner: nobody can recover a team from its number alone. Stored hashed, like the team code.
const newKey = () => Array.from({ length: 16 }, (_, i) => ALPHA[rnd(ALPHA.length)] + (i % 4 === 3 && i < 15 ? "-" : "")).join("");
const normKey = (k) => String(k || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
const withKey = async (rec) => { const key = newKey(); return { key, rec: { ...rec, rk: await hashCode(normKey(key)) } }; };
const keyOk = (key, rec) => !!rec.rk && normKey(key).length === 16 && checkCode(normKey(key), rec.rk);

// ---------- event browser ----------
// VEX Events can't search by name, so we fetch a date window (or one team's season) and filter here.
// The fetched lists are kept in memory for a few minutes so a burst of searches costs one set of requests.
const EV_CACHE = new Map(), EV_TTL = 10 * 60000, EV_PAGES = 12, EV_MAX = 120;
const day = (d) => new Date(d).toISOString().slice(0, 10);
async function allPages(x, p) { // first page tells us how many there are; fetch the rest a few at a time
  const first = await x.re(p + "&per_page=250&page=1"), out = [...(first.data || [])], last = Math.min((first.meta && first.meta.last_page) || 1, EV_PAGES);
  for (let pg = 2; pg <= last; pg += 4) {
    const got = await Promise.all(Array.from({ length: Math.min(4, last - pg + 1) }, (_, i) => x.re(p + "&per_page=250&page=" + (pg + i))));
    for (const g of got) out.push(...(g.data || []));
  }
  return out;
}
let progId; // VEX V5 Robotics Competition's id on VEX Events, found once
async function v5Program(x) {
  if (progId !== undefined) return progId;
  try {
    const list = await x.all("/programs");
    const hit = list.find((p) => /^(V5RC|VRC)$/i.test(p.abbr || p.code || ""));
    progId = hit ? hit.id : null;
  } catch (e) { return null; }
  return progId;
}
const notV5 = (e) => /^[A-Z]{2,4}-(VIQ|VAI)/i.test(e.sku || "") || /^(VIQ|VAI|ADC)/i.test((e.program && e.program.code) || "");
function evRow(e) {
  const l = e.location || {};
  return { sku: e.sku, name: e.name, start: e.start, end: e.end, city: l.city || "", region: l.region || "", country: l.country || "", venue: l.venue || "", level: e.level || "", divs: (e.divisions || []).length };
}
async function browseEvents(x, scope, rec) {
  const key = scope + "|" + (scope === "mine" ? rec.number : "");
  const hit = EV_CACHE.get(key);
  if (hit && Date.now() - hit.t < EV_TTL) return hit.list;
  const now = Date.now(), d = new Date(now), yr = d.getUTCMonth() >= 4 ? d.getUTCFullYear() : d.getUTCFullYear() - 1, seasonStart = yr + "-05-01";
  let q = "/events?_=1", sort = 1;
  if (scope === "mine") {
    const j = await x.re("/teams?number%5B%5D=" + encodeURIComponent(rec.number));
    const t = (j.data || []).filter((y) => tid(y.number) === rec.number).sort((a, b) => ((b.program && b.program.code === "V5RC") ? 1 : 0) - ((a.program && a.program.code === "V5RC") ? 1 : 0))[0];
    if (!t) return [];
    q += "&team%5B%5D=" + t.id + "&start=" + seasonStart;
  } else {
    const pid = await v5Program(x);
    if (pid) q += "&program%5B%5D=" + pid;
    if (scope === "soon") q += "&start=" + day(now - 3 * 86400000) + "&end=" + day(now + 60 * 86400000);
    else { q += "&start=" + seasonStart + "&end=" + day(now - 3 * 86400000); sort = -1; }
  }
  const list = (await allPages(x, q)).filter((e) => e.sku && !notV5(e)).map(evRow).sort((a, b) => sort * (new Date(a.start) - new Date(b.start)));
  EV_CACHE.set(key, { t: Date.now(), list });
  if (EV_CACHE.size > 40) EV_CACHE.delete(EV_CACHE.keys().next().value);
  return list;
}

// ---------- one team's streams, across its events ----------
// Type a team number and Recon lists every event the team entered this season with that event's stream, and the team's matches in
// it to jump to (VEX Match Jumper's team search does the same, one event at a time). Two kinds of call keep each one small and kind
// to VEX Events' rate limit: the first lists the events (2 requests, shared by everyone for TSE_TTL), then the phone asks for one
// event at a time (1 request for the team's matches there, plus the YouTube look-up, which is the same shared one match jumping uses).
// Where a stream link comes from: the VEX Events Webcasts page, its history (events drop off the page once they end), the
// VEX Events link any Recon copy of the event already has, or (wins, as on the Event home) a link the asking team pasted itself.
const TSE_TTL = 30 * 60000, TSM_LIVE = 90000, TSM_DONE = 7 * 864e5;
const seasonFrom = () => { const d = new Date(), yr = d.getUTCMonth() >= 4 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; return yr + "-05-01"; };
const qs = (n, from = 1) => Array.from({ length: n }, (_, i) => "?" + (i + from)).join(",");
async function teamEvents(db, x, number, force) {
  const cache = new Store(db, "", "_cache"), key = "tse_" + number;
  let doc = await cache.get(key);
  if (doc && !force && Date.now() - doc.t < TSE_TTL && doc.from === seasonFrom()) return doc;
  const j = await x.re("/teams?number%5B%5D=" + encodeURIComponent(number));
  const list = (j.data || []).filter((t) => tid(t.number) === number);
  const t = list.find((y) => y.program && y.program.code === "V5RC") || list[0];
  if (!t) return null;
  const evs = (await x.all(`/events?team%5B%5D=${t.id}&start=${seasonFrom()}`)).filter((e) => e.sku && !notV5(e));
  const events = evs.map((e) => ({ sku: e.sku, reid: e.id, name: e.name, start: e.start, end: e.end, link: "", links: [] })).sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
  if (events.length) {
    let now = {}; try { now = await webcastDoc(db, x); } catch (err) { /* the history still answers */ }
    const hd = (await cache.get("wchist")) || {};
    for (const e of events) { const l = wcList(now, e.sku); e.links = (l.length ? l : wcList(hd, e.sku)).map(webUrl).filter(Boolean); e.link = e.links[0] || ""; }
    const left = events.filter((e) => !e.link);
    if (left.length) { // events that ended before the history was kept: a Recon copy may still have the link VEX Events gave it
      const { results } = await db.prepare(`SELECT id, json_extract(json, '$.webcast') AS w, json_extract(json, '$.webcasts') AS ws FROM docs WHERE id IN (${qs(left.length)}) AND collection LIKE '%/events' AND json_extract(json, '$.webcast') != ''`).bind(...left.map((e) => e.sku.toLowerCase())).all();
      const got = {}, gotAll = {};
      for (const r of results) {
        let l = []; try { l = JSON.parse(r.ws || "[]"); } catch (err) { /* only the first link then */ }
        l = (Array.isArray(l) && l.length ? l : [r.w]).map(webUrl).filter(Boolean).slice(0, MAX_LINKS);
        if (l.length) { got[r.id.toUpperCase()] = l[0]; if (l.length > 1) gotAll[r.id.toUpperCase()] = l; }
      }
      for (const e of left) if (got[e.sku]) { e.link = got[e.sku]; e.links = gotAll[e.sku] || [e.link]; }
      if (Object.keys(got).length) await cache.set("wchist", { t: Date.now(), map: { ...got, ...(hd.map || {}) }, all: { ...gotAll, ...(hd.all || {}) } }); // so it's never looked up again
    }
  }
  doc = { t: Date.now(), from: seasonFrom(), team: { number, id: t.id, name: t.team_name || "", org: t.organization || "" }, events };
  await cache.set(key, doc);
  return doc;
}
// Links the asking team pasted for any of these events (More → Livestream): { SKU: [{ u, l }] }
async function ownStreams(db, rec, skus) {
  if (!rec || !rec.store || !skus.length) return {};
  const { results } = await db.prepare(`SELECT id, json_extract(json, '$.stream') AS s, json_extract(json, '$.streams') AS ss FROM docs WHERE collection = ?1 AND id IN (${qs(skus.length, 2)})`).bind(rec.store + "/events", ...skus.map((s) => s.toLowerCase())).all();
  const out = {};
  for (const r of results) {
    let ss = []; try { ss = JSON.parse(r.ss || "[]"); } catch (err) { /* the old single link then */ }
    const l = linksOf({ streams: ss, stream: r.s }, []);
    if (l.length) out[r.id.toUpperCase()] = l;
  }
  return out;
}
// The team's matches at one event (one request), shared for a week once the event is over and for TSM_LIVE while it's on
async function teamEventMatches(db, x, team, ev) {
  const cache = new Store(db, "", "_cache"), key = "tsm_" + ev.sku + "_" + team.number;
  const over = Date.now() - Date.parse(ev.end || ev.start) > 2 * 864e5;
  let doc = await cache.get(key);
  if (!doc || Date.now() - doc.t > (over ? TSM_DONE : TSM_LIVE)) {
    const ms = await x.all(`/teams/${team.id}/matches?event%5B%5D=${ev.reid}`);
    const list = ms.map((m) => {
      const al = (c) => (m.alliances || []).find((a) => a.color === c);
      const tm = (a) => ((a && a.teams) || []).map((t) => t.team && (t.team.name || t.team.code)).filter(Boolean);
      const r = m.round, n = m.matchnum, dv = (m.division && m.division.id) || 1;
      return { mid: m.id || null, label: mLabel(m), order: dv * 1e5 + (BASE[r] ?? 9000) + (m.instance || 0) * 100 + n, red: tm(al("red")), blue: tm(al("blue")),
        sched: m.scheduled || null, ran: m.started || null, rs: done(m) && al("red") ? al("red").score : null, bs: done(m) && al("blue") ? al("blue").score : null };
    }).sort((a, b) => (Date.parse(a.ran || a.sched || "") || 9e15) - (Date.parse(b.ran || b.sched || "") || 9e15) || a.order - b.order);
    doc = { t: Date.now(), list };
    await cache.set(key, doc);
  }
  return doc.list;
}

// ---------- season stats (skills, season record, awards) ----------
// Per team, from the whole season (not just this event): the best driver / programming skills score at each event,
// the ranking row at each event and the awards. Boiled down to a compact entry so the phones stay light.
// 6 teams x 3 requests = 18 fetches (plus the roster on the first chunk), well inside the 50-per-request limit.
const CHUNK = 6;
const num = (v) => (v == null || v === "" || isNaN(+v) ? null : +v);
const avgOf = (a) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);

function summarize(t, sk, rk, aw) {
  const byEv = new Map();
  for (const s of sk || []) {
    const id = s.event && s.event.id;
    const e = byEv.get(id) || { id, n: (s.event && s.event.name) || "Event", d: null, p: null, da: null, pa: null };
    const sc = num(s.score), at = num(s.attempts);
    if (s.type === "driver") { if (e.d == null || sc > e.d) { e.d = sc; e.da = at; } }
    else if (s.type === "programming") { if (e.p == null || sc > e.p) { e.p = sc; e.pa = at; } }
    byEv.set(id, e);
  }
  const sh = [...byEv.values()].filter((e) => e.d != null || e.p != null).sort((a, b) => a.id - b.id);
  const ds = sh.map((e) => e.d).filter((x) => x != null), ps = sh.map((e) => e.p).filter((x) => x != null);

  const ev = (rk || []).map((x) => ({
    id: x.event && x.event.id, n: (x.event && x.event.name) || "Event", rank: num(x.rank),
    w: x.wins || 0, l: x.losses || 0, t: x.ties || 0, wp: num(x.wp), ap: num(x.ap), sp: num(x.sp),
    hi: num(x.high_score), avg: num(x.average_points) == null ? null : Math.round(num(x.average_points) * 10) / 10,
  })).sort((a, b) => a.id - b.id);
  let w = 0, l = 0, ti = 0, pts = 0, ptsN = 0, hi = null;
  for (const e of ev) {
    const m = e.w + e.l + e.t;
    w += e.w; l += e.l; ti += e.t;
    if (e.avg != null && m) { pts += e.avg * m; ptsN += m; }
    if (e.hi != null && (hi == null || e.hi > hi)) hi = e.hi;
  }
  const seen = new Set();
  const awards = (aw || []).map((a) => [String(a.title || "Award").replace(/\s*\([^)]*\)\s*$/, ""), (a.event && a.event.name) || ""])
    .filter(([ti2, en]) => { const k = ti2 + "|" + en; if (seen.has(k)) return false; seen.add(k); return true; });

  return {
    n: t.number, loc: t.loc, gr: t.gr, rb: t.rb,
    d: ds.length ? Math.max(...ds) : null, p: ps.length ? Math.max(...ps) : null,
    dAvg: avgOf(ds), pAvg: avgOf(ps),
    sh, ev, aw: awards,
    w, l, t: ti, played: w + l + ti, avg: ptsN ? Math.round((pts / ptsN) * 10) / 10 : null, hi,
    cur: byEv.has(t.reid) ? { d: byEv.get(t.reid).d, p: byEv.get(t.reid).p, da: byEv.get(t.reid).da, pa: byEv.get(t.reid).pa } : null,
    // some of the three requests failed: the entry is incomplete (and gets retried on the next refresh)
    part: !sk || !rk || !aw ? 1 : 0,
  };
}

// A team's season is the same whichever event it's shown at, so a finished entry is kept in a shared cache (one row per team and
// season) and reused by every event, and by every team using Recon. VEX Events allows about 100 requests a minute and a team costs
// 3, so a big event can't be loaded in one go; teams already in the cache cost nothing.
const TS_FRESH = 3 * 3600e3;
const tsKey = (season, n) => "ts_" + season + "_" + n;
const curOf = (e, reid) => { const c = (e.sh || []).find((z) => z.id === reid); return c ? { d: c.d, p: c.p, da: c.da, pa: c.pa } : null; };
const withHere = (e, t, reid) => ({ ...e, n: t.number, loc: t.loc, gr: t.gr, rb: t.rb, cur: curOf(e, reid) });

async function teamStats(x, t, season, reid) {
  const q = "?season%5B%5D=" + season;
  // a request that fails (a hiccup) is tried once more after a moment, so one failure doesn't leave a team with "no skills" when it
  // really has some. A rate limit isn't retried here: the phone is told how long to wait instead.
  const get = (p) => x.all(p).catch(() => (x.limited() ? null : sleep(1200).then(() => x.all(p)).catch(() => null)));
  const [sk, rk, aw] = await Promise.all([get(`/teams/${t.id}/skills${q}`), get(`/teams/${t.id}/rankings${q}`), get(`/teams/${t.id}/awards${q}`)]);
  if (!sk && !rk && !aw) return { n: t.number, loc: t.loc, gr: t.gr, rb: t.rb, err: 1 };
  return { ...summarize({ ...t, reid }, sk, rk, aw), at: Date.now() };
}

// ---------- notifications (Web Push) ----------
// Phones that turn notifications on send their push subscription here; it is kept in the team's own "<store>/push" collection
// (not in COLS, so it never rides along with /state), tagged with the scout name the phone uses. Recon sends a push when someone
// is given a scouting job (or a team is pushed as ASAP), and a heads-up a few minutes before an assigned team plays. Pushes are
// encrypted for the phone (RFC 8291, aes128gcm) and signed with the server's VAPID key (RFC 8292), all with Web Crypto, so there is
// nothing to install. Needs VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (see README); without them push is simply off and phones fall
// back to in-app alerts. Pages Functions have no timer, so the match heads-up rides on the quick refresh the open phones already make.
const PUSH_MAX_SUBS = 80, PUSH_PER_CALL = 20, REMIND_MIN = 12;
const b64u = (buf) => { let s = ""; for (const c of new Uint8Array(buf)) s += String.fromCharCode(c); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const pushReady = (env) => !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
// Secrets get pasted by hand, so read them forgivingly: a pasted "VAPID_PRIVATE_KEY=" prefix, quotes, spaces and line breaks are
// dropped, and plain base64 is read like base64url. The private key may be the raw 32-byte "d" (what the README makes), a JWK, or
// a PKCS#8 PEM. The pair is checked once (sign, then verify with the public key) so a wrong key shows up in Team settings instead
// of every push failing quietly. Returns { ok, pub, key } or { ok: false, why }.
const cleanSecret = (v, name) => String(v || "").trim().replace(new RegExp("^(export\\s+)?" + name + "\\s*[=:]\\s*", "i"), "").replace(/^["'`]+|["'`]+$/g, "").trim();
const cleanB64 = (v) => v.replace(/\s+/g, "").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const NOT_PAIR = "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY aren’t a pair. Make a new pair and add both again.";
let VAPID = null; // { src, res } checked once per server instance
async function vapid(env) {
  if (!pushReady(env)) return { ok: false, why: "missing" };
  const src = env.VAPID_PUBLIC_KEY + "\n" + env.VAPID_PRIVATE_KEY;
  if (VAPID && VAPID.src === src) return VAPID.res;
  let res;
  try {
    const pub = cleanB64(cleanSecret(env.VAPID_PUBLIC_KEY, "VAPID_PUBLIC_KEY"));
    if (!/^[A-Za-z0-9_-]+$/.test(pub)) throw new Error("VAPID_PUBLIC_KEY isn’t base64url text.");
    const p = unb64u(pub);
    if (p.length !== 65 || p[0] !== 4) throw new Error("VAPID_PUBLIC_KEY should be 65 bytes (87 characters starting with B), but it’s " + p.length + " bytes.");
    const raw = cleanSecret(env.VAPID_PRIVATE_KEY, "VAPID_PRIVATE_KEY"), alg = { name: "ECDSA", namedCurve: "P-256" };
    let key;
    if (/^-----BEGIN/.test(raw)) {
      const der = unb64u(cleanB64(raw.replace(/-----[^-]+-----/g, "")));
      key = await crypto.subtle.importKey("pkcs8", der, alg, false, ["sign"]);
    } else {
      let d = raw;
      if (raw.startsWith("{")) { const j = JSON.parse(raw); d = j.d || ""; }
      d = cleanB64(d);
      if (!/^[A-Za-z0-9_-]+$/.test(d) || unb64u(d).length !== 32) throw new Error("VAPID_PRIVATE_KEY should be 32 bytes (43 characters), but it’s " + (/^[A-Za-z0-9_-]+$/.test(d) ? unb64u(d).length + " bytes" : "not base64url text") + ".");
      key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: b64u(p.slice(1, 33)), y: b64u(p.slice(33, 65)), d, ext: true }, alg, false, ["sign"]).catch(() => null);
      if (!key) throw new Error(NOT_PAIR); // some runtimes check the pair already on import
    }
    const msg = enc.encode("recon-vapid-check"), sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, msg);
    const ver = await crypto.subtle.importKey("raw", p, alg, false, ["verify"]);
    if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, ver, sig, msg))) throw new Error(NOT_PAIR);
    res = { ok: true, pub, key };
  } catch (err) {
    res = { ok: false, why: /^VAPID_/.test(err.message || "") ? err.message : "The VAPID keys couldn’t be read (" + String(err.message || err).slice(0, 120) + "). Make a new pair with the README command and add both again." };
  }
  VAPID = { src, res };
  return res;
}
async function vapidAuth(env, endpoint) {
  const v = await vapid(env);
  if (!v.ok) throw new Error(v.why);
  const h = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const c = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: String(env.VAPID_SUBJECT || "").trim() || "https://vexrecon.pages.dev" })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, v.key, enc.encode(h + "." + c));
  return "vapid t=" + h + "." + c + "." + b64u(sig) + ", k=" + v.pub;
}
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}
async function pushBody(keys, text) { // RFC 8291: one aes128gcm record for the subscription's keys
  const ua = unb64u(keys.p256dh), auth = unb64u(keys.auth);
  const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode("WebPush: info\0"), ua, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]), cat(enc.encode(text), new Uint8Array([2]))));
  const head = new Uint8Array(21); head.set(salt); new DataView(head.buffer).setUint32(16, 4096); head[20] = 65;
  return cat(head, asPub, ct);
}
// Send one notification ({ title, body, tag, url }) to one subscription. Returns the push service's status code.
async function pushOne(env, sub, msg, ttl = 3600, info = null) { // info, if given, gets the push service's reply text on a failure
  const r = await fetch(sub.endpoint, { method: "POST", body: await pushBody(sub.keys, JSON.stringify(msg)), headers: {
    Authorization: await vapidAuth(env, sub.endpoint), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: String(ttl), Urgency: "high" } });
  if (info && r.status >= 300) info.text = (await r.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 200);
  return r.status;
}
const pushSubs = async (db, rec) => (await db.prepare("SELECT id, json FROM docs WHERE collection = ?1").bind(rec.store + "/push").all()).results.map((r) => ({ id: r.id, ...JSON.parse(r.json) }));
// Send to the team's phones that `pick` chooses; forgets subscriptions the push service says are gone. Returns how many went out.
async function pushTo(env, db, rec, pick, msg, max = PUSH_PER_CALL) {
  if (max < 1 || !(await vapid(env)).ok) return 0;
  const subs = (await pushSubs(db, rec)).filter((s) => s.on !== false && pick(s)).slice(0, max);
  let n = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      const st = await pushOne(env, s, msg);
      if (st === 404 || st === 410) await db.prepare("DELETE FROM docs WHERE collection = ?1 AND id = ?2").bind(rec.store + "/push", s.id).run();
      else if (st < 300) n++;
    } catch (err) { /* one phone failing never stops the rest */ }
  }));
  return n;
}
// A scouting job ("assign" note) was saved: tell the scout it's for, or everyone else when it's for anyone. Only for a new job
// (each assign gets a new ts), never for edits such as marking it done.
async function pushJob(env, db, rec, prev, a) {
  if (!pushReady(env) || a.doneAt || (prev && prev.ts === a.ts) || (a.to && a.to === a.by)) return;
  const team = String(a.ref || ""), nm = a.refName ? " (" + String(a.refName).slice(0, 40) + ")" : "", note = String(a.note || "").slice(0, 120);
  await pushTo(env, db, rec, (s) => (a.to ? s.name === a.to : s.name !== a.by), {
    title: a.asap ? "Scout " + team + " ASAP" : "Scout " + team,
    body: (a.by || "Someone") + (a.to ? " asked you" : " asked the team") + " to scout " + team + nm + (note ? ": “" + note + "”" : "."),
    tag: "job-" + a.eventId + "-" + team, url: "/?tab=scout",
  });
}
// On the quick refresh: a heads-up to each scout whose assigned team plays within REMIND_MIN minutes (once per job and match).
async function remindSoon(env, db, rec, store, eid, ms, budget) {
  if (!pushReady(env) || budget < 1) return;
  const rk = "_rem_" + eid, st = (await store.get(rk)) || { t: 0, sent: [] };
  if (Date.now() - st.t < 60000) return;
  st.t = Date.now();
  const { results } = await db.prepare("SELECT id, json_extract(json, '$.kind') AS k, json_extract(json, '$.ref') AS ref, json_extract(json, '$.by') AS by_, json_extract(json, '$.to') AS to_, json_extract(json, '$.ts') AS ts, json_extract(json, '$.ut') AS ut, json_extract(json, '$.doneAt') AS d FROM docs WHERE collection = ?1 AND json_extract(json, '$.eventId') = ?2 AND json_extract(json, '$.kind') IN ('assign', 'scout')").bind(rec.store + "/notes", eid).all();
  const scouts = results.filter((r) => r.k === "scout"), now = Date.now();
  const open = results.filter((r) => r.k === "assign" && r.to_ && !r.d && !scouts.some((s) => s.ref === r.ref && s.by_ === r.to_ && (s.ut || s.ts) >= r.ts));
  for (const a of open) {
    if (budget < 1) break;
    const next = ms.map((x) => x[1]).filter((m) => (m.red.includes(a.ref) || m.blue.includes(a.ref)) && m.rs == null && !m.ran && m.sched)
      .map((m) => ({ m, dt: Date.parse(m.sched) - now })).filter((x) => x.dt <= REMIND_MIN * 60000 && x.dt > -5 * 60000).sort((p, q) => p.dt - q.dt)[0];
    if (!next) continue;
    const key = a.id + "|" + next.m.label;
    if (st.sent.includes(key)) continue;
    st.sent = [...st.sent.slice(-199), key];
    const mins = Math.max(0, Math.round(next.dt / 60000)), f = String(next.m.field || "");
    budget -= await pushTo(env, db, rec, (s) => s.name === a.to_ && s.rem !== false, {
      title: a.ref + " plays soon",
      body: next.m.label + (f ? (/^\d+$/.test(f) ? " on Field " + f : " on " + f) : "") + (mins ? ", in about " + mins + " min." : ", starting now.") + " You’re scouting them" + (a.by_ && a.by_ !== a.to_ ? " for " + a.by_ : "") + ".",
      tag: "rem-" + a.ref + "-" + next.m.label, url: "/?tab=scout",
    }, budget);
  }
  await store.set(rk, st);
}

// ---------- the API ----------
export async function onRequest(ctx) {
  const { request: req, env } = ctx;
  const later = (p) => { const q = p.catch(() => {}); if (ctx.waitUntil) ctx.waitUntil(q); else return q; }; // work that can finish after the answer is sent (pushes)
  const path = new URL(req.url).pathname.replace(/^\/api/, "");
  const db = env.DB;
  if (!db) return json({ error: "The D1 database isn't connected. Add a D1 binding named DB to the Pages project." }, 500);
  const x = client(env);

  // ---- open endpoints: look a team up, set a new team up, admin ----
  if (path === "/lookup" || path === "/register" || path === "/admin" || path === "/recover") {
    try {
      const body = req.method === "POST" ? await req.json() : {};
      const reg = new Store(db, "", "_registry");
      if (path === "/admin") { // owner-only: reset a team's code or remove it (for squatted team numbers)
        const ADMIN = env.ADMIN_CODE;
        const af = (await reg.get("_afail")) || { n: 0, t: 0 }, fresh = Date.now() - af.t < 10 * 60000;
        if (fresh && af.n >= 5) return json({ error: "Too many wrong admin codes. Try again in a few minutes." }, 429);
        if (!ADMIN || !same(body.adminCode, ADMIN)) {
          await reg.set("_afail", { n: fresh ? af.n + 1 : 1, t: Date.now() });
          return json({ error: "Wrong admin code" }, 401);
        }
        if (af.n) await reg.delete("_afail");
        const number = tid(body.team), rec = await reg.get(number);
        if (!rec) return json({ error: "No such team" }, 404);
        if (body.action === "reset") { const code = newCode(); await reg.set(number, { ...rec, norm: true, ...(await hashCode(code)) }); return json({ ok: true, code }); }
        if (body.action === "remove") { await reg.delete(number); return json({ ok: true }); } // the team's data is left in place
        return json({ error: "Unknown action" }, 400);
      }
      if (path === "/recover") { // lost team code: the recovery key gets a new one
        const number = tid(body.team), rec = TEAM_NUM.test(number) && (await reg.get(number));
        if (!rec) return json({ error: "Team " + number + " isn’t set up on Recon yet, so there’s no code to recover. Set it up as a new team." }, 404);
        const fk = "_rfail_" + number, fails = (await reg.get(fk)) || { n: 0, t: 0 };
        if (fails.n >= 10 && Date.now() - fails.t < 10 * 60000) return json({ error: "Too many wrong keys. Try again in a few minutes." }, 429);
        if (!rec.rk) return json({ error: "Team " + number + " doesn’t have a recovery key, so Recon can’t tell it’s you. Ask the Recon owner to reset the code.", nokey: true }, 403);
        if (!(await keyOk(body.key, rec))) {
          await reg.set(fk, { n: Date.now() - fails.t < 10 * 60000 ? fails.n + 1 : 1, t: Date.now() });
          return json({ error: "That recovery key doesn’t match team " + number + "." }, 403);
        }
        const code = newCode();
        await reg.set(number, { ...rec, norm: true, ...(await hashCode(code)) });
        await reg.delete(fk); await reg.delete("_fail_" + number);
        return json({ ok: true, team: pub(rec), code });
      }
      const number = tid(body.team);
      if (!TEAM_NUM.test(number)) return json({ error: "That doesn't look like a VEX team number (e.g. 52111A)" }, 400);
      const taken = !!(await reg.get(number)) || (number === LEGACY_TEAM(env) && !!env.TEAM_CODE);
      const info = await lookupTeam(x, number);
      if (info === false) return json({ error: "No VEX team " + number + " on VEX Events" }, 404);
      if (path === "/lookup") return json({ team: info || { number, name: "", org: "" }, taken });
      if (taken) return json({ error: "Team " + number + " is already set up on Recon. Ask a teammate for your team code." }, 409);
      const code = newCode();
      const made = await withKey({ number, name: (info && info.name) || String(body.name || "").slice(0, 60), org: (info && info.org) || "", store: "team-" + number.toLowerCase(), norm: true, created: Date.now(), ...(await hashCode(code)) });
      await reg.set(number, made.rec);
      return json({ ok: true, team: pub(made.rec), code, recoveryKey: made.key });
    } catch (err) {
      return json({ error: String(err.message || err) }, 500);
    }
  }

  const spec = req.headers.get("x-spec") === "1";
  const a = spec ? await watchAuth(req, env, db) : await auth(req, env, db);
  if (a instanceof Response) return a;
  const { rec, reg, store } = a;
  // _v changes on every write (so teammates re-download); _pv only when something a spectator can see changed (not notes or settings)
  const bump = async (publicToo = true) => { const v = { v: Date.now() }; await store.set("_v", v); if (publicToo) await store.set("_pv", v); };
  if (spec && !["/login", "/version", "/state", "/import", "/streams"].includes(path)) return json({ error: "Spectators can only look" }, 403);

  try {
    if (path === "/login") return json({ ok: true, team: pub(rec), spectator: spec });

    if (path === "/spectators") { // let spectators watch this team, or not
      const body = req.method === "POST" ? await req.json() : {};
      await reg.set(rec.number, { ...rec, nospec: body.on === false });
      return json({ ok: true, on: body.on !== false });
    }

    if (path === "/rotate") { // make a new team code; the old one stops working
      const code = newCode();
      await reg.set(rec.number, { ...rec, norm: true, ...(await hashCode(code)) });
      return json({ ok: true, code });
    }

    if (path === "/recovery-key") { // make (or replace) the recovery key; shown once, the old one stops working
      const made = await withKey(rec);
      await reg.set(rec.number, made.rec);
      return json({ ok: true, key: made.key });
    }

    if (path === "/events") { // browse VEX Events: this team's events, coming up, or earlier this season
      const body = req.method === "POST" ? await req.json() : {}, scope = ["mine", "soon", "past"].includes(body.scope) ? body.scope : "mine";
      if (!x.hasKey) return json({ error: "Event search needs the VEX Events key on the server." }, 503);
      const all2 = await browseEvents(x, scope, rec), q = String(body.q || "").toLowerCase().split(/\s+/).filter(Boolean);
      const hit = q.length ? all2.filter((e) => { const hay = [e.name, e.sku, e.city, e.region, e.country, e.venue].join(" ").toLowerCase(); return q.every((w) => hay.includes(w)); }) : all2;
      return json({ ok: true, total: hit.length, events: hit.slice(0, EV_MAX) });
    }

    if (path === "/version") {
      const v = await store.get(spec ? "_pv" : "_v");
      if (spec) return json({ v: v ? v.v : 0 });
      const av = await store.get("_av"); // Auto Scout's own version: phones reload its data only when this changes
      return json({ v: v ? v.v : 0, av: av ? av.v : 0 });
    }

    if (path === "/state" && spec) { // only the VEX Events data; no notes, no config (scout names), no picklist
      const pubCols = ["events", "teams", "matches", "rankings", "stats"];
      const sel = db.prepare("SELECT id, json FROM docs WHERE collection = ?1 ORDER BY id");
      const res = await db.batch([...pubCols.map((c) => sel.bind(rec.store + "/" + c)), sel.bind(rec.store + "/_meta")]);
      const out = { notes: [], config: [] };
      pubCols.forEach((c, i) => { out[c] = res[i].results.map((r) => ({ id: r.id, ...JSON.parse(r.json) })); });
      out.events = out.events.map(({ picks, ...e }) => e);
      const v = res[pubCols.length].results.find((r) => r.id === "_pv");
      out.v = v ? JSON.parse(v.json).v : 0;
      out.rk = false;
      return json(out);
    }

    if (path === "/state") {
      const sel = db.prepare("SELECT id, json FROM docs WHERE collection = ?1 ORDER BY id");
      const res = await db.batch([...COLS.map((c) => sel.bind(rec.store + "/" + c)), sel.bind(rec.store + "/_meta")]);
      const out = {};
      COLS.forEach((c, i) => { out[c] = res[i].results.map((r) => ({ id: r.id, ...JSON.parse(r.json) })); });
      const v = res[COLS.length].results.find((r) => r.id === "_v");
      out.v = v ? JSON.parse(v.json).v : 0;
      out.rk = !!rec.rk; // whether the team has a recovery key
      out.spec = !rec.nospec; // whether spectators may watch
      return json(out);
    }

    if (path === "/auto/clip") return autoClip(req, env, rec, store); // a video file, not JSON
    const body = req.method === "POST" ? await req.json() : {};
    if (path === "/auto/have") return autoHave(body, env, db, rec);
    if (path === "/auto/put" || path === "/auto/get") return autoDocs(path, body, db, rec, store);

    if (path === "/streams") { // one team's streams across its events: { team } lists the events, { team, sku } gives one event's matches
      const number = tid(body.team);
      if (!TEAM_NUM.test(number)) return json({ error: "That doesn't look like a VEX team number (e.g. 52111A)" }, 400);
      try {
        const doc = await teamEvents(db, x, number, !!body.force && !body.sku);
        if (!doc) return json({ error: "No VEX team " + number + " on VEX Events." }, 404);
        const own = spec ? {} : await ownStreams(db, rec, doc.events.map((e) => e.sku));
        const linksFor = (e) => own[e.sku] || (e.links && e.links.length ? e.links : e.link ? [e.link] : []).map((u) => ({ u, l: "" }));
        if (!body.sku) return json({ ok: true, team: { number, name: doc.team.name, org: doc.team.org }, yt: x.hasYt,
          events: doc.events.map((e) => { const l = linksFor(e); return { sku: e.sku, name: e.name, start: e.start, end: e.end, link: l.length ? l[0].u : "", links: l, own: !!own[e.sku] }; }) });
        const ev = doc.events.find((e) => e.sku === String(body.sku).toUpperCase());
        if (!ev) return json({ error: "Team " + number + " isn't listed at that event." }, 404);
        const list = await teamEventMatches(db, x, doc.team, ev), links = linksFor(ev), link = links.length ? links[0].u : "";
        let vods = null;
        if (x.hasYt && links.some((l) => ytLink(l.u)) && list.some((m) => m.ran)) vods = await vodsForLinks(db, x, ev.sku, links, ev.start, ev.end);
        let ch = "", chl = ""; try { const h = links.find((l) => { const y = ytLink(l.u); return y && (y.handle || y.user || y.page); }); if (h && x.left() > 2) { ch = await ytChannelFor(db, x, h.u); chl = h.u; } } catch (err) { /* the embed is a bonus */ }
        return json({ ok: true, sku: ev.sku, link, links, matches: list, vods: vods || [], ytok: vods !== null, ch, chl });
      } catch (err) {
        if (x.limited()) return json({ ok: true, wait: x.limited() }); // VEX Events asked us to slow down: the phone waits and asks again
        throw err;
      }
    }

    if (path === "/doc") {
      const { col, id, data, mode } = body;
      if (!COLS.includes(col) || !IDOK.test(id || "")) return json({ error: "Bad request" }, 400);
      const key = col + "/" + id;
      const job = col === "notes" && mode !== "delete" && mode !== "update" && data && data.kind === "assign"; // a scouting job: may notify
      const prev = job ? await store.get(key) : null;
      if (mode === "delete") await store.delete(key);
      else {
        if (JSON.stringify(data || {}).length > 100000) return json({ error: "Too big" }, 400);
        if (mode === "update") {
          const old = (await store.get(key)) || {};
          await store.set(key, { ...old, ...data });
        } else await store.set(key, data || {});
      }
      await bump(col !== "notes" && col !== "config");
      if (job) await later(pushJob(env, db, rec, prev, data));
      return json({ ok: true });
    }

    // Notifications: GET says whether push is set up (and the key phones subscribe with); POST saves this phone's subscription
    // with the scout name it uses ({ sub, name, rem }), removes it ({ endpoint, off: true }) or sends it a test ({ endpoint, test: true }).
    if (path === "/push") {
      if (req.method !== "POST") { const v = await vapid(env); return json({ ok: true, key: v.ok ? v.pub : "", why: v.ok ? "" : v.why }); }
      const ep = String((body.sub && body.sub.endpoint) || body.endpoint || "");
      if (!/^https:\/\/[^\s]{10,800}$/.test(ep)) return json({ error: "Bad request" }, 400);
      const id = b64u(await crypto.subtle.digest("SHA-256", enc.encode(ep))).slice(0, 32).replace(/[^A-Za-z0-9_-]/g, "x"), col = rec.store + "/push";
      if (body.off) { await store.delete("push/" + id); return json({ ok: true }); }
      if (body.test) {
        const s = await store.get("push/" + id);
        if (!s) return json({ error: "This phone isn’t signed up for notifications. Turn them off and on again." }, 404);
        const v = await vapid(env);
        if (!v.ok) return json({ error: v.why === "missing" ? "Push isn’t set up on the server: the VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY secrets aren’t there. Add them in Cloudflare, then deploy again." : v.why }, 400);
        let st; const info = {};
        try { st = await pushOne(env, s, { title: "Recon notifications work", body: "You’ll get scouting jobs, ASAP requests and match heads-ups here.", tag: "test", url: "/?tab=scout" }, 600, info); }
        catch (err) { return json({ error: "Couldn’t reach the push service (" + String(err.message || err).slice(0, 120) + ")." }, 400); }
        if (st === 404 || st === 410) { await store.delete("push/" + id); return json({ error: "Your phone dropped this subscription. Turn notifications off and on again." }, 400); }
        if (st === 401 || st === 403) return json({ error: "The push service refused the server’s key (" + st + (info.text ? ": " + info.text : "") + "). If the VAPID keys were changed, turn notifications off and on again on this phone.", stale: true }, 400);
        return st < 300 ? json({ ok: true }) : json({ error: "The push service said " + st + (info.text ? ": " + info.text : "") }, 400);
      }
      const k = body.sub && body.sub.keys;
      if (!k || !/^[A-Za-z0-9_-]{80,100}$/.test(k.p256dh || "") || !/^[A-Za-z0-9_-]{16,30}$/.test(k.auth || "")) return json({ error: "Bad request" }, 400);
      const n = await db.prepare("SELECT COUNT(*) AS n FROM docs WHERE collection = ?1 AND id != ?2").bind(col, id).first("n");
      if (n >= PUSH_MAX_SUBS) await db.prepare("DELETE FROM docs WHERE collection = ?1 AND id IN (SELECT id FROM docs WHERE collection = ?1 ORDER BY json_extract(json, '$.t') LIMIT ?2)").bind(col, n - PUSH_MAX_SUBS + 1).run();
      await store.set("push/" + id, { endpoint: ep, keys: { p256dh: k.p256dh, auth: k.auth }, name: String(body.name || "").slice(0, 30), rem: body.rem !== false, on: true, t: Date.now() });
      return json({ ok: true, push: (await vapid(env)).ok });
    }

    // Robot photos: /photos lists a team's photos at an event, /photo adds or deletes one. Never part of /state.
    if (path === "/photos") {
      const eid = String(body.eventId || ""), t = String(body.team || "");
      if (!IDOK.test(eid) || !IDOK.test(t)) return json({ error: "Bad request" }, 400);
      await photoCleanup(db, rec);
      const { results } = await db.prepare("SELECT id, json FROM docs WHERE collection = ?1 AND json_extract(json, '$.eventId') = ?2 AND json_extract(json, '$.team') = ?3").bind(rec.store + "/photos", eid, t).all();
      return json({ ok: true, photos: results.map((r) => ({ id: r.id, ...JSON.parse(r.json) })).sort((a, b) => a.t - b.t) });
    }
    if (path === "/photo") {
      const { mode, id } = body;
      if (!IDOK.test(id || "")) return json({ error: "Bad request" }, 400);
      if (mode === "delete") { await store.delete("photos/" + id); return json({ ok: true }); }
      const eid = String(body.eventId || ""), t = String(body.team || ""), img = String(body.img || "");
      if (!IDOK.test(eid) || !IDOK.test(t) || img.length > PHOTO_MAX || !PHOTO.test(img)) return json({ error: "That photo can’t be saved" }, 400);
      if (!(await photoCleanup(db, rec)).includes(eid)) return json({ error: "Photos are only kept for your " + PHOTO_EVENTS + " most recent events" }, 400);
      const col = rec.store + "/photos";
      const n = await db.prepare("SELECT COUNT(*) AS n FROM docs WHERE collection = ?1 AND id != ?2 AND json_extract(json, '$.eventId') = ?3 AND json_extract(json, '$.team') = ?4").bind(col, id, eid, t).first("n");
      if (n >= PHOTO_PER_TEAM) return json({ error: "That team already has " + PHOTO_PER_TEAM + " photos. Delete one first." }, 400);
      const all = await db.prepare("SELECT COUNT(*) AS n FROM docs WHERE collection = ?1").bind(col).first("n");
      if (all >= PHOTO_TOTAL) return json({ error: "Your team has used up its photo space. Delete some photos." }, 400);
      const doc = { eventId: eid, team: t, img, by: String(body.by || "").slice(0, 60), t: Date.now() };
      await store.set("photos/" + id, doc);
      return json({ ok: true, photo: { id, ...doc } });
    }

    // delete an event together with everything that belongs to it (teams, matches, notes)
    if (path === "/purge") {
      const eid = String(body.eventId || "");
      if (!IDOK.test(eid)) return json({ error: "Bad request" }, 400);
      const del = db.prepare("DELETE FROM docs WHERE collection = ?1 AND json_extract(json, '$.eventId') = ?2");
      const res = await db.batch([
        store.drop("events/" + eid),
        ...["teams", "matches", "notes", "rankings", "stats", "photos", "auto", "clips"].map((c) => del.bind(rec.store + "/" + c, eid)),
        ...["_mh_", "_imp_", "_rk_", "_stl_", "_wc_", "_rem_", "_vd_"].map((p) => store.drop(p + eid)),
      ]);
      if (env.MEDIA) await later(mediaPurge(env, rec, eid));
      if (clipDbs(env).length) await later(clipsPurge(env, rec, eid));
      const deleted = res.slice(0, 9).reduce((n, r) => n + ((r.meta && r.meta.changes) || 0), 0);
      await bump();
      return json({ ok: true, deleted });
    }

    // Season stats for every team at the event, a few teams per request (the phone keeps calling with the next offset).
    // Nothing is announced to the other phones until the last chunk, so they don't re-download after every chunk.
    if (path === "/stats") {
      const eid = String(body.eventId || "");
      if (!IDOK.test(eid)) return json({ error: "Bad request" }, 400);
      const evDoc = await store.get("events/" + eid);
      if (!evDoc || !evDoc.reid) return json({ error: "Season stats need an event imported from VEX Events" }, 404);
      const off = Math.max(0, +body.offset || 0), lockKey = "_stl_" + eid;
      let lock;
      if (off === 0) {
        const lk = await store.get(lockKey);
        if (lk && Date.now() - lk.t < 90000) return json({ ok: true, busy: true });
        const cur = await store.get("stats/" + eid);
        const incomplete = cur && cur.teams && Object.values(cur.teams).some((r) => r.err || r.part);
        if (!body.force && cur && cur.t && !incomplete && Date.now() - cur.t < 600000) return json({ ok: true, fresh: true, done: true });
        let teams, season = evDoc.season;
        try {
          teams = await x.all(`/events/${evDoc.reid}/teams`);
          if (!season) { const one = await x.re("/events/" + evDoc.reid); season = one.season && one.season.id; }
        } catch (err) {
          if (x.limited()) return json({ ok: true, done: false, next: 0, total: 0, wait: x.limited() }); // told to slow down: come back after the wait
          throw err;
        }
        if (!season) return json({ error: "VEX Events didn't say which season this event is in" }, 502);
        lock = {
          t: Date.now(), season,
          roster: teams.map((t) => ({ id: t.id, number: t.number, rb: t.robot_name || "", gr: t.grade || "",
            loc: placeText(teamPlace(t)) })),
        };
      } else {
        lock = await store.get(lockKey);
        if (!lock || !lock.roster) return json({ error: "The refresh was interrupted. Tap Refresh to start again." }, 409);
      }
      const slice = lock.roster.slice(off, off + CHUNK);
      const doc = (await store.get("stats/" + eid)) || {};
      const shared = new Store(db, "", "_cache"), maxAge = body.force ? 120000 : TS_FRESH;
      const fresh = (r) => r && !r.err && !r.part && r.at && Date.now() - r.at < maxAge;
      // a team that loaded completely is kept (this event's copy, or the shared one from any other event); only the rest are fetched
      const have = doc.season === lock.season ? doc.teams || {} : {};
      const need = slice.filter((t) => !fresh(have[t.number]));
      const cached = need.length ? await shared.getMany(need.map((t) => tsKey(lock.season, t.number))) : [];
      const loaded = []; // fetched from VEX Events just now
      const res = await Promise.all(slice.map(async (t) => {
        if (fresh(have[t.number])) return have[t.number];
        const c = cached[need.indexOf(t)];
        if (fresh(c)) return withHere(c, t, evDoc.reid);
        const r = await teamStats(x, t, lock.season, evDoc.reid);
        if (r.at && !r.part) loaded.push(r);
        return r;
      }));
      if (loaded.length) await shared.setMany(loaded.map((r) => [tsKey(lock.season, r.n), { ...r, cur: null }]));
      doc.eventId = eid; doc.season = lock.season; doc.teams = have;
      for (const r of res) doc.teams[r.n] = r;
      // VEX Events said to slow down: this chunk stays where it is, and the phone asks for it again after the wait
      const wait = res.some((r) => r.err || r.part) ? x.limited() : 0;
      const next = wait ? off : off + CHUNK, done = !wait && next >= lock.roster.length;
      if (done) {
        const here = new Set(lock.roster.map((t) => t.number));
        for (const k of Object.keys(doc.teams)) if (!here.has(k)) delete doc.teams[k]; // team left the event
        doc.t = Date.now();
      }
      await store.set("stats/" + eid, doc);
      if (done) { await store.delete(lockKey); await bump(); }
      else await store.set(lockKey, { ...lock, t: Date.now() });
      return json({ ok: true, done, next, total: lock.roster.length, ...(wait ? { wait } : {}) });
    }

    if (path === "/import") {
      const sku = ((String(body.sku || "").match(SKU_IN) || [])[0] || "").toUpperCase();
      if (!SKU.test(sku)) return json({ error: "That doesn't look like an event code (e.g. RE-V5RC-26-5068 or VE-V5-26-66510). You can also paste the event page link." }, 400);
      const eid = sku.toLowerCase();
      const old = await store.get("events/" + eid);
      if (spec && !(body.light && old && old.reid)) return json({ ok: true, skipped: true, eventId: eid });

      // quick refresh (every few seconds): matches and scores only, and only writes if something changed
      if (body.light && old && old.reid) {
        const last = await store.get("_imp_" + eid);
        if (last && Date.now() - last.t < 4000) return json({ ok: true, cached: true, eventId: eid });
        await store.set("_imp_" + eid, { t: Date.now() });
        const docs = await matchDocs(x, eid, old.reid, old.divs || []);
        const h = JSON.stringify(docs);
        const prev = await store.get("_mh_" + eid);
        const changed = !prev || prev.h !== h;
        if (changed) {
          await store.setMany(docs);
          await store.set("_mh_" + eid, { h });
        }
        // Rankings: VEX Events updates them a little after the scores, so after any score change
        // keep checking them for 3 minutes (only writing when they actually change). The event's skills are checked every time
        // (one request), since a skills run doesn't change any match.
        const rk = (await store.get("_rk_" + eid)) || {};
        const cur = (await store.get("rankings/" + eid)) || {};
        let list = cur.list || [], sk = cur.sk || [], rkChanged = false, rh = rk.h;
        if (changed || !rk.h || Date.now() < (rk.until || 0)) {
          const rd = await rankDoc(x, eid, old.reid, old.divs || []);
          rh = JSON.stringify(rd[1].list);
          if (rh !== rk.h) { list = rd[1].list; rkChanged = true; }
          if (JSON.stringify(rd[1].sk) !== JSON.stringify(sk)) { sk = rd[1].sk; rkChanged = true; }
          await store.set("_rk_" + eid, { h: rh, until: changed ? Date.now() + 180000 : rk.until || 0 });
        } else {
          try {
            const s2 = await skillList(x, old.reid);
            if (JSON.stringify(s2) !== JSON.stringify(sk)) { sk = s2; rkChanged = true; }
          } catch (err) { /* keep the skills we have */ }
        }
        if (rkChanged) await store.set("rankings/" + eid, { eventId: eid, list, sk, t: Date.now() });
        // The event's livestream link, checked every WEBCAST_EVERY until a day after the event ends (partners often add it late)
        let wcChanged = false;
        const wcOld = Array.isArray(old.webcasts) && old.webcasts.length ? old.webcasts : old.webcast ? [old.webcast] : [];
        let wcNow = wcOld;
        const ended = old.end && Date.now() - Date.parse(old.end) > 2 * 864e5;
        if (!ended && x.left() > 1) {
          const wk = "_wc_" + eid, wl = await store.get(wk);
          if (!wl || Date.now() - wl.t > WEBCAST_EVERY) {
            await store.set(wk, { t: Date.now() });
            const wc = await webcastFor(db, x, old.sku || sku);
            if (wc && wc.length && JSON.stringify(wc) !== JSON.stringify(wcOld)) { // only ever set or replace it: once the event is over VEX Events stops listing it
              await db.prepare("UPDATE docs SET json = json_set(json, '$.webcast', ?1, '$.webcasts', json(?2)) WHERE collection = ?3 AND id = ?4").bind(wc[0], JSON.stringify(wc), rec.store + "/events", eid).run();
              wcChanged = true; wcNow = wc;
            }
          }
        }
        // The stream's YouTube videos and when each started, for jumping to matches (see ytVods). Checked every VOD_EVERY while the
        // event is on (new days, end times), straight away when the link changes, and once more after it's over.
        let vdChanged = false;
        const links = linksOf(old, wcNow), link = linkKey(links); // one link: just the link, so single-stream events store what they always did
        if (x.hasYt && x.left() > 4 + 3 * links.length && links.some((l) => ytLink(l.u)) && (!ended || old.vodsrc !== link || !old.vodsdone)) {
          const vk = "_vd_" + eid, vl = await store.get(vk);
          if (!vl || Date.now() - vl.t > (old.vodsrc !== link ? 30000 : VOD_EVERY)) {
            await store.set(vk, { t: Date.now() });
            const list = await vodsForLinks(db, x, old.sku || sku, links, old.start, old.end);
            if (list && (old.vodsrc !== link || JSON.stringify(list) !== JSON.stringify(old.vods || []) || (ended && !old.vodsdone))) {
              await db.prepare("UPDATE docs SET json = json_set(json, '$.vods', json(?1), '$.vodsrc', ?2, '$.vodsdone', ?3) WHERE collection = ?4 AND id = ?5")
                .bind(JSON.stringify(list), link, ended ? 1 : 0, rec.store + "/events", eid).run();
              vdChanged = true;
            }
          }
        }
        // The channel id for a YouTube @handle link, so the app can embed the channel's live stream when it can't skip to matches
        const hl = links.find((l) => { const y = ytLink(l.u); return y && (y.handle || y.user || y.page); }); // the first link that needs it
        if (hl && old.ytchsrc !== hl.u && x.left() > 3) {
          const ck = "_ch_" + eid, cl = await store.get(ck);
          if (!cl || Date.now() - cl.t > 10 * 60000) {
            await store.set(ck, { t: Date.now() });
            const id = await ytChannelFor(db, x, hl.u);
            if (id) {
              await db.prepare("UPDATE docs SET json = json_set(json, '$.ytch', ?1, '$.ytchsrc', ?2) WHERE collection = ?3 AND id = ?4").bind(id, hl.u, rec.store + "/events", eid).run();
              vdChanged = true;
            }
          }
        }
        if (changed || rkChanged || wcChanged || vdChanged) await bump();
        if (pushReady(env)) { try { await later(remindSoon(env, db, rec, store, eid, docs, Math.min(10, x.left()))); } catch (err) { /* reminders never break the refresh */ } }
        return json({ ok: true, changed: changed || rkChanged || wcChanged || vdChanged, eventId: eid });
      }

      // full import: event, teams, matches. Fetches: 1 (event) + team pages + 1 per division (matches), well under 50 for
      // any normal event. The rankings are best effort: if the budget is short or they fail, the quick refresh (which runs
      // every few seconds from the phones) fetches them straight afterwards.
      const found = await x.re("/events?sku%5B%5D=" + sku);
      const e = found.data && found.data[0];
      if (!e) return json({ error: "Event " + sku + " wasn't found on VEX Events. Check the code on the event page." }, 404);
      const divs = (e.divisions || []).map((d) => d.id);
      const docs = [["events/" + eid, {
        picks: [], link: `https://events.vex.com/robot-competitions/vex-robotics-competition/${sku}.html`,
        ...(old || {}), name: e.name, sku, reid: e.id, divs, season: e.season && e.season.id, start: e.start, end: e.end,
      }]];
      const teams = await x.all(`/events/${e.id}/teams`);
      for (const t of teams)
        docs.push([`teams/${eid}_${t.number}`, { eventId: eid, number: t.number, name: t.team_name || "", school: t.organization || "", ...teamPlace(t) }]);
      const md = await matchDocs(x, eid, e.id, divs);
      try { const wc = await webcastFor(db, x, sku); if (wc && wc.length) { docs[0][1].webcast = wc[0]; docs[0][1].webcasts = wc; } await store.set("_wc_" + eid, { t: Date.now() }); } catch (err) { /* the quick refresh tries again */ }
      let rd = null;
      if (x.left() > divs.length + 1) { try { rd = await rankDoc(x, eid, e.id, divs); } catch (err) { rd = null; } }
      await store.setMany(rd ? [...docs, ...md, rd] : [...docs, ...md]);
      await store.set("_mh_" + eid, { h: JSON.stringify(md) });
      await store.set("_rk_" + eid, { h: rd ? JSON.stringify(rd[1].list) : "", until: Date.now() + 180000 });
      await bump();
      return json({ ok: true, eventId: eid, teams: teams.length, matches: md.length });
    }

    return json({ error: "Not found" }, 404);
  } catch (err) {
    return json({ error: String(err.message || err) }, 500);
  }
}
