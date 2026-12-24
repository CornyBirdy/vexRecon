// Robot clip storage: run with `npm test`. Uses real (in-memory) SQLite databases in place of D1, with a size limit like the free plan's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const src = readFileSync(new URL("../functions/api/[[path]].js", import.meta.url), "utf8") + "\nexport { autoClip, autoHave, clipsPurge, clipDbs, Store };\n";
const fn = await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));

function d1(pages, sql) {
  const db = new DatabaseSync(":memory:");
  if (pages) db.exec("PRAGMA max_page_count = " + pages);
  if (sql) db.exec(sql);
  const st = (q, a = []) => ({
    bind: (...p) => st(q, p),
    all: async () => ({ results: db.prepare(q).all(...a) }),
    first: async (c) => { const r = db.prepare(q).get(...a); return r ? (c ? r[c] : r) : null; },
    run: async () => { db.prepare(q).run(...a); return { success: true }; },
  });
  return { prepare: (q) => st(q), count: () => { try { return db.prepare("SELECT COUNT(*) AS n FROM clips").get().n; } catch { return 0; } } };
}
const main = () => d1(0, readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
const rec = { store: "team-1a" }, SKU = "RE-V5RC-26-1";
const id = (i) => (i * 7919 + 1).toString(16).padStart(6, "0").slice(-6) + i.toString(16).padStart(10, "0");
const clip = (i, kb = 60) => { const b = Buffer.alloc(kb * 1024, i % 251); b.writeUInt32BE(24, 0); b.write("ftypisom", 4, "latin1"); return b.toString("base64"); };

async function setup(extra) {
  const DB = main(), env = { DB, ...extra }, store = new fn.Store(DB, rec.store);
  for (const [e, s] of [["ev1", SKU], ["ev10", "RE-V5RC-26-2"]]) await DB.prepare("INSERT INTO docs VALUES (?1, ?2, ?3)").bind(rec.store + "/events", e, JSON.stringify({ sku: s })).run();
  const send = async (i, sku = SKU, b = clip(i)) => { const r = await fn.autoClip(new Request("http://x/", { method: "POST", headers: { "x-clip": id(i), "x-sku": sku }, body: b }), env, rec, store); return { s: r.status, ...(await r.json()) }; };
  const get = (i, ev = "ev1", who = rec, st = store) => fn.autoClip(new Request("http://x/", { headers: { "x-clip": id(i), "x-event": ev } }), env, who, st);
  return { env, store, send, get, DB };
}

test("clips go to the video databases, not the main one, and come back unchanged", async () => {
  const c = { CLIPS1: d1(), CLIPS2: d1(), CLIPS3: d1() }, t = await setup(c);
  for (let i = 0; i < 30; i++) assert.deepEqual(await t.send(i), { s: 200, ok: true });
  assert.deepEqual(await t.send(3), { s: 200, ok: true }); // the same one again
  const n = Object.values(c).map((d) => d.count());
  assert.equal(n.reduce((a, b) => a + b), 30);
  assert.ok(n.every((x) => x > 0), "spread: " + n);
  for (let i = 0; i < 30; i++) assert.equal(await (await t.get(i)).text(), clip(i));
  const { results } = await t.DB.prepare("SELECT MAX(LENGTH(json)) AS m FROM docs").all();
  assert.ok(results[0].m < 200);
  const h = await (await fn.autoHave({ sku: SKU, ids: [id(1), id(99)] }, t.env, t.DB, rec)).json();
  assert.deepEqual([h.store, h.have], ["d1", [id(1)]]);
});

test("a full database passes clips on to the next, and says full when all are", async () => {
  const c = { CLIPS1: d1(150), CLIPS4: d1(300) }, t = await setup(c); // about 0.6 and 1.2 MB
  let i = 0, r;
  for (; i < 60; i++) { r = await t.send(i); assert.equal(r.s, 200); if (r.full) break; }
  assert.equal(r.full, true);
  assert.ok(i > 12, "kept " + i);
  assert.equal(c.CLIPS1.count() + c.CLIPS4.count(), i);
  for (let k = 0; k < i; k++) assert.equal(await (await t.get(k)).text(), clip(k));
  assert.equal((await t.get(i)).status, 404);
  await fn.clipsPurge(t.env, rec, "ev1"); // room again
  assert.equal(c.CLIPS1.count() + c.CLIPS4.count(), 0);
  assert.equal((await t.send(i)).full, undefined);
});

test("deleting an event removes only its own videos", async () => {
  const c = { CLIPS1: d1(), CLIPS2: d1() }, t = await setup(c);
  for (let i = 0; i < 130; i++) await t.send(i, SKU, clip(i, 2));
  for (let i = 200; i < 205; i++) await t.send(i, "RE-V5RC-26-2");
  await fn.clipsPurge(t.env, rec, "ev1");
  assert.equal(c.CLIPS1.count() + c.CLIPS2.count(), 5);
  assert.equal(await (await t.get(201, "ev10")).text(), clip(201));
});

test("another team can't read a clip, and only videos are kept", async () => {
  const t = await setup({ CLIPS1: d1() }); await t.send(1);
  const other = { store: "team-2b" };
  assert.equal((await t.get(1, "ev1", other, new fn.Store(t.DB, other.store))).status, 404);
  assert.equal((await t.send(2, SKU, btoa("<html>hello there</html>"))).s, 400);
});

test("other database errors are not taken for 'full'", async () => {
  const bad = { prepare: () => ({ bind: () => ({ run: async () => { throw new Error("D1_ERROR: internal error"); } }) }) }, t = await setup({ CLIPS1: bad });
  await assert.rejects(t.send(1), /internal error/);
});

test("without video databases clips still go in the main one", async () => {
  const t = await setup({});
  assert.deepEqual(await t.send(1), { s: 200, ok: true });
  assert.equal(await (await t.get(1)).text(), clip(1));
});

test("videos the stream can play itself are taken off again, and make room", async () => {
  for (const extra of [{}, { CLIPS1: d1(), CLIPS2: d1() }]) {
    const t = await setup(extra), n = () => Object.values(extra).reduce((a, d) => a + d.count(), 0);
    for (let i = 0; i < 12; i++) await t.send(i, SKU, clip(i, 2));
    await t.send(50, "RE-V5RC-26-2", clip(50, 2));
    const h = async (o) => (await fn.autoHave({ sku: SKU, ...o }, t.env, t.DB, rec)).json();
    assert.equal((await h({ ids: [id(1)] })).room, extra.CLIPS1 ? null : 290);
    await h({ ids: [...Array(10).keys()].map(id).concat(id(50)), drop: true }); // id 50 belongs to another event: stays
    assert.deepEqual((await h({ ids: [...Array(12).keys()].map(id) })).have.sort(), [id(10), id(11)].sort());
    if (extra.CLIPS1) assert.equal(n(), 3);
    assert.equal((await t.get(1)).status, 404);
    assert.equal(await (await t.get(11)).text(), clip(11, 2));
    assert.equal((await t.get(50, "ev10")).status, 200);
  }
});
