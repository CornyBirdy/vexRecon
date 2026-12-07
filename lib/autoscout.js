// Recon Auto Scout (testing). Claude looks at frames from the event's livestream and writes down what each robot did in a match,
// then keeps a written report on every team it has watched. Facts and plain writing only: no ratings or numbers out of ten.
//
// It is kept apart from the team's own scouting on purpose: everything lives in its own collection "<store>/auto" of the docs table,
// is never part of /state, never bumps the version the phones poll (_v / _pv) and never writes notes, scouting entries or the picklist.
// The Pages Function (functions/api/[[path]].js) loads this file only when an /api/auto/* request comes in.
//
// Claude reads images, not video, so a computer running Recon's Auto Scout tab plays each played match in the livestream, grabs frames
// from its own tab (screen capture of the player) and sends them here. Results then show up on every phone that opens the Auto tab.
//
// Docs in "<store>/auto":
//   m_<matchId>          what Claude saw in one match (per team: robot, autonomous, driver control, end of match, interaction, problems)
//   t_<eventId>_<team>   the team's written report, rebuilt from all its match notes and the scouts' corrections
//   k_<matchId>          a computer has started on this match (so two computers don't do the same one)
//   g_guide              the game guide the team writes for Auto Scout (shared by all events)
//   h_<eventId>_<team>   how to spot a team's robot on the stream (colours, shape, plate)
//   c_<eventId>_<id>     a correction from a scout: what Auto Scout got wrong. Corrections win over Auto Scout's own notes.
// and in "<store>/_meta": _av_<eventId> / _av_g (versions, so the Auto tab only downloads when something changed), _aud_<day> (matches today).
//
// Secrets: ANTHROPIC_API_KEY (needed). Optional: AUTO_MODEL (default below), AUTO_DAILY_LIMIT (matches a team can send per day, default 300),
// ANTHROPIC_BASE_URL (only for testing against a stand-in server).
import Anthropic from "@anthropic-ai/sdk";

export const AUTO_MODEL = "claude-opus-5-5";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const IDOK = /^[A-Za-z0-9_.\-]{1,200}$/;
const FRAME_PRE = "data:image/jpeg;base64,";
const FRAMES_MIN = 4, FRAMES_MAX = 32, FRAME_MAX = 300000, FRAMES_TOTAL = 5000000;
const CLAIM_MS = 4 * 60000, DAILY = 300;
const TEXT_MAX = 4000, GUIDE_MAX = 12000;

// ---------- what Claude is asked ----------
const RULES_FACTS = `What not to write:
- No ratings of any kind: no scores out of 10, grades, stars, percentages of "skill", rankings, or labels like "elite", "top pick", "weak" or "bad team". Describe what happened and let the scouts judge. Counting what you saw is fine ("picked up a game object in 5 of the frames"), and so are official scores and records.
- Nothing you can't see or weren't told. Never fill gaps with what robots usually do.`;

const MATCH_SYSTEM = `You are Auto Scout, a match scout for a VEX V5 Robotics Competition (V5RC) team. You are shown frames sampled from an event's livestream during one match, with the official match details, and you write down what each of the four robots did.

How a match works, unless the game guide below says otherwise: two alliances, red and blue, of two robots each. The first 15 seconds are the autonomous period (robots run their programs, nobody drives), then 1:45 of driver control. Each frame is labelled with its time from the start of the match.

What to write, for each robot:
- What it looks like: drivetrain, intake, lift or arm, scoring mechanism, colours and anything distinctive.
- What it did in autonomous, in driver control (where it went, what it picked up and scored, how quickly it moved and cycled), and at the end of the match.
- How it dealt with the other alliance: defence, pushing, blocking, being pushed.
- Any problems: stopped moving, tipped over, lost parts, got stuck, penalties you can see.
Use plain, specific sentences a high school scout would write, and name field elements and scoring places the way the game guide does.

The frames are snapshots a few seconds apart, not video. When you infer something that happened between frames, say so ("between these frames it appears to have scored"). When the frames don't show something, write "Not seen." for it.

${RULES_FACTS}

Telling the robots apart: you are told which team numbers are on red and on blue, not which robot is which. Use the team number plates if you can read them, the scouts' robot hints, and earlier descriptions of the robots (those can be wrong). Set identified to "sure" only when a plate, the overlay or a scout's hint settles it. If you can't tell the two robots on an alliance apart, set identified to "unsure", describe each robot by how it looks in its own entry, and never give one team's actions to the other. If the frames don't show this match (a break screen, a different field or match number on the overlay, a replay, a frozen picture), set shows_match to false, say what you see in stream_note, and write "Not seen." for the robots.`;

