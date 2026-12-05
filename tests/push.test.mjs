// Push notification checks: run with `node --test tests/`. Loads the Pages Function with its internal push helpers exposed and
// checks VAPID key reading (the README key format plus the usual paste mistakes), the VAPID JWT, and the RFC 8291 encryption.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";

const src = readFileSync(new URL("../functions/api/[[path]].js", import.meta.url), "utf8") + "\nexport { vapid, vapidAuth, pushBody };\n";
const fn = await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));
const { subtle } = globalThis.crypto;
const b64u = (b) => Buffer.from(b).toString("base64url");

// Exactly what the README one-liner prints.
function readmeKeys() {
  const k = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
  const j = k.export({ format: "jwk" });
  return { k, pub: Buffer.concat([Buffer.from([4]), Buffer.from(j.x, "base64url"), Buffer.from(j.y, "base64url")]).toString("base64url"), priv: j.d };
}
const env = (pub, priv) => ({ VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv });

async function checkJwt(e) {
  const auth = await fn.vapidAuth(e, "https://fcm.googleapis.com/fcm/send/abc");
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(\S+)$/.exec(auth);
  assert.ok(m, auth);
  const claims = JSON.parse(Buffer.from(m[2], "base64url"));
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.ok(claims.exp - Date.now() / 1000 <= 24 * 3600);
  const pub = await subtle.importKey("raw", Buffer.from(m[4], "base64url"), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  assert.ok(await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, Buffer.from(m[3], "base64url"), Buffer.from(m[1] + "." + m[2])));
}

test("README key format works", async () => {
  const { pub, priv } = readmeKeys(), e = env(pub, priv);
  assert.equal((await fn.vapid(e)).ok, true);
  await checkJwt(e);
});

test("pasted keys with a name prefix, quotes, spaces, line breaks or plain base64 still work", async () => {
  const { pub, priv } = readmeKeys(), std = (s) => Buffer.from(s, "base64url").toString("base64");
  for (const [p, k] of [["VAPID_PUBLIC_KEY=" + pub, "VAPID_PRIVATE_KEY=" + priv], [' "' + pub + '"\n', "'" + priv + "'\r\n"], [std(pub), std(priv)]]) {
    const r = await fn.vapid(env(p, k));
    assert.equal(r.ok, true, r.why);
    await checkJwt(env(p, k));
  }
});

test("private key as JWK or PEM works", async () => {
  const { k, pub } = readmeKeys();
  assert.equal((await fn.vapid(env(pub, JSON.stringify(k.export({ format: "jwk" }))))).ok, true);
  assert.equal((await fn.vapid(env(pub, k.export({ format: "pem", type: "pkcs8" })))).ok, true);
});

test("wrong or missing keys say why", async () => {
  const a = readmeKeys(), b = readmeKeys();
  assert.equal((await fn.vapid({})).why, "missing");
  assert.match((await fn.vapid(env(a.pub, b.priv))).why, /aren’t a pair/);
  assert.match((await fn.vapid(env(a.pub, a.priv.slice(0, 30)))).why, /32 bytes/);
  assert.match((await fn.vapid(env(a.pub.slice(0, 50), a.priv))).why, /65 bytes/);
  await assert.rejects(fn.vapidAuth(env(a.pub, b.priv), "https://fcm.googleapis.com/x"), /aren’t a pair/);
});

test("push body decrypts on the phone side (RFC 8291)", async () => {
  const ua = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const uaPub = new Uint8Array(await subtle.exportKey("raw", ua.publicKey)), auth = crypto.getRandomValues(new Uint8Array(16));
  const body = await fn.pushBody({ p256dh: b64u(uaPub), auth: b64u(auth) }, JSON.stringify({ title: "Recon", body: "hi" }));
  const salt = body.slice(0, 16), idlen = body[20], asPub = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
  const hk = async (s, ikm, info, n) => new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: s, info }, await subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), n * 8));
  const shared = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: await subtle.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, false, []) }, ua.privateKey, 256));
  const te = new TextEncoder();
  const ikm = await hk(auth, shared, Buffer.concat([te.encode("WebPush: info\0"), uaPub, asPub]), 32);
  const cek = await hk(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16), nonce = await hk(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const pt = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: nonce }, await subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]), ct));
  assert.equal(pt[pt.length - 1], 2);
  assert.deepEqual(JSON.parse(Buffer.from(pt.slice(0, -1))), { title: "Recon", body: "hi" });
});
