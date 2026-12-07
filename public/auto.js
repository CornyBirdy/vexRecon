'use strict';
// Recon – Auto Scout (testing). Made by Invictus 52111A.
// Claude watches the event's livestream and writes down what each robot did, match by match, and keeps a written report on every team it
// has watched. Facts and plain writing only: no ratings, grades or numbers out of ten. The server side is lib/autoscout.js (/api/auto/*).
//
// Kept apart from the team's own scouting on purpose: nothing here reads or writes notes, scouting entries, the picklist or /state, and its
// data has its own outbox ('auob') and its own cache (the Cache API, so it never takes room from the app's own copy in localStorage).
//
// Claude reads pictures, not video. So one computer (Chrome or Edge) is the "station": it plays each played match of the stream in a bare
// YouTube player, shares its own tab (getDisplayMedia, cropped to the player with Region Capture where the browser has it), takes a picture
// every few seconds of the match and sends them to the server. Every phone sees the results in the Auto tab.
//
// This file loads before app.js and only uses app.js's names (S, ev, api helpers, render…) from inside functions, once everything has loaded.
// app.js reaches it through window.AUTO (the tab, its view, the Back button layers). Switch the whole tab off with ON.
(() => {
  const ON = true;
  const ICON = '<svg viewBox="0 0 24 24"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M10 9.2v5.6l4.6-2.8z"/></svg>';
  const POLL_MS = 15000, CLAIM_MS = 4 * 60000, FRAME_W = 960, FRAME_MAX = 290000;
  const lsGet = (k, d) => { try { return localStorage.getItem(k) || d } catch (e) { return d } };
  const lsObj = k => { try { return JSON.parse(localStorage.getItem(k) || 'null') } catch (e) { return null } };

  // AU: what the Auto tab shows. ek = which team and event the docs are for; path = pages opened inside the tab ([['t', team] | ['m', matchId]]).
  const AU = { view: lsGet('auv', 'teams'), ek: '', docs: [], v: '', ready: null, loading: false, tried: 0, off: false, path: [], fix: '', dr: {}, ob: lsObj('auob') || [], flushing: false, busy: {} };
  if (!['teams', 'matches', 'run', 'teach'].includes(AU.view)) AU.view = 'teams';

  // ---------- data ----------
  const ekNow = () => team + '/' + ev;
  const D = () => AU.ek === ekNow() ? AU.docs : [];
  const mDocs = () => D().filter(d => d.id.startsWith('m_')).sort((a, b) => (a.order || 0) - (b.order || 0));
  const mDoc = mid => D().find(d => d.id === 'm_' + mid);
  const tDoc = n => D().find(d => d.id === 't_' + ev + '_' + n);
  const hDoc = n => D().find(d => d.id === 'h_' + ev + '_' + n);
  const fixes = n => D().filter(d => d.id.startsWith('c_') && (n === undefined || d.team === n)).sort((a, b) => (b.t || 0) - (a.t || 0));
  const guideText = () => (D().find(d => d.id === 'g_guide') || {}).text || '';
  const claimOf = mid => { const k = D().find(d => d.id === 'k_' + mid); return k && Date.now() - (k.t || 0) < CLAIM_MS ? k : null };
  const seenIn = n => mDocs().filter(d => d.shows_match !== false && d.teams.some(x => x.team === n));
  // a match that has been played: it has a score, or it started long enough ago to be over
  const finished = m => scored(m) || (m.ran && Date.now() - Date.parse(m.ran) > 150e3);

  // /api/auto/* with the team's code, like api() in app.js, but keeping the server's extra fields (wait, fatal) on errors.
  async function call(path, body) {
    let r;
    try { r = await fetch(API + '/auto/' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-team': team, 'x-code': code }, body: JSON.stringify(body || {}) }) }
    catch (e) { const x = new NetErr('No connection'); x.data = {}; throw x }
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 || r.status === 429) { api('/version').catch(() => {}); const x = new AuthErr(j.error || 'Signed out'); x.data = j; throw x } // api() signs the phone out the usual way
    if (r.status >= 500) { const x = new NetErr(j.error || 'Server error ' + r.status); x.data = j; throw x }
    if (!r.ok) { const x = new Error(j.error || 'Error ' + r.status); x.data = j; throw x }
    return j;
  }

  // The last download for this team and event, so the tab opens with no signal. The Cache API has its own room (not localStorage).
  const CK = k => '/auto-cache/' + encodeURIComponent(k);
  async function cacheSave(k) { try { const c = await caches.open('recon-auto'); await c.put(CK(k), new Response(JSON.stringify({ v: AU.v, ready: AU.ready, docs: AU.docs }))) } catch (e) {} }
  async function cacheLoad(k) {
    try {
      const c = await caches.open('recon-auto'), r = await c.match(CK(k)); if (!r) return;
      const d = await r.json(); if (AU.ek !== k || AU.v) return; // a download got here first
      AU.docs = d.docs || []; AU.v = d.v || ''; AU.ready = d.ready ?? null; for (const o of AU.ob) if (o.k === k || o.id === 'g_guide') applyOp(o);
      if (tab === 'auto') render();
    } catch (e) {}
  }

  async function load(force) {
    if (!code || spec || !ev || AU.loading) return;
    const k = ekNow(); AU.loading = true; AU.tried = Date.now(); let changed = false;
    try {
      await flushOb();
      const d = await call('state', { eventId: ev, v: force ? '' : AU.v });
      if (AU.ek !== k) return;
      if (AU.ready !== d.ready) changed = true; AU.ready = !!d.ready;
      if (!d.same) { AU.docs = d.docs || []; AU.v = d.v; for (const o of AU.ob) if (o.k === k || o.id === 'g_guide') applyOp(o); changed = true; cacheSave(k) }
      if (AU.off) changed = true; AU.off = false;
    } catch (e) { if (e instanceof NetErr && !AU.off) { AU.off = true; changed = true } }
    finally { AU.loading = false }
    if (changed && tab === 'auto') render();
  }
  // Coming to the tab (or another event): show what's cached, then check for news.
  function ensure() {
    const k = ekNow();
    if (AU.ek !== k) { AU.ek = k; AU.docs = []; AU.v = ''; AU.ready = null; AU.path = []; AU.fix = ''; AU.off = false; AU.tried = 0; cacheLoad(k) }
    if (Date.now() - AU.tried > POLL_MS && !AU.loading) setTimeout(load, 0);
  }
  const addDoc = d => { if (d && d.id && d.eventId + '' === ev && AU.ek === ekNow()) AU.docs = [...AU.docs.filter(x => x.id !== d.id), d] };

  // Teaching (the game guide, how to spot a robot, corrections) is saved like everything else in Recon: on this phone first, sent when
  // there is a connection. Its own small outbox, so it never mixes with the scouting one.
  function applyOp(o) {
    const rest = AU.docs.filter(d => d.id !== o.id), gone = o.mode === 'delete' || (o.id.startsWith('h_') && !String(o.data.text || '').trim());
    AU.docs = gone ? rest : [...rest, { id: o.id, ...o.data, t: o.data.t || Date.now() }];
  }
  function sendOp(o) {
    o.tm = team; o.k = ekNow(); AU.ob.push(o); AU.ob = AU.ob.slice(-100); lsJ('auob', AU.ob);
    if (o.k === AU.ek || o.id === 'g_guide') applyOp(o);
    render(); flushOb().then(() => load());
  }
  async function flushOb() {
    if (AU.flushing || !code || spec) return; AU.flushing = true;
    try {
      for (const o of [...AU.ob]) {
        if (o.tm !== team) continue; // another team's change on this device: it waits until that team signs in here again
        try { await call('doc', { id: o.id, mode: o.mode, data: o.data }) }
        catch (e) { if (e instanceof NetErr || e instanceof AuthErr) break; toast('Auto Scout couldn’t save a change: ' + e.message) }
        AU.ob = AU.ob.filter(x => x !== o); lsJ('auob', AU.ob);
      }
    } finally { AU.flushing = false }
  }

  // ---------- views ----------
  const page = () => AU.path[AU.path.length - 1] || null;
  const key = () => AU.view + '|' + (page() || []).join(':');
  const tLink = n => `<button type="button" class="link aun" data-act="auteam" data-v="${esc(n)}">${esc(n)}</button>`;
  const ID_TXT = { sure: 'Sure it’s them', likely: 'Probably them', unsure: 'Not sure which robot' };
  const FIELDS = [['robot', 'Robot'], ['autonomous', 'Autonomous'], ['driver_control', 'Driver control'], ['end_of_match', 'End of match'], ['interaction', 'With other robots'], ['problems', 'Problems']];
  const REPORT = [['robot', 'Robot'], ['autonomous', 'Autonomous'], ['scoring', 'Scoring'], ['driving', 'Driving'], ['defense', 'Defense'], ['end_of_match', 'End of match'], ['reliability', 'Reliability']];
  const ul = (title, a) => a && a.length ? `<h3>${title}</h3><ul class="aulist">${a.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
  const offLine = () => AU.off ? `<p class="mut hint">Offline: showing what this phone last downloaded.</p>` : '';

  function view() {
    if (!evObj()) return empty('Pick an event first.');
    ensure();
    const p = page();
    if (p && p[0] === 't') return teamPage(p[1]);
    if (p && p[0] === 'm') return matchPage(p[1]);
    const head = `<div class="auhead"><h2>Auto Scout <span class="pill">Testing</span></h2><p class="mut">Claude watches this event’s livestream and writes down what each robot does. It’s kept apart from your own scouting: nothing here changes your notes, scouting or picklist.</p></div>`;
    const body = AU.view === 'matches' ? vMatchList() : AU.view === 'run' ? vRun() : AU.view === 'teach' ? vTeach() : vTeamList();
    return head + segBar([['teams', 'Teams'], ['matches', 'Matches'], ['run', 'Run'], ['teach', 'Teach']], AU.view, 'auview') + `<div class="aubody">${body}</div>`;
  }
  const loadingCard = () => AU.ready === null && !AU.v ? `<div class="card"><p class="mut">${AU.off ? 'Auto Scout needs a connection the first time it opens for an event.' : 'Loading Auto Scout…'}</p></div>` : '';

  function vTeamList() {
    const wait = loadingCard(); if (wait) return wait;
    const ms = mDocs(), count = new Map();
    for (const d of ms) if (d.shows_match !== false) for (const x of d.teams) count.set(x.team, (count.get(x.team) || 0) + 1);
    const list = teams().filter(t => count.has(t.number) || tDoc(t.number));
    if (!list.length) return `<div class="card"><p class="mut">No team reports yet. Start Auto Scout on a computer from the <b>Run</b> tab: reports show up here after the first match it watches.</p></div>${offLine()}`;
    const row = t => {
      const r = tDoc(t.number), k = count.get(t.number) || 0;
      return `<div class="trow tap ${t.number === US ? 'us' : ''}" role="button" tabindex="0" data-act="auteam" data-v="${esc(t.number)}" data-flip="au-t-${esc(t.number)}"><span class="num">${esc(t.number)}</span><div class="grow"><div>${esc(t.name)}</div><div class="mut aul">${r && r.headline ? esc(r.headline) : 'Report coming after its next match.'}</div></div><span class="mut aun2">${k} ${k === 1 ? 'match' : 'matches'}</span><span class="chev" aria-hidden="true">›</span></div>`;
    };
    return `<p class="mut hint">${list.length} of ${teams().length} teams watched, from ${ms.length} ${ms.length === 1 ? 'match' : 'matches'}. Written by Claude from the livestream: facts it saw, no ratings.</p>${offLine()}<div class="card list">${list.map(row).join('')}</div>`;
  }

  function vMatchList() {
    const wait = loadingCard(); if (wait) return wait;
    const e = evObj(), played = matches().filter(finished).reverse();
    if (!played.length) return `<div class="card"><p class="mut">Matches show up here once they’ve been played.</p></div>`;
    const done = played.filter(m => mDoc(m.id)).length;
    const tl = (a, c) => `<span class="wt ${c}">${a.map(esc).join(' ')}</span>`;
    const row = m => {
      const d = mDoc(m.id), k = !d && claimOf(m.id), j = vodAt(e, m);
      const sub = d ? (d.shows_match === false ? 'The stream didn’t show this match.' : esc(d.overview.slice(0, 160) + (d.overview.length > 160 ? '…' : '')))
        : AU.busy[m.id] ? 'Claude is reading this match…' : k ? 'Being watched by ' + esc(k.by || 'another computer') + '…' : j ? 'Not watched yet.' : 'Not in the stream Recon can skip in.';
      const inner = `<span class="num">${esc(m.label)}</span><div class="grow"><div class="wteams">${tl(m.red, 'red')} ${tl(m.blue, 'blue')}</div><div class="mut aul">${sub}</div></div>`;
      return d ? `<div class="trow tap" role="button" tabindex="0" data-act="aumatch" data-v="${esc(m.id)}" data-flip="au-m-${esc(m.id)}">${inner}<span class="chev" aria-hidden="true">›</span></div>` : `<div class="trow auoff" data-flip="au-m-${esc(m.id)}">${inner}</div>`;
    };
    return `<p class="mut hint">${done} of ${played.length} played ${played.length === 1 ? 'match' : 'matches'} watched.</p>${offLine()}<div class="card list">${played.map(row).join('')}</div>`;
  }

  function teamPage(n) {
    const t = teams().find(x => x.number === n), r = tDoc(n), seen = mDocs().filter(d => d.teams.some(x => x.team === n)).reverse(), h = hDoc(n), fx = fixes(n);
    const hk = 'h:' + n, hv = hk in AU.dr ? AU.dr[hk] : (h ? h.text : '');
    let rep;
    if (r) rep = `<p class="auhl">${esc(r.headline)}</p>${REPORT.map(([k, l]) => `<h3>${l}</h3><p class="autext">${esc(r[k])}</p>`).join('')}${ul('Strengths', r.strengths)}${ul('Weaknesses', r.weaknesses)}${ul('Watch for', r.watch_for)}${r.evidence ? `<p class="mut hint">${esc(r.evidence)}</p>` : ''}`;
    else rep = `<p class="mut">${seen.length ? 'The report is written after the match is read. Tap Rebuild report if it doesn’t show up.' : 'Auto Scout hasn’t watched this team yet.'}</p>`;
    return `<button class="link back" data-act="auback">‹ ${AU.path.length > 1 ? 'Back' : 'Auto Scout'}</button>
    <div class="card"><h2><span class="num">${esc(n)}</span> ${esc(t ? t.name : tName(n))}</h2>
      <div class="mut">${r ? `Written by Claude from ${r.n} ${r.n === 1 ? 'match' : 'matches'} · updated ${esc(when(r.t))}` : 'Auto Scout report'}</div>
      ${rep}
      ${seen.length ? `<div class="foot"><span class="grow mut aubusy" id="aurb_${esc(n)}" role="status"></span><button data-act="aurebuild" data-t="${esc(n)}">Rebuild report</button></div>` : ''}</div>
    <div class="card"><h2>How to spot this robot</h2><p class="mut">What it looks like on the stream (colours, shape, anything on top), so Auto Scout picks out the right robot. It reads this before every match with ${esc(n)}.</p>
      <textarea id="auhintin" data-audr="${esc(hk)}" rows="2" maxlength="600" placeholder="e.g. Black and silver, tall lift on the back, orange intake">${esc(hv)}</textarea>
      <div class="foot">${h ? `<span class="grow mut">${esc(h.by || '?')} · ${esc(when(h.t))}</span>` : ''}<button data-act="auhint" data-t="${esc(n)}">Save</button></div></div>
    ${fx.length ? `<div class="card"><h2>Corrections</h2>${fx.map(fixRow).join('')}</div>` : ''}
    <h3 class="auh3">Match by match</h3>
    ${seen.length ? seen.map(d => teamMatch(d, n)).join('') : `<div class="card"><p class="mut">Nothing yet.</p></div>`}`;
  }
  // one match, one team: what Claude wrote, with Watch and Correct
  function teamMatch(d, n) {
    const x = d.teams.find(y => y.team === n), id = 'au-d-' + d.match + '-' + n, mates = d[x.alliance].filter(t => t !== n), opp = d[x.alliance === 'red' ? 'blue' : 'red'];
    return `<details class="card aumd ${x.alliance}" id="${esc(id)}" ${det(id, false)}><summary><span class="num">${esc(d.label)}</span><span class="grow">${x.alliance === 'red' ? 'Red' : 'Blue'}${mates.length ? ' with ' + mates.map(esc).join(', ') : ''} · vs ${opp.map(esc).join(', ')}${d.rs != null && d.bs != null ? ` · <span class="wsc"><span class="red">${d.rs}</span>–<span class="blue">${d.bs}</span></span>` : ''}</span>${idPill(x)}</summary>
      ${d.shows_match === false ? `<p class="mut">${esc(d.stream_note || 'The stream didn’t show this match.')}</p>` : teamBody(x)}
      ${fixBox(n, d)}</details>`;
  }
  const idPill = x => `<span class="pill au${x.identified}">${ID_TXT[x.identified] || ID_TXT.unsure}</span>`;
  const teamBody = x => `${x.how_identified ? `<p class="mut hint">${esc(x.how_identified)}</p>` : ''}<dl class="audl">${FIELDS.map(([k, l]) => `<dt>${l}</dt><dd>${esc(x[k])}</dd>`).join('')}</dl>`;
  function fixBox(n, d) {
    const k = n + '|' + d.match, open = AU.fix === k, dk = 'f:' + k, v = open && dk in AU.dr ? AU.dr[dk] : '';
    const watch = vodAt(evObj(), S.matches.find(m => m.id === d.match)) || d.v ? `<button data-act="auwatch" data-v="${esc(d.match)}">Watch</button>` : '';
    if (!open) return `<div class="foot">${watch}<button data-act="aufix" data-t="${esc(n)}" data-m="${esc(d.match)}">Correct</button></div>`;
    return `<div class="aufix"><label for="aufixin" class="lab">What did Auto Scout get wrong about ${esc(n)} in ${esc(d.label)}?</label><textarea id="aufixin" data-audr="${esc(dk)}" rows="3" maxlength="600" placeholder="e.g. That was 1234B, not us: we were the blue robot by the wall. Or: their auto scored 3 rings, not 2.">${esc(v)}</textarea>
      <p class="mut hint">Corrections win over what Auto Scout wrote. It uses them from the next match, and in this team’s report when it’s rebuilt.</p>
      <div class="foot">${watch}<span class="grow"></span><button data-act="aufixx">Cancel</button><button data-act="aufixsave" data-t="${esc(n)}" data-m="${esc(d.match)}" data-l="${esc(d.label)}">Save correction</button></div></div>`;
  }
  const fixRow = c => `<div class="note"><div class="ntext">${c.team ? `<b>${esc(c.team)}</b>` : '<b>All teams</b>'}${c.label ? ' · ' + esc(c.label) : ''}: ${esc(c.text)}</div><small>${esc(c.by || '?')} · ${esc(when(c.t))}<button class="d" data-act="aufixdel" data-v="${esc(c.id)}">Delete</button></small></div>`;

  function matchPage(mid) {
    const d = mDoc(mid), m = S.matches.find(x => x.id === mid);
    if (!d) return `<button class="link back" data-act="auback">‹ Back</button><div class="card"><p class="mut">Auto Scout hasn’t watched this match yet.</p></div>`;
    const blk = x => `<div class="aum ${x.alliance}"><div class="aumh"><span class="num">${tLink(x.team)}</span><span class="grow mut">${esc(tName(x.team))}</span>${idPill(x)}</div>${teamBody(x)}${fixBox(x.team, d)}</div>`;
    return `<button class="link back" data-act="auback">‹ ${AU.path.length > 1 ? 'Back' : 'Auto Scout'}</button>
    <div class="card"><h2>Match ${esc(d.label)}${d.rs != null && d.bs != null ? ` <span class="wsc"><span class="red">${d.rs}</span>–<span class="blue">${d.bs}</span></span>` : ''}</h2>
      <div class="mut">${m && whenOf(m) ? esc(whenOf(m)) + ' · ' : ''}Watched ${esc(when(d.t))}${d.by ? ' by ' + esc(d.by) + '’s computer' : ''} · ${d.frames} pictures, about ${d.gap}s apart</div>
      ${d.shows_match === false ? `<p class="auwarn">${esc(d.stream_note || 'The stream didn’t show this match.')}</p>` : d.stream_note ? `<p class="mut hint">${esc(d.stream_note)}</p>` : ''}
      <p class="autext">${esc(d.overview)}</p>
      ${['red', 'blue'].map(c => d.teams.filter(x => x.alliance === c).map(blk).join('')).join('')}</div>`;
  }

  function vRun() {
    const wait = loadingCard(); if (wait) return wait;
    const e = evObj(), played = matches().filter(finished), inStream = played.filter(m => vodAt(e, m)), done = new Set(mDocs().map(d => d.match));
    const todo = inStream.filter(m => !done.has(m.id) && inScope(m)), others = D().filter(d => d.id.startsWith('k_') && d.sid !== ST.sid && Date.now() - (d.t || 0) < CLAIM_MS);
    const can = canCap(), streamOk = vodsOf(e).length > 0;
    const chk = (ok, txt) => `<li class="${ok ? 'ok' : 'no'}"><span aria-hidden="true">${ok ? '✓' : '✕'}</span> ${txt}</li>`;
    return `${offLine()}<div class="card"><h2>Run Auto Scout on this computer</h2>
      <p class="mut">Recon plays each played match of the stream here and takes a picture every few seconds. Claude reads the pictures and writes up every robot. It goes through the played matches oldest first, then waits for new ones. Results show up on every phone.</p>
      <ul class="auchk">
        ${chk(AU.ready, AU.ready ? 'The server is set up.' : 'The server isn’t set up yet: whoever runs Recon adds the <b>ANTHROPIC_API_KEY</b> secret in Cloudflare.')}
        ${chk(streamOk, streamOk ? 'Recon can skip to matches in this event’s stream.' : 'Recon can’t skip to matches in this event’s stream (it needs a YouTube stream that Recon knows the start of; see Event › More › Livestream).')}
        ${chk(can, can ? 'This browser can watch its own tab.' : 'Use a computer with Chrome or Edge to run it. Phones can’t share their screen with a web page.')}
      </ul>
      <p class="mut hint">${inStream.length} played ${inStream.length === 1 ? 'match is' : 'matches are'} in the stream; ${todo.length} still to watch${ST.scope === 'ours' ? ' (only matches with teams from our matches)' : ''}.${others.length ? ` Another computer (${esc(others[0].by || 'someone')}) is running Auto Scout too: they share the work.` : ''}</p>
      <h3>Pictures per match</h3>${segBar([['12', '12'], ['16', '16'], ['24', '24']], String(ST.frames), 'aufr')}
      <h3>Speed</h3>${segBar([['1', 'Normal'], ['2', '2× (faster)']], String(ST.rate), 'auspd')}
      <h3>Which matches</h3>${segBar([['all', 'All played'], ['ours', 'Teams we meet']], ST.scope, 'auscope')}
      <p class="mut hint">More pictures catch more but cost more: each picture is about 700 tokens for Claude, so a match at 16 pictures is roughly 13,000 tokens in, plus a short update of the four team reports. Your server stops at the daily limit (300 matches unless it’s set).</p>
      <p class="mut hint">When you press Start, the browser asks what to share: pick <b>This tab</b>. Keep this tab open and in front while it runs (other windows on top are fine), and keep the computer plugged in.</p>
      <div class="foot"><button class="p" data-act="austart" ${AU.ready && streamOk && can && !ST.on ? '' : 'disabled'}>${ST.on ? 'Running…' : 'Start'}</button></div></div>
      <p class="mut hint">The pictures go to Anthropic (Claude) to be read and aren’t kept by Recon. Nothing from your own scouting is sent.</p>`;
  }

  function vTeach() {
    const wait = loadingCard(); if (wait) return wait;
    const gk = 'g', g = gk in AU.dr ? AU.dr[gk] : guideText(), gd = D().find(d => d.id === 'g_guide');
    const hints = D().filter(d => d.id.startsWith('h_')).sort((a, b) => numCmp(a.team, b.team)), fx = fixes();
    return `${offLine()}<div class="card"><h2>Game guide</h2><p class="mut">What Auto Scout should know about this season’s game: the field, the game pieces, how scoring and the end of the match work, what a good autonomous looks like. Plain facts. It reads this before every match, at every event.</p>
      <textarea id="auguidein" data-audr="g" rows="8" maxlength="12000" placeholder="e.g. Robots score rings on stakes. Mobile goals can be carried and placed in the corners…">${esc(g)}</textarea>
      <div class="foot">${gd ? `<span class="grow mut">${esc(gd.by || '?')} · ${esc(when(gd.t))}</span>` : ''}<button data-act="auguide">Save guide</button></div></div>
    <div class="card"><h2>How to spot robots</h2>${hints.length ? hints.map(h => `<div class="note"><div class="ntext"><button type="button" class="link aun" data-act="auteam" data-v="${esc(h.team)}">${esc(h.team)}</button>: ${esc(h.text)}</div><small>${esc(h.by || '?')} · ${esc(when(h.t))}<button class="d" data-act="auhintdel" data-v="${esc(h.id)}">Delete</button></small></div>`).join('') : '<p class="mut">None yet. Add one from a team’s page in the Teams list.</p>'}</div>
    <div class="card"><h2>Corrections</h2>${fx.length ? fx.map(fixRow).join('') : '<p class="mut">None yet. Tap Correct under anything Auto Scout got wrong.</p>'}</div>
    <div class="card"><h2>Training data</h2><p class="mut">Download everything Auto Scout has written and been taught, at every event: the guide, the hints, the corrections and each match write-up with the video and the second it starts at. Use it to check Auto Scout’s work or to train it further.</p>
      <div class="foot"><span class="grow mut" id="auexmsg" role="status"></span><button data-act="auexport">Download training data</button></div>
      <h3>Start this event over</h3><p class="mut">Deletes Auto Scout’s match write-ups and team reports for this event, so it watches everything again. The guide, hints and corrections stay.</p>
      <div class="foot"><button class="d" data-act="aureset">Delete this event’s write-ups</button></div></div>`;
  }

  // ---------- the station: this computer watches the stream ----------
  const ST = { on: false, sid: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), frames: +lsGet('aufr', '16') || 16, rate: +lsGet('auspd', '2') || 2, scope: lsGet('auscope', 'all'), ev: '', stream: null, track: null, vid: null, P: null, pv: '', perr: null, crop: false,
    wake: null, upl: null, skip: new Set(), resum: new Set(), log: [], phase: '', prog: 0, cur: '' };
  if (![12, 16, 24].includes(ST.frames)) ST.frames = 16;
  if (![1, 2].includes(ST.rate)) ST.rate = 2;
  const canCap = () => !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async f => { while (!f()) await sleep(250) };
  // teams that play in, with or against us: the "Teams we meet" choice only watches matches with one of them in it
  function inScope(m) {
    if (ST.scope !== 'ours') return true;
    const meet = new Set(matches().filter(x => x.red.includes(US) || x.blue.includes(US)).flatMap(x => [...x.red, ...x.blue]));
    return [...m.red, ...m.blue].some(t => meet.has(t));
  }
  // When the pictures are taken, in seconds from the start of the match: one just before it, a few in the 15 s autonomous, the rest spread
  // through driver control, and one after the end.
  function plan(n) {
    const a = n >= 20 ? 6 : n >= 14 ? 5 : 4, d = n - a - 2, out = [-3];
    for (let i = 0; i < a; i++) out.push(Math.round((1 + i * 13 / (a - 1)) * 10) / 10); // 1 s to 14 s: the last one still inside autonomous
    for (let i = 0; i < d; i++) out.push(Math.round(19 + i * (118 - 19) / (d - 1)));
    out.push(126); return out;
  }
  const ytErr = c => c === 100 ? 'This video isn’t available any more.' : c === 101 || c === 150 ? 'The owner of this video doesn’t let it play outside YouTube.' : 'This video couldn’t be played.';
  function stLog(label, txt, cls) { ST.log.unshift({ label, txt, cls: cls || '' }); ST.log = ST.log.slice(0, 12); stPaint() }
  function stSay(phase, prog) { ST.phase = phase; if (prog != null) ST.prog = prog; stPaint() }
  function stPaint() {
    const s = $('#aust-st'), l = $('#aust-log'); if (!s) return;
    const waiting = Object.keys(AU.busy).map(id => (S.matches.find(m => m.id === id) || {}).label).filter(Boolean);
    s.innerHTML = `<div class="austat"><span>${esc(ST.phase)}</span>${waiting.length ? `<span class="mut">Claude is reading ${waiting.map(esc).join(', ')}…</span>` : ''}</div><div class="aubar" aria-hidden="true"><i style="width:${Math.round(ST.prog * 100)}%"></i></div>`;
    l.innerHTML = ST.log.map(x => `<li class="${x.cls}"><span class="num">${esc(x.label)}</span><span>${esc(x.txt)}</span></li>`).join('');
  }

  async function stStart() {
    if (ST.on) return;
    const e = evObj(); if (!e || !vodsOf(e).length || !canCap()) return;
    // A capture handle lets Recon check the tab that was shared is this one (Chrome, Edge).
    try { navigator.mediaDevices.setCaptureHandleConfig({ handle: 'recon-auto-' + ST.sid, permittedOrigins: [location.origin], exposeOrigin: true }) } catch (err) {}
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser', frameRate: { ideal: 10, max: 15 } }, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude' });
    } catch (err) { toast(err && err.name === 'NotAllowedError' ? 'Auto Scout needs to see this tab to watch the stream. Press Start again and pick This tab.' : 'Couldn’t start: ' + (err && err.message || err)); return }
    const track = stream.getVideoTracks()[0], surf = track && track.getSettings ? track.getSettings().displaySurface : '';
    let h = null; try { h = track.getCaptureHandle && track.getCaptureHandle() } catch (err) {}
    if (!track || (surf && surf !== 'browser') || (h && h.handle !== 'recon-auto-' + ST.sid)) {
      stream.getTracks().forEach(t => t.stop()); toast('Pick This tab (the Recon tab), not another tab, a window or the whole screen.'); return;
    }
    Object.assign(ST, { on: true, ev, stream, track, P: null, pv: '', perr: null, crop: false, skip: new Set(), log: [], phase: 'Starting…', prog: 0 });
    track.addEventListener('ended', () => stStop('Auto Scout stopped: the tab is no longer shared.'));
    const el = document.createElement('div'); el.id = 'austation'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'austh');
    el.innerHTML = `<div class="aust-in"><div class="sheethead"><div class="grow"><h2 id="austh">Auto Scout is watching</h2><div class="mut">Keep this tab open and in front. Other windows on top are fine.</div></div><button class="d" data-act="austop">Stop</button></div>
      <div class="austage" id="austage"></div><div id="aust-st" role="status"></div><ul class="aulog" id="aust-log" aria-label="Matches so far"></ul></div>`;
    document.body.appendChild(el); document.body.classList.add('austa'); stPaint();
    // Region Capture: crop the shared tab to the player, so the pictures are the stream only. Without it, the player's box is cut out of each picture.
    // It only works on a tab that is sharing itself, so where the browser has it, a crop that fails means another tab was picked.
    if (window.CropTarget && track.cropTo) {
      try { await track.cropTo(await CropTarget.fromElement($('#austage'))); ST.crop = true }
      catch (err) { stStop('Auto Scout couldn’t see this tab. Press Start again and pick This tab (the Recon tab).'); return }
    }
    const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = stream; ST.vid = v;
    try { await v.play() } catch (err) {}
    wakeOn(); render(); stLoop();
  }
  function stStop(msg) {
    if (!ST.on) return; ST.on = false;
    try { ST.stream.getTracks().forEach(t => t.stop()) } catch (e) {}
    try { ST.P && ST.P.destroy() } catch (e) {}
    try { ST.wake && ST.wake.release() } catch (e) {}
    ST.P = null; ST.pv = ''; ST.vid = null; ST.stream = null; ST.wake = null;
    const el = $('#austation'); if (el) el.remove(); document.body.classList.remove('austa');
    if (msg) toast(msg);
    render();
  }
  async function wakeOn() { try { if (navigator.wakeLock && !document.hidden) ST.wake = await navigator.wakeLock.request('screen') } catch (e) {} }

  function nextMatch() {
    const e = evObj(), done = new Set(mDocs().map(d => d.match));
    return matches().find(m => !done.has(m.id) && !AU.busy[m.id] && !ST.skip.has(m.id) && finished(m) && inScope(m) && vodAt(e, m));
  }
  async function stLoop() {
    while (ST.on) {
      if (ev !== ST.ev || !code) { stStop('Auto Scout stopped: the event changed.'); return }
      const m = nextMatch();
      if (!m) {
        if (ST.resum.size) { await summarize([...ST.resum].slice(0, 4)); continue }
        stSay('Watched every played match in the stream. Waiting for the next one…', 0);
        for (let i = 0; i < 30 && ST.on && !nextMatch(); i++) await sleep(1000);
        continue;
      }
      try { await doMatch(m) }
      catch (err) { ST.skip.add(m.id); stLog(m.label, 'Skipped: ' + (err && err.message || err), 'bad') }
    }
  }
  async function doMatch(m) {
    const e = evObj(), j = vodAt(e, m); if (!j) { ST.skip.add(m.id); return }
    let c;
    try { c = await call('claim', { eventId: ST.ev, matchId: m.id, sid: ST.sid, by: name || 'Auto Scout' }) }
    catch (err) {
      if (err.data && err.data.fatal) { stStop(err.message); return }
      if (err instanceof NetErr || err instanceof AuthErr) { stSay('No connection. Trying again in 20 seconds…'); await sleep(20000); return }
      throw err;
    }
    if (!c.ok) { ST.skip.add(m.id); if (c.done) load(); else stLog(m.label, 'Another computer is watching it.'); return }
    const frames = await capture(m, j);
    if (frames === 'again' || !ST.on) return;
    if (ST.upl) { stSay(`Waiting for Claude to finish the last match before sending ${m.label}…`); await ST.upl }
    if (!ST.on) return;
    ST.upl = upload(m, j, frames).finally(() => { ST.upl = null });
  }

  // Play one match and take its pictures. Returns the frames, or 'again' when the tab went to the back (the match starts over).
  async function capture(m, j) {
    const start = j.at + LEAD, ts = plan(ST.frames), first = start + ts[0];
    stSay(`${m.label}: loading the stream…`, 0);
    await playerLoad(j.v, Math.max(0, first - 3));
    // make sure it really is near the match (a fresh player can start somewhere else)
    for (let i = 0; i < 2; i++) {
      const r = await waitPlaying(); if (r !== 'ok') return 'again';
      const cur = ST.P.getCurrentTime() || 0; if (cur <= first + 3 && cur >= first - 40) break;
      ST.P.seekTo(Math.max(0, first - 3), true);
    }
    const out = [];
    for (let i = 0; i < ts.length; i++) {
      const r = await waitTo(start + ts[i]);
      if (r === 'again' || r === 'stop') return 'again';
      if (r === 'end') break;
      const g = grab(); if (!g) throw new Error('The picture couldn’t be taken.');
      out.push({ t: Math.round(((ST.P.getCurrentTime() || 0) - start) * 10) / 10, img: g.img, sig: g.sig });
      stSay(`${m.label}: picture ${out.length} of ${ts.length}`, out.length / ts.length);
    }
    try { ST.P.pauseVideo() } catch (e) {}
    if (out.length < 4) throw new Error('The stream ended before the match did.');
    // a black or frozen picture all the way through means the capture isn't working: stop, rather than send Claude nothing to read
    const flat = out.filter(f => f.sig.sd < 1.5).length, moved = out.slice(1).some((f, i) => diff(f.sig.px, out[i].sig.px) > 0.3);
    if (flat > out.length * 0.75 || !moved) { stStop('Auto Scout stopped: the pictures came out blank. Start again and share This tab.'); return 'again' }
    return out.map(f => ({ t: f.t, img: f.img }));
  }
  async function playerLoad(v, at) {
    const YT = await ytApi().catch(() => { throw new Error('YouTube’s player couldn’t load.') });
    if (!ST.on) return;
    ST.perr = null;
    if (ST.P && ST.pv === v) { try { ST.P.seekTo(at, true); ST.P.playVideo() } catch (e) {} }
    else {
      try { ST.P && ST.P.destroy() } catch (e) {}
      ST.P = null; ST.pv = v;
      const stage = $('#austage'); if (!stage) return;
      stage.innerHTML = `<iframe src="${esc(ytEmbed(v, at) + '&mute=1')}" title="Livestream for Auto Scout" allow="autoplay; encrypted-media" referrerpolicy="strict-origin-when-cross-origin"></iframe><div class="aushield" aria-hidden="true"></div>`;
      await new Promise((ok, no) => {
        const t = setTimeout(() => no(new Error('The stream didn’t load.')), 25000);
        ST.P = new YT.Player(stage.querySelector('iframe'), { events: {
          onReady: () => { clearTimeout(t); ok() },
          onError: e => { clearTimeout(t); ST.perr = e && e.data; no(new Error(ytErr(e && e.data))) },
        } });
      });
    }
    try { ST.P.mute(); ST.P.setPlaybackRate(ST.rate); ST.P.playVideo() } catch (e) {}
  }
  async function waitPlaying() {
    const t0 = Date.now();
    for (;;) {
      if (!ST.on) return 'stop';
      if (document.hidden) return hiddenPause();
      if (ST.perr != null) throw new Error(ytErr(ST.perr));
      let st = -1; try { st = ST.P.getPlayerState() } catch (e) {}
      if (st === 1) { try { if (ST.P.getPlaybackRate() !== ST.rate) ST.P.setPlaybackRate(ST.rate) } catch (e) {} return 'ok' }
      if (st === 2 || st === 5 || st === -1) try { ST.P.playVideo() } catch (e) {}
      if (Date.now() - t0 > 30000) throw new Error('The stream didn’t start playing.');
      await sleep(150);
    }
  }
  // play on until the video reaches t seconds
  async function waitTo(t) {
    let last = -1, still = Date.now();
    for (;;) {
      if (!ST.on) return 'stop';
      if (document.hidden) return hiddenPause();
      if (ST.perr != null) throw new Error(ytErr(ST.perr));
      let cur = 0, st = -1; try { cur = ST.P.getCurrentTime() || 0; st = ST.P.getPlayerState() } catch (e) {}
      if (cur >= t) return 'ok';
      if (st === 0) return 'end';
      if (st === 2 || st === 5 || st === -1) try { ST.P.playVideo() } catch (e) {}
      if (cur > last + 0.05) { last = cur; still = Date.now() } else if (Date.now() - still > 30000) throw new Error('The stream stopped loading.');
      await sleep(80);
    }
  }
  // the browser stops drawing a tab that isn't in front, so there would be nothing to take pictures of: pause until it's back
  async function hiddenPause() {
    try { ST.P.pauseVideo() } catch (e) {}
    stSay('Paused: bring this tab back to the front to carry on.');
    await until(() => !document.hidden || !ST.on);
    return ST.on ? 'again' : 'stop';
  }

  const cv = document.createElement('canvas'), tiny = document.createElement('canvas'); tiny.width = 32; tiny.height = 18;
  function grab() {
    const v = ST.vid; if (!v || !v.videoWidth) return null;
    let sx = 0, sy = 0, sw = v.videoWidth, sh = v.videoHeight;
    if (!ST.crop) { // cut the player's box out of the whole tab
      const r = $('#austage').getBoundingClientRect(), k = v.videoWidth / innerWidth;
      sx = Math.max(0, r.left * k); sy = Math.max(0, r.top * k); sw = Math.min(v.videoWidth - sx, r.width * k); sh = Math.min(v.videoHeight - sy, r.height * k);
      if (sw < 64 || sh < 36) return null;
    }
    const w = Math.min(FRAME_W, Math.round(sw)), h = Math.round(w * sh / sw);
    cv.width = w; cv.height = h; cv.getContext('2d').drawImage(v, sx, sy, sw, sh, 0, 0, w, h);
    const tc = tiny.getContext('2d', { willReadFrequently: true }); tc.drawImage(cv, 0, 0, 32, 18);
    const d = tc.getImageData(0, 0, 32, 18).data, px = new Float32Array(d.length / 4); let s = 0, s2 = 0;
    for (let i = 0; i < px.length; i++) { const y = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]; px[i] = y; s += y; s2 += y * y }
    const mean = s / px.length;
    let img = ''; for (let q = 0.72; q >= 0.4; q -= 0.12) { img = cv.toDataURL('image/jpeg', q); if (img.length <= FRAME_MAX) break }
    if (img.length > FRAME_MAX || !img.startsWith('data:image/jpeg')) return null;
    return { img, sig: { sd: Math.sqrt(Math.max(0, s2 / px.length - mean * mean)), px } };
  }
  const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length };

  // Send one match's pictures, then update the four teams' reports. Runs while the next match plays.
  async function upload(m, j, frames) {
    AU.busy[m.id] = 1; stPaint(); if (tab === 'auto') render();
    try {
      for (let i = 0; ; i++) {
        try {
          const r = await call('match', { eventId: ST.ev, matchId: m.id, frames, v: j.v, at: j.at, sid: ST.sid, by: name || '' });
          addDoc(r.doc);
          stLog(m.label, r.doc.shows_match === false ? 'The stream didn’t show this match.' : 'Done.', r.doc.shows_match === false ? 'warn' : 'ok');
          break;
        } catch (err) {
          const d = err.data || {};
          if (d.fatal) { stStop(err.message); return }
          if ((err instanceof NetErr) && i < 3 && ST.on) { stLog(m.label, 'Trying again: ' + err.message); await sleep((d.wait || 20) * 1000); continue }
          ST.skip.add(m.id); stLog(m.label, 'Skipped: ' + err.message, 'bad'); return;
        }
      }
      await summarize([...m.red, ...m.blue]);
    } finally { delete AU.busy[m.id]; stPaint(); if (tab === 'auto') render() }
  }
  async function summarize(list) {
    list.forEach(t => ST.resum.delete(t));
    try { const r = await call('summarize', { eventId: ST.ev, teams: list }); (r.teams || []).forEach(addDoc); return true }
    catch (err) {
      if (err.data && err.data.fatal) { stStop(err.message); return false }
      list.forEach(t => ST.resum.add(t)); // tried again when the station has a quiet moment
      if (ST.on) await sleep(((err.data || {}).wait || 10) * 1000);
      return false;
    }
  }

  // ---------- actions ----------
  const go = p => { AU.path.push(p); AU.fix = ''; navAnim = 'fwd'; render(); scrollTo({ top: 0, behavior: 'instant' }) };
  const back = () => { AU.path.pop(); AU.fix = ''; navAnim = 'back'; render(); scrollTo({ top: 0, behavior: 'instant' }) };
  const txt = (id, k) => ($('#' + id) ? $('#' + id).value : AU.dr[k] || '').trim();
  async function onClick(e) {
    const b = e.target.closest && e.target.closest('[data-act^="au"]'); if (!b || !ON || spec) return;
    const a = b.dataset.act, seg = b.closest('.seg[data-seg]');
    if (seg) segClicked = seg.dataset.seg;
    if (a === 'auview') { AU.view = b.dataset.v; ls('auv', AU.view); render() }
    else if (a === 'auteam') { if (tab === 'auto') go(['t', b.dataset.v]) }
    else if (a === 'aumatch') go(['m', b.dataset.v])
    else if (a === 'auback') back();
    else if (a === 'aufr') { ST.frames = +b.dataset.v; ls('aufr', b.dataset.v); render() }
    else if (a === 'auspd') { ST.rate = +b.dataset.v; ls('auspd', b.dataset.v); render() }
    else if (a === 'auscope') { ST.scope = b.dataset.v; ls('auscope', ST.scope); render() }
    else if (a === 'austart') stStart();
    else if (a === 'austop') stStop('Auto Scout stopped. What it finished is saved.');
    else if (a === 'auwatch') {
      const m = S.matches.find(x => x.id === b.dataset.v), d = mDoc(b.dataset.v);
      if (m && vodAt(evObj(), m)) watchMatch(m, true);
      else if (d && d.v) { W = { ...W, id: d.match, v: d.v, at: d.at || 0, src: '', note: '', sync: true }; mTeam = ':watch'; render() }
    }
    else if (a === 'aufix') { AU.fix = b.dataset.t + '|' + b.dataset.m; render(); setTimeout(() => { const t = $('#aufixin'); if (t) t.focus() }, 0) }
    else if (a === 'aufixx') { delete AU.dr['f:' + AU.fix]; AU.fix = ''; render() }
    else if (a === 'aufixsave') {
      const fk = 'f:' + b.dataset.t + '|' + b.dataset.m, t = txt('aufixin', fk); if (!t) { toast('Write what was wrong first.'); return }
      AU.fix = ''; delete AU.dr[fk];
      sendOp({ id: 'c_' + ev + '_' + uid(), mode: 'set', data: { eventId: ev, team: b.dataset.t, match: b.dataset.m, label: b.dataset.l, text: t, by: name || 'Someone', t: Date.now() } });
      toast('Correction saved. Tap Rebuild report on the team’s page to use it now.');
    }
    else if (a === 'aufixdel') { if (sure(b)) sendOp({ id: b.dataset.v, mode: 'delete', data: {} }) }
    else if (a === 'auhint') {
      const n = b.dataset.t, t = txt('auhintin', 'h:' + n); delete AU.dr['h:' + n]; document.activeElement.blur && document.activeElement.blur();
      sendOp({ id: 'h_' + ev + '_' + n, mode: 'set', data: { eventId: ev, team: n, text: t, by: name || 'Someone' } }); toast(t ? 'Saved' : 'Hint removed');
    }
    else if (a === 'auhintdel') { if (sure(b)) { const h = D().find(d => d.id === b.dataset.v); sendOp({ id: b.dataset.v, mode: 'set', data: { eventId: ev, team: h ? h.team : '', text: '' } }) } }
    else if (a === 'auguide') { const t = txt('auguidein', 'g'); delete AU.dr.g; sendOp({ id: 'g_guide', mode: 'set', data: { text: t, by: name || 'Someone' } }); toast('Game guide saved') }
    else if (a === 'aurebuild') {
      const n = b.dataset.t, msg = $('#aurb_' + n); b.disabled = true; if (msg) msg.textContent = 'Claude is rewriting the report…';
      try { const r = await call('summarize', { eventId: ev, teams: [n] }); (r.teams || []).forEach(addDoc); render(); toast('Report rebuilt') }
      catch (err) { if (msg) msg.textContent = err instanceof NetErr && !(err.data || {}).error ? 'No connection. Try again when you’re back online.' : 'Couldn’t rebuild it: ' + err.message; b.disabled = false }
    }
    else if (a === 'auexport') {
      const msg = $('#auexmsg'); if (msg) msg.textContent = 'Getting it…'; b.disabled = true;
      try {
        const d = await call('export'), url = URL.createObjectURL(new Blob([JSON.stringify(d, null, 1)], { type: 'application/json' })), l = document.createElement('a');
        l.href = url; l.download = 'recon-autoscout-' + team + '-' + new Date().toISOString().slice(0, 10) + '.json'; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
        if (msg) msg.textContent = d.docs.length + ' items';
      } catch (err) { if (msg) msg.textContent = 'Couldn’t download it: ' + err.message }
      finally { b.disabled = false }
    }
    else if (a === 'aureset') {
      if (!sure(b)) return;
      try { await call('reset', { eventId: ev }); await load(true); toast('This event’s write-ups were deleted') } catch (err) { toast('Couldn’t delete them: ' + err.message) }
    }
  }

  // Back button layers for app.js's navLayers: each page opened inside the tab, then the station.
  function layers() {
    const l = [];
    if (tab === 'auto') AU.path.forEach(() => l.push(back));
    if (ST.on) l.push(() => stStop('Auto Scout stopped. What it finished is saved.'));
    return l;
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (!ON) return;
    SEG_SLIDE.add('auview'); // the tab's switch slides its content like the others
    // after app.js's own click handler (which notes which switch was tapped), so the redraw here gets the slide
    document.addEventListener('click', onClick);
    document.addEventListener('input', e => { const k = e.target.dataset && e.target.dataset.audr; if (k) AU.dr[k] = e.target.value });
    setInterval(() => { if (!document.hidden && code && !spec && (tab === 'auto' || ST.on)) load() }, POLL_MS);
    addEventListener('online', () => { if (code && !spec) flushOb() });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && ST.on && (!ST.wake || ST.wake.released)) wakeOn() });
  });

  // Logging out clears this device's copy, like the scouting cache and outbox.
  function forget() {
    stStop(); AU.ob = []; lsJ('auob', []); AU.ek = ''; AU.docs = []; AU.v = ''; AU.dr = {};
    try { caches.delete('recon-auto') } catch (e) {}
  }

  window.AUTO = { on: ON, icon: ICON, view, key, layers, forget, running: () => ST.on };
})();