const SUMMARY_SYSTEM = `You are Auto Scout, writing the scouting report on VEX V5 Robotics Competition (V5RC) teams for another team's scouts. For each team you get Auto Scout's notes from every match it watched, robot hints and corrections from the scouts, and the official record.

Write what the team can do, as facts and plain writing:
- Combine the match notes into one picture of the robot and how it is played. Say how often you saw something ("scored during autonomous in 3 of the 4 matches watched") and point out patterns and changes over the event (a mechanism added, a problem fixed, a new autonomous routine).
- The scouts' corrections are right wherever they disagree with the match notes: leave out anything a correction says is wrong and use what it says instead.
- Notes where the robot was only identified as "unsure" are weak evidence about which robot was which. Use them only when they fit the rest, and say so.
- When something was never seen, write "Not seen in the matches watched." rather than guessing.
- Strengths, weaknesses and things to watch for are short factual statements about what the robot does, each backed by what was seen.

${RULES_FACTS}`;

const S = (description) => ({ type: "string", description });
const MATCH_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["shows_match", "stream_note", "overview", "teams"],
  properties: {
    shows_match: { type: "boolean", description: "False when the frames don't show this match being played." },
    stream_note: S("Anything about the video itself: what the frames show if not this match, a camera angle that hides part of the field, a frozen or blurry stream. Empty when there is nothing to say."),
    overview: S("Two to four sentences on how the match went for each alliance."),
    teams: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["team", "alliance", "identified", "how_identified", "robot", "autonomous", "driver_control", "end_of_match", "interaction", "problems"],
        properties: {
          team: S("The team number, exactly as given."),
          alliance: { type: "string", enum: ["red", "blue"] },
          identified: { type: "string", enum: ["sure", "likely", "unsure"], description: "How sure you are which robot on the stream is this team." },
          how_identified: S("How you told which robot it was (plate, hint, earlier description), or why you couldn't."),
          robot: S("What the robot looks like and the mechanisms seen."),
          autonomous: S("What it did in the autonomous period."),
          driver_control: S("What it did in driver control."),
          end_of_match: S("What it did in the last part of the match."),
          interaction: S("Defence it played or faced, pushing, blocking."),
          problems: S("Breakdowns, tipping, getting stuck, lost parts, penalties. \"None seen.\" if none."),
        },
      },
    },
  },
};
const SUMMARY_SCHEMA = {
  type: "object", additionalProperties: false, required: ["teams"],
  properties: {
    teams: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["team", "headline", "robot", "autonomous", "scoring", "driving", "defense", "end_of_match", "reliability", "strengths", "weaknesses", "watch_for", "evidence"],
        properties: {
          team: S("The team number, exactly as given."),
          headline: S("One sentence saying what this robot is and what it does. Not a rating."),
          robot: S("Design and mechanisms."),
          autonomous: S("What its autonomous does, and how often it worked."),
          scoring: S("What it scores, where and how, and how quickly it cycles."),
          driving: S("How it is driven: speed, paths, decisions, mistakes."),
          defense: S("Defence it plays, and how it copes with being defended."),
          end_of_match: S("What it does in the last part of the match."),
          reliability: S("Breakdowns, tipping, getting stuck, disconnects, penalties, and matches where it ran cleanly."),
          strengths: { type: "array", items: { type: "string" } },
          weaknesses: { type: "array", items: { type: "string" } },
          watch_for: { type: "array", items: { type: "string" }, description: "What to plan for when playing with or against this team." },
          evidence: S("How much this is based on: how many matches were watched and how sure the robot identification was."),
        },
      },
    },
  },
};

class AutoErr extends Error { constructor(msg, status = 400, extra = {}) { super(msg); this.status = status; this.extra = extra; } }

