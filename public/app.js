'use strict';
// Recon – client. Made by Invictus 52111A.
// Data lives on the server (functions/api/[[path]].js). Every change is applied locally straight away,
// queued in an outbox (kept in localStorage) and sent when there is a connection, so the app keeps
// working on bad venue wifi. The last downloaded state is cached so the app also opens offline.

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k) || ''; localStorage.setItem(k, v) } catch (e) { return '' } };
const lsJ = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null'); localStorage.setItem(k, JSON.stringify(v)) } catch (e) { return null } };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const norm = s => String(s || '').trim().toUpperCase().replace(/\s+/g, '');
const slug = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const APP = { name: 'Recon', version: '1.17.0' };
// Signed in as one team: its number is "us" everywhere. Scout names are the team's own list (Team settings).
let US = '', NAMES = [];
const COLS = ['events', 'teams', 'matches', 'notes', 'config', 'rankings', 'stats'];
let S = { events: [], teams: [], matches: [], notes: [], config: [], rankings: [], stats: [] };
let ev = ls('ev'), tab = ls('tab') || 'event', name = ls('name'), mf = ls('mf') || 'ours', mfT = ls('mft') || '', sf = ls('sf') || 'todo', tv = ls('tv') || 'list', rks = ls('rks') || 'rank', sks = ls('sks') || 'season', sko = ls('sko') || 'c';
if (tab === 'teams') tab = 'event'; // Teams and Event are one tab now
if (!['list', 'rank', 'skills', 'more'].includes(tv)) tv = 'list';
let mTeam = null, scTeam = '', draft = null, open = {}, dirty = false, loaded = false;

const cfg = () => S.config.find(c => c.id === 'main') || {};
const evObj = () => S.events.find(e => e.id === ev);
// one shared collator: localeCompare with options builds a new one for every comparison, which made sorting the team list cost ~14 ms a redraw on a phone
const numCmp = new Intl.Collator(undefined, { numeric: true }).compare;
const teams = () => S.teams.filter(t => t.eventId === ev).sort((a, b) => numCmp(a.number, b.number));
const matches = () => S.matches.filter(m => m.eventId === ev).sort((a, b) => (a.order || 0) - (b.order || 0));
const notes = (k, ref, sec) => S.notes.filter(n => n.eventId === ev && n.kind === k && (ref === undefined || n.ref === ref) && (sec === undefined || n.sec === sec)).sort((a, b) => b.ts - a.ts);
const tName = n => { const t = teams().find(t => t.number === n); return t ? t.name : '' };
const side = (m, n) => { const us = m.red.includes(US) ? 'red' : m.blue.includes(US) ? 'blue' : null; if (!us) return ''; if (!n) return us; const mine = m[us]; return mine.includes(n) ? 'ally' : (m.red.includes(n) || m.blue.includes(n)) ? 'opp' : '' };
const cls = (m, n) => { if (n === US) return ''; const s = side(m, n); return s === 'ally' ? 'gn' : s === 'opp' ? 'rd' : '' };
const scored = m => m.rs != null && (m.rs || m.bs);
// Disqualified teams in a match (worked out from the official records, see stats()), and who really won it: a DQ makes that team's alliance lose.
const dqOf = m => (isQual(m) && scored(m) && stats().dq.get(m.id)) || [];
// A DQ only costs the DQ'd team itself: it takes a loss, its partner keeps the result the scores gave, and the other alliance gets a win
// (so with a DQ on the higher-scoring side both alliances can have won).
const resFor = (m, n) => {
  const d = dqOf(m), me = m.red.includes(n) ? 'red' : 'blue';
  if (d.includes(n)) return 'l';
  if (d.length && !(m[me].some(t => d.includes(t)))) return 'w';
  return m.rs === m.bs ? 't' : (m.rs > m.bs) === (me === 'red') ? 'w' : 'l';
};
const winnersOf = m => !scored(m) ? [] : ['red', 'blue'].filter(c => m[c].some(t => resFor(m, t) === 'w'));
// Clock format, kept per device ('' = the device's own, '12' = 6:34 pm, '24' = 18:34). Every time on screen goes through fmtT / fmtDT.
const HOUR_OPT = () => { const h = ls('hr'); return h === '12' ? { hour12: true } : h === '24' ? { hourCycle: 'h23' } : {} };
const fmtT = d => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', ...HOUR_OPT() });
const fmtDT = d => d.toLocaleDateString([], { dateStyle: 'short' }) + ', ' + fmtT(d);
// When and where a match is played: "Sat 9:30 am · Field 2". VEX Events gives the time as a real moment (with a UTC offset that is
// often not the venue's own, e.g. -05:00 for an Adelaide event), so it is converted to this device's own time zone, like every other
// time in the app. Never read the clock digits straight off the string: they can be hours out.
function whenOf(m) {
  const t = String(m.sched || m.ran || ''), d = t ? new Date(t) : null, e = evObj();
  let at = '';
  if (d && !isNaN(d)) {
    at = fmtT(d);
    if (e && e.end && String(e.end).slice(0, 10) !== String(e.start || '').slice(0, 10)) at = d.toLocaleDateString([], { weekday: 'short' }) + ' ' + at; // a multi-day event: say which day
  }
  const f = String(m.field || '').trim();
  return [at, f ? (/^\d+$/.test(f) ? 'Field ' + f : f) : ''].filter(Boolean).join(' · ');
}
// Target time, and when the match really started if VEX Events says (matches run late). Green = on time, amber a few minutes late, red well late.
const lateMin = m => { const a = new Date(m.sched), b = new Date(m.ran); return m.sched && m.ran && !isNaN(a) && !isNaN(b) ? Math.round((b - a) / 60000) : null };
const lateCls = n => n == null ? '' : n <= 2 ? 'ok' : n < 10 ? 'late' : 'vlate';
const tOf = t => { if (!t) return ''; const d = new Date(t); return isNaN(d) ? '' : fmtT(d) }; // no time is no time (new Date(null) is 1 Jan 1970, which read as 9:30 am in Adelaide)
// Elimination matches have no scheduled time in VEX Events (only qualifications do): they run one after another as the bracket fills.
// Estimate when one that hasn't started will play: the last elimination start, plus the usual gap between elimination starts for
// each match still ahead of it in the queue (never earlier than now). Nothing until the eliminations have actually started.
function elimEta(m) {
  if (m.sched || m.ran || scored(m) || ![3, 4, 5, 6].includes(m.round)) return null;
  const el = matches().filter(x => [3, 4, 5, 6].includes(x.round)), t = x => Date.parse(x.ran) || 0;
  const st = el.filter(t).sort((a, b) => t(a) - t(b)); if (!st.length) return null;
  const gaps = st.slice(1).map((x, i) => (t(x) - t(st[i])) / 60000).filter(g => g > 1 && g < 30).sort((a, b) => a - b);
  const gap = Math.min(12, Math.max(3, gaps.length ? gaps[gaps.length >> 1] : 6)) * 60000;
  const queue = el.filter(x => !x.ran && !scored(x)), k = queue.indexOf(m); if (k < 0) return null;
  return new Date(Math.max(t(st[st.length - 1]) + gap, Date.now()) + k * gap);
}
// The event's "you are here": the match on the field now (the latest to start, with no score yet) or, between matches, the next one to play.
function curMatch(all) {
  all = all || matches(); const t = m => Date.parse(m.ran) || 0;
  const last = all.filter(t).sort((a, b) => t(b) - t(a))[0];
  if (last && !scored(last) && Date.now() - t(last) < 20 * 60000) return { m: last, live: true }; // an unscored match from long ago is stale, not live
  const from = last ? all.indexOf(last) : -1, nx = all.find((m, i) => i > from && !m.ran && !scored(m));
  return nx ? { m: nx, live: false } : null;
}
// How far behind the schedule the event is running: the delay of the latest match that has started.
const behindMin = () => { const st = matches().filter(m => m.ran && m.sched).sort((a, b) => (b.order || 0) - (a.order || 0))[0]; const n = st ? lateMin(st) : null; return n != null && n >= 3 ? n : 0 };
const IC_CLOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';
const IC_PEOPLE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0M16 5.5a3 3 0 0 1 0 5.8M18 14a5 5 0 0 1 2.5 5"/></svg>';
const miRow = (ico, html, cls_) => `<div class="mi ${cls_ || 'mut'}">${ico}<span>${html}</span></div>`;
// The lines under a match's name, all starting at the same place: when it is (and where), how it actually went, and who plays with / against whom.
function whenRow(m, extra) {
  const w = whenOf(m);
  const f = String(m.field || '').trim(), field = f ? (/^\d+$/.test(f) ? 'Field ' + f : f) : '';
  const n = lateMin(m); let stat = '', at = w && w !== field ? w.split(' · ')[0] : ''; // whenOf is "time · field", or just the field when there's no time
  if (n != null) stat = miRow('<i class="dot" aria-hidden="true"></i>', `Started ${esc(tOf(m.ran))} · ${n <= 0 ? 'on time' : '+' + n + ' min'}`, 'wact ' + lateCls(n)); // started: how late it really was
  else if (!m.sched && m.ran) { stat = miRow('<i class="dot" aria-hidden="true"></i>', `Started ${esc(tOf(m.ran))}`, 'wact ok'); at = '' } // eliminations have no schedule to be late against
  else if (!m.sched) { const eta = elimEta(m); if (eta) at = 'About ' + fmtT(eta) + ' (estimate)'; else if ([3, 4, 5, 6].includes(m.round) && !scored(m)) at = 'Time not set yet' }
  else { const bh = scored(m) ? 0 : behindMin(); if (bh) stat = miRow('<i class="dot" aria-hidden="true"></i>', `Expect about ${esc(tOf(new Date(new Date(m.sched).getTime() + bh * 60000)))} · ${bh} min behind`, 'wact late') }
  const rows = (at || field ? miRow(IC_CLOCK, esc([at, field].filter(Boolean).join(' · '))) : '') + stat + (extra || '');
  return rows ? `<div class="minfo">${rows}</div>` : '';
}
// Scouting entries: one per scout per team ("general"), plus optionally one per scout per match watched.
const scoutBase = (t, who) => 's_' + ev + '_' + t + '_' + slug(who);
const scoutId = (t, who, matchId) => scoutBase(t, who) + (matchId ? '_' + matchId : '');
// ---------- stats: OPR / DPR / CCWM and standings ----------
// OPR: least-squares estimate of the points each team adds to its alliance, from qualification scores.
// DPR: the same for points the opposing alliance scores. CCWM = OPR − DPR (effect on the winning margin).
const isQual = m => m.round === 2 || (m.round == null && /^Q\d/i.test(m.label || ''));
function solve(M, b) { // Gaussian elimination with partial pivoting; M is modified
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];[b[c], b[p]] = [b[p], b[c]];
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; if (!f) continue; for (let k = c; k < n; k++) M[r][k] -= f * M[c][k]; b[r] -= f * b[c] }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let v = b[r]; for (let k = r + 1; k < n; k++) v -= M[r][k] * x[k]; x[r] = v / M[r][r] }
  return x;
}
let statsMemo = { key: '', val: null };
function stats() {
  const qs = matches().filter(m => isQual(m) && m.rs != null && m.bs != null);
  const off = S.rankings.find(r => r.eventId === ev), offList = (off && off.list) || [];
  const key = ev + '|' + JSON.stringify(qs.map(m => [m.red, m.blue, m.rs, m.bs])) + '|' + (off ? off.t : '');
  if (statsMemo.key === key) return statsMemo.val;
  const nums = [...new Set(qs.flatMap(m => [...m.red, ...m.blue]))], idx = new Map(nums.map((n, i) => [n, i])), n = nums.length;
  const by = new Map(nums.map(t => [t, { w: 0, l: 0, t: 0, played: 0, opr: 0, dpr: 0, ccwm: 0, sum: 0, high: null }]));
  if (n) {
    const AtA = nums.map(() => new Array(n).fill(0)), bo = new Array(n).fill(0), bd = new Array(n).fill(0);
    for (const m of qs) for (const [mine, other, ms, os] of [[m.red, m.blue, m.rs, m.bs], [m.blue, m.red, m.bs, m.rs]]) {
      for (const a of mine) {
        for (const b of mine) AtA[idx.get(a)][idx.get(b)]++;
        bo[idx.get(a)] += ms; bd[idx.get(a)] += os;
        const r = by.get(a); r.played++; r.sum += ms; if (r.high == null || ms > r.high) r.high = ms; if (ms > os) r.w++; else if (ms < os) r.l++; else r.t++;
      }
    }
    const reg = () => AtA.map((row, i) => row.map((v, j) => v + (i === j ? 1e-3 : 0))); // tiny ridge keeps it solvable early on
    const opr = solve(reg(), bo), dpr = solve(reg(), bd);
    nums.forEach((t, i) => { const r = by.get(t); r.opr = opr[i]; r.dpr = dpr[i]; r.ccwm = opr[i] - dpr[i]; r.wp = 2 * r.w + r.t; r.avg = r.played ? r.sum / r.played : null });
  }
  // VEX Events' match data has no disqualification flag, but the official W-L-T does count it. So where a team's official record
  // has fewer wins than the scores give it, and the match that explains it is clear, that match is a DQ: the DQ'd team takes the loss
  // and the other alliance the win, whatever the scores say (for example 108–107 with the 108 side disqualified).
  const dq = new Map();
  if (offList.length) {
    const ex = new Map(offList.map(o => { const d = by.get(o.team); return [o.team, d ? { win: d.w - o.w, loss: d.l - o.l } : { win: 0, loss: 0 }] }));
    const cand = new Map();
    for (const m of qs) {
      if (m.rs === m.bs) continue;
      const [W, L] = m.rs > m.bs ? [m.red, m.blue] : [m.blue, m.red];
      if (!L.every(t => (ex.get(t) || {}).loss > 0)) continue;
      for (const t of W) if ((ex.get(t) || {}).win > 0) (cand.get(t) || cand.set(t, []).get(t)).push(m);
    }
    for (const [t, list] of cand) if (list.length === 1 && ex.get(t).win === 1) dq.set(list[0].id, [...(dq.get(list[0].id) || []), t]);
  }
  // rank: official from VEX Events if we have it, otherwise calculated (win points, then OPR)
  const official = offList.length > 0;
  if (official) for (const o of offList) by.set(o.team, { ...(by.get(o.team) || { opr: null, dpr: null, ccwm: null, played: o.w + o.l + o.t }), rank: o.rank, w: o.w, l: o.l, t: o.t, wp: o.wp, ap: o.ap, sp: o.sp, avg: o.avg, high: o.high, div: o.div });
  else[...by.entries()].sort((a, b) => b[1].wp - a[1].wp || b[1].opr - a[1].opr).forEach(([, r], i) => { r.rank = i + 1 });
  const divs = new Set(offList.map(o => o.div));
  return (statsMemo = { key, val: { by, official, dq, multiDiv: divs.size > 1, n: qs.length } }).val;
}
const f1 = v => v == null || isNaN(v) ? '–' : v.toFixed(1);
const sgn = v => v == null || isNaN(v) ? '–' : (v > 0 ? '+' : '') + v.toFixed(1);
const rec = r => r.w + '-' + r.l + '-' + r.t;
// ---------- season stats from VEX Events (skills, season record, awards) ----------
// Loaded by the server a few teams at a time and shared with everyone (collection 'stats', one doc per event).
const stDoc = () => S.stats.find(s => s.eventId === ev);
// A team's season is the same at every event, so when this event's copy failed to load (VEX Events was busy), use the one from
// another event that did, minus the part that is about that other event.
const stOwn = n => { const d = stDoc(), r = d && d.teams && d.teams[n]; return r && !r.err ? r : null };
const stOther = n => { for (const d of S.stats) { if (d.eventId === ev || !d.teams) continue; const r = d.teams[n]; if (r && !r.err && !r.part) return { ...r, cur: null } } return null };
const stOf = n => { const r = stOwn(n); return r && !(r.part && r.d == null && r.p == null) ? r : stOther(n) || r };
const has = v => v != null;
// VEX Events didn't answer for this team's season (or only partly): its skills are unknown, not zero
const stMiss = n => { const d = stDoc(), r = d && d.teams && d.teams[n]; return !!r && (!!r.err || (!!r.part && r.d == null && r.p == null)) && !stOther(n) };
const sumOf = (a, b) => has(a) || has(b) ? (a || 0) + (b || 0) : null;
// d = driver, p = programming (autonomous), c = the two added together, a = average of c across the events they've done
// The event's live skills (from VEX Events, refreshed with the scores) win over the season crawl, which can be hours old.
const evSkills = () => { const r = S.rankings.find(r => r.eventId === ev); return (r && r.sk) || [] };
const runsOf = n => has(n) ? `<small class="runs">${n} ${n === 1 ? 'run' : 'runs'}</small>` : '';
const bestOf = (a, b) => has(a) && has(b) ? Math.max(a, b) : has(a) ? a : has(b) ? b : null;
function skillOf(n, scope) {
  const s = stOf(n), x = evSkills().find(z => z.team === n), c = x ? { d: x.d, p: x.p, da: x.da, pa: x.pa } : s && s.cur;
  if (scope === 'event') return c ? { d: c.d, p: c.p, da: c.da, pa: c.pa, c: sumOf(c.d, c.p), a: null } : null;
  if (!s && !c) return null;
  const d = bestOf(s && s.d, c && c.d), p = bestOf(s && s.p, c && c.p);
  return { d, p, c: sumOf(d, p), a: s ? sumOf(s.dAvg, s.pAvg) : null };
}
function skillRows(scope, by) {
  const rows = teams().map(t => { const k = skillOf(t.number, scope); return { team: t.number, ...(k || { d: null, p: null, c: null, a: null }), miss: scope === 'season' && (!k || k.c == null) && stMiss(t.number) } });
  rows.sort((a, b) => (b[by] ?? -1) - (a[by] ?? -1) || (b.c ?? -1) - (a.c ?? -1) || numCmp(a.team, b.team));
  return rows;
}
const fmt = v => has(v) ? (Math.round(v * 10) / 10).toString() : '–';
const pct = (w, n) => n ? Math.round(100 * w / n) + '%' : '–';
let statsBusy = false, statsFailAt = 0;
const statsAge = () => { const d = stDoc(); return d && d.t ? Date.now() - d.t : Infinity };
// Scouting is shared by the whole team: anyone's entry counts, and a claim says "I'm on it" so two people don't scout the same team.
const CLAIM_MS = 6 * 3600e3;
const scoutedBy = t => { const m = new Map(); notes('scout', t).forEach(n => { const w = n.by || 'Someone'; if (!m.has(w)) m.set(w, n.ts) }); return [...m.keys()] };
const claimOf = t => { const c = notes('claim', t)[0]; if (!c || Date.now() - c.ts > CLAIM_MS || notes('scout', t).some(n => n.by === c.by)) return null; return c };
const claimId = t => 'c_' + ev + '_' + t;
const myScouts = t => { const b = scoutBase(t, name); return S.notes.filter(n => n.kind === 'scout' && (n.id === b || n.id.startsWith(b + '_'))) };
// Scouting jobs: anyone can ask a teammate (or anyone on the team) to scout a team, and can mark it ASAP. Each is an "assign" note,
// one per team per scout. A job is done once its scout saves a scouting entry for that team after it was given (`ut` is when an
// entry was last saved), or when they tap Done. Asking again makes a fresh job (new ts), which also notifies again.
const jobId = (t, to) => 'a_' + ev + '_' + t + '_' + (slug(to) || 'any');
const jobDone = a => !!a.doneAt || notes('scout', a.ref).some(n => (!a.to || n.by === a.to) && (n.ut || n.ts) >= a.ts);
const jobs = () => notes('assign').filter(a => a.ref !== US && !jobDone(a));
const myJobs = () => name ? jobs().filter(a => a.to === name || (!a.to && a.asap && a.by !== name)) : []; // what the Scout tab's badge counts
const nextMatchOf = t => matches().find(m => !scored(m) && (m.red.includes(t) || m.blue.includes(t)));
// This scout's recommended order: ASAP jobs first, then the teams in our upcoming matches (soonest match first; within a match our
// partner before the opposition), then any other jobs for this scout or for anyone. A team in our matches is left out once someone
// has scouted it, or while another scout has it as a job or has dibs, unless this scout was asked to do it.
function scoutQueue() {
  const open = jobs(), mine = open.filter(a => a.to === name || !a.to), taken = new Set(open.filter(a => a.to && a.to !== name).map(a => a.ref));
  const jobFor = t => mine.filter(a => a.ref === t).sort((x, y) => (!!y.asap - !!x.asap) || (x.to ? -1 : 1) - (y.to ? -1 : 1) || x.ts - y.ts)[0];
  const out = [], seen = new Set(), add = (t, o) => { if (!t || t === US || seen.has(t)) return; seen.add(t); out.push({ t, ...o }) };
  mine.filter(a => a.asap).sort((x, y) => x.ts - y.ts).forEach(a => add(a.ref, { why: 'asap', a: jobFor(a.ref), m: nextMatchOf(a.ref) }));
  for (const m of matches().filter(m => side(m) && !scored(m))) {
    const us = side(m), them = us === 'red' ? 'blue' : 'red';
    for (const [n, rel] of [...m[us].map(n => [n, 'ally']), ...m[them].map(n => [n, 'opp'])]) {
      const a = jobFor(n), cl = claimOf(n);
      if (!a && (scoutedBy(n).length || taken.has(n) || (cl && cl.by !== name))) continue;
      add(n, { why: rel, a, m });
    }
  }
  mine.filter(a => !a.asap).sort((x, y) => (x.to ? 0 : 1) - (y.to ? 0 : 1) || x.ts - y.ts).forEach(a => add(a.ref, { why: 'job', a: jobFor(a.ref), m: nextMatchOf(a.ref) }));
  return out;
}

// ---------- sync ----------
const NOTE_MS = 10000, RE_MS = 15000; // how often to check for teammates' changes / VEX Events (milliseconds)
const API = '/api';
// Signed in as a team member (team code) or watching as a spectator (team number only, read-only).
const signedIn = () => !!code || spec;
class NetErr extends Error {}
class AuthErr extends Error {}
let code = ls('code'), spec = ls('spec') === '1', team = ls('team'), teamInfo = lsJ('teamInfo') || {}, pollT, impT, lastV = -1, loginErr = false, online = true, lastSync = 0;
let SPEC_ON = true; // whether spectators may watch this team (from the server)
let RK = null, rkShown = ''; // whether the team has a recovery key (from the server); a key just made, shown until dismissed
let outbox = lsJ('outbox') || [], inflight = null, flushing = false, polling = false, syncing = false, editSeq = 0;
// Event codes look like RE-V5RC-26-5068 or VE-V5-26-66510. Pull one out of whatever was typed or pasted (a whole event page link is fine).
const SKU_RE = /(?<![A-Z0-9])[A-Z]{2,4}-[A-Z0-9]{2,8}-\d{2}-\d{3,7}(?![0-9])/i;
const parseSku = t => ((String(t || '').match(SKU_RE) || [])[0] || '').toUpperCase();
const skuOf = e => (e && e.sku) || parseSku(e && e.link);
// ---------- Livestream ----------
// JUMPER_ON switches the whole livestream side on or off in the app: the Livestream card and Watch live on the Event home,
// More → Livestream and Team streams, Watch buttons on played matches, Recon's own YouTube player and the team page's
// "Streams from all their events". It is off on main until it has been tested; the server side (webcasts, e.vods, /api/streams)
// keeps running either way. Set it to true to bring all of it back.
const JUMPER_ON = true;
// e.webcast = the link VEX Events lists for the event (the server checks its Webcasts page), e.stream = a link the team pasted
// (More → Livestream), which wins. Every stream plays inside Recon (see embedOf); VEX Match Jumper (jumper.robostem.org, by RoboSTEM) is
// only offered as a small link for events VEX Events lists no stream for (its links take the event code, our team and a match's id).
const webUrl = u => { try { const x = new URL(String(u || '').trim()); return /^https?:$/.test(x.protocol) ? x.href : '' } catch (err) { return '' } };
// An event can have several streams (a different video each day, or one per division or field): e.streams = [{ u, l }] the team added (u = link,
// l = an optional label like "Day 2"; e.stream is the first one, as older versions saved it) and e.webcasts = the links VEX Events lists.
// The team's own links replace the listed ones. The stream most of Recon talks about is the first.
const MAXL = 5;
const cleanLinks = a => a.map(x => ({ u: webUrl(x && x.u), l: String((x && x.l) || '').trim().slice(0, 30) })).filter((x, i, r) => x.u && r.findIndex(y => (ytId(y.u) || y.u) === (ytId(x.u) || x.u)) === i).slice(0, MAXL); // the same video twice (watch?v= and youtu.be) is one stream
const ownOf = e => { const l = cleanLinks(e && Array.isArray(e.streams) ? e.streams : []); return l.length ? l : e && webUrl(e.stream) ? [{ u: webUrl(e.stream), l: '' }] : [] };
const listedOf = e => cleanLinks((e && Array.isArray(e.webcasts) && e.webcasts.length ? e.webcasts : e && e.webcast ? [e.webcast] : []).map(u => ({ u })));
const linksOf = e => { const o = ownOf(e); return o.length ? o : listedOf(e) };
const streamOf = e => (linksOf(e)[0] || {}).u || '';
const linkKey = e => linksOf(e).map(l => l.u).join(' ');
const streamName = u => { try { const x = new URL(u), h = x.hostname.replace(/^(www|m)\./, ''), ch = (x.pathname.match(/^\/(@[^/]+)/) || [])[1];
  return (/(^|\.)(youtube\.com|youtu\.be)$/.test(h) ? 'YouTube' : /(^|\.)twitch\.tv$/.test(h) ? 'Twitch' : /(^|\.)vimeo\.com$/.test(h) ? 'Vimeo' : /(^|\.)(facebook\.com|fb\.watch)$/.test(h) ? 'Facebook' : h) + (ch ? ' · ' + decodeURIComponent(ch) : '') } catch (err) { return '' } };
// A YouTube link to one video (not a channel)
const ytId = u => { try { const x = new URL(u), h = x.hostname.replace(/^(www|m)\./, ''); const id = h === 'youtu.be' ? x.pathname.slice(1) : /(^|\.)youtube\.com$/.test(h) ? (x.searchParams.get('v') || (x.pathname.match(/^\/(?:live|embed|shorts)\/([^/]+)/) || [])[1]) : ''; return /^[\w-]{11}$/.test(id || '') ? id : '' } catch (err) { return '' } };
const evDay = d => { const [y, mo, da] = String(d).slice(0, 10).split('-').map(Number); return Date.UTC(y, mo - 1, da) / 864e5 };
const jumperLink = (sku, tm) => 'https://jumper.robostem.org/?' + new URLSearchParams(tm ? { sku, team: tm } : { sku });
// What Recon can play for a stream link, right here: a YouTube video ({ v }, which Recon can also seek) or a YouTube channel's live
// stream, Vimeo and Twitch ({ src }, the embed address). null for anything else (Facebook, a plain web page). ch = the channel id
// the server worked out for a YouTube @handle link.
function embedOf(link, ch) {
  const u = webUrl(link); if (!u) return null;
  const id = ytId(u); if (id) return { v: id };
  let x; try { x = new URL(u) } catch (err) { return null }
  const h = x.hostname.replace(/^(www|m)\./, ''), p = x.pathname; let m;
  if (/(^|\.)youtube\.com$/.test(h)) { const c = (p.match(/^\/channel\/(UC[\w-]{22})/) || [])[1] || (/^UC[\w-]{22}$/.test(ch || '') ? ch : ''); return c ? { src: 'https://www.youtube-nocookie.com/embed/live_stream?channel=' + c + '&' + ytQ() } : null }
  if (/(^|\.)vimeo\.com$/.test(h)) {
    if ((m = p.match(/^\/events?\/(\d+)/))) return { src: 'https://player.vimeo.com/event/' + m[1] + '/embed?autoplay=1' };
    if ((m = p.match(/\/(\d{5,})(?:\/([0-9a-f]{8,}))?\/?$/))) return { src: 'https://player.vimeo.com/video/' + m[1] + '?autoplay=1' + (m[2] ? '&h=' + m[2] : '') };
    return null;
  }
  if (/(^|\.)twitch\.tv$/.test(h)) {
    const par = '&parent=' + encodeURIComponent(location.hostname || 'localhost') + '&autoplay=true';
    if ((m = p.match(/^\/videos\/(\d+)/))) return { src: 'https://player.twitch.tv/?video=v' + m[1] + par };
    if ((m = p.match(/^\/([A-Za-z0-9_]{3,25})\/?$/)) && !/^(directory|videos|downloads|jobs|turbo|settings)$/i.test(m[1])) return { src: 'https://player.twitch.tv/?channel=' + m[1] + par };
  }
  return null;
}
const streamEmbed = e => { for (const x of linksOf(e)) { const m = embedOf(x.u, e.ytchsrc === x.u ? e.ytch : ''); if (m) return m } return null };
const playable = e => !!streamEmbed(e) || vodsOf(e).length > 0;
// Why Recon can't jump to a match in this event's stream by itself (it still plays here, from the live point)
const noJump = (e, u) => /^Vimeo/.test(streamName(u || streamOf(e))) ? 'Vimeo doesn’t say when a stream started, so Recon can’t skip to a match.'
  : /^YouTube/.test(streamName(u || streamOf(e))) ? 'Skipping to a match isn’t available for this stream yet.'
  : 'Recon can only skip to matches in YouTube streams.';
const openOut = u => { if (u) window.open(u, '_blank', 'noopener') };
// Recon's own match jumping, for YouTube streams. The server lists the stream's videos with the time each one actually went live
// (e.vods, worked out for the link in e.vodsrc; see ytVods in the function), and a match sits (its start − the video's start) into
// the video. Nothing to calibrate per stream. Without that list (a Vimeo stream, or no YouTube key on the server) the stream still
// plays here, from the live point, with a note that skipping to a match isn't available.
const LEAD = 8; // start a few seconds early so the match's start is on screen
const vodsOf = e => (e && Array.isArray(e.vods) && e.vods.length && String(e.vodsrc || '').split(' ').map(webUrl).join(' ') === linkKey(e)) ? e.vods : [];
// Which video a match is in, and how far into it: the videos that were live when it started (each v.k says which of the event's links it came
// from). With several, such as one stream per field, the one that names the match's field ("Field 2" in its label or title) wins, else the latest to start.
function vodIn(vods, ran, m, links) {
  const t = Date.parse(ran || ''); if (!t) return null;
  let c = (vods || []).filter(v => t >= v.s - 120e3 && t <= (v.e || Date.now()));
  if (c.length > 1 && m && m.field) {
    const f = String(m.field).trim(), n = (f.match(/(\d+)\s*$/) || [])[1], re = new RegExp(n ? '\\b(field|f)[\\s-]*0*' + n + '\\b' : '\\b' + f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
    const named = c.filter(v => re.test((((links || [])[v.k || 0] || {}).l || '') + ' ' + (v.t || '')));
    if (named.length) c = named;
  }
  let best = null; for (const v of c) if (!best || v.s > best.s) best = v;
  return best ? { v: best.v, at: Math.max(0, Math.round((t - best.s) / 1000) - LEAD) } : null;
}
const vodAt = (e, m) => m ? vodIn(vodsOf(e), m.ran, m, linksOf(e)) : null;
// Everything the Livestream sheet can switch between: each YouTube video Recon knows the start of (named by the link's label, else Day 1, Day 2…),
// then each link it can only play from the live point (Vimeo, Twitch, a channel).
const dkey = t => new Date(t).toDateString();
function streamsOf(e) {
  const links = linksOf(e), vs = vodsOf(e), days = [...new Set(vs.map(v => dkey(v.s)))], out = [];
  vs.forEach((v, i) => {
    const l = (links[v.k || 0] || {}).l, d = days.indexOf(dkey(v.s)), twice = vs.filter(x => dkey(x.s) === dkey(v.s) && (x.k || 0) === (v.k || 0)).length > 1;
    out.push({ v: v.v, live: !v.e, label: (l || (days.length > 1 ? 'Day ' + (d + 1) : 'Stream ' + (i + 1))) + (twice ? ' · ' + tOf(v.s) : ''),
      sub: new Date(v.s).toLocaleDateString([], { weekday: 'short' }) + ' · ' + tOf(v.s),
      full: new Date(v.s).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + tOf(v.s) + (v.e ? ' to ' + tOf(v.e) : ', live now'), title: v.t || '' });
  });
  links.forEach((x, i) => {
    if (vs.some(v => (v.k || 0) === i || (ytId(x.u) && v.v === ytId(x.u)))) return;
    const em = embedOf(x.u, e.ytchsrc === x.u ? e.ytch : ''); if (em) out.push({ ...em, label: x.l || streamName(x.u), sub: streamName(x.u), title: '' });
  });
  return out;
}
// YouTube's own controls are switched off (controls=0, fs=0, disablekb=1): Recon draws its own (see vpMount). If YouTube's player script can't
// load, the embed falls back to YouTube's controls (ctl = 1).
const ytQ = ctl => 'enablejsapi=1&autoplay=1&playsinline=1&rel=0&modestbranding=1&iv_load_policy=3&controls=' + (ctl ? 1 : 0) + (ctl ? '' : '&disablekb=1&fs=0') + '&origin=' + encodeURIComponent(location.origin);
const ytEmbed = (v, at, ctl) => `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v)}?${ytQ(ctl)}${at ? '&start=' + Math.floor(at) : ''}`;
const ytWatch = (v, at) => `https://www.youtube.com/watch?v=${encodeURIComponent(v)}${at ? '&t=' + at + 's' : ''}`;
const hms = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0') };
let W = { mode: 'team', qt: '', qm: '', id: '', v: '', at: 0, src: '', note: '', sync: false }; // the Livestream sheet: how it searches (by team or match) and what was typed, match playing, the video and where in it (src: an embed address when it isn't a YouTube video Recon can seek)

async function api(path, body) {
  let r;
  try { r = await fetch(API + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-team': team, 'x-code': code, ...(spec ? { 'x-spec': '1' } : {}) }, body: body ? JSON.stringify(body) : undefined }) }
  catch (e) { throw new NetErr('No connection') }
  if (r.status === 401 || r.status === 429) {
    const j = await r.json().catch(() => ({}));
    if (code && path !== '/login') { code = ''; ls('code', ''); loginErr = 'That team code no longer works. Ask a teammate for the new one.'; schedule(); render(); setStatus() }
    else loginErr = j.error || 'That team number and code don’t match.';
    throw new AuthErr(loginErr);
  }
  const j = await r.json().catch(() => ({}));
  if (r.status >= 500) throw new NetErr(j.error || ('Server error ' + r.status));
  if (!r.ok) { const e = new Error(j.error || ('Error ' + r.status)); e.status = r.status; e.data = j; throw e }
  return j;
}

function applyOp(o) {
  if (o.purge) { // whole event deleted
    S.events = S.events.filter(x => x.id !== o.purge);
    for (const k of ['teams', 'matches', 'notes', 'rankings', 'stats']) S[k] = S[k].filter(x => x.eventId !== o.purge);
    return;
  }
  const arr = S[o.col]; if (!arr) return;
  if (o.mode === 'delete') S[o.col] = arr.filter(x => x.id !== o.id);
  else if (o.mode === 'update' && arr.some(x => x.id === o.id)) S[o.col] = arr.map(x => x.id === o.id ? { ...x, ...o.data } : x);
  else S[o.col] = [...arr.filter(x => x.id !== o.id), { id: o.id, ...o.data }];
}

// Merge with the last queued change to the same doc so autosave doesn't pile up requests.
function queue(o) {
  let i = -1;
  if (!o.purge) for (let j = outbox.length - 1; j >= 0; j--) if (outbox[j].col === o.col && outbox[j].id === o.id) { i = j; break }
  const prev = i >= 0 ? outbox[i] : null;
  if (!prev || prev === inflight || o.purge) outbox.push(o);
  else if (o.mode !== 'update') outbox[i] = o;
  else if (prev.mode === 'delete') outbox.push(o);
  else outbox[i] = { ...prev, data: { ...prev.data, ...o.data } };
  lsJ('outbox', outbox);
}

const cacheState = () => lsJ('cache', { S, v: lastV, t: lastSync });
function send(o, quiet) { if (spec) return; editSeq++; applyOp(o); queue(o); cacheState(); setStatus(); flush(); if (!quiet) setTimeout(render, 0) }
const put = (k, id, d) => send({ col: k, id, data: d, mode: 'set' });
const upd = (k, id, d) => send({ col: k, id, data: d, mode: 'update' });
const del = (k, id) => send({ col: k, id, mode: 'delete' });

async function flush() {
  if (flushing || !code) return; flushing = true;
  try {
    while (outbox.length) {
      const item = outbox[0]; inflight = item;
      try { await (item.purge ? api('/purge', { eventId: item.purge }) : api('/doc', item)); online = true }
      catch (e) {
        if (e instanceof NetErr || e instanceof AuthErr) { online = !(e instanceof NetErr) && online; break }
        toast('A change couldn’t be saved: ' + e.message); // rejected by the server – drop it
      }
      outbox = outbox.filter(x => x !== item); lsJ('outbox', outbox);
    }
    if (pq.length) phFlush();
  } finally { inflight = null; flushing = false; setStatus() }
}

async function pull() {
  const seq = editSeq;
  try {
    const d = await api('/state');
    for (const k of COLS) S[k] = d[k] || [];
    RK = !!d.rk; SPEC_ON = d.spec !== false;
    for (const o of outbox) applyOp(o); // keep changes that haven't reached the server yet
    lastV = seq === editSeq ? d.v : -1; // something changed while downloading: fetch again next poll
    online = true; loaded = true; lastSync = Date.now();
    if (!ev && S.events.length) ev = S.events[0].id;
    cacheState(); setStatus(); render(); checkAlerts();
    if (!pushAsked && !spec) pushKeyGet().then(() => pushSync()).then(() => { if (tab === 'event' && tv === 'more') render() });
  } catch (e) { if (e instanceof NetErr) { online = false; setStatus() } }
}

async function poll() {
  if (polling || document.hidden || !signedIn()) return; polling = true;
  try {
    if (outbox.length) await flush(); else if (pq.length) phFlush();
    const d = await api('/version'); online = true;
    if ((d.av || 0) !== auV) { auV = d.av || 0; auStale() }
    if (d.v !== lastV) await pull(); else { lastSync = Date.now(); setStatus(); checkAlerts() }
  } catch (e) { if (e instanceof NetErr) { online = false; setStatus() } }
  finally { polling = false }
}
function syncRE() {
  const s = skuOf(evObj()); if (!s || syncing || document.hidden || !online) return;
  syncing = true; api('/import', { sku: s, light: true }).catch(() => {}).finally(() => { syncing = false });
  // season stats are heavy (a few requests per team): load once, then again only when they're 6 hours old
  if (!spec && evObj().reid && statsAge() > 6 * 3600e3 && Date.now() - statsFailAt > 5 * 60e3) refreshStats(false);
}
// Season stats come in chunks of a few teams. Progress is written straight into the page (.stmsg) so it doesn't
// fight with typing, and everyone else's phone only updates once the last chunk is in.
const statsMsg = t => document.querySelectorAll('.stmsg').forEach(el => { el.textContent = t });
async function refreshStats(force) {
  const e = evObj(); if (!e || !e.reid || statsBusy || !online) return;
  const id = ev; statsBusy = true; statsMsg('Loading season stats…');
  document.querySelectorAll('[data-act=refstats]').forEach(b => { b.disabled = true });
  try {
    for (let off = 0, waits = 0; ;) {
      const d = await api('/stats', { eventId: id, offset: off, force: !!force });
      if (d.wait) { // VEX Events allows about 100 requests a minute: wait as long as it asks, then carry on with the same teams
        if (++waits > 12) { statsFailAt = Date.now(); statsMsg('VEX Events is busy. Tap Refresh in a minute to load the rest.'); break }
        for (let w = Math.ceil(d.wait) + 1; w > 0; w--) { statsMsg(`VEX Events is busy, carrying on in ${w}s…` + (d.total ? ` ${off} of ${d.total} teams` : '')); await new Promise(r => setTimeout(r, 1000)) }
        continue
      }
      if (d.busy) { statsMsg('Someone else is loading them…'); break }
      if (d.fresh) { statsMsg('Already up to date.'); break }
      if (d.done) { statsBusy = false; await pull(); break } // not busy any more, so the re-render shows 'Updated …'
      statsMsg(`Loading season stats… ${d.next} of ${d.total} teams`); off = d.next;
    }
  } catch (err) { statsFailAt = Date.now(); statsMsg('Couldn’t load season stats: ' + String(err.message || err).slice(0, 120)) }
  finally { statsBusy = false; document.querySelectorAll('[data-act=refstats]').forEach(b => { b.disabled = false }) }
}
function schedule() { clearInterval(pollT); clearInterval(impT); if (signedIn()) { pollT = setInterval(poll, NOTE_MS); impT = setInterval(syncRE, RE_MS) } }

function setStatus() {
  const el = $('#sync'); if (!el) return;
  const n = outbox.length, unsaved = n + ' unsaved';
  el.innerHTML = !signedIn() ? '' : !online ? (n ? 'Offline · ' + unsaved : 'Offline') : n ? 'Saving…' : lastSync ? '<span class="sl">Synced </span>' + fmtT(new Date(lastSync)) : '…';
  el.className = !online ? 'off' : n ? 'busy' : '';
  el.title = !online ? 'No connection. Your changes are kept on this device and sent when you’re back online.' : '';
}
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 5000) }

// ---------- notifications ----------
// Two layers. In the app: a new job for you shows a toast, the Scout tab gets a badge and the Event home a card, and a few minutes
// before a team in your order plays you get a heads-up. Push (Web Push through the service worker): the server sends jobs, ASAP
// requests and heads-ups for assigned teams even when Recon is closed. Push needs the server's VAPID keys and, on iPhone, Recon
// installed to the Home Screen; without them everything still works in the app. Turned on per device in Team settings.
const NOTIF_OK = 'Notification' in window && 'serviceWorker' in navigator, PUSH_OK = NOTIF_OK && 'PushManager' in window;
const REMIND_MS = 10 * 60e3;
let pushKey = null, pushActive = false, pushAsked = false, pushFail = false; // the server's VAPID key ('' = push isn't set up there; null = not asked yet)
let pushWhy = '', pushErr = ''; // why the server can't push ('missing' = no keys on this deployment), and why this browser couldn't sign up
const notifOn = () => ls('notif') === '1' && NOTIF_OK && Notification.permission === 'granted';
const remOn = () => ls('nrem') !== '0';
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const swReg = () => 'serviceWorker' in navigator ? Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(() => r(null), 3000))]).catch(() => null) : Promise.resolve(null);
async function notify(title, body, tag) {
  if (!notifOn()) return;
  const o = { body, tag, icon: '/icon-192.png', data: { url: '/?tab=scout' } }, r = await swReg();
  if (r && r.showNotification) { try { await r.showNotification(title, o); return } catch (e) {} }
  try { new Notification(title, o) } catch (e) {}
}
// A toast while Recon is on screen, a system notification while it's in the background. The same tag as the server's push, so a
// phone that gets both shows one.
const alertMe = (title, body, tag) => { if (document.hidden) notify(title, body, tag); else toast(title + (body ? '. ' + body : '')) };
let seenJobs = lsJ('seenJobs'), remSent = lsJ('remSent') || [];
function checkAlerts() {
  if (spec || !code || !name || !loaded || !ev) return;
  const mine = jobs().filter(a => a.by !== name && (a.to === name || !a.to)), k = a => a.id + ':' + a.ts;
  if (!Array.isArray(seenJobs)) { seenJobs = mine.map(k); lsJ('seenJobs', seenJobs) } // first run on this phone: nothing is "new"
  else {
    const fresh = mine.filter(a => !seenJobs.includes(k(a)));
    if (fresh.length) {
      const a = fresh.sort((x, y) => !!y.asap - !!x.asap)[0];
      alertMe(a.asap ? 'Scout ' + a.ref + ' ASAP' : 'Scout ' + a.ref, (a.by || 'Someone') + (a.to ? ' asked you' : ' asked the team') + (fresh.length > 1 ? ' (and ' + (fresh.length - 1) + ' more)' : '') + (a.note ? ': “' + a.note + '”' : ''), 'job-' + a.eventId + '-' + a.ref);
      seenJobs = [...seenJobs, ...fresh.map(k)].slice(-300); lsJ('seenJobs', seenJobs);
    }
  }
  if (!remOn()) return;
  const now = Date.now(), due = new Map(); // match -> teams in my order playing in it soon (one alert per match)
  scoutQueue().slice(0, 8).forEach(q => {
    const m = q.m, at = m && !m.ran && m.sched ? new Date(m.sched).getTime() : NaN, dt = at - now;
    if (!(dt <= REMIND_MS && dt > -5 * 60e3)) return;
    const key = ev + '|' + q.t + '|' + m.id; if (remSent.includes(key)) return;
    remSent = [...remSent, key].slice(-200); lsJ('remSent', remSent);
    if (!due.has(m)) due.set(m, { dt, ts: [] }); due.get(m).ts.push(q.t);
  });
  due.forEach(({ dt, ts }, m) => {
    const mins = Math.max(0, Math.round(dt / 60e3)), f = String(m.field || '').trim();
    alertMe(m.label + (f ? (/^\d+$/.test(f) ? ' on Field ' + f : ' on ' + f) : '') + (mins ? ' in about ' + mins + ' min' : ' is starting'), 'Time to scout ' + ts.join(' and '), 'rem-' + ts[0] + '-' + m.label);
  });
}
async function pushKeyGet() {
  if (pushKey !== null || pushAsked || spec || !code) return pushKey; pushAsked = true;
  try { const j = await api('/push'); pushKey = j.key || ''; pushWhy = pushKey ? '' : (j.why || 'missing') } catch (e) { pushAsked = false }
  return pushKey;
}
// Make sure this phone's push subscription is on the server with the current scout name (re-sent when the name changes).
async function pushSync(force) {
  if (!notifOn() || !PUSH_OK || spec || !code || !name) return;
  try {
    if (force && pushKey === '') { pushKey = null; pushAsked = false } // ask again: the keys may have been added since
    const key = await pushKeyGet(); if (!key) return;
    // the app's offline helper (service worker) can take a moment to start on a first visit
    const r = force ? await Promise.race([navigator.serviceWorker.ready, new Promise(res => setTimeout(() => res(null), 15000))]) : await swReg();
    if (!r || !r.pushManager) { if (force) throw new Error('Recon’s offline helper didn’t start. Reload the page and try again.'); return }
    let sub = await r.pushManager.getSubscription();
    if (sub && ls('pushKey') && ls('pushKey') !== key) { await sub.unsubscribe().catch(() => {}); sub = null } // the server's key changed
    if (!sub) {
      try { sub = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(key) }) }
      catch (e) { // a subscription made with an older key blocks a new one: drop it and try once more
        const old = await r.pushManager.getSubscription(); if (!old) throw e;
        await old.unsubscribe().catch(() => {}); sub = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(key) });
      }
    }
    ls('pushKey', key);
    const sig = [sub.endpoint, team, name, remOn()].join('|');
    if (force || ls('pushSig') !== sig) { await api('/push', { sub: sub.toJSON(), name, rem: remOn() }); ls('pushSig', sig) }
    pushActive = true; pushFail = false; pushErr = '';
  } catch (e) { pushActive = false; pushFail = true; pushErr = String(e.message || e).slice(0, 120); if (force) toast('Phone notifications couldn’t be set up here (' + pushErr + '). You’ll still get them while Recon is open.') }
}
// Forget this phone's subscription (turned off, or logging out). Takes the team and code because a log-out clears them straight after.
async function pushForget(t, c) {
  ls('pushSig', ''); pushActive = false;
  try {
    const r = await swReg(), sub = r && r.pushManager && await r.pushManager.getSubscription(); if (!sub) return;
    fetch(API + '/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-team': t, 'x-code': c }, body: JSON.stringify({ endpoint: sub.endpoint, off: true }) }).catch(() => {});
    await sub.unsubscribe();
  } catch (e) {}
}
async function notifEnable(b) {
  if (!NOTIF_OK) return;
  if (b) b.disabled = true;
  const p = await Notification.requestPermission().catch(() => 'default');
  if (p !== 'granted') { ls('notif', ''); toast(p === 'denied' ? 'Notifications are blocked for Recon. Allow them in your browser or phone settings.' : 'Notifications stay off.'); render(); return }
  ls('notif', '1'); await pushSync(true); render();
  toast(pushActive ? 'Notifications are on' : 'Notifications are on while Recon is open');
}
// Sends a real push through the server to this phone, so it tests the whole path. Says plainly what's wrong when it can't.
async function notifTest(b, again) {
  if (b) b.disabled = true;
  try {
    if (!pushActive && PUSH_OK) await pushSync(true);
    const r = await swReg(), sub = pushActive && r && r.pushManager && await r.pushManager.getSubscription();
    if (sub) {
      try { await api('/push', { endpoint: sub.endpoint, test: true }) }
      catch (e) { // the phone signed up with old keys: sign up again once, then retry
        if (!again && e.data && e.data.stale) { ls('pushSig', ''); await sub.unsubscribe().catch(() => {}); pushActive = false; return notifTest(b, true) }
        throw e;
      }
      toast('Test sent through the server. It should arrive in a few seconds, even with Recon closed.');
    } else {
      await notify('Recon notifications work', 'This is what a scouting job looks like.', 'test');
      toast(pushKey === '' ? 'Shown here only: the server can’t send push yet, so nothing arrives while Recon is closed.' : 'Shown here only: this browser couldn’t sign up for push.');
    }
  } catch (e) { toast('The test didn’t go through: ' + e.message) }
  finally { if (b) b.disabled = false; render() }
}
const notifHTML = () => {
  const h = '<h3>Notifications</h3>';
  if (!NOTIF_OK) return h + '<p class="mut">This browser can’t show notifications. New scouting jobs still show on the Scout tab and the Event home.</p>';
  if (isIOS && !standalone()) return h + '<p class="mut">On iPhone and iPad, notifications only work once Recon is installed: tap Share, then <b>Add to Home Screen</b>, open Recon from there and turn them on here.</p>';
  if (Notification.permission === 'denied') return h + '<p class="mut">Notifications are blocked for Recon. Allow them in your browser or phone settings, then come back here.</p>';
  if (!notifOn()) return h + `<p class="mut">Get a notification when someone asks you to scout a team, when a team is needed ASAP, and a few minutes before a team in your scouting order plays. Just for this device${name ? ' (' + esc(name) + ')' : ''}.</p><div class="foot"><span class="grow"></span><button data-act="notifon">Turn on notifications</button></div>`;
  const how = pushKey === '' ? (pushWhy === 'missing' ? 'The server isn’t set up for push yet (no VAPID keys on this deployment), so they only arrive while Recon is open.' : 'The server can’t send push: ' + esc(pushWhy) + ' Until that’s fixed they only arrive while Recon is open.')
    : pushActive ? 'They arrive even when Recon is closed.' : pushFail ? 'This browser couldn’t sign up for push' + (pushErr ? ' (' + esc(pushErr) + ')' : '') + ', so they only arrive while Recon is open.' : PUSH_OK ? 'Checking…' : 'This browser only shows them while Recon is open.';
  return h + `<p class="mut">On for <b>${esc(name || 'this device')}</b>: scouting jobs for you, ASAP requests${remOn() ? ' and match heads-ups' : ''}. ${how}</p>
  <label class="chk"><input type="checkbox" id="n_rem" ${remOn() ? 'checked' : ''}><span><b>Heads-up before a match</b><span class="mut">About 10 minutes before a team in your scouting order plays.</span></span></label>
  <div class="foot"><span class="grow"></span>${pushFail || pushKey === '' ? '<button data-act="notifretry">Try again</button>' : ''}<button data-act="notiftest">Send a test</button><button class="d" data-act="notifoff">Turn off</button></div>`;
};

const EYE = '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7c1.8 0 3.4-.5 4.7-1.3M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
// ---------- welcome: join a team or set a new one up ----------
let wmode = ls('code') ? 'join' : (ls('wmode') || 'join'), wlook = null, wcreated = null, wbusy = false;
const credit = () => `<div class="credit"><span>Made by</span><img class="on-light" src="logo.svg" alt="Invictus 52111A"><img class="on-dark" src="logo-light.svg" alt="Invictus 52111A"></div>`;
function loginHTML() {
  let h = `<div class="welcome"><div class="hero"><img class="heroicon" src="icon.svg" alt=""><h1>${$('.wordmark').innerHTML}</h1><p class="mut">Scouting for VEX V5 teams. Your whole team scouts together, live, even on bad venue wifi.</p></div>`;
  if (wcreated) {
    const w = wcreated, key = w.recoveryKey;
    return h + `<div class="card"><h2>${w.recovered ? 'Team ' + esc(w.team.number) + ' has a new code' : 'Team ' + esc(w.team.number) + ' is set up'}</h2><p class="mut">${esc(w.team.name)}${w.team.org ? ' · ' + esc(w.team.org) : ''}</p>
    <h3>Your team code</h3><div class="bigcode">${esc(w.code)}</div>
    <p class="mut">${w.recovered ? 'The old code no longer works on any phone. ' : ''}Share it with your team: they open Recon, tap <b>Join your team</b> and enter ${esc(w.team.number)} and this code. You can find it again in Team settings.</p>
    ${key ? `<h3>Your recovery key</h3><div class="bigcode key">${esc(key)}</div>
    <p class="mut"><b>Keep this one to yourself</b>, for example in the coach’s password manager or an email to yourself. Don’t post it in the team chat. If everyone ever gets logged out and nobody has the team code, this key is the only way to get a new one. It’s shown once.</p>
    <label class="chk"><input type="checkbox" id="w_saved"> I’ve saved the recovery key</label>` : ''}
    <div class="foot"><button data-act="wcopy">Copy code</button>${key ? '<button data-act="wcopykey">Copy key</button>' : ''}<button class="p" data-act="wdone" ${key ? 'disabled' : ''}>Start scouting</button></div></div>` + credit() + '</div>';
  }
  h += segBar([['join', 'Join your team'], ['create', 'New team'], ['spectate', 'Spectator']], wmode, 'wmode');
  const err = loginErr ? `<p class="err">${esc(loginErr)}</p>` : '';
  if (wmode === 'join') h += `<div class="card login"><h2>Join your team</h2><p class="mut">Enter your team number and the team code a teammate gave you.</p>
    <input id="w_team" value="${esc(team)}" placeholder="Team number, e.g. 52111A" autocapitalize="characters" autocomplete="organization" aria-label="Team number">
    <div class="pw"><input id="codein" type="password" autocomplete="current-password" placeholder="Team code" aria-label="Team code"><button type="button" class="icon" data-act="peek" aria-label="Show code" aria-pressed="false">${EYE}</button></div>${err}<button class="p wide" data-act="login" ${wbusy ? 'disabled' : ''}>${wbusy ? 'Opening…' : 'Open'}</button><div class="foot"><button class="link" data-act="wmode" data-v="recover">Lost the code?</button></div></div>`;
  else if (wmode === 'recover') h += recoverHTML(err);
  else if (wmode === 'spectate') h += `<div class="card login"><h2>Watch a team</h2><p class="mut">Just following along? Enter a team number to see its event: matches with times and fields, rankings, OPR and skills. No team code needed. It’s view-only, and the team’s scouting notes and picklist stay private.</p>
    <input id="w_spec" value="${esc(team)}" placeholder="Team number, e.g. 52111A" autocapitalize="characters" autocomplete="organization" aria-label="Team number">${err}
    <button class="p wide" data-act="spectate" ${wbusy ? 'disabled' : ''}>${wbusy ? 'Opening…' : 'Watch'}</button><p class="mut fine">The team has to be on Recon already.</p></div>`;
  else {
    h += `<div class="card login"><h2>Set up a new team</h2><p class="mut">One person sets the team up, then shares the team code with everyone else.</p>
    <div class="row"><input id="w_new" value="${esc(wlook ? wlook.team.number : '')}" placeholder="Team number, e.g. 52111A" autocapitalize="characters" aria-label="Team number"><button data-act="wlookup" ${wbusy ? 'disabled' : ''}>Find team</button></div>${err}`;
    if (wlook) h += wlook.taken
      ? `<div class="found"><b>${esc(wlook.team.number)}</b> ${esc(wlook.team.name)}<div class="mut">Already on Recon. Ask a teammate for your team code, then join.</div></div><button class="wide" data-act="wmode" data-v="join">Join ${esc(wlook.team.number)} instead</button>`
      : `<div class="found"><b>${esc(wlook.team.number)}</b> ${esc(wlook.team.name) || ''}<div class="mut">${esc(wlook.team.org) || (wlook.team.name ? '' : 'Couldn’t check VEX Events, so make sure the number is right.')}</div></div><button class="p wide" data-act="wregister" ${wbusy ? 'disabled' : ''}>Set up team ${esc(wlook.team.number)}</button>`;
    h += '</div>';
  }
  return h + credit() + '</div>';
}
// Nobody on the team has the code any more: the recovery key gets a new one.
function recoverHTML(err) {
  return `<div class="card login"><h2>Lost the team code?</h2>
    <p class="mut">If someone on your team is still signed in, they can see the code (or make a new one) in <b>Team settings</b>: Event tab → More. If nobody is, enter your team’s <b>recovery key</b> (made when the team was set up, usually kept by the coach) to get a new code. It stops the old one working.</p>
    <input id="w_rc" value="${esc(team)}" placeholder="Team number, e.g. 52111A" autocapitalize="characters" autocomplete="organization" aria-label="Team number">
    <input id="w_rk" placeholder="Recovery key" autocapitalize="characters" autocomplete="off" spellcheck="false" aria-label="Recovery key">${err}
    <button class="p wide" data-act="rcgo" ${wbusy ? 'disabled' : ''}>${wbusy ? 'Checking…' : 'Get a new team code'}</button>
    <p class="mut fine">No recovery key? Ask the Recon owner (Invictus 52111A) to reset your team’s code.</p>
    <div class="foot"><button class="link" data-act="wmode" data-v="join">Back</button></div></div>`;
}
// signing in as a different team than last time: drop that team's cached data and unsent changes
function useTeam(t, info) {
  if (ls('lastTeam') !== t) { outbox = []; lsJ('outbox', []); pq = []; savePq(); for (const k in PH) delete PH[k]; lsJ('cache', null); for (const k of COLS) S[k] = []; ev = ''; ls('ev', ''); name = ''; ls('name', ''); lastV = -1; loaded = false }
  team = t; teamInfo = info || {}; ls('team', t); ls('lastTeam', t); lsJ('teamInfo', teamInfo);
}

// A tap on a notification opens Recon on the Scout tab (?tab=scout on a fresh start, a message from the service worker otherwise).
const goTab = t => { if (!signedIn() || spec || !TABS.some(x => x[0] === t)) return; flushDraft(); mTeam = null; tab = t; ls('tab', tab); if (t === 'scout') { scTeam = ''; draft = null } render(); if (t === 'matches') openNow(); else scrollTo({ top: 0, behavior: 'instant' }) };
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.type === 'open') { goTab(new URL(e.data.url || '/', location.href).searchParams.get('tab') || 'scout'); if (signedIn()) pull() } });
async function init() {
  const qt = new URLSearchParams(location.search).get('tab');
  if (qt) { if (TABS.some(x => x[0] === qt) && !spec) { tab = qt; ls('tab', tab) } history.replaceState(null, '', location.pathname) }
  // phones signed in to the original single-team app (before Recon had teams) were all Invictus 52111A
  if (code && !team) { team = '52111A'; ls('team', team); ls('lastTeam', team) }
  const c = lsJ('cache');
  if (signedIn() && c && c.S) { for (const k of COLS) S[k] = c.S[k] || []; for (const o of outbox) applyOp(o); lastSync = c.t || 0; loaded = true; if (!ev && S.events.length) ev = S.events[0].id }
  render(); setStatus(); openNow(); const n = touches;
  if (signedIn()) { await flush(); await pull(); if (n === touches) openNow(); schedule(); syncRE() } // the saved list may be old: go to the newest place, unless you have already started scrolling
}

// ---------- views ----------
const SUN = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/></svg>', MOON = '<svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';
const osTheme = () => matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
function applyTheme() { const t = ls('theme'); if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; $('#theme').innerHTML = (t || osTheme()) === 'dark' ? SUN : MOON }
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (!ls('theme')) applyTheme() });
// ---------- laptop layout ----------
// On a wide window Recon uses the space: the tabs sit down the left side and cards, lists and sheets go side by side (styles under html.lap in glass.css).
// Chosen by the width of the window, live as it is resized; Team settings → Layout can fix it to one or the other on this device.
// lapWrap adds the boxes only the laptop layout needs, so the phone's page is exactly what it was.
let lap = false;
const lapWant = () => { const l = ls('layout'); return l !== 'phone' && innerWidth >= (l === 'laptop' ? 760 : 1000) };
const lapWrap = (c, h) => lap ? `<div class="${c}">${h}</div>` : h;
function applyLayout() { const w = lapWant(); if (w === lap) return false; lap = w; document.documentElement.classList.toggle('lap', w); return true }
applyLayout();
const TABS = [
  ['event', '<svg viewBox="0 0 24 24"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>', 'Event'],
  ['matches', '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="3"/><path d="M12 6v12M8 12h.01M16 12h.01"/></svg>', 'Matches'],
  ['scout', '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/></svg>', 'Scout'],
  ['pick', '<svg viewBox="0 0 24 24"><path d="M7 4h10v4a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 13v4M8 21h8M10 17h4"/></svg>', 'Picklist']];

const tabsFor = () => spec ? TABS.filter(t => t[0] === 'event' || t[0] === 'matches') : TABS; // a spectator has no scouting or picklist
let dragging = false;
// ---------- rendering + motion ----------
// The whole view is re-rendered from state. To keep motion calm, animations only play on real changes:
// a new view fades in, rows that moved glide to their new place (FLIP), a newly opened section slides open,
// notes that weren't on screen before fade in, and the team sheet slides up. Nothing moves with reduce-motion on.
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// one soft curve for everything that moves (the same as --ease in tokens.css): starts gently, most of the way there by half time, no overshoot
const EASE = 'cubic-bezier(0.3, 0.3, 0.1, 1)';
let lastView = '', modalShown = false, justOpened = null, seenNotes = null, renderedAt = 0, tq = '';
const viewKey = () => [ev, tab, tab === 'event' ? tv : '', tab === 'matches' ? mf : '', tab === 'scout' ? sf : '', tab === 'scout' && draft ? draft.id : '', name ? 1 : 0].join('|');
function flipCapture() { const m = new Map(); document.querySelectorAll('#app [data-flip]').forEach(e => m.set(e.dataset.flip, e.getBoundingClientRect().top)); return m }
function flipPlay(m) {
  if (reduced()) return;
  document.querySelectorAll('#app [data-flip]').forEach(e => { const t = m.get(e.dataset.flip); if (t == null) return; const dy = t - e.getBoundingClientRect().top; if (Math.abs(dy) > 1) e.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 260, easing: EASE }) });
}
let scrollAnim = 0;
function easeScroll(to) {
  const from = scrollY, t0 = performance.now(), id = ++scrollAnim, dur = 420;
  const step = t => { if (id !== scrollAnim) return; const p = Math.min(1, (t - t0) / dur); scrollTo({ top: from + (to - from) * (1 - Math.pow(1 - p, 3)), behavior: 'instant' }); if (p < 1) requestAnimationFrame(step); else document.body.style.minHeight = '' };
  requestAnimationFrame(step);
}
// the browser nudges the scroll position when a big card starts sliding, so hold it where it was for the length of the slide
function pinScroll(y) {
  const id = ++scrollAnim, t0 = performance.now();
  const f = t => { if (id !== scrollAnim) return; if (Math.abs(scrollY - y) > 1) scrollTo({ top: y, behavior: 'instant' }); if (t - t0 < SLIDE_MS + 80) requestAnimationFrame(f) };
  requestAnimationFrame(f);
}
const stopScroll = () => { scrollAnim++; document.body.style.minHeight = '' };
['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(ev => addEventListener(ev, stopScroll, { passive: true }));
let enterT;
const ENTER = ['enter', 'enter-fwd', 'enter-back', 'enter-up'];
// the enter class is dropped once the page has arrived, so later redraws (a new note, a sync) don't replay it
function replay(el, c) { if (el.id === 'app') { ENTER.forEach(k => el.classList.remove(k)); clearTimeout(enterT); enterT = setTimeout(() => ENTER.forEach(k => el.classList.remove(k)), 1000) } el.classList.remove(c); void el.offsetWidth; el.classList.add(c) }
let navAnim = '';
// Numbers count up the first time they're shown and when they actually change, not every time you come back to the tab
// (each number remembers the last value shown, across tab switches).
const lastCounts = {}, shownViews = new Set();
function countUp() {
  document.querySelectorAll('#app [data-count]').forEach(el => {
    const to = +el.dataset.count, ck = el.dataset.ck, from = ck in lastCounts ? lastCounts[ck] : 0; lastCounts[ck] = to;
    if (reduced() || from === to) return;
    // Count inside a box that already has its final width and isolates its layout, so the changing digits repaint the number only
    // (they used to re-lay-out the whole card on every frame, which is what made the Event tab judder on a phone).
    el.style.width = el.getBoundingClientRect().width + 'px'; el.classList.add('counting');
    const t0 = performance.now(), d = 650; let shown = from;
    const f = t => { const p = Math.min(1, (t - t0) / d), v = Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3))); if (v !== shown) { shown = v; el.textContent = v } if (p < 1) requestAnimationFrame(f); else { el.classList.remove('counting'); el.style.width = '' } };
    el.textContent = from; requestAnimationFrame(f);
  });
}
// scroll a card to the middle, then flash it once the smooth scroll has actually stopped
function scrollFlash(card) {
  if (reduced()) { card.scrollIntoView({ block: 'center' }); flash(card); return }
  document.body.classList.add('mscroll');
  let done = false; const end = () => { if (done) return; done = true; clearInterval(iv); clearTimeout(cap); document.body.classList.remove('mscroll'); setTimeout(() => flash(card), 80) };
  let last = -1, still = 0; const iv = setInterval(() => { const t = card.getBoundingClientRect().top; if (t === last) { if (++still >= 4) end() } else { still = 0; last = t } }, 60), cap = setTimeout(end, 3000);
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  // already in place: nothing scrolls, so just flash
}
// Opening a match list takes you straight to where the event is up to (the card or line marked in the list); the Back to top button goes the other way.
// Live updates never call this, so the list stays where you left it. slide: wait for the content to finish sliding across, then scroll there.
let touches = 0;
['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(ev => addEventListener(ev, () => { touches++ }, { passive: true }));
function openNow(slide) {
  if (!signedIn() || tab !== 'matches' || mf === 'bracket') return;
  const mk = $('#app .mcard.now') || $('#app .nowline'), first = $('#app .mcard'), far = mk && first && mk !== first && mk.nextElementSibling !== first; // the event is still at its first match: the top is the right place
  if (slide) { const n = touches; if (far) setTimeout(() => { const m = $('#app .mcard.now') || $('#app .nowline'); if (n === touches && m && tab === 'matches') scrollFlash(m) }, reduced() ? 0 : SLIDE_MS + 100); return }
  stopScroll();
  if (!far) { scrollTo({ top: 0, behavior: 'instant' }); return }
  const go = () => mk.scrollIntoView({ block: 'center', behavior: 'instant' }), n = touches;
  document.body.classList.add('mscroll'); go(); // measure every card first, or the jump lands on the wrong one
  requestAnimationFrame(() => requestAnimationFrame(() => { document.body.classList.remove('mscroll'); if (n === touches && mk.isConnected) go() }));
}
const topBtn = () => { const b = $('#totop'); if (b) b.classList.toggle('on', signedIn() && tab === 'matches' && mf !== 'bracket' && scrollY > 500) };
addEventListener('scroll', topBtn, { passive: true });
function flash(el) { if (!el || reduced()) return; el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash') }
const fresh = n => seenNotes && !seenNotes.has(n.id) ? 'fresh' : '';

// A real slide: the old content is kept as a ghost that travels out while the new content travels the whole way in.
let segClicked = null;
const SLIDE_MS = 440, SLIDE_EASE = EASE, SLIDE_GAP = 16;
// rect: where the old content sits; clip: the column it must stay inside while it slides (so nothing leaks into the side margins on a wide screen)
// Only what is on screen needs to slide away, so cloning the whole old page (a long match list is hundreds of nodes) is wasted work:
// keep the children that touch the viewport and move the start to the first of them.
function ghostVisible(els, rect) {
  const k = els.map(e => [e, e.getBoundingClientRect()]).filter(([, r]) => r.bottom > -40 && r.top < innerHeight + 40);
  if (!k.length || k.length === els.length) return { els, rect };
  const f = k[0]; return { els: k.map(x => x[0]), rect: { ...rect, top: f[1].top - (parseFloat(getComputedStyle(f[0]).marginTop) || 0) } };
}
function ghostMake(els, rect, clip) {
  ({ els, rect } = ghostVisible(els, rect));
  const g = document.createElement('div'); g.className = 'ghost'; g.setAttribute('aria-hidden', 'true');
  g.style.left = clip.left + 'px'; g.style.width = clip.width + 'px'; g.style.top = rect.top + 'px';
  const gin = document.createElement('div'); gin.className = 'gin'; gin.style.marginLeft = (rect.left - clip.left) + 'px'; gin.style.width = rect.width + 'px';
  els.forEach(e => gin.appendChild(e.cloneNode(true)));
  g.appendChild(gin);
  g.querySelectorAll('[id]').forEach(e => e.removeAttribute('id')); g.querySelectorAll('[data-act]').forEach(e => e.removeAttribute('data-act'));
  document.body.appendChild(g); setTimeout(() => g.remove(), SLIDE_MS + 400); return g;
}
const slideDist = w => w + SLIDE_GAP; // the pages sit side by side with a small gap, so they never overlap
function ghostGo(g, dir, d) {
  const a = g.firstChild.animate([{ transform: 'none' }, { transform: `translateX(${-dir * d}px)` }], { duration: SLIDE_MS, easing: SLIDE_EASE, fill: 'forwards' });
  a.onfinish = a.oncancel = () => g.remove();
}
const slideIn = (el, dir, d) => el.animate([{ transform: `translateX(${dir * d}px)` }, { transform: 'none' }], { duration: SLIDE_MS, easing: SLIDE_EASE, fill: 'backwards' });

// Segmented controls: one highlight that glides to the chosen item, and the content under it slides the way you went.
const SEG_SLIDE = new Set(['mfilter', 'sfilter', 'tview', 'sksope', 'ebscope', 'wmode']);
const segBtns = s => [...s.querySelectorAll(':scope > button')];
function segSnap() {
  const m = {};
  document.querySelectorAll('#app .seg[data-seg]').forEach(s => { const bs = segBtns(s), i = bs.findIndex(b => b.classList.contains('on')); if (i >= 0 && bs[i].offsetWidth) m[s.dataset.seg] = { i, l: bs[i].offsetLeft, w: bs[i].offsetWidth } });
  return m;
}
function segPlace(snap, ghost) {
  document.querySelectorAll('#app .seg[data-seg]').forEach(s => {
    const bs = segBtns(s), i = bs.findIndex(b => b.classList.contains('on')), b = bs[i];
    if (!b || !b.offsetWidth) return; // folded away: placed when it opens
    let p = s.querySelector(':scope > .segpill'); if (!p) { p = document.createElement('i'); p.className = 'segpill'; s.appendChild(p) }
    // a freshly drawn bar takes its pill look at once: letting the buttons' colour transition run here repainted the whole page
    // for a fifth of a second on every tab switch, right while the new page was sliding in
    const first = !s.classList.contains('pilled'); if (first) s.classList.add('pilled', 'snap');
    const l = b.offsetLeft, w = b.offsetWidth; p.style.width = w + 'px'; p.style.transform = `translateX(${l}px)`; if (first) s.classList.remove('snap');
    const from = snap && snap[s.dataset.seg]; if (!from || from.i === i || reduced()) return;
    p.animate([{ width: from.w + 'px', transform: `translateX(${from.l}px)` }, { width: w + 'px', transform: `translateX(${l}px)` }], { duration: 440, easing: EASE });
    if (!SEG_SLIDE.has(s.dataset.seg)) return;
    const dir = i > from.i ? 1 : -1, d = slideDist(s.getBoundingClientRect().width); let n = s.nextElementSibling, k = 0;
    if (ghost && ghost.dataset.seg === s.dataset.seg) ghostGo(ghost, dir, d);
    while (n) { slideIn(n, dir, d); n = n.nextElementSibling; k++ }
  });
}
function navPill() { // the tab bar's highlight sits behind the chosen tab (tabs in a row on a phone, down the side on a laptop)
  const p = $('#nav .navpill'), b = $('#nav button.on'); if (!p || !b) return;
  p.style.width = b.offsetWidth + 'px'; p.style.height = lap ? b.offsetHeight + 'px' : ''; p.style.opacity = 1;
  p.style.transform = lap ? `translate(${b.offsetLeft}px,${b.offsetTop}px)` : `translateX(${b.offsetLeft}px)`;
}
window.addEventListener('resize', () => { if (applyLayout()) { lastView = ''; render() } segPlace(); navPill() });
function render() {
  if (dragging) { dirty = true; return }
  const out = !signedIn() || wbusy; // while a sign-in is being checked the code is already set, but we keep showing the welcome screen (drawing the app for a moment made the card blink)
  document.body.classList.toggle('out', out);
  // the welcome entrance animation only plays the first time it appears, not on every re-render (it made the card blink out and fade back in)
  if (out) { topBtn(); $('#nav').innerHTML = ''; const sb = segSnap(), shown = !!$('#app .welcome'); $('#app').innerHTML = loginHTML(); $('#evname').textContent = 'Welcome'; $('#evbar').innerHTML = ''; if (sb.wmode || shown) $('#app .welcome')?.classList.add('swap'); segPlace(sb); lastView = ''; shownViews.clear(); for (const k in lastCounts) delete lastCounts[k]; return }
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || menuFor) { dirty = true; return }
  dirty = false;
  US = norm(team);
  if (spec && tab !== 'event' && tab !== 'matches') tab = 'event';
  NAMES = Array.isArray(cfg().names) ? cfg().names : [];
  if (!spec && loaded && name && !NAMES.includes(name)) { name = ''; ls('name', '') }
  $('#evname').textContent = spec ? 'Watching ' + US : US + (teamInfo.name ? ' · ' + teamInfo.name : '');
  $('#evbar').innerHTML = evBar();
  // the tab bar is built once and only its classes change, so the selected tab can ease across
  const nav = $('#nav');
  if (!nav.children.length) nav.innerHTML = tabsFor().map(t => `<button data-act="tab" data-v="${t[0]}">${t[1]}<span>${t[2]}</span></button>`).join('');
  nav.querySelectorAll('button').forEach(b => { const on = b.dataset.v === tab; b.classList.toggle('on', on); b.setAttribute('aria-current', on ? 'page' : 'false') });
  let pill = nav.querySelector('.navpill'); if (!pill) { pill = document.createElement('i'); pill.className = 'navpill'; nav.prepend(pill) }
  const scb = nav.querySelector('[data-v="scout"]'); // the Scout tab's badge: scouting jobs for this scout
  if (scb) { const js = spec ? [] : myJobs(); let bd = scb.querySelector('.nbadge'); if (js.length) { if (!bd) { bd = document.createElement('b'); bd.className = 'nbadge'; scb.appendChild(bd) } bd.textContent = js.length; bd.classList.toggle('asap', js.some(a => a.asap)); scb.setAttribute('aria-label', 'Scout, ' + js.length + (js.length === 1 ? ' job' : ' jobs') + ' for you') } else { if (bd) bd.remove(); scb.removeAttribute('aria-label') } }
  navPill();
  const key = viewKey(), same = key === lastView, before = same ? flipCapture() : null, y = scrollY, sb = segSnap();
  const keepScroll = same || navAnim === 'seg' || (segClicked && SEG_SLIDE.has(segClicked)), oldH = document.documentElement.scrollHeight;
  if (keepScroll && !reduced()) document.body.style.minHeight = oldH + 'px'; // hold the old height so the scroll position survives the redraw
  let ghost = null; const appEl = $('#app'), appRect = appEl.getBoundingClientRect();
  if (!reduced() && lastView) {
    if (!same && (navAnim === 'fwd' || navAnim === 'back')) {
      const cs = getComputedStyle(appEl), pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0, pt = parseFloat(cs.paddingTop) || 0;
      ghost = ghostMake([...appEl.children], { left: appRect.left + pl, top: appRect.top + pt, width: appRect.width - pl - pr }, appRect);
    }
    else if (segClicked && SEG_SLIDE.has(segClicked)) {
      const sg = appEl.querySelector(`.seg[data-seg="${segClicked}"]`), sibs = []; for (let n = sg && sg.nextElementSibling; n; n = n.nextElementSibling) sibs.push(n);
      if (sibs.length) { const r0 = sibs[0].getBoundingClientRect(); ghost = ghostMake(sibs, { left: r0.left, top: r0.top, width: r0.width }, appRect); ghost.dataset.seg = segClicked }
    }
  }
  const bx = same && $('#app .brk') ? $('#app .brk').scrollLeft : null; // the bracket scrolls sideways on its own: a live update must not throw it back to the first round
  $('#app').innerHTML = ({ event: vEvent, matches: vMatches, scout: vScout, pick: vPick })[tab]();
  brkPlace(bx);
  scrollTo({ top: keepScroll ? y : 0, behavior: 'instant' });
  if (keepScroll && !reduced()) { // a shorter page: glide up to its bottom instead of snapping
    document.body.style.minHeight = ''; const max = Math.max(0, document.documentElement.scrollHeight - innerHeight);
    if (y > max + 2) { document.body.style.minHeight = oldH + 'px'; scrollTo({ top: y, behavior: 'instant' }); easeScroll(max) } else pinScroll(y);
  }
  // A page you've already seen this session comes back as it was: its cards don't fly in again (only a first visit plays the entrance).
  if (same) flipPlay(before); else if (shownViews.has(key)) ENTER.forEach(k => $('#app').classList.remove(k)); else if (lastView && !reduced() && navAnim !== 'seg') replay($('#app'), 'enter' + (navAnim ? '-' + navAnim : ''));
  shownViews.add(key);
  if (ghost && !ghost.dataset.seg) { const dir = navAnim === 'fwd' ? 1 : -1, d = slideDist(appRect.width); ghostGo(ghost, dir, d); slideIn($('#app'), dir, d) }
  navAnim = '';
  segPlace(sb, ghost); segClicked = null;
  if (keepScroll && !reduced()) { void document.documentElement.scrollHeight; if (Math.abs(scrollY - y) > 1) scrollTo({ top: y, behavior: 'instant' }) }
  if (ghost && ghost.dataset.seg && !ghost.getAnimations().length) ghost.remove();
  if (justOpened && !reduced()) { const mx = $('#app .mx.reveal'); if (mx) growFold(mx, true) }
  lastView = key; justOpened = null; countUp(); topBtn();
  const md = $('#modal'); $('#mbody').className = !mTeam ? '' : mTeam[0] === ':' ? 's-' + mTeam.slice(1) : 's-team'; // the laptop layout lays each sheet out differently
  if (mTeam === ':watch') watchPaint(); else if (mTeam === ':clip') clipPaint(); else if (mTeam === ':streams') tsPaint(); else $('#mbody').innerHTML = mTeam === ':about' ? vAbout() : mTeam === ':changes' ? vChanges() : mTeam ? vTeam(mTeam) : '';
  if (mTeam && !modalShown) { md.style.display = 'block'; if (!reduced()) replay(md, 'opening') }
  else if (!mTeam) md.style.display = 'none';
  modalShown = !!mTeam;
  if (mTeam && mTeam[0] !== ':' && !spec && mTeam !== US && signedIn()) phLoad(mTeam);
  else if (tab === 'scout' && scTeam && draft && !spec && scTeam !== US && signedIn()) phLoad(scTeam);
  seenNotes = new Set(S.notes.map(n => n.id));
  renderedAt = performance.now();
  ebKick();
  if (tab === 'matches' && mf === 'bracket') requestAnimationFrame(() => requestAnimationFrame(brkLines));
}
function closeModal() {
  const md = $('#modal'), back = mTeam === ':clip' ? CP.back : null; // a clip opened from a team's page goes back to that page
  if (reduced()) { mTeam = back; render(); return }
  md.classList.remove('opening'); md.classList.add('closing');
  setTimeout(() => { md.classList.remove('closing'); mTeam = back; render() }, 180);
}

// Folded sections remember whether you opened them, so a teammate's change doesn't snap them shut.
const dState = {};
const det = (id, def) => (id in dState ? dState[id] : def) ? 'open' : '';
document.addEventListener('toggle', e => {
  const d = e.target; if (d.tagName !== 'DETAILS' || !d.id) return;
  const was = d.id in dState ? dState[d.id] : null; dState[d.id] = d.open;
  if (d.open && was !== true && performance.now() - renderedAt > 60 && !reduced()) replay(d, 'reveal');
  if (d.open) { ebKick(); segPlace() }
}, true);
// Folded sections ease open and shut instead of jumping: the box grows or shrinks to its new height while what's below
// follows it, and the content fades. A second tap mid-way turns it around from where it is. Reduce-motion: it just toggles.
const FOLD_MS = 300;
function foldTo(d, opening) {
  const s = d.querySelector(':scope > summary'); if (!s) return;
  const from = d.getBoundingClientRect().height; // mid-animation this is the height it has got to
  if (d._fold) { const o = d._fold; d._fold = null; o.cancel() }
  const cs = getComputedStyle(d), shut = s.getBoundingClientRect().height + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
  d.classList.add('folding'); d.classList.toggle('shutting', !opening); d._opening = opening;
  if (opening) d.open = true; else dState[d.id] = false; // a redraw half-way through closing keeps it shut
  const to = opening ? d.getBoundingClientRect().height : shut, body = [...d.children].filter(c => c !== s);
  body.forEach(c => c.getAnimations().forEach(x => x.cancel()));
  const a = d.animate([{ height: from + 'px' }, { height: to + 'px' }], { duration: FOLD_MS, easing: EASE, fill: 'forwards' });
  d._fold = a;
  body.forEach(c => c.animate(opening ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }], { duration: opening ? FOLD_MS : FOLD_MS * .6, easing: 'ease-out', fill: 'forwards' }));
  const end = () => { if (d._fold !== a) return; d._fold = null; if (!opening) d.open = false; d.classList.remove('folding', 'shutting'); body.forEach(c => c.getAnimations().forEach(x => x.cancel())); a.cancel() };
  a.onfinish = end;
}
document.addEventListener('click', e => {
  const s = e.target.closest('summary'), d = s && s.parentElement;
  if (!d || d.tagName !== 'DETAILS' || d.querySelector(':scope > summary') !== s || reduced()) return;
  e.preventDefault(); foldTo(d, d._fold ? !d._opening : !d.open);
}, true);
// A panel that isn't a <details> (filters, a match's notes) eases open and shut the same way (height + padding + fade).
// Closing keeps its end state ('forwards') so it doesn't spring back to full height for a frame before it's removed.
function growFold(el, opening, done) {
  // flow-root while it moves, so a child's top margin stays inside the box being measured and clipped (no jump at the end)
  const cs = getComputedStyle(el); if (cs.display === 'block') el.style.display = 'flow-root';
  const k = { height: el.offsetHeight + 'px', paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, marginTop: cs.marginTop, opacity: 1 }, z = { height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', opacity: 0 };
  el.style.overflow = 'hidden';
  const an = el.animate(opening ? [z, k] : [k, z], { duration: FOLD_MS, easing: EASE, fill: opening ? 'none' : 'forwards' });
  an.onfinish = () => { el.style.overflow = ''; el.style.display = ''; if (done) done() };
}

// Note boxes: one line until you tap in; "Add" lights up once there's text. Half-typed notes survive re-renders.
const drafts = {};
function noteBox(kind, ref, sec, ph) {
  const id = 'n' + uid(), k = kind + '|' + (ref || '') + '|' + (sec || ''), v = drafts[k] || '';
  return `<div class="composer ${v.trim() ? 'has' : ''}"><textarea id="${id}" rows="1" data-draft="${esc(k)}" placeholder="${esc(ph || 'Write a note…')}">${esc(v)}</textarea><button data-act="addnote" data-kind="${kind}" data-ref="${esc(ref || '')}" data-sec="${sec || ''}" data-in="${id}">Add note</button></div>` +
    notes(kind, ref || '', sec || '').map(noteRow).join('');
}
const when = ts => fmtDT(new Date(ts));
const noteRow = n => `<div class="note ${fresh(n)}"><div class="ntext">${esc(n.text)}</div><small>${esc(n.by || '?')} · ${when(n.ts)}<button class="d" data-act="delnote" data-id="${n.id}">Delete</button></small></div>`;
const nameChips = () => NAMES.map(n => `<button class="chip ${name === n ? 'on' : ''}" data-act="setname" data-v="${esc(n)}" aria-pressed="${name === n}">${esc(n)}</button>`).join('');
const empty = msg => `<p class="mut empty">${msg}</p>`;

const IC_REFRESH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.5-4.2L4 8.5M4 4v4.5h4.5M4 13a8 8 0 0 0 14.5 4.2l1.5-1.7M20 20v-4.5h-4.5"/></svg>';
const IC_NOW = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/></svg>';
const IC_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
const IC_OUT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';
const IC_X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
// the event picker lives in the header so it is there on every tab; Update and Event page sit beside it
function evBar() {
  if (!S.events.length) return '';
  const e = evObj(), sku = skuOf(e);
  return `<div class="evpick">${evSelect()}${sku ? `<button type="button" class="ib" data-act="reimport" aria-label="Update this event from VEX Events" title="${spec ? 'Check for new scores' : 'Update from VEX Events'}">${IC_REFRESH}</button>` : ''}${e && e.link ? `<a class="ib" href="${esc(e.link)}" target="_blank" rel="noopener" aria-label="Open the event page" title="Event page">${IC_OUT}</a>` : ''}</div><p class="mut evmsg" id="impmsg2" role="status"></p>`;
}
const evSelect = () => dd('evsel', ev, [['', '— choose event —'], ...S.events.map(x => [x.id, x.name]), ...(spec ? [] : [['+add', '＋ Add another event…']])], { label: 'Event' });
// install: Android / desktop Chrome offer a prompt we can trigger; iPhone needs Share → Add to Home Screen
let installEvt = null;
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (signedIn()) render() });
window.addEventListener('appinstalled', () => { installEvt = null; toast('Recon is installed'); if (signedIn()) render() });
const timeCard = () => `<div class="card"><h2>Time format</h2><p class="mut meta">How clock times show on this device: ${fmtT(new Date(2026, 0, 1, 18, 34))}.</p>${segBar([['', 'Device'], ['12', '12-hour'], ['24', '24-hour']], ls('hr'), 'hrfmt')}</div>`;
const installRow = () => standalone() ? '' : installEvt ? `<h3>App</h3><button data-act="install">Install Recon on this device</button>`
  : isIOS ? `<h3>App</h3><p class="mut">To install: tap Share, then <b>Add to Home Screen</b>.</p>` : '';
// The recovery key: kept by the coach, used from the sign-in screen when nobody has the team code. Shown once when made.
const rkHTML = () => RK === null && !rkShown ? '<p class="mut">…</p>' : rkShown ? `<div class="bigcode key">${esc(rkShown)}</div><p class="mut"><b>Save it now, it won’t be shown again.</b> Keep it to yourself (a password manager or an email to yourself), not in the team chat. Any older key no longer works.</p><div class="foot"><button data-act="rkcopy">Copy key</button><button class="p" data-act="rkdone">I’ve saved it</button></div>`
  : RK === false ? `<p class="mut">This team has <b>no recovery key</b>. If everyone is logged out and nobody has the team code, only the Recon owner can get you back in. Make one and keep it somewhere safe.</p><div class="foot"><button class="p" data-act="rkmake">Make a recovery key</button></div>`
  : `<p class="mut">A recovery key is set. Whoever has it can get a new team code from the sign-in screen (<i>Lost the code?</i>) if everyone is logged out. We can’t show it again, but you can <button class="link" data-act="rkmake">make a new one</button> (the old key stops working).</p>`;
const settingsCard = () => `<details class="card" id="d-settings" ${det('d-settings', false)}><summary><h2>Team settings</h2></summary>
  <p class="mut meta"><b>${esc(US)}</b> ${esc(teamInfo.name || '')}${teamInfo.org ? ' · ' + esc(teamInfo.org) : ''}</p>
  <h3>Team code</h3><div class="row"><code id="codeval" class="codeval" data-shown="0">${'•'.repeat(Math.max(6, code.length))}</code><button data-act="showcode" aria-pressed="false">Show</button><button data-act="copycode">Copy</button></div>
  <p class="mut">Anyone with your team number and this code can see and edit your team’s scouting. <button class="link" data-act="rotate">Make a new code</button></p>
  <h3>Recovery key</h3>${rkHTML()}
  <h3>Spectators</h3><p class="mut">${SPEC_ON ? 'Anyone who knows your team number can watch your event (matches, rankings, skills) in view-only Spectator mode. They never see your scouting notes, scout names or picklist.' : 'Spectator mode is off: nobody can watch your team without the team code.'}</p><div class="foot"><span class="grow"></span><button data-act="specset" data-v="${SPEC_ON ? 0 : 1}">${SPEC_ON ? 'Turn spectators off' : 'Allow spectators'}</button></div>
  <h3>Scouts</h3><div class="scouts">${NAMES.map(n => `<div class="srow"><span class="avatar">${esc((n[0] || '?').toUpperCase())}</span><span class="grow">${esc(n)}${n === name ? ' <span class="mut">(you)</span>' : ''}</span><button class="d" data-act="delname" data-v="${esc(n)}">Remove</button></div>`).join('') || '<p class="mut">Names show up here as people join.</p>'}</div>
  <div class="row"><input id="newscout" placeholder="Add a scout" autocomplete="off" aria-label="Add a scout"><button data-act="addscout">Add</button></div>
  <h3>Layout on this device</h3>${segBar([['', 'Automatic'], ['phone', 'Phone'], ['laptop', 'Laptop']], ls('layout'), 'layout')}<p class="mut">Automatic uses the laptop layout whenever the window is wide enough${lap ? ', like now' : ''}.</p>
  ${notifHTML()}
  ${installRow()}
  <div class="foot"><span class="grow"></span><button class="d" data-act="logout">Log out</button></div></details>`;
// What's new, in plain words (the full history is CHANGELOG.md). Newest first; add a line here when something users will notice changes.
const CHANGES = [
  ['1.17.0', [
    'A layout for laptops: tabs down the side, and matches, teams and notes next to each other. It turns itself on in a wide window; Team settings can change it.',
    'Arrow keys skip 5 seconds in the video player, space plays and pauses, F is fullscreen.',
    'Double tap to skip should now work on iPhones too.',
  ]],
  ['1.16.0', [
    'Auto Scout clips open in the livestream’s own player at the right moment, and say which robot to watch. While a VEX TV stream is still live, they are short videos instead.',
  ]],
  ['1.15.0', [
    'Match lists open at the match being played, with a Back to top button that floats above the tab bar.',
    'Auto Scout, for teams that run it on their own laptops: notes, robot clips and match briefs show up on team pages and in opened matches.',
    'Auto Scout can also suggest a top 10 on the Picklist tab. Our own picklist stays separate below it.',
  ]],
  ['1.14.0', [
    'The Finals bracket has a Team names button (shared with the Matches tab) that shows each team’s name under its number.',
    'The bracket keeps its place while you scroll it sideways, and finals show real or estimated times instead of 9:30 am.',
    'The match list marks the match on the field and the one coming up next. The Next match button is gone.',
  ]],
  ['1.13.0', [
    'New Next match button beside Current match on the Matches tab.',
    'The Event tab opens faster and no longer replays its counting animations each visit.',
    'The Finals bracket shows red and blue alliance colours.',
  ]],
  ['1.12.0', [
    'Disqualified teams are counted properly: a DQ shows as a loss with a DQ tag on that team, and the other alliance gets the win, so records match the official standings.',
  ]],
  ['1.11.0', [
    'Clip the livestream: the scissors button in the player saves the last 10 to 60 seconds (or your own range) to a team, and clips replay from the team page and its scouting form.',
    'Player gestures: double-tap to skip 5 seconds (left third goes back), and press and hold to play at 2x.',
    'Matches tab has Current match and Next match buttons that scroll to the match being played now, or the next one, and highlight it.',
  ]],
  ['1.10.0', [
    'The livestream player has its own controls: play and pause, a seek bar, a Live button, mute and fullscreen, which turns your phone to landscape.',
    'Events with more than one stream: Watch livestream shows a Streams card, and each match opens the right day’s video. Add up to five stream links, each with a label like Day 2, in More → Livestream.',
    'Time format (Event → More): choose a 12-hour or 24-hour clock for every time in Recon on this device.',
    'The Event tab opens smoother on a phone, Skills has its Season best / This event switch back under the description, and resetting a scouting entry now returns the team to To scout.',
  ]],
  ['1.9.0', [
    'One Watch livestream button, at the top right of the Event home beside your name, replaces the Livestream card and its two buttons that did the same thing.',
    'The livestream screen has a Find a match section: search by team number or by match number, and tap a result to jump the video to that match.',
  ]],
  ['1.8.0', [
    'The livestream plays inside Recon. Watch live, Watch, Find a match and the match Watch buttons no longer send you to another site: they open the stream in a player right in the app, for YouTube videos, YouTube channels’ live streams, Vimeo and Twitch.',
    'The Scout form shows the team’s school under its name.',
    'Where Recon can’t skip to a match by itself (Vimeo, or YouTube without the server’s key), the stream plays from the live point and a note says so, with a link to open the original.',
  ]],
  ['1.7.0', [
    'Watch the livestream: a Livestream card on the Event home, and jump straight to any match in the video. Team streams (Event → More) finds every stream of a team this season.',
    'Notifications now say what’s wrong when they can’t work, and Send a test goes through the real server to your phone.',
  ]],
  ['1.6.1', ['The Back button works inside Recon: on Android it closes the open menu, dialog, team page or scouting form, then returns to the Event tab, and only leaves Recon from there.']],
  ['1.6.0', [
    'Ask a teammate to scout a team from the Scout tab or a team’s page, with a note, and flag a team as Scout ASAP. Jobs show at the top of their Scout tab and clear once they scout it.',
    'Your scouting order: the Scout tab shows which teams to scout next, ASAP jobs first, then the teams in our upcoming matches.',
    'Notifications (Team settings → Notifications) for new jobs and ASAP requests, and a heads-up about 10 minutes before a team in your order plays.',
    'Season best loads at big events: Recon remembers each team’s season, waits out VEX Events when it is busy, and marks a team that couldn’t load instead of showing no skills.',
    'The Skills and Rankings options are behind a small corner button, so the lists start higher up.',
    'Folding sections ease open and shut, and all motion is softer at the same speed.',
    'A team’s page shows its school and, on the next line, where it’s from. Find an event opens on Coming up.']],
  ['1.5.0', [
    'When the finals bracket is out, a notice on the Matches tab opens the whole bracket, with arrows from each matchup to the one its winner plays next.',
    'Every team’s page has a This event section: rank, record, win points with AP and SP, skills, and an Advanced stats fold-out (OPR, DPR, CCWM).',
    'Rankings are laid out like the VEX Events app, one card per team, sortable by Rank, OPR, DPR or CCWM, with AP and SP explained.',
    'Team pages are organised into folding sections, and team names in match lists are plain pills.',
    'The winning alliance’s box is a solid, stronger colour, and match cards line up.',
    'Switching tabs is faster, especially to and from Matches.']],
  ['1.4.0', [
    'The Skills tab shows how many driver and autonomous runs each team has done at this event.',
    'Tap a match on a team’s page to jump to it in Matches → By team.',
    'The Team names button animates: names open downward under each number.',
    'The winning alliance’s box fades in its colour from the bottom, and the winner’s score is bigger.',
    'Match times sit on two lines: scheduled time and field, then how late it started (green, amber, red) or when to expect it.']],
  ['1.3.0', [
    'Skills now show and update during the event, straight from the event’s live skills on VEX Events, instead of waiting hours for the season stats.',
    'Match times show the scheduled time and when the match really started, with how late it was in green, amber or red. Matches still to come show when to expect them if the event is running behind.',
    'The winning alliance glows on every match, instead of a W or L chip, and each score sits in its own alliance box.',
    'Our team’s highlight is softer.']],
  ['1.2.1', [
    'Scores now show on the match cards, and Next match, W/L, rank and OPR update as matches finish. Some events never tick VEX Events’ “scored” flag, which used to hide every score.',
    'Match times are shown in your own time zone, matching the VEX Events app.',
    'The Agenda card is hidden for now.']],
  ['1.2.0', [
    'Robot photos: when you scout a team, add up to 3 photos of its robot from the camera or gallery. They’re shared with your team, show on the team’s page, and wait to send if you’re offline. Photos are kept for your 5 most recent events.',
    'Agenda: the Event home has a schedule timeline (registration, inspection, matches begin…) with a Now marker. Your team adds the items; spectators can read it.',
    'A Team names button on the Matches tab shows each team’s name under its number.',
    'The picklist’s Still to pick list shows team names too.',
    'Less empty space under the event bar on the Event home.']],
  ['1.1.0', [
    'Spectator mode: on the sign-in screen, choose Spectator and enter a team number (no code) to follow its matches, rankings, OPR and skills, view-only. Scouting notes and the picklist stay private, and a team can turn it off in Team settings.',
    'Matches show their scheduled time and which field they’re on, in the match list and on the Next match card.',
    'The bottom bar stays put on iPhone while you scroll.',
    'Matches has a new By team view: who a team plays with and against, and their record.',
    'Scouting is shared: the Scout list shows who scouted each team, and a Team activity list shows who did what and when.',
    'Dibs: tap Dibs on a team in the Scout list so two people don’t scout the same one. Teams go orange when partly scouted and green when fully scouted, and there’s a Scouted tab.',
    'Scouting has Scoring speed, cycle time, and a suggested overall rating averaged from your other ratings.',
    'Find an event with filters for country, state / region, city, level and date.',
    'Remove a scout from Team settings.',
    'A new Event Home: your rank, record and next match at a glance.',
    'Recovery key for teams, so a lost team code can be replaced.']],
  ['1.0.0', ['The first Recon release: match notes, scouting forms, rankings, OPR and a finals picklist, shared live and working offline.']]];
function vChanges() {
  return `<div class="sheethead"><div class="grow"><h2>What’s new</h2></div><button data-act="close">Close</button></div>` +
    CHANGES.map(([v, l]) => `<div class="card"><h2>${esc(v)}</h2><ul class="chg">${l.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`).join('');
}
const whoCard = (title, text) => `<div class="card"><h2>${title}</h2><p class="mut">${text}</p>${nameChips()}<div class="row"><input id="myname" placeholder="${NAMES.length ? 'Not listed? Type your name' : 'Your name'}" autocomplete="given-name" aria-label="Your name"><button data-act="addname">That’s me</button></div></div>`;
function vAbout() {
  return `<div class="sheethead"><div class="grow"><h2>About Recon</h2></div><button data-act="close">Close</button></div>
  <div class="card about"><img class="heroicon" src="icon.svg" alt=""><div><b>Recon</b> <span class="mut">version ${APP.version}</span><p class="mut">Scouting for VEX V5 teams: match notes, scouting forms, rankings, OPR and a finals picklist, shared live with your team and working offline.</p></div></div>
  <div class="card"><h2>Made by Invictus 52111A</h2><div class="credit"><img class="on-light" src="logo.svg" alt="Invictus 52111A"><img class="on-dark" src="logo-light.svg" alt="Invictus 52111A"></div><p class="mut">Recon was designed and built by VEX team 52111A, Invictus.</p></div>
  <div class="card"><h2>Your data</h2><p class="mut">Each team’s scouting is private to that team: only people with your team number and team code can see or change it. Event lists, matches and rankings come from VEX Events, and anyone can watch them for your team in view-only Spectator mode (your team can turn that off).</p></div>
  <p class="mut fine">© 2026 Invictus 52111A. All rights reserved. Recon is not affiliated with or endorsed by VEX Robotics or the REC Foundation.</p>`;
}

// ---------- Event tab: one place for the event, its teams, rankings, skills and notes ----------
const segBar = (items, cur, act) => `<div class="seg" role="group" data-seg="${act}">${items.map(([k, l]) => `<button class="${cur === k ? 'on' : ''}" aria-pressed="${cur === k}" data-act="${act}" data-v="${k}">${l}</button>`).join('')}</div>`;
const tlist = () => '';
const tiles = (a, c) => `<div class="tiles ${c || ''}">${a.map(([v, l, sub, attrs]) => `<${attrs ? 'button type="button"' : 'div'} class="tile${attrs ? ' btn' : ''}" ${attrs || ''}><b>${v}</b><span>${l}</span>${sub ? `<small>${sub}</small>` : ''}</${attrs ? 'button' : 'div'}>`).join('')}</div>`;

// What's happening now: live (and which day), starts in N days, or ended. Our next match has its own card, so it isn't repeated here.
function evStatus(e, started, hasNext, played) {
  const today = new Date(new Date().toDateString() + ' 12:00:00');
  const at = d => new Date(String(d).slice(0, 10) + 'T12:00:00'), day = d => d ? Math.round((at(d) - today) / 864e5) : null;
  const ds = day(e.start), de = day(e.end || e.start);
  if (ds != null && ds > 0) return { cls: 'soon', html: `Starts ${ds === 1 ? 'tomorrow' : 'in ' + ds + ' days'} · ${at(e.start).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}` };
  if (ds != null && de >= 0) return { cls: 'now', html: `<span class="livedot"></span>Live now${de > ds ? ` · Day ${1 - ds} of ${de - ds + 1}` : ''}` };
  if (ds != null) return { cls: 'done', html: `Ended ${de === 0 ? 'today' : -de + (de === -1 ? ' day' : ' days') + ' ago'}` };
  return started && hasNext ? { cls: 'now', html: '<span class="livedot"></span>Event in progress' } : { cls: 'soon', html: played ? (spec ? 'All of ' + US + '’s matches are played' : 'All our matches are played') : hasNext ? 'Matches are scheduled' : 'Waiting for the match schedule' };
}
// Stat cards in the instrument-panel style: icon + label, a big light number with a muted denominator, a delta chip, and a dot-matrix chart.
const IC_RANK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10v4a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 13v4M8 21h8M10 17h4"/></svg>';
const IC_REC = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="3"/><path d="M12 6v12M8 12h.01M16 12h.01"/></svg>';
const delta = (txt, up) => `<span class="delta ${up ? 'up' : 'dn'}"><svg viewBox="0 0 12 12" aria-hidden="true">${up ? '<path d="M6 10V2M2.5 5.5L6 2l3.5 3.5"/>' : '<path d="M6 2v8M2.5 6.5L6 10l3.5-3.5"/>'}</svg>${txt}</span>`;
// columns: [{ h: lit dots from the bottom, cls }]
const dotMatrix = (cols, rows, label) => `<div class="dm" role="img" aria-label="${esc(label)}">${cols.map((c, i) => `<div class="dc ${c.cls || ''}" style="--c:${i}">${Array.from({ length: rows }, (_, r) => `<i${rows - r <= c.h ? ' class="on"' : ''}></i>`).join('')}</div>`).join('')}</div>`;
const stat = o => `<article class="stat ${o.attrs ? 'tap' : ''}" ${o.attrs ? o.attrs + ' role="button" tabindex="0"' : ''}><div class="shead">${o.icon}<span>${o.label}</span></div><div class="sbody"><div class="sl"><div class="sbig">${o.big}${o.den ? `<small>/${o.den}</small>` : ''}${o.chip || ''}</div><div class="scap">${o.cap}</div></div>${o.viz || ''}</div></article>`;
function rankStat(st, me, ts) {
  const arr = [...st.by.entries()].filter(([, r]) => r && r.opr != null && isFinite(r.opr)).sort((a, b) => b[1].opr - a[1].opr);
  let viz = '';
  if (arr.length >= 3 && me && me.opr != null) {
    let top = arr.slice(0, 12); if (!top.some(([n]) => n === US)) top = [...top.slice(0, 11), [US, me]];
    const max = Math.max(...top.map(([, r]) => r.opr), 1);
    viz = dotMatrix(top.map(([n, r]) => ({ h: Math.max(1, Math.round(Math.max(0, r.opr) / max * 7)), cls: n === US ? 'me' : '' })), 7, `OPR of the top ${top.length} teams, ours highlighted`);
  }
  const ranked = me && me.rank != null;
  return stat({ icon: IC_RANK, label: (spec ? US + ' rank' : 'Our rank') + (st.official ? '' : ' (calculated)'), attrs: 'data-act="gorank"',
    big: ranked ? `<span data-count="${me.rank}" data-ck="rank">${me.rank}</span>` : '–', den: ranked ? ts.length : '',
    chip: me && me.ccwm != null ? delta('CCWM ' + sgn(me.ccwm), me.ccwm >= 0) : '',
    cap: me && (me.w + me.l + me.t) ? `Record ${rec(me)}${me.opr != null ? ' · OPR ' + f1(me.opr) : ''}` : (spec ? 'The ranking' : 'Your ranking') + ' shows up once qualification matches are scored.', viz });
}
function recStat(ours) {
  const done = ours.filter(scored), sc = m => { const s = side(m); return s === 'red' ? [m.rs, m.bs] : [m.bs, m.rs] };
  const w = done.filter(m => resFor(m, US) === 'w').length;
  const cols = done.slice(-12).map(m => { const [a] = sc(m); return { a, cls: resFor(m, US) } }), max = Math.max(...cols.map(c => c.a), 1);
  return stat({ icon: IC_REC, label: spec ? US + ' matches' : 'Our matches', attrs: 'data-act="tab" data-v="matches"',
    big: done.length ? `<span data-count="${w}" data-ck="w">${w}</span>` : '–', den: done.length || '',
    chip: done.length ? delta(Math.round(w / done.length * 100) + '% won', w * 2 >= done.length) : '', cap: done.length ? 'matches won so far' : (spec ? 'Matches show up' : 'Your matches show up') + ' once scoring starts',
    viz: cols.length ? dotMatrix(cols.map(c => ({ h: Math.max(1, Math.round(c.a / max * 7)), cls: c.cls })), 7, 'Our score in each match: green for a win, red for a loss, amber for a tie') : '' });
}
// ---------- Agenda ----------
// The day's schedule (registration, inspection, matches begin ...), typed in by the team and shared with it (and with spectators).
// Kept on the event as e.agenda = [{ id, d: 'YYYY-MM-DD', t: 'HH:MM', x: title, n: note }]; times are the clock times as typed, shown in the device's format.
// The agenda is switched off for now (VEX Events doesn't give us the agenda, so it has to be typed in). All of the code below is kept;
// set AGENDA_ON to true to show the Agenda card on the Event home again.
const AGENDA_ON = false;
let agEdit = false;
const dayKey = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const agDate = (d, t) => { const [y, m, dd] = d.split('-').map(Number), [h, mi] = String(t || '0:0').split(':').map(Number); return new Date(y, m - 1, dd, h || 0, mi || 0) };
const agTime = (d, t) => fmtT(agDate(d, t));
function agDayName(d, today) {
  const diff = Math.round((agDate(d, '12:00') - agDate(today, '12:00')) / 864e5);
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : agDate(d, '12:00').toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
}
const AG_IDEAS = ['Registration opens', 'Robot inspection', 'Drivers meeting', 'Opening ceremony', 'Matches begin', 'Lunch break', 'Alliance selection', 'Finals', 'Awards ceremony', 'Close'];
function agendaCard(e) {
  const list = (Array.isArray(e.agenda) ? e.agenda : []).slice().sort((a, b) => (a.d + a.t).localeCompare(b.d + b.t)), edit = agEdit && !spec;
  if (!list.length && !edit && spec) return '';
  const now = new Date(), today = dayKey(now), days = [...new Set(list.map(i => i.d))];
  const shown = edit ? days : (days.filter(d => d >= today).length ? days.filter(d => d >= today) : days.slice(-1)); // upcoming days; if it's all over, the last day
  const cur = list.filter(i => i.d === today && agDate(i.d, i.t) <= now).pop(); // the latest item that has started today
  const rows = shown.map(d => `<div class="agday">${esc(agDayName(d, today))}</div><ul class="ag">${list.filter(i => i.d === d).map(i => {
    const past = agDate(i.d, i.t) < now && i !== cur;
    return `<li class="${i === cur ? 'now' : past ? 'past' : ''}"><span class="agt">${esc(agTime(i.d, i.t))}</span><span class="agc"><span class="agd"></span></span><div class="agb">${esc(i.x)}${i === cur ? ' <span class="pill">Now</span>' : ''}${i.n ? `<span class="mut">${esc(i.n)}</span>` : ''}</div>${edit ? `<button type="button" class="x" data-act="agdel" data-id="${esc(i.id)}" aria-label="Delete ${esc(i.x)}">×</button>` : '<span></span>'}</li>`;
  }).join('')}</ul>`).join('');
  const defDay = e.start && e.end && today >= String(e.start).slice(0, 10) && today <= String(e.end).slice(0, 10) ? today : (String(e.start || '').slice(0, 10) || today);
  const form = edit ? `<div class="agadd"><div class="row"><input id="ag_d" type="date" value="${esc(defDay)}" aria-label="Day"><input id="ag_t" type="time" aria-label="Time"></div>
    <input id="ag_x" list="ag_ideas" placeholder="What happens, e.g. Matches begin" maxlength="80" aria-label="What happens" autocomplete="off"><datalist id="ag_ideas">${AG_IDEAS.map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <input id="ag_n" placeholder="Note (optional)" maxlength="160" aria-label="Note">
    <div class="foot"><button class="p" data-act="agadd">Add to agenda</button></div></div>` : '';
  const head = `<div class="nhead"><h2>Agenda</h2>${spec ? '' : `<button class="link" data-act="agedit">${edit ? 'Done' : list.length ? 'Edit' : 'Add'}</button>`}</div>`;
  const empty_ = !list.length && !edit ? '<p class="mut">Add the day’s schedule, like when registration opens, inspection and matches begin, and everyone on the team can see it here.</p>' : '';
  return `<div class="card agenda">${head}${rows}${empty_}${form}</div>`;
}
// Home: a status line, our rank as the big number and the next match we play (the tab bar does the navigating).
function vHome() {
  const e = evObj(); if (!e) return '';
  const st = stats(), me = st.by.get(US), ts = teams(), all = matches();
  const ours = all.filter(m => side(m)), next = ours.find(m => !scored(m));
  const away = next ? all.filter(m => !scored(m)).indexOf(next) : -1, stat = evStatus(e, all.some(scored), !!next, ours.length && ours.every(scored));
  let nx = '';
  if (next) {
    const s = side(next), sides = [['r', 'Red alliance', next.red, 'red'], ['b', 'Blue alliance', next.blue, 'blue']]; if (s === 'blue') sides.reverse();
    nx = `<div class="card next tap" data-act="gomatch" data-id="${esc(next.id)}" role="button" tabindex="0" aria-label="Open ${esc(next.label)}"><div class="nhead"><h2>Next match</h2><span class="chip warn">${esc(next.label)} · ${away <= 0 ? 'up next' : 'in ' + away + (away === 1 ? ' match' : ' matches')}</span></div>
    ${whenRow(next)}<div class="vs">${sides.map(([c, l, arr, col]) => `<div class="side ${c} ${s === col ? 'mine' : ''}"><span>${l}</span>${chips(next, arr)}</div>`).join('')}</div></div>`;
  }
  const jh = jobsHome(), jTop = myJobs().some(a => a.asap); // ASAP jobs go above everything else
  return `<div class="home"><div class="greet"><div class="gname"><p class="live ${stat.cls}">${stat.html}</p><h1>${spec ? esc(teamInfo.name || US) : esc(name || US)}${!spec && name ? ' <button class="link namechg" data-act="setname" data-v="">Change</button>' : ''}</h1></div>${JUMPER_ON && streamOf(e) ? `<button class="p gwatch" data-act="watch" aria-label="Watch the livestream">${IC_PLAY}Watch livestream</button>` : ''}</div>
  ${jTop ? jh : ''}<section class="panel"><div class="phead"><h2>Event overview</h2></div>${rankStat(st, me, ts)}${recStat(ours)}</section>
  ${jTop ? '' : jh}${nx}${AGENDA_ON ? agendaCard(e) : ''}</div>`;
}

// The Livestream sheet (opened by Watch livestream in the Event header): Recon's own player, then Find a match: search by team number or
// by match number, and tapping a result jumps the video straight to that match.
// render() runs every few seconds as data syncs, so the player and the search box are built once and only the results below them are
// redrawn (and only when they changed), or the video would restart and the keyboard would close.
function watchMatch(m, fromCard) {
  const j = vodAt(evObj(), m); if (!j) return;
  W.id = m.id; W.src = ''; W.note = '';
  if (fromCard) { W.mode = 'match'; W.qm = m.label; W.sync = true } // coming from a match card: show that match
  if (mTeam === ':watch') wPlay(j.v, j.at); else { W.v = j.v; W.at = j.at; mTeam = ':watch' }
  render();
}
// Watch livestream / Watch / a match with no way to skip to it: play the event's stream in the Livestream sheet, on the live video (or the
// latest one) when Recon has the stream's videos, else the stream as linked. m = the match that was asked for, if any.
function wOpen(e, m) {
  const vs = vodsOf(e), live = vs.find(x => !x.e) || vs[vs.length - 1], em = live ? { v: live.v } : streamEmbed(e);
  if (!em) { openOut(streamOf(e)); return }
  W = { mode: 'team', qt: teams().some(t => t.number === US) ? US : '', qm: '', id: '', v: em.v || '', at: 0, src: em.src || '', note: '', sync: true };
  if (m && !vs.length) W.note = `${m.label} started${tOf(m.ran) ? ' at ' + tOf(m.ran) : ''}. ${noJump(e)} The stream plays from the live point instead.`;
  else if (!vs.length) W.note = noJump(e);
  mTeam = ':watch'; render();
}
function wPlay(v, at) { const f = document.querySelector('#wplay iframe'); W.v = v; W.at = at; if (f) ytSeek(f, v, at) }
// Same video: skip to the time (through the player when it's ready, else by postMessage, which enablejsapi=1 allows). Another video: start it.
function ytSeek(f, v, at) {
  const vp = f.closest('.vp'), P = vp && vp._p && vp._p();
  if (f.dataset.v === v) {
    if (P && P.seekTo) { P.seekTo(at, true); P.playVideo(); if (vp._show) vp._show() }
    else { const cmd = (func, args) => f.contentWindow && f.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args }), '*'); cmd('seekTo', [at, true]); cmd('playVideo', []) }
  } else vpMount(f.closest('.wplay'), { v, at, title: f.title });
}
// ---------- Livestream player ----------
// Both livestream sheets use this. A YouTube stream gets Recon's own controls drawn over a bare YouTube embed (YouTube's controls are off): play/pause,
// a seek bar with the time, Live (jump to the live edge), mute and fullscreen, driven through YouTube's IFrame Player API. The controls fade out
// while it plays and come back on a tap. If YouTube's player script can't load, the embed gets YouTube's own controls back. Vimeo and Twitch
// keep their own controls inside their embeds (they don't let a page switch them off or drive them without extra scripts).
const IC_VP = {
  play: '<svg viewBox="0 0 24 24" class="f" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" class="f" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
  vol: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4zM15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/></svg>',
  mute: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4zM16 9.5l5 5M21 9.5l-5 5"/></svg>',
  full: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/></svg>',
  exit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v4H4M16 4v4h4M8 20v-4H4M16 20v-4h4"/></svg>',
  clip: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="7" r="2.6"/><circle cx="6" cy="17" r="2.6"/><path d="M8 8.6 20 18M8 15.4 20 6"/></svg>'
};
let ytApiP = null;
function ytApi() { // YouTube's player script, loaded once
  if (window.YT && YT.Player) return Promise.resolve(YT);
  if (!ytApiP) ytApiP = new Promise((ok, no) => {
    const prev = window.onYouTubeIframeAPIReady, sc = document.createElement('script'), t = setTimeout(() => { ytApiP = null; no(new Error('slow')) }, 10000);
    window.onYouTubeIframeAPIReady = () => { clearTimeout(t); if (prev) prev(); ok(window.YT) };
    sc.src = 'https://www.youtube.com/iframe_api'; sc.onerror = () => { clearTimeout(t); ytApiP = null; sc.remove(); no(new Error('blocked')) };
    document.head.appendChild(sc);
  });
  return ytApiP;
}
const vpCtl = clip => `<button type="button" class="vptap" aria-label="Show or hide the player controls"></button><div class="vpfx" aria-hidden="true"></div><div class="vperr" role="alert" hidden></div>
  <div class="vpbar" role="group" aria-label="Player controls">
    <div class="vpseek"><div class="vpin"><div class="vptrack"><i class="vpfill"></i></div><i class="vpknob"></i></div><input type="range" min="0" max="1" step="any" value="0" aria-label="Seek" disabled></div>
    <button type="button" class="vpb" data-k="play" aria-label="Play">${IC_VP.play}</button>
    <span class="vptime" hidden></span>
    <button type="button" class="vplive" hidden aria-pressed="true"><span>Live</span></button>
    ${clip ? `<button type="button" class="vpb" data-k="clip" aria-label="Clip this moment">${IC_VP.clip}</button>` : ''}
    <button type="button" class="vpb" data-k="mute" aria-label="Mute">${IC_VP.vol}</button>
    <button type="button" class="vpb" data-k="fs" aria-label="Fullscreen">${IC_VP.full}</button>
  </div>`;
// box = the .wplay element; o = { v, at } for a YouTube video, or { src } for an embed address; title for the iframe
function vpMount(box, o) {
  const yt = !!o.v || /^https:\/\/www\.youtube-nocookie\.com\//.test(o.src || '');
  box.innerHTML = `<div class="vp${yt ? ' ctl wait' : ''}"><iframe src="${esc(o.src || ytEmbed(o.v, o.at))}" data-v="${esc(o.src ? '' : o.v)}" title="${esc(o.title || 'Livestream')}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>${yt ? vpCtl(box.id === 'wplay' && !spec) : ''}</div>`;
  if (yt) vpInit(box.firstElementChild, o);
}
document.addEventListener('fullscreenchange', () => document.querySelectorAll('.vp').forEach(v => v._fs && v._fs()));
document.addEventListener('webkitfullscreenchange', () => document.querySelectorAll('.vp').forEach(v => v._fs && v._fs()));
function vpInit(vp, o) {
  const f = vp.querySelector('iframe'), q = k => vp.querySelector(k), rng = q('input'), fill = q('.vpfill'), knob = q('.vpknob'), tm = q('.vptime'), lv = q('.vplive'), err = q('.vperr'),
    bp = q('[data-k=play]'), bm = q('[data-k=mute]'), bf = q('[data-k=fs]'), bc = q('[data-k=clip]');
  let P = null, drag = false, hideT = 0, poll = 0, st = -1, at = o.at || 0, atLive = false, live = false;
  vp._p = () => P; vp._stopAt = o.end || 0; // a clip plays up to its end, then pauses
  const playing = () => st === 1 || st === 3;
  const setIcon = (b, k, label) => { if (b.dataset.i !== k) { b.dataset.i = k; b.innerHTML = IC_VP[k]; b.setAttribute('aria-label', label) } };
  function show() { // controls up; away again after a few seconds while it plays
    vp.classList.remove('idle'); clearTimeout(hideT);
    if (playing() && !drag) hideT = setTimeout(() => { if (playing() && !drag && !vp.querySelector(':focus-visible')) vp.classList.add('idle') }, 3500);
  }
  vp._show = show;
  function draw() {
    if (!P || !P.getPlayerState) return;
    let cur, dur, mu, vd;
    try { st = P.getPlayerState(); cur = P.getCurrentTime() || 0; dur = P.getDuration() || 0; mu = P.isMuted(); vd = (P.getVideoData && P.getVideoData()) || {} } catch (e) { return }
    live = !!vd.isLive; at = cur;
    if (vp._stopAt && cur >= vp._stopAt && (st === 1 || st === 3)) { vp._stopAt = 0; try { P.pauseVideo() } catch (e) {} st = 2; fxShow('End of clip', 'c', 1800); show() }
    const shown = drag ? +rng.value : cur, can = dur > 1, behind = Math.max(0, dur - cur);
    atLive = live && behind < 15;
    rng.disabled = !can; if (can) rng.max = dur; if (!drag) rng.value = cur;
    const pct = can ? Math.min(100, shown / dur * 100) : live ? 100 : 0; fill.style.width = pct + '%'; knob.style.left = pct + '%';
    rng.setAttribute('aria-valuetext', can ? hms(shown) + ' of ' + hms(dur) : 'Live');
    const t = live ? (can && !atLive ? '−' + hms(drag ? dur - shown : behind) : '') : can ? hms(shown) + ' / ' + hms(dur) : hms(shown);
    if (tm.textContent !== t) tm.textContent = t; tm.hidden = !t;
    lv.hidden = !live; lv.classList.toggle('on', atLive); lv.setAttribute('aria-pressed', atLive); lv.setAttribute('aria-label', atLive ? 'Live, watching the live edge' : 'Go to live');
    setIcon(bp, playing() ? 'pause' : 'play', playing() ? 'Pause' : 'Play');
    setIcon(bm, mu ? 'mute' : 'vol', mu ? 'Unmute' : 'Mute');
    vp.classList.toggle('paused', !playing());
    if (!playing()) { vp.classList.remove('idle'); clearTimeout(hideT) }
  }
  function tick() {
    if (!vp.isConnected) { clearInterval(poll); clearTimeout(hideT); vp.classList.remove('fs'); document.body.classList.remove('vpfs'); try { P && P.destroy() } catch (e) {} return }
    draw();
  }
  function native() { // YouTube's script didn't load or the player never started: give the embed YouTube's own controls
    clearInterval(poll); clearTimeout(hideT);
    const c = (o.src || '').match(/channel=(UC[\w-]{22})/), src = o.v ? ytEmbed(o.v, at, true) : c ? 'https://www.youtube-nocookie.com/embed/live_stream?channel=' + c[1] + '&' + ytQ(true) : f.src;
    vp.classList.remove('ctl', 'wait'); vp.querySelectorAll('.vptap,.vperr,.vpbar').forEach(x => x.remove()); delete vp._p; delete vp._key; delete vp._show; delete vp._fs; f.src = src;
  }
  const slow = setTimeout(() => { if (vp.isConnected && vp.classList.contains('wait')) native() }, 12000);
  ytApi().then(YT => {
    if (!vp.isConnected) return;
    P = new YT.Player(f, { events: {
      onReady: () => { clearTimeout(slow); vp.classList.remove('wait'); draw(); show(); poll = setInterval(tick, 250) },
      onStateChange: () => { draw(); show() },
      onError: e => { clearTimeout(slow); vp.classList.remove('wait'); const c = e && e.data;
        err.textContent = (c === 100 ? 'This video isn’t available any more.' : c === 101 || c === 150 ? 'The owner of this video doesn’t let it play outside YouTube.' : 'This video couldn’t be played.') + ' Try Open on YouTube.'; err.hidden = false }
    } });
  }).catch(() => { clearTimeout(slow); if (vp.isConnected) native() });
  // taps and gestures on the picture: one tap shows or hides the controls, a double tap skips 5 seconds (left third back, the rest forward;
  // keep tapping to keep skipping), and holding down plays at 2x until you let go. Touches are read from the finger itself (pointerdown and
  // pointerup), never from the browser's click: an iPhone may hold back or drop the click of a quick second tap, so a double tap was missed there.
  const tap = q('.vptap'), fx = q('.vpfx'), TAP_MS = 320;
  let fxT = 0, tapT = 0, second = false, moved = false, lastTouch = -1e9, chainUntil = 0, chainTo = 0, acc = 0, accDir = 0, held = false, holdT = 0, prevRate = 1, swallow = 0, dx = 0, dy = 0;
  function fxShow(txt, cls, ms) {
    clearTimeout(fxT); fx.className = 'vpfx'; void fx.offsetWidth; fx.textContent = txt; fx.className = 'vpfx on ' + cls;
    if (ms) fxT = setTimeout(() => { fx.className = 'vpfx' }, ms);
  }
  function skip(dir) {
    if (!P || !P.seekTo) return;
    let cur = 0, dur = 0; try { cur = P.getCurrentTime() || 0; dur = P.getDuration() || 0 } catch (e) { return }
    if (performance.now() < chainUntil) cur = chainTo; // the player reports the old time for a moment after a skip: quick skips add up from where the last one went
    const to = Math.max(0, dur > 1 ? Math.min(cur + dir * 5, dur) : cur + dir * 5); // never past the end, or the live edge
    vp._stopAt = o.end && to < o.end - 0.5 && to > (o.at || 0) - 30 ? o.end : 0; // skipping inside a clip still stops at its end
    chainTo = to; chainUntil = performance.now() + 550; acc = dir === accDir && fx.classList.contains('on') ? acc + 5 : 5; accDir = dir;
    if (dir > 0 && to - cur < 0.5 && live) { fxShow('Live', 'r', 700); return }
    P.seekTo(to, true); show(); setTimeout(draw, 150);
    fxShow((dir < 0 ? '−' : '+') + acc + 's', dir < 0 ? 'l' : 'r', 700);
  }
  function endHold() {
    clearTimeout(holdT); if (!held) return; held = false; vp.classList.remove('boost');
    try { P.setPlaybackRate(prevRate) } catch (e) {} fx.className = 'vpfx';
  }
  function oneTap() { if (vp.classList.contains('idle')) show(); else if (!playing()) togglePlay(); else { clearTimeout(hideT); vp.classList.add('idle') } }
  tap.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button || !e.isPrimary) return;
    dx = e.clientX; dy = e.clientY; moved = false; clearTimeout(holdT);
    if (e.pointerType !== 'mouse') { second = !!tapT; clearTimeout(tapT); tapT = 0 } // a second finger-down soon after the first tap
    holdT = setTimeout(() => {
      if (!P || !playing() || !P.setPlaybackRate) return;
      try { prevRate = P.getPlaybackRate() || 1; P.setPlaybackRate(2) } catch (e) { return }
      held = true; if (navigator.vibrate) try { navigator.vibrate(8) } catch (e) {}
      vp.classList.add('boost'); fxShow('2×', 'c');
    }, 400);
  });
  tap.addEventListener('pointermove', e => { if (!held && Math.hypot(e.clientX - dx, e.clientY - dy) > 12) { moved = true; clearTimeout(holdT) } });
  tap.addEventListener('pointercancel', () => { second = false; endHold() });
  tap.addEventListener('pointerup', e => {
    const was = held; if (was) swallow = performance.now() + 120; endHold();
    if (e.pointerType === 'mouse' || !e.isPrimary) return;
    const now = performance.now(), twice = second; second = false; lastTouch = now; if (was || moved) return;
    if (P && !vp.classList.contains('wait') && (twice || now < chainUntil)) { const r = tap.getBoundingClientRect(); skip(e.clientX - r.left < r.width / 3 ? -1 : 1); return }
    tapT = setTimeout(() => { tapT = 0; oneTap() }, TAP_MS); // not followed by a second tap: it was a single tap
  });
  tap.addEventListener('touchend', e => { if (e.cancelable) e.preventDefault() }, { passive: false }); // handled above: no click after it, and no double-tap zoom
  tap.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('visibilitychange', () => { if (document.hidden) endHold() });
  tap.addEventListener('click', e => { // a mouse click plays or pauses; the keyboard or a screen reader works like a single tap
    const now = performance.now(); if (now < swallow || now - lastTouch < 700) return; // the click that follows a 2x hold, or a touch
    if (e.pointerType === 'mouse') togglePlay(); else oneTap();
  });
  vp.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') show() });
  vp.addEventListener('focusin', e => { if (e.target.matches(':focus-visible')) show() });
  function togglePlay() { if (!P) return; if (playing()) P.pauseVideo(); else { if (st === 0) P.seekTo(0, true); P.playVideo() } st = playing() ? 2 : 1; draw(); show() }
  bp.addEventListener('click', togglePlay);
  bm.addEventListener('click', () => { if (!P) return; if (P.isMuted()) { P.unMute(); if (!P.getVolume()) P.setVolume(100) } else P.mute(); draw(); show() });
  lv.addEventListener('click', () => { if (!P) return; vp._stopAt = 0; P.seekTo(Math.max(P.getDuration() || 0, 1e7), true); P.playVideo(); show(); setTimeout(draw, 400) });
  rng.addEventListener('input', () => { drag = true; draw(); show() });
  rng.addEventListener('change', () => { vp._stopAt = 0; if (P) P.seekTo(+rng.value, true); drag = false; draw(); show() });
  rng.addEventListener('blur', () => { drag = false });
  // fullscreen: the player's box goes fullscreen (so these controls stay), landscape where the browser allows it. Browsers with no element
  // fullscreen (iPhone Safari) get the same box stretched over the screen instead.
  const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement;
  const isFs = () => fsEl() === vp || vp.classList.contains('fs');
  vp._fs = () => { const on = isFs(); setIcon(bf, on ? 'exit' : 'full', on ? 'Exit fullscreen' : 'Fullscreen'); if (!on) { try { screen.orientation.unlock() } catch (e) {} } show() };
  async function toggleFs() {
    if (isFs()) { vp.classList.remove('fs'); document.body.classList.remove('vpfs'); if (fsEl()) (document.exitFullscreen || document.webkitExitFullscreen).call(document); vp._fs(); return }
    const req = vp.requestFullscreen || vp.webkitRequestFullscreen;
    if (req) { try { await req.call(vp); try { await screen.orientation.lock('landscape') } catch (e) {} vp._fs(); return } catch (e) {} }
    $('#modal').scrollTop = 0; vp.classList.add('fs'); document.body.classList.add('vpfs'); vp._fs();
  }
  bf.addEventListener('click', toggleFs);
  if (bc) bc.addEventListener('click', async () => { if (isFs()) await toggleFs(); clipStart(vp) });
  vp._key = e => { // see the keydown listener below; true = used
    const k = e.key, onBtn = e.target.closest && e.target.closest('button:not(.vptap),a,summary,[role=button]');
    if (k === 'ArrowLeft' || k === 'ArrowRight') skip(k === 'ArrowLeft' ? -1 : 1);
    else if ((k === ' ' && !onBtn) || k === 'k') togglePlay();
    else if (k === 'm') bm.click();
    else if (k === 'f') toggleFs();
    else if (k === 'Escape' && vp.classList.contains('fs')) toggleFs();
    else return false;
    return true;
  };
}
// Keys for the player that is open (no need to click it first): left and right arrow skip 5 seconds, space or K plays and pauses, M mutes, F is fullscreen.
// They stay out of the way while you type or while a menu or a pop-up is open. Short video files (clips of a stream that is still live) get the arrows too.
document.addEventListener('keydown', e => {
  if (!mTeam || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || menuEl || $('#dlg')) return;
  const t = e.target; if (t.matches && t.matches('textarea,select,input:not([type=range]),[contenteditable]')) return;
  const vp = document.querySelector('#mbody .vp.ctl'), v = document.querySelector('#cplay video');
  if (vp && vp._key) { if (vp._key(e)) { e.preventDefault(); e.stopImmediatePropagation() } }
  else if (v && t !== v && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + (e.key === 'ArrowLeft' ? -5 : 5))) }
});
const W_MODES = { team: ['By team', 'Team number, e.g. 52111A', 'Find a match by team number'], match: ['By match', 'Match number, e.g. Q12 or 12', 'Find a match by match number'] };
function wFindHTML() {
  return `<div class="card wfind"><h2>Find a match</h2>
  <div class="seg" role="group" aria-label="Search by">${Object.entries(W_MODES).map(([k, x]) => `<button type="button" data-act="wfmode" data-v="${k}">${x[0]}</button>`).join('')}</div>
  <input id="wq" type="search" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="search"></div>`;
}
function wSyncFind() { // put the search box and its switch in step with W (when the mode or the text was changed by code)
  const q = $('#wq'); if (!q) return;
  document.querySelectorAll('#wfind .seg button').forEach(b => { const on = b.dataset.v === W.mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on) });
  const x = W_MODES[W.mode] || W_MODES.team; q.placeholder = x[1]; q.setAttribute('aria-label', x[2]);
  const v = W.mode === 'match' ? W.qm : W.qt; if (q.value !== v) q.value = v;
  W.sync = false;
}
function watchPaint() {
  const mb = $('#mbody'), e = evObj();
  if (!e || !playable(e)) { mb.innerHTML = `<div class="sheethead"><div class="grow"><h2>Livestream</h2></div><button data-act="close">Close</button></div><div class="card"><p class="mut">This event’s stream can’t be played here any more.</p></div>`; return }
  let box = $('#wplay');
  if (!box) {
    mb.innerHTML = `<div class="sheethead"><div class="grow"><h2>Livestream</h2><div class="mut">${esc(streamName(streamOf(e)))}${linksOf(e).length > 1 ? ' · ' + linksOf(e).length + ' streams' : ''}</div></div><button data-act="close">Close</button></div><div class="shl"><div class="wplay" id="wplay"></div>${KEYS}<div id="clipbox"></div></div><div class="shr"><div id="wpickbox"></div><div id="wfind"></div><div id="wrest"></div></div>`;
    box = $('#wplay'); W.sync = true; if (CL) clPaint();
  }
  if ((W.v || W.src) && !box.querySelector('iframe')) vpMount(box, { v: W.v, at: W.at, src: W.src, title: 'Event livestream' });
  const fd = $('#wfind'), has = vodsOf(e).length > 0; // searching only makes sense when Recon can skip to matches
  if (has && !fd.firstChild) { fd.innerHTML = wFindHTML(); W.sync = true } else if (!has && fd.firstChild) fd.innerHTML = '';
  if (has && W.sync) wSyncFind();
  wRest();
}
function wRest() {
  const rest = $('#wrest'), e = evObj(); if (!rest || !e) return;
  const pk = $('#wpickbox'), p = wPickHTML(e); if (pk && pk.dataset.h !== p) { pk.innerHTML = p; pk.dataset.h = p }
  const h = vWatchRest(e); if (rest.dataset.h !== h) { rest.innerHTML = h; rest.dataset.h = h }
}
// More than one stream (a video for each day, or one per division or field): pick which one plays. Searching for a match picks the right one by itself.
function wPickHTML(e) {
  const its = streamsOf(e); if (its.length < 2) return '';
  const cur = its.findIndex(i => i.v ? i.v === W.v : i.src === W.src), c = its[cur];
  return `<div class="card wpick"><h2>Streams</h2><div class="wchips" role="group" aria-label="Choose a stream">${its.map((i, n) => `<button type="button" class="chip ${n === cur ? 'on' : ''}" data-act="wpick" data-i="${n}" aria-pressed="${n === cur}">${esc(i.label)}<small>${i.live ? 'Live now' : esc(i.sub)}</small></button>`).join('')}</div>${c && (c.full || c.title) ? `<p class="mut hint">${esc([c.title, c.full].filter(Boolean).join(' · '))}</p>` : ''}</div>`;
}
function wPickGo(n) {
  const e = evObj(), it = e && streamsOf(e)[n], box = $('#wplay'); if (!it || !box) return;
  W.id = ''; W.note = '';
  if (it.v) { if (it.v === W.v && W.src === '') return; W.src = ''; if (box.querySelector('iframe')) wPlay(it.v, 0); else { W.v = it.v; W.at = 0; vpMount(box, { v: it.v, at: 0, title: 'Event livestream' }) } }
  else { W.v = ''; W.at = 0; W.src = it.src; vpMount(box, { src: it.src, title: 'Event livestream' }) }
  wRest();
}
function vWatchRest(e) {
  if (!vodsOf(e).length) { // nothing to skip to: the stream plays above, with the reason and a way out to the original
    const u = (W.src && (linksOf(e).find(x => (embedOf(x.u, e.ytchsrc === x.u ? e.ytch : '') || {}).src === W.src) || {}).u) || streamOf(e); // the link that's playing
    return `<div class="card"><p class="mut">${esc(W.note || noJump(e, u))}</p></div><div class="foot"><button data-act="wext" data-u="${esc(u)}">Open on ${esc(streamName(u).split(' ')[0])}</button></div>`;
  }
  const all = matches(), byTeam = W.mode !== 'match', q = (byTeam ? W.qt : W.qm).toUpperCase().replace(/[\s#]/g, '');
  const lab = m => m.label.toUpperCase().replace(/[\s#]/g, '');
  const isTeam = t => byTeam && !!q && t.toUpperCase().startsWith(q);
  const hit = !q ? [] : byTeam ? all.filter(m => m.red.concat(m.blue).some(t => isTeam(t))) : all.filter(m => lab(m).startsWith(q) || (/^\d/.test(q) && lab(m).replace(/^[A-Z]+/, '').startsWith(q)));
  if (!byTeam) hit.sort((a, b) => (lab(b) === q || lab(b) === 'Q' + q) - (lab(a) === q || lab(a) === 'Q' + q)); // an exact match first
  const shown = !q ? all.filter(m => vodAt(e, m)).slice(-8).reverse() : hit; // nothing typed: the latest matches in the stream
  const ok = shown.map(m => [m, vodAt(e, m)]), play = ok.filter(x => x[1]), missing = ok.length - play.length, rows = (byTeam ? play : ok).slice(0, 40);
  const tl = (arr, col) => `<span class="wt ${col}">${arr.map(t => isTeam(t) ? `<b>${esc(t)}</b>` : esc(t)).join(' ')}</span>`;
  const body = (m, j) => `<span class="num">${esc(m.label)}</span><span class="wteams">${tl(m.red, 'red')}${tl(m.blue, 'blue')}</span>${scored(m) ? `<span class="wsc"><span class="red">${m.rs}</span>–<span class="blue">${m.bs}</span></span>` : ''}<span class="wts mut">${j ? hms(j.at + LEAD) : 'Not in stream'}</span>`;
  const row = ([m, j]) => j ? `<button type="button" class="wrow ${W.id === m.id ? 'on' : ''}" data-act="wgo" data-id="${esc(m.id)}" aria-current="${W.id === m.id}">${body(m, j)}</button>` : `<div class="wrow off">${body(m, null)}</div>`;
  const tnum = byTeam && /^\d{1,5}[A-Z]?$/.test(q) ? q : '';
  let head;
  if (!q) head = rows.length ? 'Latest matches in the stream' : 'Matches show up here once they’ve been played.';
  else if (!rows.length) head = byTeam ? `No matches in this stream for ${esc(q)}.` : `No match “${esc(W.qm.trim())}” in this event.`;
  else head = byTeam ? `${play.length} ${play.length === 1 ? 'match' : 'matches'} with ${esc(q)}` : `${ok.length} ${ok.length === 1 ? 'match' : 'matches'} for “${esc(W.qm.trim())}”`;
  const more = (hit.length > 40 ? `<p class="mut hint">Showing the first 40. Type more to narrow it down.</p>` : '') + (byTeam && missing ? `<p class="mut hint">${missing} more ${missing === 1 ? 'match' : 'matches'} with ${esc(q)} ${missing === 1 ? 'hasn’t' : 'haven’t'} been played yet or ${missing === 1 ? 'isn’t' : 'aren’t'} in the stream.</p>` : '');
  return `<p class="mut hint whead" role="status">${head}</p>${rows.length ? `<div class="wlist">${rows.map(row).join('')}</div>` : ''}${more}
  <div class="foot">${tnum ? `<button data-act="tsopen" data-t="${esc(tnum)}">${esc(tnum)} at other events</button>` : ''}<button data-act="wyt">Open on YouTube</button></div>
  <p class="mut hint">Recon works out where each match is from when it started on VEX Events and when the stream went live on YouTube. If the stream dropped out partway through a day, matches after the gap can start a little late.</p>`;
}

// ---------- Clips ----------
// The scissors button in the livestream player saves a moment of the stream as a clip on a team: no video is recorded, Recon keeps which
// video it was and where it starts and ends, and replays that stretch in its own player. Clips are scouting notes (kind 'clip', ref = the
// team, one per team a clip is attached to), so they sync, work offline and show up on the team's page and scouting form.
const CLIP_MAX = 300, CLIP_LENS = [10, 20, 30, 60];
let CL = null; // the clip being made in the Livestream sheet: { v, s, e, label, teams, m (match id), extra (teams added by hand) }
let CP = { id: '', back: null, h: '' }; // the clip playing in its own sheet, and the sheet to return to
const clipMeta = n => n.auto ? ['Match ' + esc(n.matchLabel), Math.round(n.len) + ' s', n.by].join(' · ') : [n.matchLabel ? 'Match ' + esc(n.matchLabel) : '', hms(n.s) + '–' + hms(n.e) + ' (' + Math.round(n.e - n.s) + ' s)', esc(n.by || ''), when(n.ts)].filter(Boolean).join(' · ');
const clipRow = n => `<div class="clip"><button type="button" class="clipgo" data-act="clipplay" data-id="${esc(n.id)}" aria-label="Play clip: ${esc(n.label || 'Clip')}"><span class="ci">${IC_PLAY}</span><span class="grow"><b>${esc(n.label || 'Clip')}</b><span class="mut">${clipMeta(n)}</span></span></button><button type="button" class="d" data-act="delnote" data-id="${esc(n.id)}">Delete</button></div>`;
const clipsBody = num => { const cs = notes('clip', num); return (cs.length ? `<div class="cliplist">${cs.map(clipRow).join('')}</div>` : '<p class="mut">No clips yet. Tap the scissors in the livestream player to save a moment of a match here.</p>') + (JUMPER_ON && playable(evObj() || {}) ? `<div class="foot"><button class="pb" data-act="watch">${IC_PLAY}Open the livestream</button></div>` : '') };
// the match that was on at this point of the video (its start up to 12 minutes back), to offer its teams
function clipMatchAt(v, t) {
  const e = evObj(), vd = e && vodsOf(e).find(x => x.v === v); if (!vd) return null;
  const abs = vd.s + t * 1000; let best = null;
  for (const m of matches()) { const r = Date.parse(m.ran || ''); if (r && r <= abs + 60e3 && abs - r < 12 * 60e3 && (!best || r > best.r)) best = { m, r } }
  return best && best.m;
}
function clipStart(vp) {
  const P = vp._p && vp._p(); if (!P) return;
  let cur = 0, vd = {}; try { cur = P.getCurrentTime() || 0; vd = P.getVideoData() || {} } catch (e) { return }
  const v = vd.video_id || (vp.querySelector('iframe') || {}).dataset.v; if (!v) { toast('This stream can’t be clipped.'); return }
  const e = Math.max(Math.floor(cur), 1), m = clipMatchAt(v, cur), q = W.mode === 'team' ? W.qt.toUpperCase().trim() : '';
  CL = { v, s: Math.max(0, e - 20), e, label: '', teams: m && q && q !== US && (m.red.includes(q) || m.blue.includes(q)) ? [q] : [], m: m ? m.id : '', extra: [] };
  clPaint(); const b = $('#clipbox'), w = $('#wplay'); if (b && w) { b.style.scrollMarginTop = w.offsetHeight + 'px'; setTimeout(() => b.scrollIntoView({ block: 'start', behavior: reduced() ? 'instant' : 'smooth' }), 60) } // the player stays stuck to the top, so stop just below it
}
const clPlayer = () => { const vp = document.querySelector('#wplay .vp'); return vp && vp._p && vp._p() ? vp : null };
const clNow = () => { const vp = clPlayer(); try { return vp ? Math.floor(vp._p().getCurrentTime() || 0) : null } catch (e) { return null } };
function clPaint() {
  const box = $('#clipbox'); if (!box) return;
  if (!CL) { box.innerHTML = ''; return }
  const keep = $('#cll'); if (keep) CL.label = keep.value;
  const m = CL.m && S.matches.find(x => x.id === CL.m), near = m ? [...m.red, ...m.blue].filter(t => t !== US) : [], all = [...new Set([...near, ...CL.extra])];
  const ok = CL.e > CL.s && CL.e - CL.s <= CLIP_MAX && CL.teams.length, len = Math.round(CL.e - CL.s);
  const t = (k, l) => `<div class="clrow"><span class="lbl">${l}</span><b class="num">${hms(CL[k])}</b><span class="clbtn"><button type="button" data-act="clset" data-k="${k}" data-d="-5">−5 s</button><button type="button" data-act="clset" data-k="${k}" data-d="5">+5 s</button><button type="button" data-act="clnow" data-k="${k}">Now</button></span></div>`;
  box.innerHTML = `<div class="card clipcard"><div class="nhead"><h2>Save a clip</h2><button type="button" class="link" data-act="clcancel">Cancel</button></div>
  <p class="mut hint">Keeps this part of the stream for a team’s scouting page. Nothing is recorded, Recon just remembers where it is.</p>
  <div class="wchips cllens" role="group" aria-label="Clip length">${CLIP_LENS.map(n => `<button type="button" class="chip ${len === n ? 'on' : ''}" data-act="cllen" data-n="${n}" aria-pressed="${len === n}">Last ${n} s</button>`).join('')}</div>
  ${t('s', 'Starts')}${t('e', 'Ends')}
  <div class="clinfo mut" role="status">${CL.e <= CL.s ? 'The end has to be after the start.' : len > CLIP_MAX ? 'Clips can be up to 5 minutes long.' : `${len} seconds`}</div>
  <div class="ff"><div class="lbl">Team${m ? ' <span class="mut">in ' + esc(m.label) + '</span>' : ''}</div><div class="wchips" role="group" aria-label="Teams to attach the clip to">${all.map(n => { const isR = m && m.red.includes(n), on = CL.teams.includes(n); return `<button type="button" class="chip ${on ? 'on' : ''}" data-act="clteam" data-t="${esc(n)}" aria-pressed="${on}"><span class="${m && !on ? (isR ? 'cred' : 'cblue') : ''}">${esc(n)}</span></button>` }).join('')}</div>
    <div class="row clmore"><input id="clx" data-combo="teams" autocomplete="off" autocapitalize="characters" placeholder="${all.length ? 'Another team' : 'Team number'}" aria-label="Add a team"><button type="button" data-act="cladd">Add</button></div></div>
  <div class="ff"><label class="lbl" for="cll">What’s in it <span class="mut">(optional)</span></label><input id="cll" maxlength="80" autocomplete="off" placeholder="e.g. Skills run, scores 3 in a row" value="${esc(CL.label)}"></div>
  <div class="foot"><button type="button" data-act="clprev">Preview</button><button type="button" class="p" data-act="clsave" ${ok ? '' : 'disabled'}>Save clip</button></div>${!CL.teams.length ? '<p class="mut hint">Pick the team the clip is about to save it.</p>' : ''}</div>`;
}
function clipAct(a, b) {
  const vp = clPlayer(), cur = clNow();
  if (a === 'clcancel') { CL = null; clPaint(); return }
  if (!CL) return;
  if (a === 'cllen') { const n = +b.dataset.n, e = cur === null ? CL.e : Math.max(cur, 1); CL.e = e; CL.s = Math.max(0, e - n) }
  else if (a === 'clset') CL[b.dataset.k] = Math.max(0, CL[b.dataset.k] + (+b.dataset.d))
  else if (a === 'clnow') { if (cur === null) return; CL[b.dataset.k] = cur }
  else if (a === 'clteam') { const t = b.dataset.t; const keep = $('#cll'); if (keep) CL.label = keep.value; CL.teams = CL.teams.includes(t) ? CL.teams.filter(x => x !== t) : [...CL.teams, t] }
  else if (a === 'cladd') {
    const i = $('#clx'), t = norm(i ? i.value : ''); if (!t) return;
    if (t === US) { toast('Scouting and clips are turned off for our own team.'); return }
    if (!teams().some(x => x.number === t)) { toast(t + ' isn’t at this event.'); return }
    if (!CL.extra.includes(t)) CL.extra.push(t); if (!CL.teams.includes(t)) CL.teams.push(t);
  }
  else if (a === 'clprev') { if (vp) { vp._stopAt = CL.e; vp._p().seekTo(CL.s, true); vp._p().playVideo(); if (vp._show) vp._show() } return }
  else if (a === 'clsave') {
    const keep = $('#cll'); if (keep) CL.label = keep.value;
    if (CL.e <= CL.s || CL.e - CL.s > CLIP_MAX || !CL.teams.length) return;
    const m = CL.m && S.matches.find(x => x.id === CL.m), ts = Date.now(), me = name || 'Someone', label = CL.label.trim().slice(0, 80);
    CL.teams.forEach(t => put('notes', 'clip_' + ts.toString(36) + '_' + t.toLowerCase(), { eventId: ev, kind: 'clip', ref: t, refName: tName(t), v: CL.v, s: Math.round(CL.s), e: Math.round(CL.e), label, match: m ? m.id : '', matchLabel: m ? m.label : '', by: me, ts }));
    toast('Clip saved to ' + CL.teams.join(', ') + '.'); CL = null; clPaint(); return
  }
  clPaint();
}
// A saved clip, in its own sheet: the same player, started at the clip and paused at its end.
const clipNote = () => CP.auto || S.notes.find(n => n.id === CP.id && n.kind === 'clip');
function clipOpen(id) { CP = { id, back: mTeam && mTeam !== ':clip' ? mTeam : null, h: '' }; mTeam = ':clip'; render() }
function clipInfo(n) {
  if (!n) return `<div class="card"><p class="mut">This clip was deleted.</p></div>`;
  return `<div class="card clipinfo"><h2><span class="num">${esc(n.ref)}</span> ${esc(tName(n.ref))}</h2><p>${esc(n.label || 'Clip')}</p>${n.auto ? clipWatch(n) : ''}<p class="mut">${clipMeta(n)}</p>${n.ch ? '' : KEYS}
  <div class="foot"><button type="button" class="pb" data-act="clipagain">Replay clip</button>${n.v ? '<button type="button" data-act="clipyt">Open on YouTube</button>' : ''}${n.auto ? '' : '<button type="button" class="d" data-act="clipdel">Delete clip</button>'}</div></div>`;
}
// VEX TV (BoxCast) is played by its own embed, which starts at a given second once that day's stream has ended. A page can't drive it, so it plays on after the clip.
const vexTv = (ch, at) => `https://boxcast.tv/view-embed/${encodeURIComponent(ch)}?autoplay=1&startTime=${Math.max(1, Math.floor(at))}`;
const KEYS = '<p class="mut keys">Keys: ← and → skip 5 seconds, space plays and pauses, F is fullscreen.</p>'; // laptop layout only
const clipMount = (box, n) => vpMount(box, n.ch ? { src: vexTv(n.ch, n.s), title: 'Clip' } : { v: n.v, at: n.s, end: n.e, title: 'Clip' });
function clipWatch(n) { // which robot to watch: the stream shows the whole field
  const [c, w] = String(n.q || '').split('-'), a = auDoc('t_' + auId(n.ref)), k = a && (a.notes || []).find(x => x.m === n.matchLabel);
  return n.f || !w ? '' : `<p><b class="${c === 'Red' ? 'cred' : 'cblue'}">Watch ${esc(n.ref)}</b>: ${esc(c.toLowerCase())}, started ${esc(w)} wall${k && k.d ? '. ' + esc(k.d) : ''}</p>${n.ch ? `<p class="mut">The clip is the first ${Math.round(n.len)} seconds. The stream keeps playing after it.</p>` : ''}`;
}
function clipPaint() {
  const mb = $('#mbody'), n = clipNote(); let box = $('#cplay');
  if (!box) {
    mb.innerHTML = `<div class="sheethead"><div class="grow"><h2>Clip</h2><div class="mut" id="clsub"></div></div><button data-act="close">Close</button></div><div class="shl"><div class="wplay" id="cplay"></div></div><div class="shr"><div id="cinfo"></div></div>`;
    box = $('#cplay'); if (n && n.f) auVideo(box, n); else if (n) clipMount(box, n);
  }
  const h = clipInfo(n) + (n ? n.id : ''), ci = $('#cinfo'); if (CP.h !== h) { CP.h = h; ci.innerHTML = clipInfo(n); $('#clsub').textContent = n && n.auto ? 'Match ' + n.matchLabel : n ? (n.matchLabel ? 'Match ' + n.matchLabel + ' · ' : '') + hms(n.s) + '–' + hms(n.e) : '' }
}
function clipPlayAgain() {
  const fv = document.querySelector('#cplay video'); if (fv && CP.auto) { fv.currentTime = 0; fv.play().catch(() => {}); return }
  if (CP.auto && CP.auto.ch) { clipMount($('#cplay'), CP.auto); return }
  const n = clipNote(), vp = document.querySelector('#cplay .vp'), P = vp && vp._p && vp._p(); if (!n || !P) return;
  vp._stopAt = n.e; P.seekTo(n.s, true); P.playVideo(); if (vp._show) vp._show();
}

// ---------- Auto Scout ----------
// Our laptops watch every match and send notes, clips, briefs and a suggested top 10 (see functions/api, "Auto Scout"). The data is
// not part of the synced state: the summary loads with the event, a team's or match's notes when they are opened, and all of it again
// when the server says something new came in. What was opened stays on the phone, so it is still there with no signal.
const AU = lsJ('auto') || {}, AUC = {}; // AU: `${event}~${doc}` -> { d, v } ; AUC: clips on screen, by key
let auV = 0, auBusy = new Set(), auCat = '', auMore = false;
const AU_KINDS = [['auton', 'Autons'], ['scoring', 'Scoring'], ['toggle', 'Toggles'], ['defense', 'Defense'], ['highlight', 'Highlights'], ['fail', 'Fails']];
const auId = s => String(s).replace(/[^\w-]/g, '_');
function auStale() { render() } // docs with an older version reload the next time something on screen asks for them
function auDoc(id) {
  if (!ev || spec || !signedIn()) return null;
  const k = ev + '~' + id, c = AU[k];
  if ((!c || c.v !== auV) && !auBusy.has(k) && online) { auBusy.add(k); setTimeout(auFlush, 0) }
  return c ? c.d : null;
}
let auT = 0;
async function auFlush() {
  if (auT) return; auT = 1; const e0 = ev, ks = [...auBusy].filter(k => k.startsWith(e0 + '~')).slice(0, 10), v0 = auV;
  try {
    if (!ks.length) { auBusy.clear(); return }
    const r = await api('/auto/get', { eventId: e0, ids: ks.map(k => k.slice(e0.length + 1)) }); let ch = false;
    ks.forEach(k => { const d = r.docs[k.slice(e0.length + 1)] || null; if (JSON.stringify(d) !== JSON.stringify((AU[k] || {}).d || null)) ch = true; delete AU[k]; AU[k] = { d, v: v0 } });
    const all = Object.keys(AU); all.slice(0, Math.max(0, all.length - 60)).forEach(k => delete AU[k]); // newest 60 stay on the phone
    try { lsJ('auto', AU) } catch (e) { /* no room: it just isn't there offline */ }
    ks.forEach(k => auBusy.delete(k)); if (ch) render();
  } catch (e) { setTimeout(() => ks.forEach(k => auBusy.delete(k)), 8000) }
  finally { auT = 0; if (auBusy.size && online) setTimeout(auFlush, 200) }
}
function auMd(t) { // the notes use headings, bullets and **bold**, nothing else
  let h = '', ul = 0; const inl = s => esc(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  for (const l of String(t || '').split('\n')) {
    const b = l.match(/^(\s*)[-*] (.*)/), d = b ? (b[1].length > 1 ? 2 : 1) : 0;
    while (ul < d) { h += '<ul>'; ul++ } while (ul > d) { h += '</ul>'; ul-- }
    if (b) h += `<li>${inl(b[2])}</li>`; else { const x = l.match(/^#+ (.*)/); if (x) h += `<h4>${inl(x[1])}</h4>`; else if (l.trim()) h += `<p>${inl(l)}</p>` }
  }
  while (ul-- > 0) h += '</ul>';
  return `<div class="aumd">${h}</div>`;
}
const auClipsOf = num => { const d = auDoc('t_' + auId(num)); return (d && d.clips) || [] };
function auClipRow(c, key, withTeam) {
  AUC[key] = { auto: true, kind: 'clip', id: key, ref: c.t, f: c.v || c.ch ? '' : c.id, v: c.v || '', ch: c.ch || '', s: c.at || 0, e: (c.at || 0) + c.len, q: c.q || '', len: c.len, label: c.x.charAt(0).toUpperCase() + c.x.slice(1), matchLabel: c.m, by: 'Auto Scout' };
  const k = AU_KINDS.find(x => x[0] === c.k) || ['', 'Clip'];
  return `<div class="clip"><button type="button" class="clipgo" data-act="auclip" data-id="${esc(key)}" aria-label="Play clip: ${esc(c.x)}, match ${esc(c.m)}"><span class="ci">${IC_PLAY}</span><span class="grow"><b>${esc(AUC[key].label)}</b><span class="mut">${withTeam ? esc(c.t) + ' · ' : ''}Match ${esc(c.m)} · ${esc(k[1].replace(/s$/, ''))} · ${Math.round(c.len)} s</span></span></button></div>`;
}
function auClipList(cs, id, withTeam) {
  const ks = AU_KINDS.filter(k => cs.some(c => c.k === k[0])), cat = ks.some(k => k[0] === auCat) ? auCat : '', li = cs.filter(c => !cat || c.k === cat), max = auMore ? 200 : 8;
  return `<div class="wchips aucats" role="group" aria-label="Kind of clip">${[['', 'All'], ...ks].map(k => `<button type="button" class="chip ${cat === k[0] ? 'on' : ''}" data-act="aucat" data-v="${k[0]}" aria-pressed="${cat === k[0]}">${k[1]} ${k[0] ? cs.filter(c => c.k === k[0]).length : cs.length}</button>`).join('')}</div>
  <div class="cliplist aulist">${li.slice(0, max).map(c => auClipRow(c, id + ':' + cs.indexOf(c), withTeam)).join('')}</div>${li.length > max ? `<div class="foot"><button type="button" data-act="aumore">Show all ${li.length} clips</button></div>` : ''}`;
}
function auTeam(num) { // on a team's page: what our laptops wrote about it, newest match first, and its clips
  const d = auDoc('t_' + auId(num)); if (!d) return '';
  const ns = d.notes || [], one = (n, i) => `<details class="sub" id="d-au-${esc(auId(num + n.m))}" ${det('d-au-' + auId(num + n.m), !d.sum && i === 0)}><summary>${esc(n.m)} <span class="mut">with ${n.w.map(esc).join(', ')} against ${n.ag.map(esc).join(', ')}</span></summary>${n.ok ? '' : '<p class="mut">Probably this robot, not certain.</p>'}${n.d ? `<p class="mut">Looks like: ${esc(n.d)}</p>` : ''}${auMd(n.x)}</details>`;
  return (ns.length || d.sum ? fold('d-tauto', 'Auto Scout notes', (d.sum ? auMd(d.sum) : '') + ns.map(one).join(''), true, ns.length ? ns.length + (ns.length === 1 ? ' match watched' : ' matches watched') : '') : '')
    + (d.clips && d.clips.length ? fold('d-tauclips', 'Match clips', auClipList(d.clips, 't_' + num), true, String(d.clips.length)) : '');
}
function auMatch(m) { // in an opened match: what happened, robot by robot, with clips; the brief for our matches stays below it
  const sm = auDoc('sum'); if (!sm) return '';
  const br = (sm.briefs || []).includes(m.label) ? auDoc('b_' + auId(m.label)) : null, d = (sm.matches || []).includes(m.label) ? auDoc('m_' + auId(m.label)) : null; let h = '';
  if (d) h += `<details class="sub aubox" id="d-aum-${esc(m.id)}" ${det('d-aum-' + m.id, true)}><summary>What happened</summary>${auMd(d.story)}${d.auton ? `<p class="mut">Auton: ${esc(d.auton)}</p>` : ''}${d.tog ? `<p class="mut">Final Toggles: ${esc(d.tog)}</p>` : ''}
    ${(d.robots || []).map(r => `<details class="sub" id="d-aur-${esc(m.id + r.p)}" ${det('d-aur-' + m.id + r.p, false)}><summary><b class="${/^Red/.test(r.p) ? 'cred' : 'cblue'}">${esc(r.t || r.p)}</b>${r.t ? ` <span class="mut">${r.ok ? '' : 'probably, '}started ${esc(r.p.split('-')[1])} wall</span>` : ' <span class="mut">team not certain</span>'}</summary>${auMd(r.x)}</details>`).join('')}</details>
    ${d.clips && d.clips.length ? `<details class="sub aubox" id="d-auc-${esc(m.id)}" ${det('d-auc-' + m.id, false)}><summary>Clips <span class="mut">${d.clips.length}</span></summary>${auClipList(d.clips, 'm_' + m.id, true)}</details>` : ''}`;
  if (br) h += `<details class="sub aubox" id="d-aub-${esc(m.id)}" ${det('d-aub-' + m.id, !(sm.matches || []).includes(m.label))}><summary>Brief before this match</summary>${auMd(br.x.replace(/^# .*\n/, ''))}</details>`;
  return h && `<h3>Auto Scout</h3>${h}`;
}
function auPicks(mine) { // the suggestion is only read here; our own list below stays ours
  const sm = auDoc('sum'); if (!sm || !(sm.picks || []).length) return '';
  return `<div class="card aupicks"><h2>Suggested top ${sm.picks.length}</h2><p class="mut">Written by Auto Scout from the matches it watched${sm.picksAt ? ', ' + esc(when(sm.picksAt)) : ''}. It updates as more matches are watched. It never changes our own list.</p>${sm.picks.map((p, i) => `<div class="aupk" data-flip="s${esc(p.t)}"><details id="d-aup-${esc(p.t)}" ${det('d-aup-' + p.t, false)}><summary><span class="num aun">${i + 1}</span><span class="grow"><b class="num">${esc(p.t)}</b> ${esc(tName(p.t))}<small class="mut">${esc(p.r || '')}</small></span></summary>${auMd((p.why || []).map(w => '- ' + w).join('\n'))}<div class="foot"><button type="button" data-act="team" data-t="${esc(p.t)}">Open team</button></div></details>${mine.includes(p.t) ? '<span class="mut auon">On our list</span>' : `<button type="button" data-act="addpick" data-t="${esc(p.t)}">Add</button>`}</div>`).join('')}</div>`;
}
const auVids = new Map(); // clips already fetched (the newest 12), as blob addresses
async function auVideo(box, n) { // a robot clip: a small video file, fetched with our team code and played from the phone
  const k = ev + '|' + n.f, box1 = (t, r) => { box.innerHTML = `<div class="vp auv"><p class="mut" role="${r}">${esc(t)}</p></div>` }; box1('Loading the clip…', 'status');
  try {
    let u = auVids.get(k);
    if (!u) {
      let r; try { r = await fetch(API + '/auto/clip', { headers: { 'x-team': team, 'x-code': code, 'x-event': ev, 'x-clip': n.f } }) } catch (e) { throw new Error('No connection. This clip isn’t on your phone yet.') }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The clip could not be loaded.');
      const b = (r.headers.get('content-type') || '').startsWith('video') ? await r.blob() : new Blob([Uint8Array.from(atob(await r.text()), c => c.charCodeAt(0))], { type: 'video/mp4' });
      u = URL.createObjectURL(b); auVids.set(k, u); if (auVids.size > 12) { const o = auVids.keys().next().value; URL.revokeObjectURL(auVids.get(o)); auVids.delete(o) }
    }
    if (!box.isConnected) return;
    const v = document.createElement('video'); Object.assign(v, { controls: true, playsInline: true, muted: true, loop: true, autoplay: true, src: u }); v.setAttribute('aria-label', n.label);
    box.firstElementChild.replaceChildren(v); v.play().catch(() => {});
  } catch (e) { if (box.isConnected) box1(e.message, 'alert') }
}

// Team streams: type a team number and Recon finds every event it entered this season, each event's stream, and the team's matches
// in it. YouTube streams play here and jump straight to a match (like the Livestream sheet); Vimeo streams, or YouTube without the
// server's key, open VEX Match Jumper at that match. The server answers one event at a time, so the list fills in as it goes and
// waits whenever VEX Events asks it to slow down. Built once like the Livestream sheet so the video doesn't restart on a redraw.
let TS = { team: '', run: 0, busy: false, msg: '', err: '', info: null, evs: [], got: {}, yt: true, v: '', at: 0, src: '', note: '', on: '' };
const tsCard = () => !JUMPER_ON ? '' : `<div class="card"><h2>Team streams</h2><p class="mut">Type a team number to find every livestream of it playing this season, and jump straight to each of its matches.</p><div class="foot"><button class="pb" data-act="tsopen" data-t="">${IC_PLAY}Find a team’s streams</button></div></div>`;
// VEX Events names repeat the program and game ("… | VEX V5 Robotics Competition™ (HS): Override™ Tournament @ Venue"): keep the part people say
const tsName = n => String(n || '').replace(/VEX V5 Robotics Competition(™)?( -)?\s*(\((HS|MS|Blended|High School|Middle School)\))?:?/gi, ' ').replace(/[\w-]+™\s*(Tournament)?/g, ' ').replace(/\s*[|:]\s*(?=[|@(]|$)/g, ' ').replace(/^\s*[|:-]\s*|\s*[|:-]\s*$/g, '').replace(/\s{2,}/g, ' ').trim() || String(n || '');
const tsKind = u => /^(YouTube|Vimeo)/.test(streamName(u)) ? streamName(u).split(' ')[0] : u ? 'other' : '';
// An event with several streams: YouTube if any is (Recon can look through those), else Vimeo, else the first one's kind
const tsLinks = e => e.links && e.links.length ? e.links : e.link ? [{ u: e.link }] : [];
const tsKindOf = e => { const k = tsLinks(e).map(x => tsKind(x.u)); return k.includes('YouTube') ? 'YouTube' : k.includes('Vimeo') ? 'Vimeo' : k[0] || '' };
const tsEmbed = (e, ch, chl) => { for (const x of tsLinks(e)) { const m = embedOf(x.u, x.u === chl ? ch : ''); if (m) return m } return null }; // chl: the link the channel id is for
const tsStarted = e => Date.parse(String(e.start || '').slice(0, 10) + 'T00:00:00') <= Date.now() + 12 * 3600e3;
function tsOpen(num) {
  mTeam = ':streams'; render();
  if (num && (num !== TS.team || !TS.evs.length)) tsFind(num);
  else if (!num) setTimeout(() => { const i = $('#tsin'); if (i) { i.value = TS.team; i.focus() } }, 50);
}
const tsDraw = () => { if (mTeam === ':streams') tsPaint() };
async function tsCall(run, body) { // asks again after any wait VEX Events gives; null if a newer search took over
  for (;;) {
    const d = await api('/streams', body); if (run !== TS.run) return null;
    if (!d.wait) return d;
    for (let w = Math.ceil(d.wait) + 1; w > 0; w--) { if (run !== TS.run) return null; TS.msg = `VEX Events is busy, carrying on in ${w}s…`; tsDraw(); await new Promise(r => setTimeout(r, 1000)) }
  }
}
async function tsFind(num, force) {
  const run = ++TS.run;
  TS = { ...TS, team: num, run, busy: true, msg: 'Finding ' + num + '’s events…', err: '', info: null, evs: [], got: {}, on: '' };
  const i = $('#tsin'); if (i) i.value = num;
  tsDraw();
  try {
    const d = await tsCall(run, { team: num, force: !!force }); if (!d) return;
    TS.info = d.team; TS.evs = d.events || []; TS.yt = d.yt !== false;
    const todo = TS.evs.filter(e => tsStarted(e) && /^(YouTube|Vimeo)$/.test(tsKindOf(e)));
    for (const e of todo) TS.got[e.sku] = { wait: true };
    for (let k = 0; k < todo.length; k++) {
      const e = todo[k]; TS.msg = `Looking through ${todo.length === 1 ? 'the event' : 'event ' + (k + 1) + ' of ' + todo.length}…`; tsDraw();
      try { const g = await tsCall(run, { team: num, sku: e.sku }); if (!g) return; TS.got[e.sku] = g }
      catch (err) { if (run !== TS.run) return; TS.got[e.sku] = { err: err.message || 'Couldn’t load this event' } }
    }
  } catch (err) { if (run !== TS.run) return; TS.err = err.message || 'Couldn’t reach Recon. Check your connection and try again.' }
  if (run !== TS.run) return;
  TS.busy = false; TS.msg = ''; tsDraw();
}
function tsGo(sku, mid) {
  const e = TS.evs.find(x => x.sku === sku), g = TS.got[sku], m = g && g.matches && g.matches.find(x => String(x.mid) === String(mid)); if (!e || !m) return;
  const j = vodIn(g.vods, m.ran, m, g.links);
  TS.on = sku + ':' + mid;
  if (j) { TS.v = j.v; TS.at = j.at; TS.src = ''; TS.note = ''; const f = document.querySelector('#tsplay iframe'); if (f) ytSeek(f, j.v, j.at) }
  else { // no way to skip to the match: play the event's stream from the live point, with a note
    const em = tsEmbed(e, g.ch, g.chl); if (!em) { openOut(e.link); return }
    TS.v = em.v || ''; TS.at = 0; TS.src = em.src || ''; TS.note = `${m.label} started${tOf(m.ran) ? ' at ' + tOf(m.ran) : ''}. Recon can’t skip to it in this stream, so it plays from the live point instead.`;
    const box = $('#tsplay'); if (box && box.querySelector('iframe')) vpMount(box, { v: TS.v, at: 0, src: TS.src, title: 'Team livestream' })
  }
  tsPaint();
}
function tsPaint() {
  const mb = $('#mbody');
  let box = $('#tsplay');
  if (!box) {
    mb.innerHTML = `<div class="sheethead"><div class="grow"><h2>Team streams</h2><div class="mut">Every stream of a team playing this season</div></div><button data-act="close">Close</button></div>
    <div class="shr"><div class="card tsfind"><div class="row"><input id="tsin" value="${esc(TS.team)}" placeholder="Team number e.g. 52111A" aria-label="Team number" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="search"><button class="p" data-act="tsfind">Find</button></div></div></div>
    <div class="shl"><div class="wplay" id="tsplay" hidden></div></div><div class="shr"><div id="tsrest"></div></div>`;
    box = $('#tsplay');
  }
  if ((TS.v || TS.src) && !box.querySelector('iframe')) { box.hidden = false; vpMount(box, { v: TS.v, at: TS.at, src: TS.src, title: 'Team livestream' }) }
  const rest = $('#tsrest'), h = vTsRest();
  if (rest.dataset.h !== h) { rest.innerHTML = h; rest.dataset.h = h }
}
function vTsRest() {
  const tm = TS.team, st = TS.msg ? `<p class="mut hint tsmsg" role="status">${esc(TS.msg)}</p>` : '';
  if (TS.err) return `<div class="card"><p class="err">${esc(TS.err)}</p></div>`;
  if (!TS.info) return TS.busy ? st : `<p class="mut hint">Recon looks up every event the team entered this season on VEX Events, finds each event’s livestream, and lists the team’s matches. YouTube streams play right here and skip straight to the match.</p>`;
  const evs = TS.evs, withStream = evs.filter(e => e.link), none = evs.filter(e => !e.link);
  const tl = (arr, col) => `<span class="wt ${col}">${arr.map(t => t === tm ? `<b>${esc(t)}</b>` : esc(t)).join(' ')}</span>`;
  const when = e => ebDates(e.start, e.end);
  const evCard = e => {
    const g = TS.got[e.sku], kind = tsKindOf(e), src = esc(streamName(e.link)) + (tsLinks(e).length > 1 ? ' +' + (tsLinks(e).length - 1) + ' more' : '') + (e.own ? ' · added by your team' : ''), id = 'd-ts-' + e.sku;
    const page = `<button class="pb" data-act="tsout" data-u="${esc(e.link)}">${IC_PLAY}Open stream</button>`;
    let body = '', sub = '', open = false;
    if (!tsStarted(e)) { sub = 'Coming up'; body = `<p class="mut">Starts ${esc(when(e))}. Its matches show up here once they’ve been played.</p><div class="foot">${page}</div>` }
    else if (kind === 'other') { sub = src; body = `<p class="mut">Recon can only jump to matches in YouTube and Vimeo streams.</p><div class="foot">${page}</div>` }
    else if (!g || g.wait) { sub = 'Looking…'; body = '<p class="mut">Finding the matches…</p>' }
    else if (g.err) { sub = 'Couldn’t load'; body = `<p class="err">${esc(g.err)}</p><div class="foot">${page}</div>` }
    else {
      const ms = g.matches || [], played = ms.filter(m => m.ran || m.rs != null), rows = played.map(m => [m, vodIn(g.vods, m.ran, m, g.links)]);
      const ours = rows.filter(x => x[1]).length, plain = !!tsEmbed(e, g.ch, g.chl) && !ours, anyPlay = !!tsEmbed(e, g.ch, g.chl); // plain: it plays here but Recon can't skip to the matches
      const left = ms.length - played.length;
      sub = played.length ? played.length + (played.length === 1 ? ' match' : ' matches') : 'No matches';
      open = played.length > 0;
      const row = ([m, j]) => j || anyPlay ? `<button type="button" class="wrow ${TS.on === e.sku + ':' + m.mid ? 'on' : ''}" data-act="tsgo" data-sku="${esc(e.sku)}" data-mid="${esc(String(m.mid))}"><span class="num">${esc(m.label)}</span><span class="wteams">${tl(m.red, 'red')}${tl(m.blue, 'blue')}</span>${m.rs != null ? `<span class="wsc"><span class="red">${m.rs}</span>–<span class="blue">${m.bs}</span></span>` : ''}<span class="wts mut">${j ? hms(j.at + LEAD) : 'Play'}</span></button>`
        : `<div class="wrow off"><span class="num">${esc(m.label)}</span><span class="wteams">${tl(m.red, 'red')}${tl(m.blue, 'blue')}</span>${m.rs != null ? `<span class="wsc"><span class="red">${m.rs}</span>–<span class="blue">${m.bs}</span></span>` : ''}<span class="wts mut">Not in stream</span></div>`;
      const note = !played.length ? `<p class="mut">${ms.length ? 'None of its matches have been played yet.' : 'VEX Events has no matches for ' + esc(tm) + ' here (a skills-only entry, or the schedule isn’t out yet).'}</p>`
        : plain ? `<p class="mut hint">Tapping a match plays the stream here from the live point. ${esc(kind === 'Vimeo' ? 'Vimeo doesn’t say when a stream started, so Recon can’t skip to a match.' : 'Skipping to a match isn’t available for these streams yet.')}</p>`
        : !ours ? '<p class="mut hint">Recon couldn’t find these matches in the stream’s YouTube videos. The stream may have been a different channel, or the videos were taken down.</p>'
        : ours < played.length ? `<p class="mut hint">${played.length - ours} of these ${played.length - ours === 1 ? 'isn’t' : 'aren’t'} in the stream’s videos (a gap in the stream, or another field’s stream).</p>` : '';
      body = `${played.length ? `<div class="wlist">${rows.map(row).join('')}</div>` : ''}${note}${left && played.length ? `<p class="mut hint">${left} more ${left === 1 ? 'hasn’t' : 'haven’t'} been played yet.</p>` : ''}<div class="foot">${page}</div>`;
    }
    return `<details class="card fold tsev" id="${id}" ${det(id, open)}><summary><div class="grow"><h2 title="${esc(e.name)}">${esc(tsName(e.name))}</h2><div class="mut tsmeta">${esc(when(e))} · ${src}</div></div>${sub ? `<span class="mut fsub">${esc(sub)}</span>` : ''}</summary>${body}</details>`;
  };
  const head = `<div class="tshead"><span class="num">${esc(TS.info.number)}</span> <b>${esc(TS.info.name)}</b>${TS.info.org ? `<span class="mut"> · ${esc(TS.info.org)}</span>` : ''}</div>`;
  if (!evs.length) return head + st + `<div class="card"><p class="mut">${esc(tm)} hasn’t entered any VEX V5 events this season.</p></div>`;
  const noneCard = none.length ? `<details class="card fold" id="d-ts-none" ${det('d-ts-none', !withStream.length)}><summary><h2>No stream found</h2><span class="mut fsub">${none.length} ${none.length === 1 ? 'event' : 'events'}</span></summary>
    <p class="mut">VEX Events doesn’t list a stream for ${none.length === 1 ? 'this event' : 'these events'}. VEX Match Jumper (an outside site by RoboSTEM) keeps its own list of some events’ streams, so it may have one.</p>
    <div class="list">${none.map(e => `<div class="trow tsnone"><div class="grow"><div title="${esc(e.name)}">${esc(tsName(e.name))}</div><div class="mut">${esc(when(e))}</div></div><button data-act="tsout" data-u="${esc(jumperLink(e.sku, tm))}" aria-label="Try ${esc(e.name)} on VEX Match Jumper, an outside site">Jumper ↗</button></div>`).join('')}</div></details>` : '';
  const ytNote = !TS.yt && withStream.some(e => tsKindOf(e) === 'YouTube') ? '<p class="mut hint">Skipping to a match in a YouTube stream isn’t set up on this Recon server yet, so matches play from the live point.</p>' : '';
  const playNote = TS.note && TS.on ? `<p class="mut hint tsmsg" role="status">${esc(TS.note)}</p>` : '';
  return head + st + playNote + ytNote + withStream.map(evCard).join('') + noneCard + `<p class="mut hint">Streams come from the VEX Events Webcasts page. Recon works out where each match is from when it started on VEX Events and when the stream went live.</p>`;
}

function vEvent() {
  const e = evObj();
  let h = name || spec ? '' : whoCard('Who are you?', 'Your name goes on your notes and scouting.');
  if (e) h += vHome();
  const me = name ? `<p class="mut meta">Scouting as <b>${esc(name)}</b> · <button class="link" data-act="setname" data-v="">Change</button></p>` : '';
  if (!e && spec) return h + `<div class="card"><h2>No event yet</h2><p class="mut">Team ${esc(US)} hasn’t added an event to Recon yet. It shows up here as soon as they do.</p></div>` + vWatch();
  if (!e) return h + `<div class="card"><h2>Pick your event</h2>${me}${S.events.length ? '<p class="mut">Choose one of your events from the bar at the top, or add another here.</p>' : ''}<h3>Find your event</h3><p class="mut">Pulls in the teams, matches and rankings, and keeps them up to date.</p>${ebHTML()}<h3>Or paste an event code or link</h3>${importForm('')}<h3>Or create one by hand</h3>${manualForm()}</div>` + settingsCard();
  h += segBar([['list', 'Teams'], ['rank', 'Rankings'], ['skills', 'Skills'], ['more', 'More']], tv, 'tview');
  return h + ({ list: vTeamList, rank: vRank, skills: vSkills, more: vMore })[tv]();
}
const importForm = sku => `<div class="row"><input id="sku" value="${esc(sku)}" placeholder="Event code or link, e.g. RE-V5RC-26-5068" aria-label="Event code or link" autocapitalize="characters" autocomplete="off" spellcheck="false"><button class="p" data-act="import">Import</button></div><p class="mut" id="impmsg"></p>`;
const manualForm = () => `<div class="row"><input id="newev" placeholder="Event name" aria-label="Event name"><button data-act="addev">Create</button></div>`;

// More: everything that isn't a table – alliance requests, event notes, other events, settings.
const vWatch = () => `<div class="card"><h2>Spectator mode</h2><p class="mut meta">You’re watching <b>${esc(US)}</b> ${esc(teamInfo.name || '')}. It’s view-only: matches, rankings, OPR and skills from VEX Events. The team’s scouting notes and picklist aren’t shared.</p>${installRow()}<div class="foot"><span class="grow"></span><button data-act="unwatch">Stop watching</button></div></div>
  <p class="mut fine quiet"><button class="link" data-act="about">About Recon</button> · <button class="link" data-act="changes">What’s new</button></p>`;
function vMore() {
  const e = evObj(), sku = skuOf(e);
  if (spec) return vWatch() + timeCard() + tsCard();
  return lapWrap('two', `<div class="card"><h2>Event notes</h2>${noteBox('event', '', '', 'Anything about this event…')}</div>
  <details class="card" id="d-more" ${det('d-more', false)}><summary><h2>Add another event</h2></summary><h3>Find an event</h3>${ebHTML()}<h3>Or paste an event code or link</h3>${importForm('')}<h3>Or create one by hand</h3>${manualForm()}</details>
  ${streamFold(e, sku)}
  ${tsCard()}
  ${sku ? '' : `<details class="card" id="d-link" ${det('d-link', false)}><summary><h2>Event link</h2></summary><input id="evlink" value="${esc(e.link || '')}" placeholder="Paste the VEX event link here" aria-label="Event link"></details>`}
  ${timeCard()}
  ${settingsCard()}`) + `
  <p class="mut fine quiet"><button class="link" data-act="about">About Recon</button> · <button class="link" data-act="changes">What’s new</button></p>
  <div class="foot"><button class="d" data-act="delev">Delete this event and all its notes</button></div>`;
}

// More → Livestream. The team can add several streams (a link each, with an optional label such as "Day 2"); they replace the ones VEX Events lists.
const srow = (x, n) => `<div class="strow"><input class="slink" type="url" inputmode="url" value="${esc(x.u)}" placeholder="YouTube, Twitch or other stream link" aria-label="Stream link ${n}" autocomplete="off" spellcheck="false"><input class="slab" value="${esc(x.l)}" maxlength="30" placeholder="Label, e.g. Day 2" aria-label="Label for stream ${n}" autocomplete="off"><button type="button" class="ib sdel" data-act="streamdel" aria-label="Remove stream ${n}">${IC_X}</button></div>`;
function streamFold(e, sku) {
  if (!JUMPER_ON) return '';
  const listed = listedOf(e), mine = ownOf(e), now = linksOf(e);
  const said = listed.length ? `<p class="mut">VEX Events lists ${listed.length === 1 ? 'this stream' : listed.length + ' streams for this event'}: ${listed.map(x => `<a href="${esc(x.u)}" target="_blank" rel="noopener">${esc(streamName(x.u))}</a>`).join(', ')}. ${mine.length ? '' : 'Add your own links below to show those instead.'}</p>`
    : sku ? '<p class="mut">VEX Events doesn’t list a stream for this event yet (Recon checks every 15 minutes). If you know where it’s streamed, paste the link and everyone on the team, and spectators, get a Watch livestream button on the Event home.</p>'
    : '<p class="mut">Paste the link to the event’s stream and everyone on the team, and spectators, get a Watch livestream button on the Event home.</p>';
  const rows = (mine.length ? mine : [{ u: '', l: '' }]);
  return `<details class="card fold" id="d-stream" ${det('d-stream', false)}><summary><h2>Livestream</h2>${now.length ? `<span class="mut fsub">${esc(streamName(now[0].u))}${now.length > 1 ? ' +' + (now.length - 1) : ''}</span>` : ''}</summary>${said}
  <p class="mut hint">Some events stream a different video each day, or one per field. Add a link for each and label them if you like. Recon picks the right one for each match by when it was played.</p>
  <div id="srows">${rows.map((x, i) => srow(x, i + 1)).join('')}</div>
  <div class="foot">${!mine.length && listed.length ? '<button type="button" data-act="streamcopy">Start from the VEX Events links</button>' : ''}<button type="button" data-act="streamadd" ${rows.length >= MAXL ? 'disabled' : ''}>Add another stream</button></div>
  <p class="mut hint" id="streammsg" role="status">${mine.length && listed.length ? 'Showing your links instead of the VEX Events ones. Remove them all to go back.' : ''}</p></details>`;
}
// Read the rows in the box back into the event: blank rows are ignored, links that aren't web addresses are flagged and left out.
let streamT;
function streamSave(now) {
  clearTimeout(streamT);
  const go = () => {
    const id = ev, msg = $('#streammsg'), rows = [...document.querySelectorAll('#srows .strow')]; let bad = 0;
    const list = cleanLinks(rows.map(r => { const u = r.querySelector('.slink').value.trim(), ok = !u || webUrl(u); if (!ok) bad++; r.querySelector('.slink').setAttribute('aria-invalid', !ok); return { u, l: r.querySelector('.slab').value } }));
    upd('events', id, { streams: list, stream: list.length ? list[0].u : '' });
    if (msg) msg.textContent = bad ? 'That doesn’t look like a link. It should start with https://' : list.length ? 'Saved. The Watch livestream button on the Event home ' + (list.length > 1 ? 'uses these ' + list.length + ' streams.' : 'uses this link.') : 'Cleared.';
  };
  if (now) go(); else streamT = setTimeout(go, 600);
}

// Teams: search + one row per team with the numbers people ask about most (rank, skills, OPR).
function vTeamList() {
  const ts = teams(), q = tq.toLowerCase(), st = stats();
  return `<input id="tsearch" type="search" value="${esc(tq)}" placeholder="Search teams by number, name or school…" aria-label="Search teams">
  <div class="card list" id="tl2">${ts.map(t => {
    const n = notes('scout', t.number).length + notes('team', t.number).length, hay = (t.number + t.name + t.school).toLowerCase();
    const r = st.by.get(t.number), k = skillOf(t.number, 'season');
    const bits = [r && r.rank != null ? 'Rank ' + r.rank : '', k && k.c != null ? 'Skills ' + fmt(k.c) + ' (D ' + fmt(k.d) + ' · A ' + fmt(k.p) + ')' : '', r && r.opr != null ? 'OPR ' + f1(r.opr) : ''].filter(Boolean);
    return `<div class="trow ${t.number === US ? 'us' : ''}" data-act="team" data-t="${t.number}" data-q="${esc(hay)}" ${q && !hay.includes(q) ? 'style="display:none"' : ''}><span class="num">${t.number}</span><div class="grow"><div>${esc(t.name)}</div><div class="mut">${esc(t.school)}${n ? ' · ' + n + (n === 1 ? ' note' : ' notes') : ''}</div>${bits.length ? `<div class="mut tstat">${bits.join(' · ')}</div>` : ''}</div>${r && (r.opr != null || r.rank != null) ? `<span class="rv"><i class="rdot ${r.rank == null ? '' : r.rank / ts.length <= .34 ? 'g' : r.rank / ts.length <= .67 ? 'y' : 'r'}"></i>${r.opr != null ? f1(r.opr) : '#' + r.rank}</span>` : '<span class="chev" aria-hidden="true">›</span>'}</div>` }).join('') || empty('No teams yet.')}</div>
  ${spec ? '' : `<details class="card" id="d-addteam" ${det('d-addteam', !ts.length)}><summary><h2>Add a team manually</h2></summary><div class="row"><input id="t_n" placeholder="Number e.g. 52111A" aria-label="Team number"><input id="t_name" placeholder="Team name" aria-label="Team name"><input id="t_s" placeholder="School" aria-label="School"><button class="p" data-act="addteam">Add</button></div></details>`}`;
}

// Rankings. Four layouts to try (the Layout row is temporary, so the best one can be kept): "vex" = like the VEX Events app, "compact" = dense text
// lines, "table" = one row per team with every number, "bars" = the numbers as small bars you can compare at a glance.
let rkv = ls('rkv');
// people pick a layout once, so it sits behind a small button in the card's corner (remembered on this device)
const RK_LAYOUTS = [['vex', 'Cards (like VEX Events)'], ['compact', 'Compact'], ['table', 'Table'], ['bars', 'Bars']];
const IC_LAYOUT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="8" cy="18" r="2"/></svg>';
function vRank() {
  const st = stats(), rows = [...st.by.entries()].map(([team, r]) => ({ ...r, team }));
  if (!rows.length) return '<div class="card"><h2>Rankings</h2><p class="mut">No qualification matches have been scored yet. Rankings and OPR show up here once they are.</p></div>';
  const by = ['rank', 'opr', 'dpr', 'ccwm'].includes(rks) ? rks : 'rank', view = ['vex', 'compact', 'table', 'bars'].includes(rkv) ? rkv : lap ? 'table' : 'vex';
  const cmp = { rank: (a, b) => (a.div || 0) - (b.div || 0) || a.rank - b.rank, opr: (a, b) => (b.opr ?? -1e9) - (a.opr ?? -1e9), dpr: (a, b) => (a.dpr ?? 1e9) - (b.dpr ?? 1e9), ccwm: (a, b) => (b.ccwm ?? -1e9) - (a.ccwm ?? -1e9) }[by];
  rows.sort(cmp);
  const rk = r => (st.multiDiv ? 'D' + r.div + '·' : '') + (r.rank ?? '–'), nm = r => esc(tName(r.team));
  const open = (r, cls_) => `<div class="${cls_} ${r.team === US ? 'us' : ''}" data-act="team" data-t="${esc(r.team)}" data-flip="${esc(r.team)}" role="button" tabindex="0">`;
  const stat = (v, l) => `<span><b>${v}</b> ${l}</span>`;
  let list;
  if (view === 'vex') list = `<div class="rklist">${rows.map(r => `${open(r, 'rkrow')}
    <div class="rkname"><b class="num">${esc(r.team)}</b><span>${nm(r)}</span></div>
    <div class="rkrank"><b>${rk(r)}</b><small>(${rec(r)})</small></div>
    <div class="rkstats">${stat(r.wp ?? '–', 'WP')}${stat(r.ap ?? '–', 'AP')}${stat(r.sp ?? '–', 'SP')}${stat(f1(r.opr), 'OPR')}${stat(f1(r.dpr), 'DPR')}${stat(sgn(r.ccwm), 'CCWM')}</div></div>`).join('')}</div>`;
  else if (view === 'compact') list = `<div class="rklist">${rows.map(r => `${open(r, 'rkc')}<span class="rkbadge">${rk(r)}</span><div class="rkcm">
    <div class="rkc1"><b class="num">${esc(r.team)}</b><span class="nm">${nm(r)}</span><span class="wp"><b>${r.wp ?? '–'}</b> WP</span></div>
    <div class="rkc2">${rec(r)} · <b>${r.ap ?? '–'}</b> AP · <b>${r.sp ?? '–'}</b> SP</div>
    <div class="rkc3"><b>${f1(r.opr)}</b> OPR · <b>${f1(r.dpr)}</b> DPR · <b>${sgn(r.ccwm)}</b> CCWM</div></div></div>`).join('')}</div>`;
  else if (view === 'table') list = `<div class="tblwrap"><table class="rk rkt"><thead><tr><th>#</th><th>Team</th><th>W-L-T</th><th>WP</th><th>AP</th><th>SP</th><th>OPR</th><th>DPR</th><th>CCWM</th></tr></thead><tbody>${rows.map(r => `<tr class="${r.team === US ? 'us' : ''}" data-act="team" data-t="${esc(r.team)}" data-flip="${esc(r.team)}" role="button" tabindex="0"><td>${rk(r)}</td><td><b>${esc(r.team)}</b></td><td>${rec(r)}</td><td>${r.wp ?? '–'}</td><td>${r.ap ?? '–'}</td><td>${r.sp ?? '–'}</td><td>${f1(r.opr)}</td><td>${f1(r.dpr)}</td><td>${sgn(r.ccwm)}</td></tr>`).join('')}</tbody></table></div>`;
  else {
    const mx = k => Math.max(1, ...rows.map(r => Math.abs(r[k] ?? 0))), mo = mx('opr'), md = mx('dpr'), mc = mx('ccwm');
    const bar = (label, v, txt, frac, kind) => `<div class="bar"><span class="bl">${label}</span><span class="bt ${kind || ''}"><i style="${kind === 'dual' ? (v >= 0 ? `left:50%;width:${Math.min(50, Math.abs(frac) * 50)}%` : `right:50%;width:${Math.min(50, Math.abs(frac) * 50)}%`) : `width:${Math.max(2, Math.min(100, frac * 100))}%`}" class="${kind === 'dual' ? (v >= 0 ? 'pos' : 'neg') : ''}"></i></span><b class="bv">${txt}</b></div>`;
    list = `<div class="rklist">${rows.map(r => `${open(r, 'rkb')}<span class="rkbadge">${rk(r)}</span><div class="rkcm">
      <div class="rkc1"><b class="num">${esc(r.team)}</b><span class="nm">${nm(r)}</span></div>
      <div class="rkc2">${rec(r)} · <b>${r.wp ?? '–'}</b> WP · <b>${r.ap ?? '–'}</b> AP · <b>${r.sp ?? '–'}</b> SP</div>
      <div class="bars">${bar('OPR', r.opr, f1(r.opr), Math.max(0, r.opr ?? 0) / mo)}${bar('DPR', r.dpr, f1(r.dpr), Math.max(0, r.dpr ?? 0) / md, 'low')}${bar('CCWM', r.ccwm ?? 0, sgn(r.ccwm), (r.ccwm ?? 0) / mc, 'dual')}</div></div></div>`).join('')}</div>`;
  }
  return `<div class="card rkcard"><div class="nhead"><h2>Rankings</h2><button type="button" class="ib sm" data-act="rklayout" aria-haspopup="listbox" aria-expanded="false" aria-label="Layout: ${esc(RK_LAYOUTS.find(x => x[0] === view)[1])}" title="Layout">${IC_LAYOUT}</button></div><p class="mut">${st.official ? 'Official rankings from VEX Events.' : 'Calculated from qualification scores (win points, then OPR). Official rankings replace these once VEX Events has them.'} Sort by:</p>
  ${segBar([['rank', 'Rank'], ['opr', 'OPR'], ['dpr', 'DPR'], ['ccwm', 'CCWM']], by, 'rksort')}
  ${list}
  <p class="mut"><b>WP</b> win points (2 for a win, 1 for a tie). <b>AP</b> autonomous points, the first tiebreaker. <b>SP</b> strength of schedule points, the next tiebreaker: the losing alliance’s score in each of the team’s matches, added up. ${st.official ? '' : 'AP and SP only show once VEX Events has official rankings. '}<b>OPR</b> ≈ points a team adds to its alliance, <b>DPR</b> ≈ points the other alliance scores against it (lower is better), <b>CCWM</b> = OPR − DPR. Average and high score are on each team’s page.</p></div>`;
}

// Skills: highest / average driver and autonomous (programming) scores for every team, like the VEX app.
function vSkills() {
  const e = evObj(), d = stDoc(), liveSk = evSkills().length > 0, scp = d ? sks : 'event', off = S.rankings.find(r => r.eventId === ev);
  const upd = e.reid ? `<span class="stmsg mut">${statsBusy ? 'Loading season stats…' : ''}</span>` : '';
  const refresh = e.reid && !spec ? `<button data-act="refstats" ${statsBusy ? 'disabled' : ''}>${d ? 'Refresh' : 'Load season stats'}</button>` : '';
  if (!e.reid) return '<div class="card"><h2>Skills</h2><p class="mut">Skills scores and season records come from VEX Events, so they need an event imported with its event code (Event tab → More → Import).</p></div>';
  if (!d && !liveSk) return `<div class="card"><h2>Skills</h2><p class="mut">Season stats (skills scores, season record, awards) aren’t loaded yet. They cover each team’s whole season, not only this event, so they work even when no matches are being played. ${spec ? 'A teammate’s Recon loads them.' : 'This takes about a minute.'}</p><div class="foot">${upd}<span class="grow"></span>${refresh}</div></div>`;
  const rows = skillRows(scp, sko), got = rows.filter(r => r.c != null);
  const best = f => got.filter(r => has(r[f])).sort((a, b) => b[f] - a[f])[0];
  const mean = f => { const v = got.map(r => r[f]).filter(has); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null };
  const bc = best('c'), bd = best('d'), bp = best('p');
  const scopeName = scp === 'event' ? 'at this event' : 'this season';
  const sortName = { c: 'combined', d: 'driver', p: 'autonomous' }[sko];
  return `<div class="card"><div class="nhead"><h2>Skills</h2><button type="button" class="ib sm" data-act="skview" aria-haspopup="listbox" aria-expanded="false" aria-label="Sort by: ${sortName}" title="Sort">${IC_LAYOUT}</button></div>
  <p class="mut">Combined = driver skills + autonomous (programming) skills. Each team’s best at any event ${scp === 'event' ? 'is replaced by their scores at this event only' : 'this season'}. Teams with no skills run are listed last.</p>
  ${segBar([['season', 'Season best'], ['event', 'This event']], scp, 'sksope')}
  ${got.length ? tiles([
    [bc ? fmt(bc.c) : '–', 'Highest combined', bc ? bc.team : ''],
    [bd ? fmt(bd.d) : '–', 'Highest driver', bd ? bd.team : ''],
    [bp ? fmt(bp.p) : '–', 'Highest auton', bp ? bp.team : ''],
    [fmt(mean('c')), 'Average combined', got.length + ' of ' + rows.length + ' teams'],
    [fmt(mean('d')), 'Average driver', ''], [fmt(mean('p')), 'Average auton', ''],
  ]) : `<p class="mut">${scp === 'event' ? 'Nobody has a skills run at this event yet.' : 'No skills scores found for these teams this season.'}</p>`}
  <div class="tblwrap"><table class="rk"><thead><tr><th>#</th><th>Team</th><th>Combined</th><th>Driver</th><th>Auton</th>${scp === 'season' ? '<th>Avg</th>' : ''}</tr></thead><tbody>
  ${rows.map((r, i) => `<tr class="${r.team === US ? 'us' : ''}" data-act="team" data-t="${esc(r.team)}" data-flip="${esc(r.team)}"><td>${r[sko] != null ? i + 1 : '–'}</td><td><b>${esc(r.team)}</b>${r.miss ? ' <small class="runs" title="VEX Events didn’t answer for this team. Tap Refresh to try again.">couldn’t load</small>' : ''}</td><td class="${sko === 'c' ? 'hi' : ''}">${fmt(r.c)}</td><td class="${sko === 'd' ? 'hi' : ''}">${fmt(r.d)}${runsOf(r.da)}</td><td class="${sko === 'p' ? 'hi' : ''}">${fmt(r.p)}${runsOf(r.pa)}</td>${scp === 'season' ? `<td>${fmt(r.a)}</td>` : ''}</tr>`).join('')}
  </tbody></table></div>
  ${scp === 'event' && rows.some(r => has(r.da) || has(r.pa)) ? `<p class="mut">Runs so far: <b>${rows.reduce((n, r) => n + (r.da || 0), 0)}</b> driver, <b>${rows.reduce((n, r) => n + (r.pa || 0), 0)}</b> autonomous, as VEX Events counts them.</p>` : ''}
  <p class="mut">Ranked by ${sortName} score ${scopeName}, among the teams at this event. ${scp === 'season' ? 'Avg = average combined score across the events they’ve done skills at. ' : ''}Tap a team for its full season.</p>
  <div class="foot"><span class="stmsg mut">${statsBusy ? 'Loading season stats…' : ((t) => t ? 'Updated ' + fmtDT(new Date(t)) : 'Partly loaded')(scp === 'event' && off && off.sk ? off.t : d.t)}</span><span class="grow"></span>${refresh}</div></div>`;
}
// ---------- event browser: find an event on VEX Events instead of typing its code ----------
// Results come from the server (/api/events). Typing filters them there (after a short pause); the list is painted
// straight into #ebres so typing in the search box never fights with a full re-render.
let EB = { scope: 'soon', q: '', list: null, total: 0, busy: false, err: '', msg: '', f: { country: '', region: '', city: '', level: '', when: '', hide: false } }, ebT, ebSeq = 0;
// Event lists are remembered for 10 minutes (per tab and search), so switching tabs or coming back is instant.
const EBC = lsJ('ebc') || {}, EB_TTL = 10 * 60000;
const ebKey = () => EB.scope + '|' + EB.q.trim().toLowerCase(), ebFresh = k => EBC[k] && Date.now() - EBC[k].t < EB_TTL;
function ebStore(k, list, total) { EBC[k] = { t: Date.now(), list, total }; const ks = Object.keys(EBC); if (ks.length > 8) { ks.sort((a, b) => EBC[a].t - EBC[b].t); delete EBC[ks[0]] } lsJ('ebc', EBC) }
const ebMatchQ = (list, q) => { const w = q.toLowerCase().split(/\s+/).filter(Boolean); return w.length ? list.filter(e => { const hay = [e.name, e.sku, e.city, e.region, e.country, e.venue].join(' ').toLowerCase(); return w.every(x => hay.includes(x)) }) : list };
const ebDaysTo = d => d ? Math.round((new Date(String(d).slice(0, 10) + 'T12:00:00') - new Date(new Date().toDateString() + ' 12:00:00')) / 864e5) : null;
function ebVisible() {
  const f = EB.f, have = new Set(S.events.map(e => skuOf(e)));
  return (EB.list || []).filter(e => {
    if (f.country && e.country !== f.country) return false;
    if (f.region && ebReg(e) !== f.region) return false;
    if (f.city && e.city !== f.city) return false;
    if (f.level && e.level !== f.level) return false;
    if (f.hide && have.has(e.sku.toUpperCase())) return false;
    if (f.when) { const d = ebDaysTo(e.start), tm = new Date(), sd = e.start ? new Date(String(e.start).slice(0, 10) + 'T12:00:00') : null;
      if (d == null) return false;
      if (f.when === 'n7' && !(d >= 0 && d <= 7)) return false;
      if (f.when === 'n30' && !(d >= 0 && d <= 30)) return false;
      if (f.when === 'l7' && !(d <= 0 && d >= -7)) return false;
      if (f.when === 'l30' && !(d <= 0 && d >= -30)) return false;
      if (f.when === 'tm' && !(sd && sd.getMonth() === tm.getMonth() && sd.getFullYear() === tm.getFullYear())) return false }
    return true;
  });
}
const ebReg = e => e.country + '\u0001' + e.region; // a state/region is only unique within its country (there's a Georgia in two)
const ebFiltersOn = () => !!(EB.f.country || EB.f.region || EB.f.city || EB.f.level || EB.f.when || EB.f.hide);
function ebFilters() {
  const L = EB.list || [], uniq = fn => [...new Set(L.map(fn).filter(Boolean))].sort(), f = EB.f;
  const when = EB.scope === 'past' ? [['', 'Any date'], ['l7', 'Last 7 days'], ['l30', 'Last 30 days'], ['tm', 'This month']] : [['', 'Any date'], ['n7', 'Next 7 days'], ['n30', 'Next 30 days'], ['tm', 'This month']];
  const inC = L.filter(e => !f.country || e.country === f.country), countries = uniq(e => e.country);
  const regs = [...new Map(inC.filter(e => e.region).map(e => [ebReg(e), f.country || !e.country ? e.region : e.region + ', ' + e.country])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const cities = uniq(e => e.city && (!f.country || e.country === f.country) && (!f.region || ebReg(e) === f.region) ? e.city : '');
  const lvl = uniq(e => e.level), nm = EB.f;
  const sel = (id, label, cur, options) => `<div class="ebf"><label for="${id}" id="l_${id}">${label}</label>${dd(id, cur, options, { label, value: cur })}</div>`;
  const show = {
    country: countries.length > 1 || f.country, region: regs.length > 1 || f.region, city: cities.length > 1 || f.city, level: lvl.length > 1 || f.level
  };
  const chipTxt = { country: f.country, region: (regs.find(r => r[0] === f.region) || [0, ''])[1], city: f.city, level: f.level, when: (when.find(w => w[0] === f.when) || [0, ''])[1] };
  const active = ['country', 'region', 'city', 'level', 'when'].filter(k => f[k]);
  const n = active.length;
  return `<div class="ebfilters"><button type="button" class="chip ${EB.fo ? 'on' : ''}" data-act="ebfopen" aria-expanded="${!!EB.fo}">Filters${n ? ' · ' + n : ''} <span class="chev ${EB.fo ? 'up' : ''}" aria-hidden="true">›</span></button>` +
    `<button type="button" class="chip ${f.hide ? 'on' : ''}" data-act="ebhide" aria-pressed="${f.hide}">Hide added</button>` +
    active.map(k => `<button type="button" class="chip on ebx" data-act="ebclr" data-k="${k}" aria-label="Remove filter ${esc(chipTxt[k])}">${esc(chipTxt[k])} <span aria-hidden="true">×</span></button>`).join('') +
    (ebFiltersOn() ? '<button type="button" class="link" data-act="ebreset">Clear all</button>' : '') +
    (EB.fo ? `<div class="ebpanel">${show.country ? sel('ebcty', 'Country', f.country, [['', 'Any country'], ...countries.map(x => [x, x])]) : ''}${show.region ? sel('ebreg', 'State / region', f.region, [['', 'Any state / region'], ...regs]) : ''}${show.city ? sel('ebcity', 'City', f.city, [['', 'Any city'], ...cities.map(x => [x, x])]) : ''}${show.level ? sel('eblvl', 'Level', f.level, [['', 'Any level'], ...lvl.map(x => [x, x])]) : ''}${sel('ebwhen', 'Date', f.when, when)}</div>` : '') + `</div>`;
}
if (!['mine', 'soon', 'past'].includes(EB.scope)) EB.scope = 'mine';
const ebDay = d => new Date(String(d).slice(0, 10) + 'T12:00:00');
const ebDates = (a, b) => { if (!a) return ''; const f = d => ebDay(d).toLocaleDateString([], { day: 'numeric', month: 'short' }), x = f(a), y = b ? f(b) : x; return x === y ? x : x + ' – ' + y };
function ebRows() {
  if (EB.err) return `<p class="err">${esc(EB.err)}</p>`;
  if (!EB.list) return EB.busy ? `<div class="card list evlist skel" aria-hidden="true">${[0, 1, 2, 3].map(() => '<div class="trow evrow"><div class="grow"><div class="sk sk1"></div><div class="sk sk2"></div></div></div>').join('')}</div>` : '';
  const vis = ebVisible();
  if (!EB.list.length || !vis.length) return empty(ebFiltersOn() ? 'No events match those filters.' : EB.q ? 'No events match that.' : EB.scope === 'mine' ? 'No events found for your team this season yet. Try Coming up, or paste an event code below.' : 'No events found.');
  const have = new Map(S.events.map(e => [skuOf(e), e.id]));
  return `<div class="card list evlist">${vis.map(e => {
    const place = [e.city, e.region, e.country].filter(Boolean).join(', '), got = have.has(e.sku.toUpperCase());
    return `<div class="trow evrow"><div class="grow"><div class="evn">${esc(e.name)}</div><div class="mut">${esc([ebDates(e.start, e.end), place, e.level].filter(Boolean).join(' · '))}</div><div class="mut evsku">${esc(e.sku)}</div></div>${got ? `<button data-act="evopen" data-sku="${esc(e.sku)}" aria-label="Open ${esc(e.name)}">Open</button>` : `<button data-act="evadd" data-sku="${esc(e.sku)}" aria-label="Add ${esc(e.name)}">Add</button>`}</div>`;
  }).join('')}</div>${vis.length !== EB.list.length ? `<p class="mut">${vis.length} of ${EB.list.length} match your filters.</p>` : ''}${EB.total > EB.list.length ? `<p class="mut">Showing ${EB.list.length} of ${EB.total}. Type in the box to narrow it down.</p>` : ''}`;
}
const ebMsgText = () => EB.msg || (EB.busy ? 'Searching VEX Events…' : '');
const ebMsgCls = () => 'mut ebmsg' + (EB.busy ? ' busy' : '');
const ebHTML = () => `<div id="eb">${segBar([['mine', 'Our events'], ['soon', 'Coming up'], ['past', 'Earlier']], EB.scope, 'ebscope')}
  <input id="ebq" type="search" value="${esc(EB.q)}" placeholder="Search by name, city, state, country or code…" aria-label="Search events" autocomplete="off" spellcheck="false">
  <div id="ebf">${ebFilters()}</div>
  <p class="${ebMsgCls()}" id="ebmsg" role="status">${esc(ebMsgText())}</p><div id="ebres">${ebRows()}</div></div>`;
function ebPaint() { const r = $('#ebres'), m = $('#ebmsg'), f = $('#ebf'); if (f) f.innerHTML = ebFilters(); if (r) r.innerHTML = ebRows(); if (m) { m.textContent = ebMsgText(); m.className = ebMsgCls() } }
async function ebLoad(force) {
  const k = ebKey(), baseK = EB.scope + '|', base = EBC[baseK];
  // a whole list for this tab is already here: search it locally, no need to ask again
  if (!force && EB.q.trim() && base && ebFresh(baseK) && base.total <= base.list.length) { ++ebSeq; EB.list = ebMatchQ(base.list, EB.q); EB.total = EB.list.length; EB.err = ''; EB.busy = false; ebPaint(); return }
  if (!force && ebFresh(k)) { ++ebSeq; EB.list = EBC[k].list; EB.total = EBC[k].total; EB.err = ''; EB.busy = false; ebPaint(); return }
  const seq = ++ebSeq; EB.busy = true; EB.err = ''; EB.list = null; ebPaint();
  try { const d = await api('/events', { scope: EB.scope, q: EB.q }); if (seq !== ebSeq) return; EB.list = d.events || []; EB.total = d.total || EB.list.length; ebStore(k, EB.list, EB.total) }
  catch (e) { if (seq !== ebSeq) return; EB.list = []; EB.total = 0; EB.err = e instanceof NetErr ? 'Finding events needs a connection. You can still paste an event code below.' : e instanceof AuthErr ? '' : 'Couldn’t load events: ' + String(e.message || e).slice(0, 140) }
  EB.busy = false; ebPaint();
}
// load the first time the browser is actually on screen (not while its folded section is closed)
function ebKick() { const el = $('#eb'); if (el && !el.closest('details:not([open])') && EB.list === null && !EB.busy && code && !spec) ebLoad() }
function filt(q) { q = q.toLowerCase(); document.querySelectorAll('#tl2 .trow').forEach(c => c.style.display = c.dataset.q.includes(q) ? '' : 'none') }

// One alliance box: its label, its score (once the match is scored) and the teams. The winning alliance glows; a tie or an unscored match doesn't.
function sideBox(m, c, label, arr, col, mine) {
  const sc = scored(m), won = winnersOf(m).includes(col), score = col === 'red' ? m.rs : m.bs;
  return `<div class="side ${c} ${mine ? 'mine' : ''} ${won ? 'win' : ''}"><div class="shead"><span>${label}</span>${sc ? `<b class="ascore">${score}${won ? '<i class="sr"> (won)</i>' : ''}</b>` : ''}</div>${chips(m, arr)}</div>`;
}
let mnames = ls('mnames') === '1'; // show each team's name under its number on match cards
document.body.classList.toggle('mnames', mnames); // the names are always in the card; this class opens them (animated, growing downward)
const chips = (m, arr) => arr.map(n => `<button class="chip mc ${n === US ? 'me' : ''}" data-act="team" data-t="${n}">${n}${dqOf(m).includes(n) ? '<i class="dqt">DQ</i>' : ''}<span class="nmw"><small>${esc(tName(n)) || '&nbsp;'}</small></span></button>`).join('');
// ---------- Bracket ----------
// Elimination rounds: 6 = round of 16, 3 = quarterfinals, 4 = semifinals, 5 = final. A matchup (a "series") is every match with the same round and
// slot (inst), numbered by n. VEX Events lists only the matches that exist so far, so the rest of the bracket is drawn as empty slots that fill
// in as the winners are known: slot k of a round is fed by slots 2k-1 and 2k of the round before.
const BRK_ROUNDS = [[6, 'Round of 16', 'R16'], [3, 'Quarterfinals', 'QF'], [4, 'Semifinals', 'SF'], [5, 'Final', 'Final']];
let mfPrev = 'ours'; // where the bracket's Back button goes
const ser5 = () => series(5, 1, elimMatches());
const elimMatches = () => matches().filter(m => [3, 4, 5, 6].includes(m.round));
const slotOf = m => m.inst || +((String(m.label).match(/^(?:R16-|QF|SF)(\d+)-/) || [])[1]) || 1; // older stored matches have no inst: read it from the label
const numOf = m => m.n || +((String(m.label).match(/-(\d+)$|^F(\d+)$/) || [])[1] || (String(m.label).match(/^F(\d+)$/) || [])[1]) || 1;
const sameTeams = (a, b) => a.length === b.length && a.every(x => b.includes(x));
function series(round, inst, all) {
  const ms = all.filter(m => m.round === round && slotOf(m) === inst).sort((a, b) => numOf(a) - numOf(b)); if (!ms.length) return null;
  const A = ms[0].red, B = ms[0].blue; let wa = 0, wb = 0;
  const pts = ms.map(m => { const a = sameTeams(m.red, A) ? m.rs : m.bs, b = sameTeams(m.red, A) ? m.bs : m.rs; if (scored(m)) { if (a > b) wa++; else if (b > a) wb++ } return { m, a, b, done: scored(m) } });
  const need = round === 5 ? 2 : 1; // the final is best of three; the other rounds are one match (a tie is replayed)
  const won = wa >= need ? 'A' : wb >= need ? 'B' : '';
  return { round, inst, ms, A, B, wa, wb, pts, won, winner: won === 'A' ? A : won === 'B' ? B : null };
}
// Arrows from each matchup to the one its winner plays next. Drawn from where the cards really are (so they follow any card height), after the page is built.
function brkLines() {
  const wrap = document.querySelector('.brk'); if (!wrap) return;
  const old = wrap.querySelector('svg.bkl'); if (old) old.remove();
  const br = wrap.getBoundingClientRect(), sl = wrap.scrollLeft, st = wrap.scrollTop;
  const pos = el => { const r = el.getBoundingClientRect(); return { l: r.left - br.left + sl, r: r.right - br.left + sl, m: r.top - br.top + st + r.height / 2 } };
  let out = '';
  wrap.querySelectorAll('.bs[data-prev]').forEach(t => {
    const prev = t.dataset.prev; if (!prev) return;
    const k = +t.dataset.k, tp = pos(t); let any = false;
    [2 * k - 1, 2 * k].forEach(j => {
      const f = wrap.querySelector(`.bs[data-r="${prev}"][data-k="${j}"]`); if (!f) return;
      const fp = pos(f), mid = Math.round((fp.r + tp.l) / 2), on = f.dataset.won === '1'; if (on) any = true;
      out += `<path class="${on ? 'on' : ''}" d="M${fp.r} ${fp.m}H${mid}V${tp.m}H${tp.l - 7}"/>`;
    });
    out += `<path class="head ${any ? 'on' : ''}" d="M${tp.l - 1} ${tp.m}l-8 -4.5v9z"/>`;
  });
  wrap.insertAdjacentHTML('afterbegin', `<svg class="bkl" width="${wrap.scrollWidth}" height="${wrap.scrollHeight}" aria-hidden="true">${out}</svg>`);
}
window.addEventListener('resize', () => requestAnimationFrame(brkLines));
// After a redraw the bracket keeps its sideways scroll. Opened fresh, it starts at the round being played (the first with a matchup
// still undecided), so the matches that matter now are on screen instead of a finished round of 16.
function brkPlace(x) {
  const w = $('#app .brk'); if (!w) return;
  if (x != null) { w.scrollLeft = x; return }
  const col = [...w.querySelectorAll('.bcol')].find(c => c.querySelector('.bs[data-won="0"]:not(.tbd)'));
  if (col && col !== w.querySelector(".bcol")) w.scrollLeft = col.offsetLeft; // where scroll snapping lines a column up too
}
function vBracket() {
  const all = elimMatches(); if (!all.length) return '';
  const present = BRK_ROUNDS.filter(([r]) => all.some(m => m.round === r)), first = present[0][0];
  const maxInst = Math.max(...all.filter(m => m.round === first).map(slotOf)); let slots = 1; while (slots < maxInst) slots *= 2;
  if (first === 5) slots = 1;
  const cols = BRK_ROUNDS.filter(([r]) => BRK_ROUNDS.findIndex(x => x[0] === r) >= BRK_ROUNDS.findIndex(x => x[0] === first));
  const cache = {}, ser = (r, k) => { const key = r + '|' + k; return key in cache ? cache[key] : (cache[key] = series(r, k, all)) };
  const prevOf = r => { const i = cols.findIndex(c => c[0] === r); return i > 0 ? cols[i - 1] : null };
  const teamChips = (arr, m) => arr.map(n => `<button class="chip mc ${n === US ? 'me' : ''}" data-act="team" data-t="${esc(n)}">${esc(n)}<span class="nmw"><small>${esc(tName(n)) || '&nbsp;'}</small></span></button>`).join('');
  const card = (r, k, n) => {
    const name = cols.find(c => c[0] === r)[2], title = r === 5 ? 'Final' : name + ' ' + k, sr = ser(r, k), prev = prevOf(r);
    if (!sr) { // not played yet: show who is already through from the matches that feed it
      const feed = (j) => { const p = prev && ser(prev[0], j); return p && p.winner ? `<span class="bt">${teamChips(p.winner)}</span>` : `<span class="bt"><span class="pend">${prev ? 'Winner of ' + (prev[0] === 5 ? 'Final' : prev[2] + ' ' + j) : 'To be decided'}</span></span>` };
      return `<div class="bs tbd" data-r="${r}" data-k="${k}" data-prev="${prev ? prev[0] : ''}" data-won="0"><div class="bst"><b>${title}</b><span class="mut">Not played yet</span></div><div class="ba">${prev ? feed(2 * k - 1) : '<span class="bt"><span class="pend">To be decided</span></span>'}</div><div class="ba">${prev ? feed(2 * k) : '<span class="bt"><span class="pend">To be decided</span></span>'}</div></div>`;
    }
    const multi = sr.ms.length > 1, mine = sr.A.includes(US) || sr.B.includes(US);
    const sa = multi ? sr.wa : sr.pts[0].done ? sr.pts[0].a : '', sb = multi ? sr.wb : sr.pts[0].done ? sr.pts[0].b : '';
    const lm = sr.ms[sr.ms.length - 1], aRed = sameTeams(lm.red, sr.A), ca = aRed ? 'red' : 'blue', cb = aRed ? 'blue' : 'red'; // alliance colour in the latest match of the series
    const live = !sr.won && sr.ms.some(m => m.ran) ? 'In progress' : sr.won ? 'Done' : 'Up next';
    const mm = sr.pts.map(x => `${esc(x.m.label)} ${x.done ? `<b>${x.a}–${x.b}</b>` : x.m.ran ? 'started ' + esc(tOf(x.m.ran)) : tOf(x.m.sched) ? 'at ' + esc(tOf(x.m.sched)) : (eta => eta ? 'about ' + esc(fmtT(eta)) : 'time not set yet')(elimEta(x.m))}`).join(' · ');
    return `<div class="bs ${mine ? 'mine' : ''}" data-r="${r}" data-k="${k}" data-prev="${prev ? prev[0] : ''}" data-won="${sr.won ? 1 : 0}"><div class="bst"><b>${title}</b><span class="mut">${live}</span></div>
      <div class="ba ${ca} ${sr.won === 'A' ? 'w' : ''}"><span class="bc">${ca === 'red' ? 'Red' : 'Blue'}</span><span class="bt">${teamChips(sr.A)}</span><b class="bsc">${sa}${sr.won === 'A' ? '<i class="sr"> (won)</i>' : ''}</b></div>
      <div class="ba ${cb} ${sr.won === 'B' ? 'w' : ''}"><span class="bc">${cb === 'red' ? 'Red' : 'Blue'}</span><span class="bt">${teamChips(sr.B)}</span><b class="bsc">${sb}${sr.won === 'B' ? '<i class="sr"> (won)</i>' : ''}</b></div>
      <div class="bmm mut">${mm}</div></div>`;
  };
  const per = r => { const i = cols.findIndex(c => c[0] === r); return Math.max(1, slots / Math.pow(2, i)) };
  const champ = ser(5, 1) && ser(5, 1).winner;
  return `<div class="card"><div class="bkhead"><h2>Bracket</h2><button class="chip ${mnames ? 'on' : ''}" data-act="mnames" aria-pressed="${mnames}">Team names</button></div><p class="mut">The elimination rounds. Arrows follow the winners; empty slots fill in as the matches are played.${champ ? ' Champions: <b>' + esc(champ.join(' · ')) + '</b>.' : ''}</p>
  <div class="brk">${cols.map(([r, label]) => `<div class="bcol"><h3>${label}</h3><div class="bslots">${Array.from({ length: per(r) }, (_, i) => card(r, i + 1)).join('')}</div></div>`).join('')}</div></div>`;
}
function vMatches() {
  if (!evObj()) return empty('Pick an event first.');
  const hasElim = elimMatches().length > 0; if (mf === 'bracket' && !hasElim) mf = mfPrev;
  const all = matches(), inT = m => m.red.includes(mfT) || m.blue.includes(mfT), list = mf === 'bracket' ? [] : mf === 'all' ? all : mf === 'team' ? (mfT ? all.filter(inT) : []) : all.filter(m => side(m));
  const st = stats(), me = st.by.get(US), playedN = all.filter(m => side(m) && scored(m)).length, jump = JUMPER_ON && playable(evObj()), evNow = evObj();
  const rankChip = me && me.rank != null ? `<span class="hchip">Rank ${me.rank} of ${teams().length}</span>` : '';
  if (mf === 'bracket') return `<button class="link back" data-act="bkback">‹ Matches</button>${vBracket()}`; // the bracket gets the whole page, with a way back
  const finals = elimMatches().length ? ser5() : null;
  let h = `<section class="panel">${recStat(all.filter(m => side(m)))}</section>` +
    segBar([['ours', spec ? US : 'Our matches'], ['all', 'All matches'], ['team', 'By team']], mf, 'mfilter') +
    `<div class="mtools ${hasElim ? 'two' : ''}">${hasElim ? `<button class="bnote" data-act="bkopen">${IC_RANK}<span><b>${finals && finals.winner ? 'Finals are over' : 'Finals bracket is out'}</b></span><i aria-hidden="true">›</i></button>` : ''}<span class="mbtns">${list.length ? `<button class="chip nowb" data-act="mnow">${IC_NOW}Current match</button>` : ''}<button class="chip ${mnames ? 'on' : ''}" data-act="mnames" aria-pressed="${mnames}">Team names</button></span></div>`;
  let tw = 0, tl = 0, tt = 0;
  if (mf === 'team') {
    h += `<div class="card mteam">${dd('mft', mfT, [['', 'Pick a team…'], ...teams().map(t => [t.number, t.number + ' · ' + t.name])], { value: mfT, label: 'Team to show matches for' })}</div>`;
    list.forEach(m => { if (!scored(m) || !(m.red.includes(mfT) || m.blue.includes(mfT))) return; const r = resFor(m, mfT); r === 'w' ? tw++ : r === 'l' ? tl++ : tt++ });
    if (mfT) h += `<p class="mut meta">${list.length} ${list.length === 1 ? 'match' : 'matches'} for <b>${esc(mfT)}</b>${tw + tl + tt ? ` · ${tw}W ${tl}L${tt ? ' ' + tt + 'T' : ''} so far` : ''}</p>`;
  }
  // Where the event is up to: the match on the field now (or next up) is marked on its card, or by a line where it falls in this list.
  const cm = list.length ? curMatch(all) : null, cmAt = cm ? list.findIndex(m => (m.order || 0) >= (cm.m.order || 0)) : -1;
  const cmLine = cm ? `<div class="nowline ${cm.live ? 'onfield' : ''}" role="note"><span><i aria-hidden="true"></i>${cm.live ? 'On the field now' : 'Up next'}: <b>${esc(cm.m.label)}</b>${cm.m.field ? ' · ' + esc(/^\d+$/.test(cm.m.field) ? 'Field ' + cm.m.field : cm.m.field) : ''}</span></div>` : '';
  h += (list.length ? lapWrap : (c, x) => x)('mlist', list.map((m, i) => {
    const isNow = cm && cm.m === m, pre = cm && i === cmAt && !isNow ? cmLine : '';
    const s = side(m), o = !spec && open[m.id], ps = mf === 'team' ? (m.red.includes(mfT) ? 'red' : 'blue') : s, ours = mf !== 'all' && !!ps; // Our matches: our alliance is always the left column, and the score reads us–them
    const sides = [['r', 'Red alliance', m.red, 'red'], ['b', 'Blue alliance', m.blue, 'blue']]; if (ours && ps === 'blue') sides.reverse();
    const rel = mf === 'team' ? miRow(IC_PEOPLE, `<b>${esc(mfT)}</b> with ${m[ps].filter(x => x !== mfT).map(esc).join(', ') || '–'} <span aria-hidden="true">·</span> against ${m[ps === 'red' ? 'blue' : 'red'].map(esc).join(', ')}`) : '';
    return `${pre}<div class="card mcard ${s ? 'us' : ''} ${isNow ? 'now' + (cm.live ? ' onfield' : '') : ''}"><div class="mhead" ${spec ? '' : 'data-act="mopen" role="button" aria-expanded="' + !!o + '"'} data-id="${m.id}"><span class="num">${esc(m.label)}</span>${isNow ? `<span class="nowtag"><i aria-hidden="true"></i>${cm.live ? 'On the field' : 'Up next'}</span>` : ''}<span class="grow"></span>${JUMPER_ON && (vodAt(evNow, m) || (jump && (m.ran || scored(m)))) ? `<button type="button" class="mvid" data-act="jump" data-id="${esc(m.id)}" aria-label="Watch ${esc(m.label)} in the livestream">${IC_PLAY}Watch</button>` : ''}${spec ? '' : `<span class="chev ${o ? 'up' : ''}" aria-hidden="true">›</span>`}</div>
    ${whenRow(m, rel)}<div class="vs">${sides.map(([c, l, arr, col]) => sideBox(m, c, l, arr, col, !ours && s === col)).join('')}</div>
    ${o ? `<div class="mx ${justOpened === m.id ? 'reveal' : ''}">` + auMatch(m) + (s ? `<h3>Strategy</h3>${noteBox('match', m.id, 'strat', 'Our strategy for this match…')}<h3>Our alliance</h3>${noteBox('match', m.id, 'ally', 'What our partner said / their plan…')}<h3>Opposition</h3>${noteBox('match', m.id, 'opp', 'Weaknesses, tendencies…')}`
        : `<h3>Notes</h3>${noteBox('match', m.id, 'gen', 'What happened in this match…')}`) + `<div class="foot"><button class="d" data-act="clearmatch" data-id="${m.id}">Clear all notes for this match</button><button class="d" data-act="delmatch" data-id="${m.id}">Delete match</button></div></div>` : ''}</div>`
  }).join('') + (cm && cmAt < 0 ? cmLine : '')) || empty(mf === 'all' ? 'No matches yet.' : mf === 'team' ? (mfT ? 'No matches for ' + mfT + ' yet.' : 'Pick a team to see who they play with and against.') : (spec ? 'No matches for ' + US + ' yet.' : 'No matches with us yet.'));
  if (spec) return h;
  h += `<details class="card" id="d-addmatch" ${det('d-addmatch', !all.length)}><summary><h2>Add a match manually</h2></summary><div class="row"><input id="m_l" placeholder="Label e.g. Q12"><input id="m_o" type="number" inputmode="numeric" placeholder="Match number (for sorting)"></div>
  <h3>Red alliance</h3><div class="row"><input id="m_r1" data-combo="teams" autocomplete="off" placeholder="Team"><input id="m_r2" data-combo="teams" autocomplete="off" placeholder="Team"></div>
  <h3>Blue alliance</h3><div class="row"><input id="m_b1" data-combo="teams" autocomplete="off" placeholder="Team"><input id="m_b2" data-combo="teams" autocomplete="off" placeholder="Team"></div>
  <div class="foot"><button class="p" data-act="addmatch">Add match</button></div>${tlist()}</details>`;
  return h;
}

// What 1 and 5 mean for each rating, shown under the buttons so a bare "3" always has a meaning.
const SCALE = { autoCons: ['Rarely works', 'Works every time'], driver: ['Beginner', 'Excellent'], driverCons: ['Many mistakes', 'Very steady'], speed: ['Slow', 'Very fast'], durability: ['Breaks easily', 'Very tough'], scoring: ['Poor', 'Excellent'], scoreCons: ['Hit or miss', 'Every time'], overall: ['Weak', 'Top pick'], scoreSpeed: ['Very slow', 'Very fast'] };
// The ratings that feed the suggested overall rating (their average).
const RATE_F = ['autoCons', 'driver', 'driverCons', 'speed', 'durability', 'scoring', 'scoreSpeed', 'scoreCons'];
const suggest = o => { const v = RATE_F.map(f => +o[f]).filter(x => x > 0); return v.length ? { avg: v.reduce((a, b) => a + b, 0) / v.length, n: v.length } : null };
const suggestHTML = d => { const g = suggest(d); if (!g) return '<span class="mut">Rate a few things above and Recon suggests an overall rating from their average.</span>'; const r = Math.round(g.avg); return `Suggested overall: <b>${g.avg.toFixed(1)}</b> / 5 <span class="mut">(average of ${g.n} rating${g.n === 1 ? '' : 's'})</span> ` + (+d.overall === r ? '<span class="mut">· matches your rating</span>' : `<button type="button" data-act="usesuggest">Use ${r}</button>`) };
// What a team needs before it counts as fully scouted (free-text boxes are optional). Entries from all scouts are combined.
const REQ_F = ['autoPts', 'autoCons', 'driver', 'driverCons', 'robotType', 'speed', 'durability', 'scoring', 'scoreSpeed', 'cycleTime', 'reliable', 'scoreCons', 'toggle', 'overall', 'good'];
const scoutState = t => { const sc = notes('scout', t); if (!sc.length) return ''; return REQ_F.every(f => sc.some(e => e[f] !== undefined && e[f] !== null && e[f] !== '' && e[f] !== 0)) ? 'full' : 'part' };
const R = (f, v) => `<div class="rate" role="group" aria-labelledby="l_${f}">${[1, 2, 3, 4, 5].map(i => `<button data-act="rate" data-f="${f}" data-v="${i}" class="${v === i ? 'on' : ''}" aria-pressed="${v === i}">${i}</button>`).join('')}</div>${SCALE[f] ? `<div class="scale"><span>1 = ${SCALE[f][0]}</span><span>5 = ${SCALE[f][1]}</span></div>` : ''}`;
// A labelled field: the label stays visible after something is typed, with an optional hint under it.
const fld = (id, label, body, hint) => `<div class="ff"><label id="l_${id}" for="${id}">${label}</label>${hint ? `<div class="mut hint">${hint}</div>` : ''}${body}</div>`;
const fldR = (f, label, v, hint) => `<div class="ff"><div class="lbl" id="l_${f}">${label}</div>${hint ? `<div class="mut hint">${hint}</div>` : ''}${R(f, v)}</div>`;
const sect = (title, sub, body) => `<div class="card sect"><div class="sech"><h2>${title}</h2><p class="mut">${sub}</p></div>${body}</div>`;
const opts = (list, blank) => [['', blank], ...list.map(o => [o, o])];
function vScout() {
  if (!evObj()) return empty('Pick an event first.');
  if (!name) return whoCard('Who’s scouting?', 'You can scout each team once overall, plus once per match you watch, and come back to edit.');
  const ms = matches();
  if (scTeam && draft) {
    const d = draft, tms = ms.filter(m => m.red.includes(scTeam) || m.blue.includes(scTeam));
    const rel = m => { const s = side(m, scTeam); return s === 'ally' ? ' · with us' : s === 'opp' ? ' · against us' : '' };
    return `<button class="link back" data-act="donescout">‹ All teams</button>
    <div class="card"><h2><span class="num">${scTeam}</span> ${esc(tName(scTeam))}</h2>${(t => t ? `<div class="mut">${teamSub(t)}</div>` : '')(teams().find(x => x.number === scTeam))}
    ${fld('scm', 'What are you scouting?', dd('scm', d.match, [['', 'Overall / pit scouting (not one match)'], ...tms.map(m => [m.id, 'Match ' + m.label + rel(m) + (scored(m) ? ' · played' : '')])]), 'Overall = your general read of the team. Pick a match to record what you saw in that one match.')}
    ${claimBar(scTeam)}
    <p class="mut hint">Ratings go from 1 (weakest) to 5 (best); the words under each row say what that means. Tap the same number again to clear it.</p></div>
    ${lapWrap('two sects', `${sect('Autonomous', 'What the robot does on its own, before the drivers take over.',
      fld('f_autoPts', 'Auto points scored', `<input id="f_autoPts" data-f="autoPts" inputmode="decimal" value="${esc(d.autoPts)}" placeholder="e.g. 12">`, 'Roughly how many points their autonomous scores in a match.') +
      fldR('autoCons', 'Auto consistency', d.autoCons, 'Does it work every match?') +
      fld('f_autoNotes', 'What does their auto do?', `<textarea id="f_autoNotes" data-f="autoNotes" placeholder="e.g. Scores 2 preloads then drives to the wall">${esc(d.autoNotes)}</textarea>`))}
    ${sect('Driver', 'How well the person driving plays the match.',
      fldR('driver', 'Driver skill', d.driver) + fldR('driverCons', 'Driver consistency', d.driverCons, 'Steady every match, or up and down?') +
      fld('f_driveNotes', 'Driving notes', `<textarea id="f_driveNotes" data-f="driveNotes" placeholder="e.g. Plays good defence, but slow to get back to the scoring zone">${esc(d.driveNotes)}</textarea>`, 'How they drive, their strategy, mistakes, how well they play defence.'))}
    ${sect('Robot', 'The build itself.',
      fld('f_robotType', 'Robot type & design', `<input id="f_robotType" data-f="robotType" value="${esc(d.robotType)}" placeholder="e.g. 6-motor tank drive, roller intake, arm scorer">`, 'Drivetrain, intake and scoring mechanism.') +
      fldR('speed', 'Speed', d.speed) + fldR('durability', 'Durability', d.durability, 'Will it survive a hard match?') + photosField(scTeam) + clipsField(scTeam))}
    ${sect('Scoring', 'How well they score during a match.',
      fldR('scoring', 'Scoring ability', d.scoring) +
      fldR('scoreSpeed', 'Scoring speed', d.scoreSpeed, 'How fast do they score during a match?') +
      fld('f_cycleTime', 'Approximate cycle time (seconds)', `<input id="f_cycleTime" data-f="cycleTime" inputmode="decimal" value="${esc(d.cycleTime)}" placeholder="e.g. 8">`, 'Roughly how many seconds it takes them to score one load, from picking it up at the loader to scoring it.') +
      fld('f_reliable', 'Can they score reliably?', dd('f_reliable', d.reliable, opts(['Yes, reliable', 'Sometimes', 'No, bad at scoring'], 'Not sure yet'), { f: 'reliable' })) +
      fldR('scoreCons', 'Scoring consistency', d.scoreCons, 'Do they score about the same every match?'))}
    ${sect('Toggle', 'Whether they can hold a toggle, and how they do it.',
      fld('f_toggle', 'How well can they hold a toggle?', dd('f_toggle', d.toggle, opts(['Very well', 'Well', 'Decent', 'Not well', 'Not at all'], 'Not sure yet'), { f: 'toggle' })) +
      fld('f_toggleMech', 'Toggle mechanism', `<textarea id="f_toggleMech" data-f="toggleMech" placeholder="e.g. Pneumatic hook on the arm that clamps the top bar">${esc(d.toggleMech)}</textarea>`, 'Describe what they use to do the toggle (not a score).'))}
    ${sect('Overall', 'Your final read on this team.',
      `<div class="suggest" id="sugg" aria-live="polite">${suggestHTML(d)}</div>` +
      fldR('overall', 'Overall rating', d.overall) +
      fld('f_good', 'Are they a good team?', dd('f_good', d.good, opts(['Yes', 'Decent', 'No'], 'Not sure yet'), { f: 'good' })) +
      fld('f_comments', 'Other comments & weaknesses', `<textarea id="f_comments" data-f="comments" placeholder="Anything else we should know…">${esc(d.comments)}</textarea>`))}`)}
    <div class="card"><div class="foot"><span class="mut grow">✔ Autosaves as you go${online ? '' : ' (kept on this phone until you’re back online)'}.</span><button class="d" data-act="resetdraft">Reset</button><button class="p" data-act="donescout">Done</button></div></div>`;
  }
  const rel = n => { const a = [], o = []; ms.forEach(x => { const s = side(x, n); if (n === US || !s) return; (s === 'ally' ? a : o).push(x.label.replace(/^Mock /, '')) }); return { a, o } };
  const all = teams().filter(t => t.number !== US), mine = t => myScouts(t.number).length, left = all.filter(t => !scoutedBy(t.number).length), show = sf === 'todo' ? left : sf === 'done' ? all.filter(t => scoutedBy(t.number).length) : all;
  const doneN = all.length - left.length;
  return `<div class="homehero scouthero"><span class="hl">Teams scouted</span><div class="hbig"><span data-count="${doneN}" data-ck="done">${doneN}</span><small>of ${all.length}</small></div><div class="sbar" role="progressbar" aria-valuenow="${doneN}" aria-valuemin="0" aria-valuemax="${all.length}"><i style="width:${all.length ? Math.round(100 * doneN / all.length) : 0}%"></i></div></div>
  <div class="scouthead"><span class="mut">Scouting as <b>${esc(name)}</b> · <button class="link" data-act="setname" data-v="">Change</button></span><span class="mut">${all.length - left.length} of ${all.length} done by the team</span></div>
  ${queueCard()}${jobsFold()}
  ${segBar([['todo', 'To scout (' + left.length + ')'], ['done', 'Scouted (' + (all.length - left.length) + ')'], ['all', 'All (' + all.length + ')']], sf, 'sfilter')}
  <p class="mut legend"><span class="mtag g">Q</span> plays with us <span class="mtag r">Q</span> plays against us</p>
  <div class="card list">${show.map(t => {
    const r = rel(t.number), n = mine(t), by = scoutedBy(t.number), cl = claimOf(t.number), st = scoutState(t.number);
    return `<div class="trow ${st}" data-act="startscout" data-t="${t.number}"><span class="num">${t.number}</span><div class="grow"><div>${esc(t.name)}</div>${r.a.length || r.o.length ? `<div class="rels">${r.a.map(l => `<span class="mtag g" title="With us in ${esc(l)}" aria-label="With us in ${esc(l)}">${esc(l)}</span>`).join('')}${r.o.map(l => `<span class="mtag r" title="Against us in ${esc(l)}" aria-label="Against us in ${esc(l)}">${esc(l)}</span>`).join('')}</div>` : ''}${by.length || cl ? `<div class="who mut">${by.length ? 'Scouted by ' + by.map(w => w === name ? 'you' : esc(w)).join(', ') : ''}${by.length && cl ? ' · ' : ''}${cl ? `<span class="claim">${cl.by === name ? 'You have' : esc(cl.by) + ' has'} dibs</span>` : ''}</div>` : ''}</div>${st === 'full' ? '' : cl && cl.by === name ? `<button type="button" class="dibs on" data-act="unclaim" data-t="${t.number}">Release</button>` : `<button type="button" class="dibs" data-act="claim" data-t="${t.number}">${cl ? 'Take' : 'Dibs'}</button>`}${by.length ? `<span class="tick" title="Scouted by ${esc(by.join(', '))}">✓${by.length > 1 ? ' ' + by.length : ''}</span>` : ''}<span class="chev" aria-hidden="true">›</span></div>`
  }).join('') || empty(!all.length ? 'Add teams first.' : sf === 'done' ? 'Nothing scouted yet.' : 'Your team has scouted every team. Open Scouted to edit an entry.')}</div>${activityCard()}`;
}
// ---------- scouting order and jobs (Scout tab) ----------
let qAll = false;
const jobFrom = a => a.by === name ? 'you' : esc(a.by || 'Someone');
// One row of the order: its place, the team, why it's here (match, with or against us, ASAP, who asked) and Done for a job of mine.
function queueRow(q, i) {
  const a = q.a, m = q.m, at = m ? whenOf(m).split(' · ')[0] : '', rel = m ? side(m, q.t) : '';
  const tags = (a && a.asap ? '<span class="mtag asap">ASAP</span>' : '') + (m ? `<span class="mtag ${rel === 'ally' ? 'g' : rel === 'opp' ? 'r' : 'n'}">${esc(m.label)}</span>` : '');
  const line = m ? esc([at, rel === 'ally' ? 'with us' : rel === 'opp' ? 'against us' : 'their next match'].filter(Boolean).join(' · ')) : 'No match coming up';
  const job = a ? (a.to ? (a.to === name ? 'Asked by ' + jobFrom(a) : '') : 'For anyone · asked by ' + jobFrom(a)) + (a.note ? ' · “' + esc(a.note) + '”' : '') : '';
  return `<div class="trow qrow" data-act="startscout" data-t="${esc(q.t)}" data-flip="q${esc(q.t)}"><span class="qn" aria-label="Number ${i + 1}">${i + 1}</span><span class="num">${esc(q.t)}</span><div class="grow"><div>${esc(tName(q.t))}</div><div class="rels">${tags}<span class="mut qwhen">${line}</span></div>${job ? `<div class="who mut">${job}</div>` : ''}</div>${a && a.to === name ? `<button type="button" class="dibs" data-act="jobdone" data-id="${esc(a.id)}">Done</button>` : ''}<span class="chev" aria-hidden="true">›</span></div>`;
}
function queueCard() {
  const q = scoutQueue(), shown = qAll ? q : q.slice(0, 5);
  return `<div class="card queue"><div class="nhead"><h2>Your scouting order</h2><button type="button" class="sm" data-act="assign">Assign a team</button></div>
  <p class="mut">Soonest match first. When one match has a few teams to scout, our partner comes before the opposition. ASAP requests jump to the top.</p>
  ${q.length ? `<div class="list">${shown.map(queueRow).join('')}</div>${q.length > 5 ? `<button type="button" class="link qmore" data-act="qall">${qAll ? 'Show fewer' : 'Show all ' + q.length}</button>` : ''}` : empty('Nothing in your order right now. Teams in our upcoming matches, and teams a teammate asks you to scout, show up here.')}</div>`;
}
// Every open job on the team, so anyone can see who is doing what and take one back.
function jobsFold() {
  const js = jobs(); if (!js.length) return '';
  const body = `<div class="list">${js.map(a => `<div class="trow jrow" data-act="startscout" data-t="${esc(a.ref)}"><span class="avatar">${esc(a.to ? (a.to[0] || '?').toUpperCase() : '∗')}</span><div class="grow"><div><b>${a.to ? (a.to === name ? 'You' : esc(a.to)) : 'Anyone'}</b> · scout <b>${esc(a.ref)}</b> ${a.asap ? '<span class="mtag asap">ASAP</span>' : ''}</div><div class="mut">Asked by ${jobFrom(a)} · ${when(a.ts)}${a.note ? ' · “' + esc(a.note) + '”' : ''}</div></div><button type="button" class="d" data-act="jobdel" data-id="${esc(a.id)}">Remove</button></div>`).join('')}</div>`;
  const asap = js.filter(a => a.asap).length;
  return fold('d-jobs', 'Team scouting jobs', body, false, js.length + (asap ? ' · ' + asap + ' ASAP' : ''));
}
// Event home: what this scout has been asked to do, so a job is seen even without notifications.
function jobsHome() {
  const js = myJobs(); if (!js.length || spec) return '';
  const asap = js.filter(a => a.asap).length;
  return `<div class="card jobs tap" data-act="gojobs" role="button" tabindex="0"><div class="nhead"><h2>Scouting for you</h2>${asap ? `<span class="mtag asap">${asap} ASAP</span>` : ''}</div>
  <div class="list">${js.slice(0, 3).map(a => `<div class="jline"><span class="num">${esc(a.ref)}</span><span class="grow">${esc(tName(a.ref))}<span class="mut"> · ${a.to ? 'asked by ' + jobFrom(a) : 'anyone, asked by ' + jobFrom(a)}</span></span></div>`).join('')}</div>${js.length > 3 ? `<p class="mut">and ${js.length - 3} more</p>` : ''}</div>`;
}
// Ask someone to scout a team (or anyone on the team), optionally ASAP. Opened from the Scout tab and from a team's page.
function assignDlg(t, asap) {
  if ($('#dlg') || spec) return;
  const prev = document.activeElement, d = document.createElement('div'); d.id = 'dlg';
  d.innerHTML = `<div class="dbox" role="dialog" aria-modal="true" aria-labelledby="as_h"><h2 id="as_h">${asap ? 'Scout a team ASAP' : 'Assign a team to scout'}</h2>
  <p class="mut">They see it at the top of their Scout tab${notifOn() || pushKey ? ' and get a notification' : ''}.</p>
  <div class="ff"><label for="as_team">Team</label><input id="as_team" data-combo="teams" autocomplete="off" autocapitalize="characters" value="${esc(t || '')}" placeholder="Team number, e.g. 52111A"></div>
  <div class="ff"><div class="lbl" id="l_as_to">Who scouts it</div>${dd('as_to', '', [['', 'Anyone on the team'], ...NAMES.map(n => [n, n === name ? n + ' (you)' : n])], { label: 'Who scouts it' })}</div>
  <label class="chk"><input type="checkbox" id="as_asap" ${asap ? 'checked' : ''}><span><b>ASAP</b><span class="mut">Goes straight to the top of their scouting order.</span></span></label>
  <div class="ff"><label for="as_note">Note <span class="mut">(optional)</span></label><input id="as_note" maxlength="120" autocomplete="off" placeholder="e.g. Watch their auto in Q12"></div>
  <p class="mut" id="as_msg" role="status"></p>
  <div class="foot"><button type="button" data-r="x">Cancel</button><button type="button" class="p" data-r="ok">${asap ? 'Send ASAP' : 'Assign'}</button></div></div>`;
  const end = () => { document.removeEventListener('keydown', key, true); closeMenu(true); const fin = () => { d.remove(); if (prev && prev.isConnected) prev.focus({ preventScroll: true }); if (dirty) render() }; if (reduced()) fin(); else { d.classList.add('closing'); setTimeout(fin, 160) } };
  const key = e => { if (e.key === 'Escape' && !menuEl) { e.preventDefault(); e.stopPropagation(); end() } };
  const go = () => {
    const tm = norm($('#as_team').value), to = (DDS.as_to && DDS.as_to.value) || '', hurry = $('#as_asap').checked, note = $('#as_note').value.trim().slice(0, 120);
    if (!tm || !teams().some(x => x.number === tm)) { $('#as_msg').textContent = 'Pick a team at this event.'; return }
    if (tm === US) { $('#as_msg').textContent = 'That’s us. Pick another team.'; return }
    put('notes', jobId(tm, to), { eventId: ev, kind: 'assign', ref: tm, refName: tName(tm), to, by: name || 'Someone', asap: hurry, note, ts: Date.now() });
    toast((hurry ? 'ASAP: ' : '') + (to ? (to === name ? 'You’re' : to + ' is') + ' down to scout ' + tm : 'Asked the team to scout ' + tm));
    end();
  };
  d.addEventListener('click', e => { if (e.target === d) { end(); return } const b = e.target.closest('[data-r]'); if (!b) return; if (b.dataset.r === 'x') end(); else go() });
  d.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !menuEl) { e.preventDefault(); go() } });
  document.addEventListener('keydown', key, true);
  document.body.appendChild(d); (t ? $('#as_to') : $('#as_team')).focus();
}

// Who did what, newest first: scouting entries and claims from the whole team.
function activityCard() {
  const items = S.notes.filter(n => n.eventId === ev && (n.kind === 'scout' || n.kind === 'assign' || (n.kind === 'claim' && claimOf(n.ref) === n))).sort((a, b) => b.ts - a.ts).slice(0, 10);
  if (!items.length) return '';
  return `<div class="card"><h2>Team activity</h2><div class="list">${items.map(n => `<div class="trow" data-act="startscout" data-t="${esc(n.ref)}"><span class="avatar">${esc(((n.by || '?')[0] || '?').toUpperCase())}</span><div class="grow"><div><b>${esc(n.by || 'Someone')}</b> ${n.kind === 'claim' ? 'called dibs on' : n.kind === 'assign' ? 'asked ' + (n.to ? (n.to === name ? 'you' : esc(n.to)) : 'the team') + ' to scout' : 'scouted'} <b>${esc(n.ref)}</b>${n.kind === 'assign' && n.asap ? ' <span class="mtag asap">ASAP</span>' : ''}</div><div class="mut">${n.kind === 'claim' ? 'Dibs' : n.kind === 'assign' ? (jobDone(n) ? 'Done' : 'Open') : n.matchLabel ? 'Match ' + esc(n.matchLabel) : 'Overall'} · ${when(n.ts)}</div></div><span class="chev" aria-hidden="true">›</span></div>`).join('')}</div></div>`;
}
function claimBar(t) {
  const by = scoutedBy(t).filter(w => w !== name), cl = claimOf(t);
  return (by.length ? `<p class="mut hint">Also scouted by <b>${by.map(esc).join(', ')}</b>.</p>` : '') + (cl && cl.by !== name ? `<p class="mut hint"><b>${esc(cl.by)}</b> has dibs on this team.</p>` : '');
}
function newDraft(t, matchId) {
  const m = matchId && S.matches.find(x => x.id === matchId);
  return { id: scoutId(t, name, matchId), eventId: ev, kind: 'scout', ref: t, by: name, ts: Date.now(), text: '', match: matchId || '', matchLabel: m ? m.label : '' };
}
function loadDraft(t, matchId) { const id = scoutId(t, name, matchId), ex = S.notes.find(n => n.id === id); draft = ex ? { ...ex } : newDraft(t, matchId) }
let saveT = null;
function saveDraft(ms = 600) { clearTimeout(saveT); saveT = setTimeout(flushDraft, ms) }
// Write the draft now if an autosave is pending (called before leaving the form so the last edits aren't lost).
// It's sent quietly: the form already shows what was typed, so there's nothing to re-render.
function flushDraft() { if (saveT === null) return; clearTimeout(saveT); saveT = null; if (draft) { draft.by = name; draft.ut = Date.now(); send({ col: 'notes', id: draft.id, data: { ...draft }, mode: 'set' }, true) } }
// One saved scouting entry, as teammates read it: grouped, every value labelled, empty fields left out.
const sum = n => {
  const r5 = v => v ? v + ' / 5' : '', pts = v => v ? esc(v) + ' pts' : '';
  const kv = (l, v) => v ? `<div class="kv"><span>${l}</span><b>${v}</b></div>` : '';
  const tx = (l, v) => v ? `<div class="kv txt"><span>${l}</span><div>${esc(v)}</div></div>` : '';
  const grp = (t, ...rows) => { const h = rows.join(''); return h ? `<div class="sg"><h4>${t}</h4>${h}</div>` : '' };
  return `<div class="note entry"><div class="ehead"><b>${n.matchLabel ? 'Match ' + esc(n.matchLabel) : 'Overall scouting'}</b><span class="mut">${esc(n.by || '')} · ${when(n.ts)}</span></div>` +
    grp('Autonomous', kv('Auto points', pts(n.autoPts)), kv('Auto consistency', r5(n.autoCons)), tx('What their auto does', n.autoNotes)) +
    grp('Driver', kv('Driver skill', r5(n.driver)), kv('Driver consistency', r5(n.driverCons)), tx('Driving notes', n.driveNotes)) +
    grp('Robot', tx('Type & design', n.robotType), kv('Speed', r5(n.speed)), kv('Durability', r5(n.durability))) +
    grp('Scoring', kv('Scoring ability', r5(n.scoring)), kv('Scores reliably?', esc(n.reliable || '')), kv('Scoring speed', r5(n.scoreSpeed)), kv('Cycle time', n.cycleTime ? esc(n.cycleTime) + ' s' : ''), kv('Scoring consistency', r5(n.scoreCons))) +
    grp('Toggle', kv('Holds a toggle', esc(n.toggle || '')), tx('Toggle mechanism', n.toggleMech), !n.toggleMech && n.toggleQ ? kv('Mechanism rating (old form)', r5(n.toggleQ)) : '') +
    grp('Overall', kv('Overall rating', r5(n.overall)), (g => g ? kv('Suggested overall', g.avg.toFixed(1) + ' / 5') : '')(suggest(n)), kv('Good team?', esc(n.good || '')), tx('Comments', n.comments)) + `</div>`;
};

// ---------- Robot photos ----------
// Photos are shrunk on the phone (about 1000 px, 100-150 KB) and kept in D1 beside the team's other data, but not in the synced
// state: a team's photos are fetched when its page opens. New ones wait in a queue (localStorage) until there is a connection.
// The server keeps photos for the team's 5 most recent events only, so older ones vanish by themselves.
const PH = {}; // `${event}|${team}` -> photos from the server
let pq = lsJ('pq') || [], phBusy = false, phFor = null;
const phKey = (e, t) => e + '|' + t;
const savePq = () => { try { localStorage.setItem('pq', JSON.stringify(pq)); return true } catch (e) { return false } };
const phList = num => [...((PH[phKey(ev, num)] || {}).list || []), ...pq.filter(q => q.eventId === ev && q.team === num).map(q => ({ ...q, wait: true }))];
async function phLoad(num) {
  const k = phKey(ev, num), cur = PH[k]; if (cur && (cur.busy || Date.now() - cur.at < 30000)) return;
  PH[k] = { list: cur ? cur.list : [], at: 0, busy: true };
  try { const d = await api('/photos', { eventId: ev, team: num }); PH[k] = { list: d.photos || [], at: Date.now() } }
  catch (e) { PH[k] = { list: cur ? cur.list : [], at: Date.now() - 20000 } }
  if (mTeam === num || (tab === 'scout' && scTeam === num)) render();
}
async function phFlush() {
  if (phBusy || !code || spec) return; phBusy = true;
  try {
    while (pq.length) {
      const q = pq[0];
      try {
        const d = await api('/photo', { mode: 'add', id: q.id, eventId: q.eventId, team: q.team, img: q.img, by: q.by });
        const e = PH[phKey(q.eventId, q.team)]; if (e) e.list = [...e.list.filter(x => x.id !== q.id), d.photo];
      } catch (e) {
        if (e instanceof NetErr || e instanceof AuthErr) break;
        toast('A photo couldn’t be saved: ' + e.message); // rejected by the server: drop it
      }
      pq.shift(); savePq();
    }
  } finally { phBusy = false; if (mTeam || (tab === 'scout' && scTeam)) render(); setStatus() }
}
// Read the picture, turn it upright, scale it down and compress until it is small enough.
async function phShrink(file) {
  let src, w, h, done = () => { };
  if (window.createImageBitmap) { try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); w = src.width; h = src.height; done = () => src.close && src.close() } catch (e) { src = null } }
  if (!src) {
    const u = URL.createObjectURL(file); src = new Image(); src.src = u; await src.decode(); w = src.naturalWidth; h = src.naturalHeight; done = () => URL.revokeObjectURL(u);
  }
  try {
    let side = 1000;
    for (let tries = 0; tries < 6; tries++) {
      const k = Math.min(1, side / Math.max(w, h)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
      c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
      for (const q of [0.72, 0.6, 0.5]) { const u = c.toDataURL('image/jpeg', q); if (u.length <= 190000) return u }
      side = Math.round(side * 0.8);
    }
    throw new Error('too big');
  } finally { done() }
}
async function phAdd(files, num) {
  if (spec || !num) return;
  const have = phList(num).length, room = 3 - have;
  if (room <= 0) { toast('That team already has 3 photos. Delete one first.'); return }
  const list = [...files].filter(f => /^image\//.test(f.type) || !f.type).slice(0, room);
  if (files.length > room) toast('Only ' + room + ' more photo' + (room === 1 ? '' : 's') + ' fit for this team.');
  for (const f of list) {
    try {
      const img = await phShrink(f);
      pq.push({ id: 'ph_' + uid(), eventId: ev, team: num, img, by: name || '', t: Date.now() });
      if (!savePq()) { pq.pop(); toast('Your phone has no room to keep that photo. Connect and send the waiting ones first.'); break }
    } catch (e) { toast('That photo couldn’t be read. Try another.') }
  }
  render(); phFlush();
}
const phInput = (() => { // lives outside the page so a refresh can't drop it while the camera is open
  const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.multiple = true; i.hidden = true; i.setAttribute('aria-hidden', 'true');
  i.addEventListener('change', () => { const f = [...i.files], t = phFor; i.value = ''; if (f.length) phAdd(f, t) });
  document.addEventListener('DOMContentLoaded', () => document.body.appendChild(i)); if (document.body) document.body.appendChild(i);
  return i;
})();
function phPick(num, cam) { phFor = num; if (cam) phInput.setAttribute('capture', 'environment'); else phInput.removeAttribute('capture'); phInput.multiple = !cam; phInput.click() }
function phView(id, num) {
  const p = phList(num).find(x => x.id === id); if (!p) return;
  const d = document.createElement('div'); d.id = 'phv'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', 'Robot photo'); d.tabIndex = -1;
  d.innerHTML = `<img src="${p.img}" alt="Robot photo of team ${esc(p.team)}"><button class="p" type="button">Close</button>`;
  const end = () => { document.removeEventListener('keydown', key, true); d.remove() }, key = e => { if (e.key === 'Escape') { e.stopPropagation(); end() } };
  d.addEventListener('click', end); document.addEventListener('keydown', key, true); document.body.appendChild(d); d.querySelector('button').focus();
}
function photosInner(num) {
  const ph = phList(num), cur = PH[phKey(ev, num)], full = ph.length >= 3, t = esc(num);
  return `${ph.length ? `<div class="phgrid">${ph.map(p => `<div class="pht"><button type="button" class="phimg" data-act="phview" data-id="${esc(p.id)}" data-t="${t}" aria-label="View photo"><img src="${p.img}" alt="Robot photo of team ${t}" loading="lazy"></button>${p.wait ? '<span class="phwait">Waiting to send</span>' : `<button type="button" class="x" data-act="phdel" data-id="${esc(p.id)}" data-t="${t}" aria-label="Delete photo">×</button>`}</div>`).join('')}</div>` : `<p class="mut">${cur && cur.busy ? 'Loading photos…' : 'No photos yet.'}</p>`}
  <div class="foot"><button data-act="phgal" data-t="${t}" ${full ? 'disabled' : ''}>From gallery</button><button data-act="phcam" data-t="${t}" ${full ? 'disabled' : ''}>Take photo</button></div>`;
}
const photosNote = 'Up to 3 per team. Photos are kept for your 5 most recent events, then removed.';
// On a team's page: the robot photos taken while scouting, to look at (tap for full size). Adding and deleting happen in the scouting form.
const photosStrip = num => { const ph = phList(num); return ph.length ? `<div class="phstrip" aria-label="Robot photos">${ph.map(p => `<button type="button" class="phimg" data-act="phview" data-id="${esc(p.id)}" data-t="${esc(num)}" aria-label="View robot photo"><img src="${p.img}" alt="Robot photo of team ${esc(num)}" loading="lazy">${p.wait ? '<span class="phwait">Waiting to send</span>' : ''}</button>`).join('')}</div>` : '' };
// In the scouting form: a block inside the Robot section.
const clipsField = num => `<div class="ff"><div class="lbl">Livestream clips</div><div class="mut hint">Moments of their matches saved from the livestream. Tap one to watch it.</div>${clipsBody(num)}</div>`;
const photosField = num => `<div class="ff"><div class="lbl">Robot photos</div><div class="mut hint">Take a picture of their robot. ${photosNote}</div>${photosInner(num)}</div>`;

// Everything the VEX app shows for a team, for the whole season: skills, record, event history, awards.
// A section that folds away. It remembers whether you opened it (dState), so a teammate's change doesn't snap it shut.
const fold = (id, title, body, def, sub) => `<details class="card fold" id="${id}" ${det(id, def)}><summary><h2>${title}</h2>${sub ? `<span class="mut fsub">${sub}</span>` : ''}</summary>${body}</details>`;
// How the team is doing at THIS event: rank (tap to find it in the rankings), record, skills here, and the finer numbers behind "Advanced stats".
function eventCard(num) {
  const st = stats(), r = st.by.get(num), k = skillOf(num, 'event'), ts = teams().length;
  const rows = skillRows('event', 'c'), idx = rows.findIndex(x => x.team === num), got = rows.filter(x => x.c != null).length;
  if (!r && !k) return fold('d-event', 'This event', `<p class="mut">No results for this team here yet. They show up once it has played a qualification match or a skills run.</p>`, true);
  const rankTile = r ? [r.rank ?? '–', st.official ? 'Rank' : 'Calculated rank', ts ? 'of ' + ts + ' ›' : '›', `data-act="goteamrank" data-t="${esc(num)}" aria-label="Rank ${r.rank ?? 'unknown'}: show ${esc(num)} in the rankings"`] : null;
  const top = r ? tiles([rankTile, [rec(r), 'W-L-T', pct(r.w, r.w + r.l + r.t) + ' wins'], [r.wp ?? '–', 'Win points', r.ap != null ? 'AP ' + r.ap + ' · SP ' + (r.sp ?? '–') : '']], 't3') : '';
  const sk = k ? `<h3>Skills at this event</h3>` + tiles([[fmt(k.c), 'Combined', k.c != null && idx >= 0 ? 'Rank ' + (idx + 1) + ' of ' + got : ''], [fmt(k.d), 'Driver', has(k.da) ? k.da + (k.da === 1 ? ' run' : ' runs') : ''], [fmt(k.p), 'Auton', has(k.pa) ? k.pa + (k.pa === 1 ? ' run' : ' runs') : '']], 't3') : '';
  const adv = r ? `<details class="sub" id="d-evadv" ${det('d-evadv', false)}><summary>Advanced stats</summary>${tiles([[f1(r.opr), 'OPR', 'points added to the alliance'], [f1(r.dpr), 'DPR', 'points allowed'], [sgn(r.ccwm), 'CCWM', 'winning margin'], [f1(r.avg), 'Avg score', 'per match'], [r.high ?? '–', 'High score', ''], [r.sp ?? '–', 'SP', 'strength of schedule']])}</details>` : '';
  return fold('d-event', 'This event', top + sk + adv, true);
}
function seasonCard(num) {
  const e = evObj(), d = stDoc(), s = d && d.teams && d.teams[num];
  if (!e || !e.reid) return fold('d-season', 'Season stats', `<p class="mut">Skills scores, season record and awards come from VEX Events, so they need an event imported with its event code.</p>`, false);
  if (!d) return fold('d-season', 'Season stats', `<p class="mut">${spec ? 'Not loaded yet.' : 'Not loaded yet. Open Event → Skills and tap <b>Load season stats</b>.'}</p>`, false);
  if (!s || s.err) return fold('d-season', 'Season stats', `<p class="mut">${s ? 'VEX Events didn’t give us this team’s season. Try Refresh on the Skills page.' : 'No season data for this team (added by hand, or new this event).'}</p>`, false);
  const all = skillRows('season', 'c'), idx = all.findIndex(r => r.team === num), c = sumOf(s.d, s.p), got = all.filter(r => r.c != null).length;
  const hist = (s.ev || []).slice().reverse(), sh = (s.sh || []).slice().reverse();
  const here = id => id === e.reid ? ' <span class="pill">this event</span>' : '';
  return fold('d-season', 'Season stats', `<p class="mut">${esc([s.gr, s.rb ? 'Robot: ' + s.rb : ''].filter(Boolean).join(' · '))}${s.part ? ' · some data is missing, Refresh on the Skills page to retry' : ''}</p>
  <h3>Skills</h3>
  ${tiles([[fmt(c), 'Combined', c != null && idx >= 0 ? 'Rank ' + (idx + 1) + ' of ' + got + ' here' : ''], [fmt(s.d), 'Best driver', s.dAvg != null ? 'avg ' + fmt(s.dAvg) : ''], [fmt(s.p), 'Best auton', s.pAvg != null ? 'avg ' + fmt(s.pAvg) : '']])}
  ${sh.length ? `<div class="tblwrap"><table class="rk sm"><thead><tr><th>Event</th><th>Driver</th><th>Auton</th><th>Total</th></tr></thead><tbody>${sh.map(x => `<tr><td>${esc(x.n)}${here(x.id)}</td><td>${fmt(x.d)}${x.da ? ` <small>(${x.da} tries)</small>` : ''}</td><td>${fmt(x.p)}${x.pa ? ` <small>(${x.pa} tries)</small>` : ''}</td><td><b>${fmt(sumOf(x.d, x.p))}</b></td></tr>`).join('')}</tbody></table></div>` : '<p class="mut">No skills runs this season.</p>'}
  <h3>Season record</h3>
  ${s.played ? tiles([[s.w + '-' + s.l + '-' + s.t, 'W-L-T', pct(s.w, s.played) + ' wins'], [fmt(s.avg), 'Avg score', 'per match'], [fmt(s.hi), 'High score', ''], [(s.ev || []).length, 'Events', s.played + ' matches']]) : '<p class="mut">No qualification matches played this season.</p>'}
  ${hist.length ? `<div class="tblwrap"><table class="rk sm"><thead><tr><th>Event</th><th>Rank</th><th>W-L-T</th><th>Avg</th></tr></thead><tbody>${hist.map(x => `<tr><td>${esc(x.n)}${here(x.id)}</td><td>${x.rank ?? '–'}</td><td>${x.w}-${x.l}-${x.t}</td><td>${fmt(x.avg)}</td></tr>`).join('')}</tbody></table></div>` : ''}
  <h3>Awards</h3>${(s.aw || []).map(a => `<div class="award"><b>${esc(a[0])}</b>${a[1] ? `<div class="mut">${esc(a[1])}</div>` : ''}</div>`).join('') || '<p class="mut">No awards this season.</p>'}`, false);
}

// A team's matches in plain words: the next one (and whether it is with or against us), how many they won and lost, and which matches we share.
function teamMatches(num) {
  const ms = matches().filter(m => m.red.includes(num) || m.blue.includes(num)); if (!ms.length) return { body: '<span class="mut">No matches yet.</span>', sub: '' };
  const played = ms.filter(scored), upcoming = ms.filter(m => !scored(m)), next = upcoming[0];
  const won = played.filter(m => resFor(m, num) === 'w').length, tied = played.filter(m => resFor(m, num) === 't').length, lost = played.length - won - tied;
  const who = spec ? esc(US) : 'us', rel = m => { const r = side(m, num); return r === 'ally' ? 'with ' + who : r === 'opp' ? 'against ' + who : '' };
  const away = next ? matches().filter(m => !scored(m)).indexOf(next) : -1;
  const nextSub = next ? [away <= 0 ? 'up next' : 'in ' + away + (away === 1 ? ' match' : ' matches'), tOf(next.sched), rel(next)].filter(Boolean).join(' · ') : 'all played';
  const withUs = ms.filter(m => side(m, num) === 'ally'), against = ms.filter(m => side(m, num) === 'opp');
  const lab = a => a.map(m => `<button class="chip" data-act="mteam" data-t="${esc(num)}" data-id="${esc(m.id)}">${esc(m.label)}</button>`).join('');
  const rows = [withUs.length ? `<div class="trel"><span>With ${who}</span><div>${lab(withUs)}</div></div>` : '', against.length ? `<div class="trel"><span>Against ${who}</span><div>${lab(against)}</div></div>` : ''].join('');
  const body = tiles([[next ? esc(next.label) : '–', 'Next match', esc(nextSub)], [won + '–' + lost + (tied ? '–' + tied : ''), 'Won–lost', 'of ' + played.length + ' played'], [ms.length, 'Matches', upcoming.length + ' to play']], 't3') +
    (rows ? `<div class="trels">${rows}</div>` : (spec ? '' : `<p class="mut">No matches with or against us.</p>`)) +
    `<details class="sub" id="d-tallm" ${det('d-tallm', false)}><summary>All ${ms.length} matches</summary><div class="chips">${ms.map(m => `<button class="chip" data-act="mteam" data-t="${esc(num)}" data-id="${esc(m.id)}" aria-label="Show ${esc(m.label)} in ${esc(num)}’s matches">${esc(m.label)}</button>`).join('')}</div></details>`;
  return { body, sub: next ? 'Next ' + next.label + (played.length ? ' · ' + won + '–' + lost : '') : played.length ? won + '–' + lost : '' };
}
// The lines under a team's name: the school (organisation), then where it is. The place comes with the event's team list
// (events imported before it was added get it from the season stats until the next Update).
function teamSub(t) {
  const st = stDoc(), s = st && st.teams && st.teams[t.number];
  const place = [t.city, t.region, t.country].filter(Boolean).join(', ') || (s && s.loc) || '';
  return [esc(t.school || ''), place ? `<span class="place">${esc(place)}</span>` : ''].filter(Boolean).join('');
}
function vTeam(num) {
  const head = (title, sub, act) => `<div class="sheethead"><div class="grow"><h2>${title}</h2>${sub ? `<div class="mut">${sub}</div>` : ''}</div>${act || ''}<button data-act="close">Close</button></div>`;
  const ms = matches().filter(m => m.red.includes(num) || m.blue.includes(num));
  const tm = teamMatches(num), matchesCard = fold('d-tmatches', 'Matches', tm.body + (JUMPER_ON ? `<div class="foot"><button class="pb" data-act="tsopen" data-t="${esc(num)}">${IC_PLAY}Streams from all their events</button></div>` : ''), false, tm.sub);
  if (spec) { // spectators get the public side only: this event, season stats and matches. No scouting, notes or picklist.
    const t = teams().find(x => x.number === num) || { number: num, name: '', school: '' };
    return head(`<span class="num">${esc(num)}</span> ${esc(t.name)}`, teamSub(t)) + eventCard(num) + matchesCard + seasonCard(num);
  }
  if (num === US) return head(`<span class="num">${esc(num)}</span> ${esc(tName(num) || 'Us')}`, teamSub(teams().find(x => x.number === num) || { number: num })) + `<div class="card">That’s us. Scouting and team notes are turned off for our own team.</div>` + eventCard(num) + matchesCard + seasonCard(num);
  const t = teams().find(x => x.number === num) || { number: num, name: '', school: '' };
  const sc = notes('scout', num), qn = notes('team', num), rq = notes('req', num);
  const avg = f => { const v = sc.map(s => parseFloat(s[f])).filter(x => x > 0); return v.length ? (v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) : '-' };
  const avgBody = `<p class="mut">From ${sc.length} ${sc.length === 1 ? 'entry' : 'entries'}. Ratings are out of 5.</p>${sc.length ? tiles([[avg('autoPts'), 'Auto points'], [avg('driver'), 'Driver skill'], [avg('speed'), 'Speed'], [avg('scoring'), 'Scoring'], [avg('scoreSpeed'), 'Scoring speed'], [(c => c === '-' ? c : c + ' s')(avg('cycleTime')), 'Cycle time'], [avg('durability'), 'Durability'], [avg('overall'), 'Overall'], [(v => v.length ? (v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) : '-')(sc.map(x => suggest(x)).filter(Boolean).map(g => g.avg)), 'Suggested overall', 'average of the ratings']]) : ''}`;
  const entriesBody = `${sc.map(s => sum(s)).join('') || '<span class="mut">None yet</span>'}${qn.length ? `<h3>Older quick notes</h3>${qn.map(noteRow).join('')}` : ''}<div class="foot">${sc.length ? `<button class="d" data-act="clearscout" data-t="${num}">Clear all scouting entries</button>` : ''}${qn.length ? `<button class="d" data-act="clearnotes" data-t="${num}">Clear older quick notes</button>` : ''}</div>`;
  const au = auTeam(num), tail = `${matchesCard}
  ${seasonCard(num)}
  ${fold('d-treq', 'Alliance requests', rq.map(n => `<div class="note">${esc(n.text)}</div>`).join('') || '<span class="mut">None</span>', false, rq.length ? String(rq.length) : '')}
  ${t.id ? `<div class="foot"><button class="d" data-act="delteam" data-id="${t.id}">Remove team from this event</button></div>` : ''}`; // on a laptop the Auto Scout notes get their own side, next to everything else
  return head(`<span class="num">${esc(num)}</span> ${esc(t.name)}`, teamSub(t)) + lapWrap('two tsheet', lapWrap('col', `<button class="p wide" data-act="scoutfrom" data-t="${esc(num)}">Scout this team</button>
  <div class="row tjob"><button data-act="assign" data-t="${esc(num)}">Assign to a scout</button><button data-act="asap" data-t="${esc(num)}">Scout ASAP</button></div>
  ${(js => js.length ? `<p class="mut tjobs">${js.map(a => `${a.asap ? '<span class="mtag asap">ASAP</span> ' : ''}${a.to ? (a.to === name ? 'You’re' : esc(a.to) + ' is') + ' down to scout them' : 'Any of us can scout them'}, asked by ${jobFrom(a)}`).join('<br>')}</p>` : '')(jobs().filter(a => a.ref === num))}
  ${photosStrip(num)}
  ${eventCard(num)}
  ${fold('d-tavg', 'Scouting', avgBody + `<details class="sub" id="d-tentries" ${det('d-tentries', false)}><summary>Scouting entries${sc.length || qn.length ? ' (' + (sc.length + qn.length) + ')' : ''}</summary>${entriesBody}</details>`, true, sc.length ? sc.length + (sc.length === 1 ? ' entry' : ' entries') : '')}
  ${lap && au ? tail : ''}`) + lapWrap('col', `${au}
  ${fold('d-tclips', auClipsOf(num).length ? 'Clips we saved' : 'Clips', clipsBody(num), false, notes('clip', num).length ? String(notes('clip', num).length) : '')}
  ${lap && au ? '' : tail}`));
}

function vPick() {
  const e = evObj(); if (!e) return empty('Pick an event first.');
  const p = e.picks || [], avail = teams().filter(t => t.number !== US && !p.includes(t.number));
  const list = `<div class="card"><h2>Our picklist</h2><p class="mut">Hold the ≡ handle and drag to reorder, or use the arrows. #1 is who we want most.</p><div id="pklist">${p.map((n, i) => `<div class="pk" data-i="${i}" data-flip="${esc(n)}"><span class="grip" title="Drag to reorder">≡</span><span class="num" style="width:34px;color:var(--accent-text)">${i + 1}</span><div style="flex:1;cursor:pointer" data-act="team" data-t="${n}"><span class="num">${n}</span>${esc(tName(n))}<div class="mut">${(r => r ? 'Rank ' + (r.rank ?? '–') + ' · OPR ' + f1(r.opr) + ' · ' : '')(stats().by.get(n))}${notes('req', n).length ? 'Asked to ally · ' : ''}${notes('scout', n).length} scouting entries</div></div><span class="arrows"><button data-act="pup" data-i="${i}" aria-label="Move up" ${i ? '' : 'disabled'}>▲</button><button data-act="pdn" data-i="${i}" aria-label="Move down" ${i < p.length - 1 ? '' : 'disabled'}>▼</button></span><button class="d x" data-act="prm" data-i="${i}" aria-label="Remove ${esc(n)}">×</button></div>`).join('') || empty('Nothing yet. Tap a team below to add it.')}</div></div>
  `, rest = `<div class="card"><h2>Alliance requests</h2><p class="mut">Teams that asked to ally with us, and what they say they’re good at.</p>
    <div class="row"><input id="rq_t" data-combo="teams" autocomplete="off" placeholder="Team #" class="narrow"><input id="rq_x" placeholder="Their strengths"><button data-act="addreq">Add</button></div>
    ${notes('req').map(n => `<div class="note ${fresh(n)}"><div class="ntext"><b>${esc(n.ref)}</b> ${esc(tName(n.ref))} — ${esc(n.text)}</div><small>${esc(n.by || '')}${p.includes(n.ref) ? '<span>· On the picklist</span>' : `<button class="link" data-act="addpick" data-t="${esc(n.ref)}">Add to picklist</button>`}<button class="d" data-act="delnote" data-id="${n.id}">Delete</button></small></div>`).join('')}</div>
  <div class="card"><h2>Still to pick</h2><p class="mut">Tap a team to add it to the list.</p>${avail.map(t => `<button class="chip pkc" data-act="addpick" data-t="${t.number}">${t.number}${t.name ? `<small>${esc(t.name)}</small>` : ''}</button>`).join('') || '<span class="mut">Every team is on the list.</span>'}</div>`, sug = auPicks(p);
  return lapWrap('two', lapWrap('col', sug || list) + lapWrap('col', (sug ? list : '') + rest)) + tlist();
}
const setPicks = p => upd('events', ev, { picks: p });

// ---------- our own pop-ups (instead of the browser's) ----------
// dd(): a button that looks like a dropdown and opens our menu. Team-number boxes get the same menu as suggestions.
// ask(): a confirm box. Both follow the theme, work with the keyboard and respect reduce-motion.
const DDS = {};
function dd(id, cur, options, o = {}) {
  DDS[id] = { options, f: o.f, value: o.value };
  const hit = options.find(x => x[0] === (cur || '')) || options[0], ph = !(cur || ''); 
  return `<button type="button" class="sel" id="${id}" data-act="dd" aria-haspopup="listbox" aria-expanded="false"${o.label ? ` aria-label="${esc(o.label)}"` : ''}><span class="sv ${ph && id !== 'evsel' ? 'ph' : ''}">${esc(hit ? hit[1] : '')}</span><span class="chev" aria-hidden="true">›</span></button>`;
}
let menuEl = null, menuFor = null, menuItems = [], menuAct = -1, menuPick = null, menuCombo = false;
function placeMenu() {
  if (!menuEl || !menuFor || !menuFor.isConnected) return closeMenu();
  const r = menuFor.getBoundingClientRect(), vh = innerHeight, below = vh - r.bottom - 12, above = r.top - 12, up = below < 180 && above > below;
  const small = r.width < 120, mw = Math.min(innerWidth - 16, Math.max(r.width, menuCombo || small ? 220 : 0));
  menuEl.style.width = mw + 'px'; menuEl.style.left = Math.max(8, Math.min(small ? r.right - mw : r.left, innerWidth - mw - 8)) + 'px';
  menuEl.style.maxHeight = Math.max(120, Math.min(340, up ? above : below)) + 'px';
  if (up) { menuEl.style.top = ''; menuEl.style.bottom = (vh - r.top + 4) + 'px' } else { menuEl.style.bottom = ''; menuEl.style.top = (r.bottom + 4) + 'px' }
}
function showMenu(anchor, items, onPick, combo) {
  closeMenu(true);
  menuFor = anchor; menuItems = items; menuPick = onPick; menuCombo = combo; menuAct = Math.max(0, items.findIndex(x => x.sel));
  menuEl = document.createElement('div'); menuEl.id = 'menu'; menuEl.setAttribute('role', 'listbox');
  menuEl.innerHTML = items.map((x, i) => `<button type="button" role="option" tabindex="-1" class="mi ${x.sel ? 'on' : ''} ${x.dim ? 'dim' : ''}" data-act="mpick" data-i="${i}" aria-selected="${!!x.sel}">${x.html}</button>`).join('') || '<div class="mi none">No matches</div>';
  menuEl.addEventListener('mousedown', e => e.preventDefault()); // keep focus where it is (the text box, while typing)
  document.body.appendChild(menuEl); anchor.setAttribute('aria-expanded', 'true'); placeMenu(); markMenu(!combo);
}
function markMenu(focus) {
  if (!menuEl) return;
  menuEl.querySelectorAll('.mi[data-i]').forEach((b, i) => { b.classList.toggle('act', i === menuAct); if (i === menuAct) { b.scrollIntoView({ block: 'nearest' }); if (focus) b.focus({ preventScroll: true }) } });
}
function closeMenu(keepFocus) {
  if (!menuEl) return;
  const a = menuFor; menuEl.remove(); menuEl = menuFor = menuPick = null; menuItems = [];
  if (a) { a.setAttribute('aria-expanded', 'false'); if (!keepFocus && a.isConnected && a.tagName === 'BUTTON') a.focus({ preventScroll: true }) }
  if (!keepFocus && dirty) setTimeout(() => { if (dirty) render() }, 0);
}
function pickMenu(i) { const f = menuPick, x = menuItems[i]; if (!f || !x) return; closeMenu(); f(x.v, x) }
function openDd(b) {
  const d = DDS[b.id]; if (!d) return;
  const cur = d.value !== undefined ? d.value : (d.f ? (draft && draft[d.f]) : b.id === 'evsel' ? ev : b.id === 'scm' ? (draft && draft.match) : '') || '';
  showMenu(b, d.options.map(([v, l]) => ({ v, html: esc(l), sel: v === cur, dim: v === '' })), v => ddPick(b.id, v, d), false);
}
function ddPick(id, v, d) {
  d.value = v;
  if (id === 'evsel' && v === '+add') { tv = 'more'; ls('tv', tv); dState['d-more'] = true; render(); const el = $('#d-more'); if (el) el.scrollIntoView({ block: 'start' }) }
  else if (id === 'evsel') { ev = v; ls('ev', ev); render(); openNow() }
  else if (id === 'mft') { mfT = v; ls('mft', mfT); render(); openNow(true) }
  else if (id === 'scm') { flushDraft(); loadDraft(scTeam, v); render() }
  else if (id === 'as_to') { const el = $('#as_to'), hit = d.options.find(x => x[0] === v) || d.options[0]; if (el) { el.querySelector('.sv').textContent = hit[1]; el.querySelector('.sv').classList.toggle('ph', !v) } }
  else if (id === 'ebcty') { EB.f.country = v; EB.f.region = ''; EB.f.city = ''; ebPaint() }
  else if (id === 'ebreg') { EB.f.region = v; EB.f.city = ''; if (v && !EB.f.country) EB.f.country = v.split('\u0001')[0]; ebPaint() }
  else if (id === 'ebcity' || id === 'eblvl' || id === 'ebwhen') { EB.f[{ ebcity: 'city', eblvl: 'level', ebwhen: 'when' }[id]] = v; ebPaint() }
  else if (d.f && draft && tab === 'scout') { draft[d.f] = v; saveDraft(0); const el = $('#' + id); if (el) { const hit = d.options.find(x => x[0] === v) || d.options[0]; el.querySelector('.sv').textContent = hit[1]; el.querySelector('.sv').classList.toggle('ph', !v) } }
}
// team suggestions for the number boxes in the manual forms
function comboOpen(inp) {
  const q = inp.value.trim().toLowerCase(), list = teams().filter(t => !q || (t.number + ' ' + t.name).toLowerCase().includes(q)).slice(0, 30);
  if (!list.length || (list.length === 1 && list[0].number.toLowerCase() === q)) return closeMenu(true);
  showMenu(inp, list.map(t => ({ v: t.number, html: `<b>${esc(t.number)}</b> <span class="mut">${esc(t.name)}</span>` })), v => { inp.value = v }, true);
}
document.addEventListener('pointerdown', e => { if (menuEl && !menuEl.contains(e.target) && e.target !== menuFor && !(menuFor && menuFor.contains(e.target))) closeMenu(true) }, true);
addEventListener('resize', placeMenu); addEventListener('scroll', () => { if (menuEl) placeMenu() }, true);
document.addEventListener('focusin', e => { if (e.target.dataset && e.target.dataset.combo) comboOpen(e.target) });
document.addEventListener('focusout', e => { if (menuCombo && e.target === menuFor) setTimeout(() => { if (menuFor === e.target && document.activeElement !== e.target) closeMenu(true) }, 120) });
document.addEventListener('keydown', e => {
  if (!menuEl) return;
  const n = menuItems.length;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(menuCombo) }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (n) { menuAct = (menuAct + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; markMenu(!menuCombo) } }
  else if (e.key === 'Home' || e.key === 'End') { if (!menuCombo) { e.preventDefault(); menuAct = e.key === 'Home' ? 0 : n - 1; markMenu(true) } }
  else if (e.key === 'Enter') { if (n && (!menuCombo || menuAct >= 0)) { e.preventDefault(); pickMenu(menuAct) } }
  else if (e.key === 'Tab') closeMenu(true);
}, true);
document.addEventListener('input', e => { if (e.target.dataset && e.target.dataset.combo) { menuAct = 0; comboOpen(e.target) } });

function ask(title, msg, ok) {
  return new Promise(done => {
    const prev = document.activeElement, d = document.createElement('div'); d.id = 'dlg';
    d.innerHTML = `<div class="dbox" role="alertdialog" aria-modal="true" aria-labelledby="dlg_t" aria-describedby="dlg_m"><h2 id="dlg_t">${esc(title)}</h2><p class="mut" id="dlg_m">${esc(msg)}</p><div class="foot"><button type="button" data-r="0">Cancel</button><button type="button" class="dng" data-r="1">${esc(ok || 'Confirm')}</button></div></div>`;
    const end = r => { document.removeEventListener('keydown', key, true); const fin = () => { d.remove(); if (prev && prev.isConnected) prev.focus({ preventScroll: true }); done(r) }; if (reduced()) fin(); else { d.classList.add('closing'); setTimeout(fin, 160) } };
    const key = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(false) }
      else if (e.key === 'Tab') { const bs = [...d.querySelectorAll('button')], i = bs.indexOf(document.activeElement); e.preventDefault(); bs[(i + (e.shiftKey ? -1 : 1) + bs.length) % bs.length].focus() }
    };
    d.addEventListener('click', e => { if (e.target === d) end(false); else { const r = e.target.closest('[data-r]'); if (r) end(r.dataset.r === '1') } });
    document.addEventListener('keydown', key, true);
    document.body.appendChild(d); d.querySelector('[data-r="0"]').focus();
  });
}

// ---------- hidden admin menu: tap the Invictus logo 11 times ----------
// The admin code is only ever held in the input box and one request; it is never stored or kept in a variable.
let logoTaps = 0, logoT;
function adminMenu() {
  if ($('#dlg')) return;
  const prev = document.activeElement, d = document.createElement('div'); d.id = 'dlg';
  d.innerHTML = `<div class="dbox" role="dialog" aria-modal="true" aria-labelledby="adm_t"><h2 id="adm_t">Admin</h2><p class="mut">Reset or remove a team’s code.</p>
  <input id="adm_code" type="password" autocomplete="off" placeholder="Admin code" aria-label="Admin code"><input id="adm_team" autocapitalize="characters" autocomplete="off" placeholder="Team number, e.g. 52111A" aria-label="Team number">
  <p class="mut" id="adm_msg" role="status" style="min-height:1.4em"></p>
  <div class="foot"><button type="button" data-r="x">Close</button><button type="button" class="dng" data-r="remove">Remove team</button><button type="button" class="p" data-r="reset">New code</button></div></div>`;
  const wipe = () => { const c = $('#adm_code'); if (c) c.value = '' };
  const end = () => { wipe(); document.removeEventListener('keydown', key, true); const fin = () => { d.remove(); if (prev && prev.isConnected) prev.focus({ preventScroll: true }) }; if (reduced()) fin(); else { d.classList.add('closing'); setTimeout(fin, 160) } };
  const key = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end() } };
  const say = t => { $('#adm_msg').textContent = t };
  let busy = false;
  async function go(action, btn) {
    if (busy) return;
    const c = $('#adm_code').value, t = norm($('#adm_team').value);
    if (!c || !t) { say('Enter the admin code and a team number.'); return }
    if (action === 'remove' && !sure(btn)) return;
    busy = true; say('Working…');
    try {
      const r = await fetch(API + '/admin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ adminCode: c, team: t, action }) });
      const j = await r.json().catch(() => ({}));
      wipe();
      if (!r.ok) { say(j.error || 'Error ' + r.status); return }
      if (action === 'reset') {
        $('#adm_msg').innerHTML = `Team ${esc(t)} new code: <span class="codeval" style="display:inline-flex;min-height:0;padding:2px 8px">${esc(j.code)}</span>`;
        copyText(j.code).then(() => toast('Code copied'), () => {});
      } else say('Team ' + t + ' removed.');
    } catch (e) { say('No connection.') } finally { busy = false }
  }
  d.addEventListener('click', e => { if (e.target === d) { end(); return } const b = e.target.closest('[data-r]'); if (!b) return; if (b.dataset.r === 'x') end(); else go(b.dataset.r, b) });
  d.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go('reset') } });
  document.addEventListener('keydown', key, true);
  document.body.appendChild(d); $('#adm_code').focus();
}
document.addEventListener('click', e => {
  if (!e.target.closest || !e.target.closest('.credit img')) return;
  clearTimeout(logoT); logoT = setTimeout(() => { logoTaps = 0 }, 3000);
  if (++logoTaps >= 11) { logoTaps = 0; adminMenu() }
});

// ---------- events ----------
function sure(b) {
  if (b.dataset.armed) return true;
  const t = b.textContent; b.dataset.armed = 1; b.classList.add('armed'); b.textContent = 'Tap again to confirm';
  setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.classList.remove('armed'); b.textContent = t } }, 3000);
  return false;
}
// Clipboard API needs https; on a plain-http preview (phone on the same wifi) fall back to the old copy command.
function copyText(t) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t);
  return new Promise((ok, fail) => { const ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select(); let done = false; try { done = document.execCommand('copy') } catch (e) {} ta.remove(); done ? ok() : fail() });
}
function doImport(text, say, after) {
  const sku = parseSku(text);
  if (!sku) { say('No event code found. Paste the code (like RE-V5RC-26-5068) or the event page link.'); return }
  say('Importing…');
  api('/import', { sku }).then(d => { ev = d.eventId; ls('ev', ev); if (after) after(); say(''); toast(`Imported ${d.teams} teams and ${d.matches} matches`); return pull() })
    .catch(e => say('Failed: ' + String(e.message || e).slice(0, 140)));
}
const sayIn = id => t => { const el = $('#' + id); if (el) el.textContent = t };
document.addEventListener('click', e => {
  if (e.target.id === 'modal') { closeModal(); return } // tap outside the team sheet
  const b = e.target.closest('[data-act]'); if (!b) return;
  if (b.dataset.act === 'dd') { if (menuFor === b) closeMenu(); else openDd(b); return }
  if (b.dataset.act === 'mpick') { pickMenu(+b.dataset.i); return }
  const a = b.dataset.act, v = id => $('#' + id)?.value?.trim() || '';
  const me = name || 'Someone';
  segClicked = b.closest('.seg[data-seg]') ? b.closest('.seg[data-seg]').dataset.seg : null;
  if (a === 'tab') { flushDraft(); const o = TABS.findIndex(t => t[0] === tab), n = TABS.findIndex(t => t[0] === b.dataset.v); navAnim = n > o ? 'fwd' : n < o ? 'back' : ''; tab = b.dataset.v; ls('tab', tab); render(); if (tab === 'matches') openNow(); else scrollTo({ top: 0, behavior: 'instant' }) }
  else if (a === 'totop') { if (reduced()) scrollTo({ top: 0, behavior: 'instant' }); else { if (scrollY > innerHeight * 2) scrollTo({ top: innerHeight * 2, behavior: 'instant' }); easeScroll(0) } } // from far down only the last two screens glide past (drawing a hundred cards on the way would stutter)
  else if (a === 'login') {
    const t = norm(v('w_team')), c = $('#codein').value.trim();
    if (!t || !c) { loginErr = 'Enter your team number and team code.'; render(); return }
    const prevTeam = team, prevCode = code; team = t; code = c; spec = false; loginErr = false; wbusy = true; render();
    api('/login', {}).then(d => { wbusy = false; useTeam(t, d.team); ls('code', c); ls('spec', ''); online = true; render(); return flush().then(pull) }).then(schedule)
      .catch(e => { wbusy = false; code = ''; team = prevTeam; if (e instanceof NetErr) loginErr = 'Can’t reach Recon. Check your connection.'; else if (!(e instanceof AuthErr)) loginErr = e.message; render() });
  }
  else if (a === 'spectate') {
    const t = norm(v('w_spec')); if (!t) { loginErr = 'Enter the team number you want to watch.'; render(); return }
    const prevTeam = team; team = t; spec = true; code = ''; loginErr = false; wbusy = true; render();
    api('/login', {}).then(d => { wbusy = false; useTeam(t, d.team); ls('spec', '1'); ls('code', ''); online = true; render(); return pull() }).then(schedule)
      .catch(e => { wbusy = false; spec = false; team = prevTeam; loginErr = e instanceof NetErr ? 'Can’t reach Recon. Check your connection.' : e.message; render() });
  }
  else if (a === 'unwatch') { spec = false; ls('spec', ''); lsJ('cache', null); for (const k of COLS) S[k] = []; ev = ''; ls('ev', ''); lastV = -1; loaded = false; EB.list = null; mTeam = null; wmode = 'spectate'; schedule(); render(); setStatus() }
  else if (a === 'specset') { const on = b.dataset.v === '1'; SPEC_ON = on; render(); api('/spectators', { on }).then(() => toast(on ? 'Spectators can watch your team again' : 'Spectator mode is off for your team')).catch(e => { SPEC_ON = !on; render(); toast('Couldn’t change that: ' + e.message) }) }
  else if (a === 'wmode') { wmode = b.dataset.v; ls('wmode', wmode); loginErr = false; render() }
  else if (a === 'wlookup') {
    const t = norm(v('w_new')); if (!t) return; wbusy = true; loginErr = false; render();
    api('/lookup', { team: t }).then(d => { wlook = d; }).catch(e => { wlook = null; loginErr = e instanceof NetErr ? 'Can’t reach Recon. Check your connection.' : e.message }).finally(() => { wbusy = false; render() });
  }
  else if (a === 'wregister') {
    wbusy = true; loginErr = false; render();
    api('/register', { team: wlook.team.number }).then(d => { wcreated = d; wlook = null }).catch(e => { loginErr = e instanceof NetErr ? 'Can’t reach Recon. Check your connection.' : e.message }).finally(() => { wbusy = false; render() });
  }
  else if (a === 'wcopy') copyText(wcreated.code).then(() => toast('Team code copied'), () => toast('Couldn’t copy – write it down'));
  else if (a === 'wdone') { const w = wcreated; wcreated = null; useTeam(w.team.number, w.team); code = w.code; ls('code', code); wmode = 'join'; online = true; render(); flush().then(pull).then(schedule) }
  else if (a === 'rotate') { if (sure(b)) api('/rotate', {}).then(d => { code = d.code; ls('code', code); render(); const c = $('#codeval'); if (c) { c.textContent = code; c.dataset.shown = '1' } toast('New team code: ' + code + '. The old one no longer works, so share this one.') }).catch(e => toast('Couldn’t make a new code: ' + e.message)) }
  else if (a === 'install') { if (installEvt) { installEvt.prompt(); installEvt.userChoice.finally(() => { installEvt = null; render() }) } }
  else if (a === 'about') { mTeam = ':about'; render() }
  else if (a === 'changes') { mTeam = ':changes'; render() }
  else if (a === 'addname') {
    const n = v('myname').replace(/\s+/g, ' ').slice(0, 30); if (!n) return;
    if (!NAMES.includes(n)) put('config', 'main', { ...cfg(), names: [...NAMES, n] });
    name = n; ls('name', name); $('#myname').value = ''; $('#myname').blur(); render(); pushSync();
  }
  else if (a === 'peek') { const i = $('#codein'), show = i.type === 'password'; i.type = show ? 'text' : 'password'; b.setAttribute('aria-pressed', show); b.setAttribute('aria-label', show ? 'Hide code' : 'Show code'); b.innerHTML = show ? EYE_OFF : EYE; i.focus() }
  else if (a === 'showcode') { const c = $('#codeval'), show = c.dataset.shown !== '1'; c.dataset.shown = show ? '1' : '0'; c.textContent = show ? code : '•'.repeat(Math.max(6, code.length)); b.textContent = show ? 'Hide' : 'Show'; b.setAttribute('aria-pressed', show) }
  else if (a === 'copycode') copyText(code).then(() => toast('Team code copied'), () => toast('Couldn’t copy – tap Show and copy it by hand'));
  else if (a === 'logout') {
    const n = outbox.length, unsent = n ? n + (n === 1 ? ' change hasn’t' : ' changes haven’t') + ' been sent yet and will be lost. ' : '';
    ask('Log out of this device?', unsent + 'To get back in you need the team number and the team code (' + code + '). Make sure you have the code saved before you log out.', 'Log out').then(ok => { if (!ok) return; pushForget(team, code); seenJobs = null; lsJ('seenJobs', null); code = ''; ls('code', ''); spec = false; ls('spec', ''); outbox = []; lsJ('outbox', []); lsJ('cache', null); for (const k of COLS) S[k] = []; lastV = -1; loaded = false; rkShown = ''; RK = null; EB.list = null; schedule(); render(); setStatus() })
  }
  else if (a === 'ebscope') { EB.scope = b.dataset.v; EB.msg = ''; EB.f.when = ''; clearTimeout(ebT); ebLoad(); render() }
  else if (a === 'ebfopen') {
    const cur = $('.ebpanel'), go = growFold;
    if (EB.fo && cur && !reduced()) { EB.fo = false; go(cur, false, ebPaint) }
    else { EB.fo = !EB.fo; ebPaint(); const el = $('.ebpanel'); if (el && !reduced()) go(el, true) }
  }
  else if (a === 'ebclr') { const k = b.dataset.k; EB.f[k] = ''; if (k === 'country') { EB.f.region = ''; EB.f.city = '' } if (k === 'region') EB.f.city = ''; ebPaint() }
  else if (a === 'ebhide') { EB.f.hide = !EB.f.hide; ebPaint() }
  else if (a === 'ebreset') { EB.f = { country: '', region: '', city: '', level: '', when: '', hide: false }; ebPaint() }
  else if (a === 'evadd') { b.disabled = true; doImport(b.dataset.sku, t => { EB.msg = t === 'Importing…' ? 'Adding ' + b.dataset.sku + '…' : t; ebPaint() }, () => { tv = 'list'; ls('tv', tv) }) }
  else if (a === 'evopen') { const id = String(b.dataset.sku).toLowerCase(); if (S.events.some(x => x.id === id)) { ev = id; ls('ev', ev); tv = 'list'; ls('tv', tv); render() } }
  else if (a === 'rcgo') {
    const t = norm(v('w_rc')), k = v('w_rk'); if (!t || !k) { loginErr = 'Enter your team number and recovery key.'; render(); return }
    wbusy = true; loginErr = false; render();
    api('/recover', { team: t, key: k }).then(d => { wcreated = { team: d.team, code: d.code, recovered: true } })
      .catch(e => { loginErr = e instanceof NetErr ? 'Can’t reach Recon. Check your connection.' : e.message }).finally(() => { wbusy = false; render() });
  }
  else if (a === 'rkmake') { if (RK === false || sure(b)) api('/recovery-key', {}).then(d => { RK = true; rkShown = d.key; render() }).catch(e => toast('Couldn’t make a recovery key: ' + e.message)) }
  else if (a === 'rkcopy') copyText(rkShown).then(() => toast('Recovery key copied'), () => toast('Couldn’t copy – write it down'));
  else if (a === 'rkdone') { rkShown = ''; render() }
  else if (a === 'wcopykey') copyText(wcreated.recoveryKey).then(() => toast('Recovery key copied'), () => toast('Couldn’t copy – write it down'));
  else if (a === 'import') doImport(v('sku'), sayIn('impmsg'));
  else if (a === 'reimport') { if (spec) { const s = skuOf(evObj()), say = sayIn('impmsg2'); say('Checking…'); api('/import', { sku: s, light: true }).then(() => pull()).then(() => say('')).catch(e => say('Couldn’t check: ' + String(e.message || e).slice(0, 100))) } else doImport(skuOf(evObj()), sayIn('impmsg2')) }
  else if (a === 'team') { mTeam = b.dataset.t; render() }
  else if (a === 'mnames') { mnames = !mnames; ls('mnames', mnames ? '1' : '0'); document.body.classList.toggle('mnames', mnames); b.classList.toggle('on', mnames); b.setAttribute('aria-pressed', mnames); if ($('#app .brk')) { requestAnimationFrame(brkLines); setTimeout(brkLines, 400) } } // no re-render, so the names can animate open
  else if (a === 'agedit') { agEdit = !agEdit; render() }
  else if (a === 'agadd') {
    const d = v('ag_d'), t = v('ag_t'), x = v('ag_x'), n = v('ag_n'), e = evObj(), cur = Array.isArray(e.agenda) ? e.agenda : [];
    if (!d || !t || !x) { toast('Add a day, a time and what happens.'); return }
    if (cur.length >= 60) { toast('The agenda is full. Delete something first.'); return }
    upd('events', ev, { agenda: [...cur, { id: uid(), d, t, x, ...(n ? { n } : {}) }] });
  }
  else if (a === 'agdel') { const e = evObj(); upd('events', ev, { agenda: (e.agenda || []).filter(i => i.id !== b.dataset.id) }) }
  else if (a === 'phcam') phPick(b.dataset.t, true)
  else if (a === 'phgal') phPick(b.dataset.t, false)
  else if (a === 'phview') phView(b.dataset.id, b.dataset.t)
  else if (a === 'phdel') {
    const id = b.dataset.id, t = b.dataset.t;
    ask('Delete this photo?', 'It is removed for everyone on your team.', 'Delete').then(async ok => {
      if (!ok) return;
      try { await api('/photo', { mode: 'delete', id }); const e = PH[phKey(ev, t)]; if (e) e.list = e.list.filter(x => x.id !== id); render() }
      catch (err) { toast(err instanceof NetErr ? 'You need a connection to delete a photo.' : 'Couldn’t delete: ' + err.message) }
    });
  }
  else if (a === 'close') closeModal();
  else if (a === 'addev') { const n = v('newev'); if (n) { const id = uid(); put('events', id, { name: n, link: '', picks: [] }); ev = id; ls('ev', id) } }
  else if (a === 'delev') { if (sure(b)) { send({ purge: ev }); ev = S.events[0] ? S.events[0].id : ''; ls('ev', ev) } }
  else if (a === 'delname') {
    if (!sure(b)) return; const n = b.dataset.v;
    put('config', 'main', { ...cfg(), names: NAMES.filter(x => x !== n) });
    if (name === n) { flushDraft(); scTeam = ''; draft = null; name = ''; ls('name', '') }
    toast(n + ' was removed from the team'); render();
  }
  else if (a === 'addscout') { const n = v('newscout').replace(/\s+/g, ' ').slice(0, 30); if (!n) return; if (!NAMES.includes(n)) put('config', 'main', { ...cfg(), names: [...NAMES, n] }); toast(n + ' was added'); const i = $('#newscout'); i.value = ''; i.blur(); render() }
  else if (a === 'savecfg') { const names = [...new Set(v('cfg_names').split(',').map(s => s.trim()).filter(Boolean))]; put('config', 'main', { ...cfg(), names }); toast('Names saved') }
  else if (a === 'addteam') { const n = norm(v('t_n')); if (n) put('teams', ev + '_' + n, { eventId: ev, number: n, name: v('t_name'), school: v('t_s') }) }
  else if (a === 'delteam') { if (sure(b)) { del('teams', b.dataset.id); closeModal() } }
  else if (a === 'addmatch') {
    const r = ['m_r1', 'm_r2'].map(i => norm(v(i))).filter(Boolean), bl = ['m_b1', 'm_b2'].map(i => norm(v(i))).filter(Boolean);
    if (v('m_l') && (r.length || bl.length)) put('matches', uid(), { eventId: ev, label: v('m_l'), order: +v('m_o') || matches().length + 1, red: r, blue: bl })
  }
  else if (a === 'delmatch') { if (sure(b)) del('matches', b.dataset.id) }
  else if (a === 'mopen') { const id = b.dataset.id, mx = b.closest('.card')?.querySelector('.mx'); if (open[id] && mx && !reduced()) { b.setAttribute('aria-expanded', 'false'); b.querySelector('.chev')?.classList.remove('up'); growFold(mx, false, () => { open[id] = false; render() }); return } open[id] = !open[id]; justOpened = open[id] ? id : null; render() }
  else if (a === 'sfilter') { sf = b.dataset.v; ls('sf', sf); navAnim = 'seg'; render() }
  else if (a === 'mfilter') { mf = b.dataset.v; ls('mf', mf); navAnim = 'seg'; render(); openNow(true) }
  else if (a === 'gorank') { tab = 'event'; ls('tab', tab); tv = 'rank'; ls('tv', tv); navAnim = 'fwd'; render(); const r = document.querySelector('#app tr.us'); if (r) setTimeout(() => { r.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'center' }); flash(r) }, 120) }
  else if (a === 'goteamrank') { // the Rank tile on a team's page: open Rankings and scroll to that team's row
    const t = b.dataset.t, already = tab === 'event' && tv === 'rank'; mTeam = null; tab = 'event'; ls('tab', tab); tv = 'rank'; ls('tv', tv); navAnim = 'fwd'; render();
    const r = [...document.querySelectorAll('#app .rklist [data-t], #app .rkt tr[data-t]')].find(x => x.dataset.t === t); if (r) setTimeout(() => { r.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'center' }); flash(r) }, already ? SLIDE_MS + 150 : 150) // already here: wait for the scroll-keeping redraw to finish;
  }
  else if (a === 'mteam') { // a match chip on a team's page: open Matches > By team with that team picked, scrolled to that match
    const t = b.dataset.t, id = b.dataset.id, already = tab === 'matches' && mf === 'team' && mfT === t; mTeam = null; tab = 'matches'; ls('tab', tab); mf = 'team'; ls('mf', mf); mfT = t; ls('mft', mfT); navAnim = 'fwd'; render();
    const c = document.querySelector(`#app .mhead[data-id="${id}"]`)?.closest('.card'); if (c) setTimeout(() => { c.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'center' }); flash(c) }, already ? SLIDE_MS + 150 : 150);
  }
  else if (a === 'watch' && JUMPER_ON) wOpen(evObj());
  else if (a === 'jump' && JUMPER_ON) { const m = S.matches.find(x => x.id === b.dataset.id); if (m) { if (vodAt(evObj(), m)) watchMatch(m, true); else wOpen(evObj(), m) } }
  else if (a === 'wpick') wPickGo(+b.dataset.i)
  else if (/^cl(set|now|len|team|add|prev|save|cancel)$/.test(a)) clipAct(a, b)
  else if (a === 'clipplay') clipOpen(b.dataset.id)
  else if (a === 'auclip') { const c = AUC[b.dataset.id]; if (c) { CP = { id: '', back: mTeam && mTeam !== ':clip' ? mTeam : null, h: '', auto: c }; mTeam = ':clip'; render() } }
  else if (a === 'aucat') { auCat = b.dataset.v; auMore = false; render() }
  else if (a === 'aumore') { auMore = true; render() }
  else if (a === 'clipagain') clipPlayAgain()
  else if (a === 'clipyt') { const n = clipNote(); if (n) openOut(ytWatch(n.v, n.s)) }
  else if (a === 'clipdel') { if (sure(b)) { const n = clipNote(); if (n) del('notes', n.id); closeModal() } }
  else if (a === 'streamadd') { const box = $('#srows'); if (box && box.children.length < MAXL) { box.insertAdjacentHTML('beforeend', srow({ u: '', l: '' }, box.children.length + 1)); box.lastElementChild.querySelector('.slink').focus(); if (box.children.length >= MAXL) b.disabled = true } }
  else if (a === 'streamdel') { const r = b.closest('.strow'); if (r.parentNode.children.length > 1) r.remove(); else r.querySelectorAll('input').forEach(i => { i.value = '' }); streamSave(true) }
  else if (a === 'streamcopy') { const l = listedOf(evObj()); upd('events', ev, { streams: l, stream: l.length ? l[0].u : '' }) }
  else if (a === 'wgo') { const m = S.matches.find(x => x.id === b.dataset.id); if (m) { if (document.activeElement && document.activeElement.id === 'wq') document.activeElement.blur(); watchMatch(m, false) } }
  else if (a === 'wfmode') { W.mode = b.dataset.v; W.sync = true; watchPaint() }
  else if (a === 'wyt') openOut(ytWatch(W.v, W.at));
  else if (a === 'tsopen' && JUMPER_ON) tsOpen(b.dataset.t || '');
  else if (a === 'tsfind') { const t = norm(($('#tsin') || {}).value); if (t) tsFind(t, t === TS.team && !!TS.evs.length); else { TS.err = 'Type a team number first.'; tsPaint() } }
  else if (a === 'tsgo') tsGo(b.dataset.sku, b.dataset.mid);
  else if (a === 'tsout' || a === 'wext') openOut(b.dataset.u);
  else if (a === 'mnow') { // scroll to the match being played now (or the next one up): the card or line marked in the list
    const all = matches(), ord = m => m.order || 0, mk = $('#app .mcard.now') || $('#app .nowline');
    if (mk) { scrollFlash(mk); return }
    const cur = (curMatch(all) || {}).m || all.find(m => !scored(m)) || all[all.length - 1];
    const cards = [...document.querySelectorAll('#app .mhead[data-id]')], byId = id => all.find(m => m.id === id);
    const hit = cur && (cards.find(c => c.dataset.id === cur.id) || cards.find(c => { const m = byId(c.dataset.id); return m && ord(m) >= ord(cur) }) || cards[cards.length - 1]);
    if (hit) scrollFlash(hit.closest('.card'))
  }
  else if (a === 'gomatch') { const id = b.dataset.id; tab = 'matches'; ls('tab', tab); mf = 'ours'; ls('mf', mf); open[id] = true; justOpened = id; navAnim = 'fwd'; render(); const c = document.querySelector(`#app .mhead[data-id="${id}"]`); if (c) setTimeout(() => { c.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' }); flash(c.closest('.card')) }, 120) }
  else if (a === 'hrfmt') { ls('hr', b.dataset.v); render(); setStatus() }
  else if (a === 'tview') { tv = b.dataset.v; ls('tv', tv); navAnim = 'seg'; render() }
  else if (a === 'bkopen') { mfPrev = mf === 'bracket' ? 'ours' : mf; mf = 'bracket'; ls('mf', mf); navAnim = 'fwd'; render() }
  else if (a === 'bkback') { mf = mfPrev || 'ours'; ls('mf', mf); navAnim = 'back'; render(); openNow() }
  else if (a === 'rklayout') { if (menuFor === b) { closeMenu(); return } showMenu(b, RK_LAYOUTS.map(([v, l]) => ({ v, html: esc(l), sel: v === (rkv || (lap ? 'table' : 'vex')) })), v => { if (v === rkv) return; rkv = v; ls('rkv', rkv); render() }, false) }
  else if (a === 'layout') { ls('layout', b.dataset.v); applyLayout(); render() }
  else if (a === 'rksort') { rks = b.dataset.v; ls('rks', rks); render() }
  else if (a === 'skview') { if (menuFor === b) { closeMenu(); return } showMenu(b, [['sort:c', 'Sort: Combined'], ['sort:d', 'Sort: Driver'], ['sort:p', 'Sort: Auton']].map(([v, l]) => ({ v, html: l, sel: v === 'sort:' + sko })), v => { const [k, x] = v.split(':'); if (k === 'scope') { sks = x; ls('sks', sks) } else { sko = x; ls('sko', sko) } render() }, false) }
  else if (a === 'sksope') { sks = b.dataset.v; ls('sks', sks); render() }
  else if (a === 'sksort') { sko = b.dataset.v; ls('sko', sko); render() }
  else if (a === 'refstats') refreshStats(true);
  else if (a === 'addnote') {
    const ta = $('#' + b.dataset.in), t = ta.value.trim();
    if (t && !(b.dataset.kind === 'team' && b.dataset.ref === US)) put('notes', uid(), { eventId: ev, kind: b.dataset.kind, ref: b.dataset.ref, sec: b.dataset.sec, text: t, by: me, ts: Date.now() });
    delete drafts[ta.dataset.draft]; ta.value = ''; ta.closest('.composer').classList.remove('has');
  }
  else if (a === 'delnote') { if (sure(b)) del('notes', b.dataset.id) }
  else if (a === 'addreq') { const t = norm(v('rq_t')); if (t && t !== US && v('rq_x')) put('notes', uid(), { eventId: ev, kind: 'req', ref: t, text: v('rq_x'), by: me, ts: Date.now() }) }
  else if (a === 'clearnotes') { if (sure(b)) notes('team', b.dataset.t).forEach(n => del('notes', n.id)) }
  else if (a === 'clearscout') { if (sure(b)) { notes('scout', b.dataset.t).forEach(n => del('notes', n.id)); if (scTeam === b.dataset.t) { saveT = null; draft = null; scTeam = '' } } }
  else if (a === 'clearmatch') { if (sure(b)) notes('match', b.dataset.id).forEach(n => del('notes', n.id)) }
  else if (a === 'claim') { const t = b.dataset.t; if (name && t) put('notes', claimId(t), { eventId: ev, kind: 'claim', ref: t, by: name, ts: Date.now() }) }
  else if (a === 'unclaim') { del('notes', claimId(b.dataset.t)) }
  else if (a === 'assign' || a === 'asap') assignDlg(b.dataset.t || '', a === 'asap')
  else if (a === 'jobdone') { upd('notes', b.dataset.id, { doneAt: Date.now(), doneBy: name }); toast('Marked done') }
  else if (a === 'jobdel') { if (sure(b)) del('notes', b.dataset.id) }
  else if (a === 'notifon') notifEnable(b)
  else if (a === 'notifoff') { ls('notif', ''); pushForget(team, code); render(); toast('Notifications are off on this device') }
  else if (a === 'notiftest') notifTest(b)
  else if (a === 'notifretry') { b.disabled = true; pushSync(true).then(() => { render(); if (pushActive) toast('Push notifications are set up on this phone') }) }
  else if (a === 'qall') { qAll = !qAll; render() }
  else if (a === 'gojobs') { mTeam = null; tab = 'scout'; ls('tab', tab); scTeam = ''; draft = null; navAnim = 'fwd'; render(); scrollTo({ top: 0, behavior: 'instant' }) }
  else if (a === 'startscout') { if (!name || b.dataset.t === US) return; flushDraft(); scTeam = b.dataset.t; loadDraft(scTeam, ''); navAnim = 'fwd'; render() }
  else if (a === 'scoutfrom') { const t = b.dataset.t; flushDraft(); mTeam = null; tab = 'scout'; ls('tab', tab); if (name && t !== US) { scTeam = t; loadDraft(t, '') } else { scTeam = ''; draft = null } render() }
  else if (a === 'donescout') { flushDraft(); scTeam = ''; draft = null; navAnim = 'back'; render() }
  else if (a === 'resetdraft') { if (sure(b)) { clearTimeout(saveT); saveT = null; del('notes', draft.id); draft = { ...newDraft(scTeam, draft.match), id: draft.id }; lastView = ''; render() } }
  else if (a === 'setname') { flushDraft(); scTeam = ''; draft = null; name = b.dataset.v; ls('name', name); render(); pushSync() }
  else if (a === 'theme') { ls('theme', (ls('theme') || osTheme()) === 'dark' ? 'light' : 'dark'); applyTheme() }
  else if (a === 'rate') { // update in place so the choice eases across instead of the whole form redrawing
    const f = b.dataset.f; draft[f] = draft[f] == +b.dataset.v ? 0 : +b.dataset.v;
    b.parentElement.querySelectorAll('button').forEach(x => { const on = +x.dataset.v === draft[f]; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on) });
    saveDraft(0); const sg = $('#sugg'); if (sg) sg.innerHTML = suggestHTML(draft);
  }
  else if (a === 'usesuggest') {
    const g = suggest(draft); if (!g) return; draft.overall = Math.round(g.avg);
    document.querySelectorAll('#app [data-act="rate"][data-f="overall"]').forEach(x => { const on = +x.dataset.v === draft.overall; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on) });
    saveDraft(0); $('#sugg').innerHTML = suggestHTML(draft);
  }
  else if (a === 'addpick') { const n = b.dataset.t; const p = evObj().picks || []; if (n && !p.includes(n)) setPicks([...p, n]) }
  else if (a === 'pup' || a === 'pdn') { const p = [...evObj().picks], i = +b.dataset.i, j = a === 'pup' ? i - 1 : i + 1; if (j >= 0 && j < p.length) { [p[i], p[j]] = [p[j], p[i]]; setPicks(p) } }
  else if (a === 'prm') { const p = [...evObj().picks]; p.splice(+b.dataset.i, 1); setPicks(p) }
});
let linkT;
document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.f && draft && tab === 'scout') { draft[t.dataset.f] = t.value; saveDraft() }
  else if (t.dataset.draft) { drafts[t.dataset.draft] = t.value; t.closest('.composer').classList.toggle('has', !!t.value.trim()) }
  else if (t.id === 'tsearch') { tq = t.value; filt(tq) }
  else if (t.id === 'wq') { if (W.mode === 'match') W.qm = t.value; else W.qt = t.value; wRest() }
  else if (t.id === 'ebq') { EB.q = t.value; clearTimeout(ebT); ebT = setTimeout(ebLoad, 350) }
  else if (t.classList.contains('slink') || t.classList.contains('slab')) streamSave()
  else if (t.id === 'evlink') { const id = ev, val = t.value.trim(); clearTimeout(linkT); linkT = setTimeout(() => upd('events', id, { link: val }), 600) }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'n_rem') { ls('nrem', t.checked ? '1' : '0'); pushSync(); render(); return }
  if (t.id === 'w_saved') { const b = document.querySelector('[data-act=wdone]'); if (b) b.disabled = !t.checked; return }
  if (t.dataset.f && draft && tab === 'scout') { draft[t.dataset.f] = t.value; saveDraft(0) }
});
document.addEventListener('focusout', () => setTimeout(() => { if (dirty) render() }, 150));

// Picklist drag: the row follows your finger and the others slide aside live to open the gap where it would land.
document.addEventListener('pointerdown', e => {
  const g = e.target.closest('.grip'); if (!g) return; e.preventDefault();
  const row = g.closest('.pk'), rows = [...document.querySelectorAll('#pklist .pk')], from = +row.dataset.i, y0 = e.clientY;
  const rc = rows.map(r => r.getBoundingClientRect()), mids = rc.map(b => b.top + b.height / 2), gap = rows.length > 1 ? rc[1].top - rc[0].bottom : 0;
  // how far each row has to travel for the dragged one to sit at index `to`
  const slots = to => { const order = rows.map((_, i) => i).filter(i => i !== from); order.splice(to, 0, from); const o = []; let y = rc[0].top; order.forEach(i => { o[i] = y - rc[i].top; y += rc[i].height + gap }); return o };
  const idx = y => { let to = 0; mids.forEach((m, i) => { if (i !== from && m < y) to++ }); return to };
  let cur = from; dragging = true; row.classList.add('drag'); rows.forEach((r, i) => { if (i !== from) r.classList.add('shift') });
  try { g.setPointerCapture(e.pointerId) } catch (_) {}
  const shift = to => { const o = slots(to); rows.forEach((r, i) => { if (i !== from) r.style.transform = o[i] ? `translateY(${o[i]}px)` : '' }) };
  const mv = m => { const dy = m.clientY - y0; row.style.transform = `translateY(${dy}px) scale(1.02)`; const to = idx(mids[from] + dy); if (to !== cur) { cur = to; shift(to); if (navigator.vibrate) try { navigator.vibrate(6) } catch (_) {} } };
  const up = u => {
    g.removeEventListener('pointermove', mv); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up);
    const to = u.type === 'pointercancel' ? from : idx(mids[from] + (u.clientY - y0)), o = slots(to);
    shift(to); row.classList.add('settle'); row.style.transform = `translateY(${o[from]}px)`; // the dragged row glides into its slot
    // everything already sits where the new order puts it, so the redraw after the save doesn't move anything again
    setTimeout(() => {
      dragging = false;
      if (to !== from) { const p = [...evObj().picks]; p.splice(to, 0, p.splice(from, 1)[0]); setPicks(p) }
      else rows.forEach(r => { r.classList.remove('drag', 'shift', 'settle'); r.style.transform = '' });
      if (dirty) render()
    }, reduced() ? 0 : 210);
  };
  g.addEventListener('pointermove', mv); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up)
});
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.tap[role=button]')) { e.preventDefault(); e.target.click(); return }
  if (e.key !== 'Enter') return;
  const go = { codein: 'login', w_team: 'login', w_spec: 'spectate', w_new: 'wlookup', w_rc: 'rcgo', w_rk: 'rcgo', myname: 'addname', newscout: 'addscout', tsin: 'tsfind' }[e.target.id];
  if (go) { e.preventDefault(); document.querySelector(`[data-act=${go}]`)?.click() }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) flushDraft(); else if (signedIn()) { flush(); pull() } });
window.addEventListener('online', () => { if (signedIn()) { online = true; flush().then(pull) } });
window.addEventListener('offline', () => { online = false; setStatus() });
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('/sw.js').catch(() => {});
// ---------- the phone's Back button ----------
// Every layer you can step out of (a tab other than Event, an open scouting form, the team sheet, a menu, a dialog) is one history entry,
// so Back (Android, or the browser's back arrow) closes the top one instead of leaving Recon. At the Event tab with nothing open, Back leaves as usual.
// The depth is worked out from what is on screen, so closing something with its own button keeps the history in step too.
const navLayers = () => {
  const l = [];
  if (signedIn() && tab !== 'event') l.push(() => { flushDraft(); const o = TABS.findIndex(t => t[0] === tab); tab = 'event'; ls('tab', tab); navAnim = o > 0 ? 'back' : ''; render(); scrollTo({ top: 0, behavior: 'instant' }) });
  if (signedIn() && tab === 'scout' && scTeam) l.push(() => { flushDraft(); scTeam = ''; draft = null; navAnim = 'back'; render() });
  if (mTeam && !$('#modal').classList.contains('closing')) l.push(closeModal);
  if (menuEl) l.push(() => closeMenu());
  const d = $('#dlg'); if (d && !d.classList.contains('closing')) l.push(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  return l;
};
let navSkip = 0, navHist = 0;
function navSync() {
  const want = navLayers().length;
  while (navHist < want) history.pushState({ d: ++navHist }, '');
  if (navHist > want) { navSkip++; history.go(want - navHist); navHist = want }
}
addEventListener('popstate', e => {
  if (navSkip) { navSkip--; return }
  navHist = e.state && e.state.d || 0;
  for (let i = 0; i < 8; i++) { const l = navLayers(); if (l.length <= navHist) break; l[l.length - 1](); if (navLayers().length >= l.length) break }
  navSync();
});
{ const r = render; render = function () { r.apply(this, arguments); navSync() } }
new MutationObserver(() => navSync()).observe(document.body, { childList: true });
{ const d = history.state && history.state.d; if (d) { navSkip++; history.go(-d) } else history.replaceState({ d: 0 }, '') } // a reload keeps the old entries: step back to the first
applyTheme(); init();