// One request to Claude, streamed (long input), with adaptive thinking and a JSON answer that matches the schema.
// Server-side fallback is on: if the model declines for a policy reason the API retries on its default fallback model.
async function ask(env, { system, content, schema, effort }) {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2, ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}) });
  let msg;
  try {
    msg = await client.beta.messages.stream({
      model: modelOf(env),
      max_tokens: 16000,
      betas: [FALLBACK_BETA],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort, format: { type: "json_schema", schema } },
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content }],
    }).finalMessage();
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) throw new AutoErr("Anthropic refused the server’s API key. Check ANTHROPIC_API_KEY in Cloudflare.", 400, { fatal: true });
    if (err instanceof Anthropic.RateLimitError) throw new AutoErr("Claude is busy (rate limited). Auto Scout will try again in a minute.", 503, { wait: 60 });
    if (err instanceof Anthropic.BadRequestError) throw new AutoErr("Claude couldn’t take this request: " + String(err.message || err).slice(0, 200), 400);
    if (err instanceof Anthropic.APIConnectionError) throw new AutoErr("Couldn’t reach Claude. Trying again shortly.", 503, { wait: 20 });
    if (err instanceof Anthropic.APIError) throw new AutoErr("Claude had a problem (" + (err.status || "error") + "). Trying again shortly.", 503, { wait: 30 });
    throw err;
  }
  if (msg.stop_reason === "refusal") throw new AutoErr("Claude declined to look at this one.", 422);
  if (msg.stop_reason === "max_tokens") throw new AutoErr("Claude’s answer was cut off. Try this one again.", 503, { wait: 5 });
  const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  let data;
  try { data = JSON.parse(text); } catch (err) { throw new AutoErr("Claude’s answer couldn’t be read. Try this one again.", 503, { wait: 5 }); }
  const u = msg.usage || {};
  return { data, model: msg.model, usage: { in: u.input_tokens || 0, out: u.output_tokens || 0, cr: u.cache_read_input_tokens || 0, cw: u.cache_creation_input_tokens || 0 } };
}
const modelOf = (env) => String(env.AUTO_MODEL || AUTO_MODEL).trim();

// ---------- helpers ----------
const clean = (s, n = TEXT_MAX) => String(s == null ? "" : s).replace(/\r\n?/g, "\n").trim().slice(0, n);
const mmss = (s) => { const a = Math.abs(Math.round(s)); return (s < 0 ? "−" : "") + Math.floor(a / 60) + ":" + String(a % 60).padStart(2, "0"); };
// "0:07 into the match (autonomous)", using the usual V5RC timing (the game guide can say otherwise)
function frameLabel(t) {
  if (t < -1) return `${Math.round(-t)} s before the match starts`;
  if (t <= 15) return `${mmss(t)} into the match (autonomous period)`;
  if (t <= 121) return `${mmss(t)} into the match (driver control, about ${mmss(Math.max(0, 120 - t))} left)`;
  return `${Math.round(t - 120)} s after the match ended`;
}
const dayKey = () => new Date().toISOString().slice(0, 10);
const roundName = (m) => (m.round === 2 ? "qualification" : m.round === 1 ? "practice" : [3, 4, 5, 6].includes(m.round) ? "elimination" : "");
const teamsOf = (m) => [...(m.red || []), ...(m.blue || [])];

export async function autoScout({ path, body, env, db, rec, store, json }) {
  const col = rec.store + "/auto";
  const ready = !!env.ANTHROPIC_API_KEY;
  const bumpEv = (eid) => store.set("_av_" + eid, { v: Date.now() });
  const eidOf = () => { const e = String(body.eventId || ""); if (!IDOK.test(e)) throw new AutoErr("Bad request"); return e; };
  const get = (id) => store.get("auto/" + id);
  const put = (id, doc) => store.put("auto/" + id, doc);
  const forEvent = async (eid) => {
    const { results } = await db.prepare("SELECT id, json FROM docs WHERE collection = ?1 AND (id = 'g_guide' OR json_extract(json, '$.eventId') = ?2)").bind(col, eid).all();
    return results.map((r) => ({ id: r.id, ...JSON.parse(r.json) }));
  };

  try {
    // Everything Auto Scout has for one event, plus the game guide. { v } = the version the phone already has: "same" if nothing changed.
    if (path === "/auto/state") {
      const eid = eidOf();
      const [a, g] = await store.getMany(["_av_" + eid, "_av_g"]);
      const v = (a ? a.v : 0) + ":" + (g ? g.v : 0);
      if (body.v && body.v === v) return json({ ok: true, same: true, v, ready });
      return json({ ok: true, v, ready, model: modelOf(env), docs: await forEvent(eid) });
    }

    // A computer is about to watch a match: claim it so another computer running Auto Scout skips it for a few minutes.
    if (path === "/auto/claim") {
      const eid = eidOf(), mid = String(body.matchId || ""), sid = clean(body.sid, 40);
      if (!IDOK.test(mid) || !mid.startsWith(eid + "_")) throw new AutoErr("Bad request");
      const [k, m] = await Promise.all([get("k_" + mid), get("m_" + mid)]);
      if (m && !body.force) return json({ ok: false, done: true });
      if (k && k.sid !== sid && Date.now() - k.t < CLAIM_MS) return json({ ok: false, by: k.by || "another computer" });
      await put("k_" + mid, { eventId: eid, sid, by: clean(body.by, 40), t: Date.now() }).run();
      await bumpEv(eid);
      return json({ ok: true });
    }

    // Frames from one match -> what each robot did. The match itself (alliances, score) is read from our own copy of VEX Events, not the phone.
    if (path === "/auto/match") {
      if (!ready) throw new AutoErr("Auto Scout isn’t set up on the server yet: add the ANTHROPIC_API_KEY secret in Cloudflare.", 400, { fatal: true });
      const eid = eidOf(), mid = String(body.matchId || "");
      if (!IDOK.test(mid) || !mid.startsWith(eid + "_")) throw new AutoErr("Bad request");
      const frames = Array.isArray(body.frames) ? body.frames : [];
      if (frames.length < FRAMES_MIN || frames.length > FRAMES_MAX) throw new AutoErr(`Send between ${FRAMES_MIN} and ${FRAMES_MAX} frames`);
      let total = 0;
      for (const f of frames) { // cheap checks only (a regex over megabytes of base64 costs more CPU than the free plan gives); Anthropic checks the image itself
        const img = f && typeof f.img === "string" ? f.img : "";
        if (!img.startsWith(FRAME_PRE) || img.length > FRAME_MAX || !Number.isFinite(+f.t)) throw new AutoErr("A frame couldn’t be read");
        total += img.length;
      }
      if (total > FRAMES_TOTAL) throw new AutoErr("The frames are too big together. Use fewer frames per match.");
      const day = "_aud_" + dayKey(), used = (await store.get(day)) || { n: 0 }, limit = Math.max(1, +env.AUTO_DAILY_LIMIT || DAILY);
      if (used.n >= limit) throw new AutoErr(`Your team has sent ${limit} matches to Auto Scout today, the most it allows in a day. It carries on tomorrow.`, 400, { fatal: true });

      const m = await store.get("matches/" + mid);
      if (!m || m.eventId !== eid) throw new AutoErr("That match isn’t in this event", 404);
      const ev = (await store.get("events/" + eid)) || {};
      const nums = teamsOf(m);
      const near = await forEvent(eid);
      const hints = new Map(near.filter((d) => d.id.startsWith("h_") && d.text).map((d) => [d.team, d.text]));
      const reports = new Map(near.filter((d) => d.id.startsWith("t_")).map((d) => [d.team, d]));
      const fixes = near.filter((d) => d.id.startsWith("c_") && d.text).sort((a, b) => (b.t || 0) - (a.t || 0));
      const guide = (near.find((d) => d.id === "g_guide") || {}).text || "";

      const lines = [
        `Event: ${ev.name || eid}.`,
        `Match ${m.label}${roundName(m) ? " (" + roundName(m) + ")" : ""}${m.field ? ", field " + m.field : ""}.`,
        `Red alliance: ${(m.red || []).join(", ") || "unknown"}. Blue alliance: ${(m.blue || []).join(", ") || "unknown"}.`,
        m.rs != null && m.bs != null ? `Final score from VEX Events: red ${m.rs}, blue ${m.bs}.` : "VEX Events has no score for this match yet.",
      ];
      const hl = nums.filter((n) => hints.has(n)).map((n) => `- ${n}: ${hints.get(n)}`);
      if (hl.length) lines.push("", "How to spot these robots, from the team's scouts:", ...hl);
      const rl = nums.filter((n) => reports.get(n) && reports.get(n).robot).map((n) => `- ${n}: ${reports.get(n).robot}`);
      if (rl.length) lines.push("", "Earlier Auto Scout descriptions of these robots, from other matches (they can be wrong):", ...rl);
      const fl = fixes.filter((c) => nums.includes(c.team)).slice(0, 12).map((c) => `- ${c.team}${c.label ? " (" + c.label + ")" : ""}: ${c.text}`)
        .concat(fixes.filter((c) => !c.team).slice(0, 8).map((c) => `- ${c.text}`));
      if (fl.length) lines.push("", "Corrections from the team's scouts. They are right wherever they disagree with Auto Scout:", ...fl);
      const ts = frames.map((f) => +f.t), gap = ts.length > 1 ? Math.round((ts[ts.length - 1] - ts[0]) / (ts.length - 1)) : 0;
      lines.push("", `Below are ${frames.length} frames from the livestream, about ${gap} seconds apart. Times are worked out from when VEX Events says the match started, so they can be a few seconds out.`);

      const content = [{ type: "text", text: lines.join("\n") }];
      frames.forEach((f, i) => {
        content.push({ type: "text", text: `Frame ${i + 1}: ${frameLabel(+f.t)}` });
        content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: f.img.slice(FRAME_PRE.length) } });
      });
      content.push({ type: "text", text: `Write up match ${m.label} for all four teams: ${nums.join(", ")}.` });

      const system = MATCH_SYSTEM + "\n\nGame guide from the team's scouts:\n" + (clean(guide, GUIDE_MAX) || "None written yet. Describe field elements in plain words.");
      const r = await ask(env, { system, content, schema: MATCH_SCHEMA, effort: "medium" });
      const got = Array.isArray(r.data.teams) ? r.data.teams : [];
      const side = (n) => ((m.red || []).includes(n) ? "red" : "blue");
      // keep exactly this match's teams, in alliance order, whatever came back
      const out = nums.map((n) => {
        const x = got.find((y) => String(y.team || "").toUpperCase().replace(/\s+/g, "") === n.toUpperCase()) || {};
        const s = (k) => clean(x[k], 2000) || "Not seen.";
        return { team: n, alliance: side(n), identified: ["sure", "likely", "unsure"].includes(x.identified) ? x.identified : "unsure", how_identified: clean(x.how_identified, 600),
          robot: s("robot"), autonomous: s("autonomous"), driver_control: s("driver_control"), end_of_match: s("end_of_match"), interaction: s("interaction"), problems: s("problems") };
      });
      const doc = {
        eventId: eid, match: mid, label: m.label, order: m.order || 0, red: m.red || [], blue: m.blue || [], rs: m.rs ?? null, bs: m.bs ?? null,
        v: clean(body.v, 20), at: Math.max(0, +body.at || 0), frames: frames.length, gap,
        shows_match: r.data.shows_match !== false, stream_note: clean(r.data.stream_note, 1000), overview: clean(r.data.overview, 2000), teams: out,
        by: clean(body.by, 40), sid: clean(body.sid, 40), t: Date.now(), model: r.model, usage: r.usage,
      };
      await db.batch([put("m_" + mid, doc), store.drop("auto/k_" + mid), store.put(day, { n: used.n + 1 })]);
      await bumpEv(eid);
      return json({ ok: true, doc: { id: "m_" + mid, ...doc } });
    }

    // Rebuild the written report of some teams (at most 4: one match) from every match Auto Scout watched them in.
    if (path === "/auto/summarize") {
      if (!ready) throw new AutoErr("Auto Scout isn’t set up on the server yet: add the ANTHROPIC_API_KEY secret in Cloudflare.", 400, { fatal: true });
      const eid = eidOf(), want = [...new Set((Array.isArray(body.teams) ? body.teams : []).map((t) => String(t || "").toUpperCase()).filter((t) => IDOK.test(t)))].slice(0, 4);
      if (!want.length) throw new AutoErr("Bad request");
      const docs = await forEvent(eid);
      const ms = docs.filter((d) => d.id.startsWith("m_") && d.shows_match !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
      const rk = await store.get("rankings/" + eid), recs = new Map(((rk && rk.list) || []).map((x) => [x.team, x]));
      const hints = new Map(docs.filter((d) => d.id.startsWith("h_") && d.text).map((d) => [d.team, d.text]));
      const fixes = docs.filter((d) => d.id.startsWith("c_") && d.text).sort((a, b) => (a.t || 0) - (b.t || 0));
      const guide = (docs.find((d) => d.id === "g_guide") || {}).text || "";
      const blocks = [], have = [];
      for (const n of want) {
        const mine = ms.filter((d) => d.teams.some((x) => x.team === n));
        if (!mine.length) continue;
        have.push(n);
        const b = [`TEAM ${n}`];
        const o = recs.get(n); if (o) b.push(`Official record at this event: ${o.w}-${o.l}-${o.t} (wins-losses-ties), rank ${o.rank}.`);
        if (hints.has(n)) b.push(`How to spot this robot, from the scouts: ${hints.get(n)}`);
        const fx = fixes.filter((c) => c.team === n);
        if (fx.length) b.push("Corrections from the scouts (they win over the match notes):", ...fx.map((c) => `- ${c.label ? c.label + ": " : ""}${c.text}`));
        b.push(`Auto Scout's notes from ${mine.length} ${mine.length === 1 ? "match" : "matches"}:`);
        for (const d of mine) {
          const x = d.teams.find((y) => y.team === n), mates = d[x.alliance].filter((t) => t !== n), opp = d[x.alliance === "red" ? "blue" : "red"];
          const sc = d.rs != null && d.bs != null ? ` Final score red ${d.rs}, blue ${d.bs}.` : "";
          b.push(`- Match ${d.label}: ${x.alliance} alliance with ${mates.join(", ") || "no partner"} against ${opp.join(", ")}.${sc} Robot identified: ${x.identified}${x.how_identified ? " (" + x.how_identified + ")" : ""}.`,
            `  Robot: ${x.robot}`, `  Autonomous: ${x.autonomous}`, `  Driver control: ${x.driver_control}`, `  End of match: ${x.end_of_match}`, `  Interaction: ${x.interaction}`, `  Problems: ${x.problems}`);
        }
        blocks.push(b.join("\n"));
      }
      if (!have.length) return json({ ok: true, teams: [] });
      const general = fixes.filter((c) => !c.team).slice(-8).map((c) => `- ${c.text}`);
      const text = `We are team ${rec.number}. Write the report for ${have.length === 1 ? "this team" : "each of these teams"}: ${have.join(", ")}.\n\n` +
        (general.length ? "General corrections from our scouts:\n" + general.join("\n") + "\n\n" : "") + blocks.join("\n\n");
      const system = SUMMARY_SYSTEM + "\n\nGame guide from the team's scouts:\n" + (clean(guide, GUIDE_MAX) || "None written yet.");
      const r = await ask(env, { system, content: [{ type: "text", text }], schema: SUMMARY_SCHEMA, effort: "medium" });
      const list = (Array.isArray(r.data.teams) ? r.data.teams : []), saved = [];
      const str = (v, n = 2500) => clean(v, n) || "Not seen in the matches watched.";
      const arr = (v) => (Array.isArray(v) ? v : []).map((s) => clean(s, 400)).filter(Boolean).slice(0, 8);
      const share = { in: Math.round(r.usage.in / have.length), out: Math.round(r.usage.out / have.length), cr: Math.round(r.usage.cr / have.length), cw: Math.round(r.usage.cw / have.length) };
      for (const n of have) {
        const x = list.find((y) => String(y.team || "").toUpperCase().replace(/\s+/g, "") === n); if (!x) continue;
        const ids = ms.filter((d) => d.teams.some((y) => y.team === n)).map((d) => d.match);
        const doc = { eventId: eid, team: n, headline: clean(x.headline, 400), robot: str(x.robot), autonomous: str(x.autonomous), scoring: str(x.scoring), driving: str(x.driving),
          defense: str(x.defense), end_of_match: str(x.end_of_match), reliability: str(x.reliability), strengths: arr(x.strengths), weaknesses: arr(x.weaknesses), watch_for: arr(x.watch_for),
          evidence: clean(x.evidence, 600), matches: ids, n: ids.length, t: Date.now(), model: r.model, usage: share };
        saved.push(["t_" + eid + "_" + n, doc]);
      }
      if (saved.length) { await db.batch(saved.map(([id, d]) => put(id, d))); await bumpEv(eid); }
      return json({ ok: true, teams: saved.map(([id, d]) => ({ id, ...d })) });
    }

    // Teaching Auto Scout: the game guide, how to spot a robot, and corrections. Only these three kinds can be written from the phone.
    if (path === "/auto/doc") {
      const id = String(body.id || ""), mode = body.mode === "delete" ? "delete" : "set", d = body.data || {};
      if (!IDOK.test(id)) throw new AutoErr("Bad request");
      if (id === "g_guide") {
        if (mode === "delete") await store.delete("auto/g_guide");
        else await put("g_guide", { text: clean(d.text, GUIDE_MAX), by: clean(d.by, 40), t: Date.now() }).run();
        await store.set("_av_g", { v: Date.now() });
        return json({ ok: true });
      }
      const kind = id.slice(0, 2), eid = String(d.eventId || "");
      if (!["h_", "c_"].includes(kind)) throw new AutoErr("Bad request");
      if (mode === "delete") {
        const old = await get(id); await store.delete("auto/" + id);
        if (old && old.eventId) await bumpEv(old.eventId);
        return json({ ok: true });
      }
      if (!IDOK.test(eid) || !id.startsWith(kind + eid + "_")) throw new AutoErr("Bad request");
      const team = String(d.team || "").toUpperCase();
      if (team && !IDOK.test(team)) throw new AutoErr("Bad request");
      const text = clean(d.text);
      if (kind === "h_") {
        if (!team || id !== "h_" + eid + "_" + team) throw new AutoErr("Bad request");
        if (text) await put(id, { eventId: eid, team, text, by: clean(d.by, 40), t: Date.now() }).run(); else await store.delete("auto/" + id);
      } else {
        if (!text) throw new AutoErr("Write what was wrong first");
        const mid = String(d.match || ""); if (mid && !IDOK.test(mid)) throw new AutoErr("Bad request");
        await put(id, { eventId: eid, team, match: mid, label: clean(d.label, 20), text, by: clean(d.by, 40), t: +d.t || Date.now() }).run();
      }
      await bumpEv(eid);
      return json({ ok: true });
    }

    // Start this event over: drop the match notes, reports and claims. The guide, hints and corrections stay (they're the teaching).
    if (path === "/auto/reset") {
      const eid = eidOf();
      const r = await db.prepare("DELETE FROM docs WHERE collection = ?1 AND (id LIKE 'm\\_%' ESCAPE '\\' OR id LIKE 't\\_%' ESCAPE '\\' OR id LIKE 'k\\_%' ESCAPE '\\') AND json_extract(json, '$.eventId') = ?2").bind(col, eid).run();
      await bumpEv(eid);
      return json({ ok: true, deleted: (r.meta && r.meta.changes) || 0 });
    }

    // Everything Auto Scout has, every event: the training data (guide, hints, corrections) next to what it wrote, with the video and
    // the second each match starts at, so the frames can be found again.
    if (path === "/auto/export") {
      const { results } = await db.prepare("SELECT id, json FROM docs WHERE collection = ?1 AND id NOT LIKE 'k\\_%' ESCAPE '\\' ORDER BY id").bind(col).all();
      return json({ ok: true, format: "recon-autoscout-1", team: rec.number, exported: new Date().toISOString(), model: modelOf(env), docs: results.map((r) => ({ id: r.id, ...JSON.parse(r.json) })) });
    }

    return json({ error: "Not found" }, 404);
  } catch (err) {
    if (err instanceof AutoErr) return json({ error: err.message, ...err.extra }, err.status);
    return json({ error: String((err && err.message) || err) }, 500);
  }
}
