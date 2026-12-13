// Profilbilder: Ablage, Auslieferung ohne PIN, Bild in den Pushes, Oberfläche im Browser.
const http = require("node:http");
const { webcrypto: c } = require("node:crypto");
const { chromium, devices } = require("/opt/node-tools/node_modules/playwright");
const BASE = process.env.BASE || "http://127.0.0.1:8787";
require("../scripts/guard.cjs").requireScratchTarget(BASE);

const PIN = process.env.PIN || "";
let pass = 0, fail = 0;
const ok = (x, m) => (x ? (pass++, console.log("  ✓ " + m)) : (fail++, console.log("  ✗ " + m)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (p, method = "GET", body) =>
  fetch(BASE + "/api/" + p, { method, headers: { "content-type": "application/json", "x-pin": PIN },
    body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));

const b64u = { enc: (b) => Buffer.from(b).toString("base64url") };
const cat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const hk = async (salt, ikm, info, len) => {
  const k = await c.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await c.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
};
async function newDevice() {
  const kp = await c.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const raw = new Uint8Array(await c.subtle.exportKey("raw", kp.publicKey));
  const auth = c.getRandomValues(new Uint8Array(16));
  return { kp, raw, auth, p256dh: b64u.enc(raw), authB64: b64u.enc(auth) };
}
async function decrypt(dev, buf) {
  const b = new Uint8Array(buf), salt = b.slice(0, 16), idlen = b[20];
  const asPub = b.slice(21, 21 + idlen), ct = b.slice(21 + idlen);
  const asKey = await c.subtle.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await c.subtle.deriveBits({ name: "ECDH", public: asKey }, dev.kp.privateKey, 256));
  const te = new TextEncoder();
  const ikm = await hk(dev.auth, shared, cat(te.encode("WebPush: info"), new Uint8Array([0]), dev.raw, asPub), 32);
  const cek = await hk(salt, ikm, cat(te.encode("Content-Encoding: aes128gcm"), new Uint8Array([0])), 16);
  const nonce = await hk(salt, ikm, cat(te.encode("Content-Encoding: nonce"), new Uint8Array([0])), 12);
  const key = await c.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(await c.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ct));
  let end = plain.length; while (end > 0 && plain[end - 1] === 0) end--;
  return JSON.parse(Buffer.from(plain.slice(0, end - 1)).toString());
}

const today = () => new Date().toISOString().slice(0, 10);
// Ein echtes JPEG aus den Testdateien als data:-URL.
const JPEG = "data:image/jpeg;base64," + require("node:fs").readFileSync(__dirname + "/fixtures/selfie.jpg").toString("base64");

(async () => {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => { received.push({ path: req.url, body: Buffer.concat(chunks) }); res.writeHead(201); res.end(); });
  });
  await new Promise((r) => server.listen(8904, "127.0.0.1", r));
  const PUSH = "http://127.0.0.1:8904";
  const got = async (who, dev) => {
    const hit = received.filter((r) => r.path === "/" + who);
    return Promise.all(hit.map((h) => decrypt(dev, h.body)));
  };

  const s0 = await api("state");
  for (const m of s0.data.members) await api("member/" + m.id, "DELETE");
  for (const p of s0.data.plans || []) await api("plan/" + p.id, "DELETE");
  await api("settings", "POST", { required: 2, fine: 20, currency: "€", sickMax: 2, nudges: true });
  const anna = (await api("member", "POST", { name: "Anna" })).data.id;
  const ben = (await api("member", "POST", { name: "Ben" })).data.id;
  const chris = (await api("member", "POST", { name: "Chris" })).data.id;
  const dev = {};
  for (const [n, id] of [["anna", anna], ["ben", ben], ["chris", chris]]) {
    dev[n] = await newDevice();
    await api("push/subscribe", "POST", { device: "d-" + n, member_id: id,
      sub: { endpoint: PUSH + "/" + n, keys: { p256dh: dev[n].p256dh, auth: dev[n].authB64 } } });
  }

  console.log("\n== Ablage ==");
  let st = (await api("state")).data;
  ok(st.members.every((m) => m.avatar === null), "ohne Bild steht avatar auf null");
  ok(st.members.every((m) => !("avatar_v" in m)), "die interne Kennung geht nicht extra raus");
  let r = await api(`member/${ben}/avatar`, "POST", { avatar: "data:text/html;base64,PHNjcmlwdD4=" });
  ok(r.status === 400, "nur Bilder werden angenommen");
  r = await api(`member/${ben}/avatar`, "POST", { avatar: "data:image/jpeg;base64,AAA\"><script>" });
  ok(r.status === 400, "kaputte data:-URLs werden abgelehnt");
  r = await api(`member/${ben}/avatar`, "POST", { avatar: "data:image/jpeg;base64," + "A".repeat(250000) });
  ok(r.status === 413, "zu große Bilder werden abgelehnt");
  r = await api(`member/99999/avatar`, "POST", { avatar: JPEG });
  ok(r.status === 404, "unbekannte Person: 404");
  r = await api(`member/${ben}/avatar`, "POST", { avatar: JPEG });
  ok(r.status === 200 && /^\/avatar\/\d+-[a-z0-9]+\.jpg$/.test(r.data.avatar), "Ben bekommt ein Bild: " + r.data?.avatar);
  const benUrl = r.data.avatar;
  st = (await api("state")).data;
  ok(st.members.find((m) => m.id === ben).avatar === benUrl, "der Zustand liefert die Adresse mit");

  console.log("\n== Auslieferung ==");
  let res = await fetch(BASE + benUrl);   // bewusst ohne PIN - so holt es das Handy fuer die Benachrichtigung
  const bytes = Buffer.from(await res.arrayBuffer());
  ok(res.status === 200 && res.headers.get("content-type") === "image/jpeg", "Bild kommt ohne PIN als image/jpeg");
  ok(bytes.equals(Buffer.from(JPEG.split(",")[1], "base64")), "genau die hochgeladenen Bytes");
  ok(/immutable/.test(res.headers.get("cache-control") || ""), "darf dauerhaft im Cache liegen");
  res = await fetch(BASE + `/avatar/${ben}-falsch123.jpg`);
  ok(res.status === 404, "ohne richtige Kennung kein Bild");
  res = await fetch(BASE + `/avatar/${anna}-${benUrl.split("-")[1]}`);
  ok(res.status === 404, "Kennung gilt nur für die eigene Person");

  r = await api(`member/${ben}/avatar`, "POST", { avatar: JPEG });
  ok(r.data.avatar !== benUrl, "neues Bild, neue Adresse (kein altes Bild aus dem Cache)");
  res = await fetch(BASE + benUrl);
  ok(res.status === 404, "die alte Adresse gilt nicht mehr");
  const benNow = r.data.avatar;

  console.log("\n== Bild in den Pushes ==");
  received.length = 0;
  const lauf = (await api("entry", "POST", { member_id: ben, date: today(), kind: "workout", sport: "Laufen", device: "d-ben" })).data.id;
  await sleep(1200);
  let msg = (await got("anna", dev.anna))[0];
  ok(msg && msg.icon === benNow, "Ben trägt ein: Anna sieht Bens Bild (" + msg?.icon + ")");

  received.length = 0;
  await api("entry", "POST", { member_id: chris, date: today(), kind: "workout", sport: "Rad", device: "d-chris" });
  await sleep(1200);
  msg = (await got("anna", dev.anna))[0];
  ok(msg && msg.body && !("icon" in msg && msg.icon), "ohne Bild kein icon - das Handy nimmt das App-Zeichen");

  const annaUrl = (await api(`member/${anna}/avatar`, "POST", { avatar: JPEG })).data.avatar;
  received.length = 0;
  await api(`entry/${lauf}/kudos`, "POST", { member_id: anna, device: "d-anna" });
  await sleep(1200);
  msg = (await got("chris", dev.chris))[0];
  ok(msg && msg.icon === benNow, "Kudos an Ben: die anderen sehen Bens Bild");
  msg = (await got("ben", dev.ben))[0];
  ok(msg && msg.icon === annaUrl, "Ben selbst sieht, von wem: Annas Bild");

  received.length = 0;
  await api(`entry/${lauf}/comment`, "POST", { member_id: anna, text: "Stark!", device: "d-anna" });
  await sleep(1200);
  msg = (await got("ben", dev.ben))[0];
  ok(msg && msg.icon === annaUrl, "Kommentar: Bild der Person, die schreibt");

  received.length = 0;
  await api("plan", "POST", { member_id: anna, sport: "Bouldern", date: today(), device: "d-anna" });
  await sleep(1200);
  msg = (await got("ben", dev.ben))[0];
  ok(msg && msg.icon === annaUrl, "Vorschlag: Bild der Person, die vorschlägt");

  console.log("\n== Entfernen ==");
  r = await api(`member/${anna}/avatar`, "POST", { avatar: null });
  st = (await api("state")).data;
  ok(r.status === 200 && st.members.find((m) => m.id === anna).avatar === null, "Bild lässt sich entfernen");
  ok((await fetch(BASE + annaUrl)).status === 404, "danach ist es auch nicht mehr abrufbar");

  console.log("\n== Oberfläche (Chromium, Android) ==");
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices["Pixel 7"], locale: "de-DE", timezoneId: "Europe/Berlin" });
  await ctx.addInitScript(([pin, me]) => {
    try { localStorage.installLater = String(Date.now()); localStorage.me = String(me); localStorage.hide_push = String(Date.now()); } catch {}
    if (pin) localStorage.pin = pin;
  }, [PIN, anna]);
  const page = await ctx.newPage();
  const dialogs = [];
  page.on("dialog", (d) => { dialogs.push(d.type()); d.dismiss().catch(() => {}); });
  await page.goto(BASE + "/#feed");
  await page.waitForSelector(".post");
  ok(await page.locator(`.post .av img[src="${benNow}"]`).count() > 0, "Feed: Bens Beitrag zeigt sein Bild");
  const chrisAv = page.locator(".post .who").filter({ hasText: "Chris" }).locator(".av").first();
  ok(await chrisAv.getAttribute("data-i") === "C" && await chrisAv.locator("img").count() === 0, "ohne Bild: Anfangsbuchstabe");
  ok(await page.locator(`.cmt .av img`).count() === 0 && await page.locator(`.cmt .av`).count() > 0, "Kommentar zeigt die Person klein davor");

  await page.goto(BASE + "/#home");
  await page.waitForSelector(".board");
  ok(await page.locator(`.board .av img[src="${benNow}"]`).count() === 1, "Rangliste mit Bild");
  ok(await page.locator(`.wk .av img[src="${benNow}"]`).count() === 1, "Wochenstand mit Bild");

  await page.goto(BASE + "/#set/ich");
  await page.waitForSelector(".avpick");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click(".avpick button.go")]);
  await chooser.setFiles(__dirname + "/fixtures/selfie.jpg");
  await page.waitForSelector(`.avpick .av img`);
  st = (await api("state")).data;
  const mine = st.members.find((m) => m.id === anna).avatar;
  ok(!!mine && await page.locator(`.avpick .av img[src="${mine}"]`).count() === 1, "eigenes Bild hochladen: sofort zu sehen");
  const dims = await page.evaluate(async (u) => { const i = new Image(); i.src = u; await i.decode(); return [i.naturalWidth, i.naturalHeight]; }, mine);
  ok(dims[0] === 512 && dims[1] === 512, "auf 512 × 512 zugeschnitten (" + dims.join("×") + ")");
  const size = Number((await fetch(BASE + mine)).headers.get("content-length") || 0) || (await (await fetch(BASE + mine)).arrayBuffer()).byteLength;
  ok(size > 0 && size < 110000, "klein genug: " + Math.round(size / 1024) + " KB");

  console.log("\n== Groß anzeigen ==");
  await page.goto(BASE + "/#feed"); await page.reload();
  await page.waitForSelector(".post .av img");
  const startUrl = page.url();
  await page.locator(".post .av[data-m] img").first().click();
  await page.waitForSelector("#avbig:not([hidden])");
  ok(await page.locator("#avbig img").getAttribute("src") === benNow, "Antippen zeigt das Bild groß");
  ok((await page.locator("#avbig figcaption").textContent()) === "Ben", "mit Namen darunter");
  const w = await page.locator("#avbig img").evaluate(i => i.getBoundingClientRect().width);
  ok(w > 250, "wirklich groß: " + Math.round(w) + " px breit");
  await page.locator("#avbig button.x").click();
  ok(await page.locator("#avbig").isHidden(), "✕ schließt");
  await page.locator(".post .av[data-m] img").first().click();
  await page.mouse.click(10, 10);
  ok(await page.locator("#avbig").isHidden(), "daneben tippen schließt");
  await page.locator(".post .av[data-m] img").first().click();
  await page.goBack();
  await page.waitForTimeout(300);
  ok(await page.locator("#avbig").isHidden() && page.url() === startUrl, "Zurück-Taste schließt und bleibt im Feed");
  await page.locator(".post .av[data-m] img").first().click();
  await page.keyboard.press("Escape");
  ok(await page.locator("#avbig").isHidden(), "Esc schließt");
  ok(page.url() === startUrl && await page.locator(".post").count() > 0, "Seite bleibt, wo sie war");
  const chrisPlain = page.locator(".post .who").filter({ hasText: "Chris" }).locator(".av").first();
  await chrisPlain.click();
  ok(await page.locator("#avbig").isHidden(), "Anfangsbuchstabe ohne Bild öffnet nichts");

  await page.goto(BASE + "/#set/gruppe");
  await page.click(`.plist .prow:has-text("Chris")`);
  await page.waitForSelector(".sheet .avpick");
  const [ch2] = await Promise.all([page.waitForEvent("filechooser"), page.click(".sheet .avpick button.go")]);
  await ch2.setFiles(__dirname + "/fixtures/selfie.jpg");
  await page.waitForSelector(".sheet .avpick .av img");
  ok(await page.locator(".sheet .avpick button", { hasText: "Entfernen" }).count() === 1, "Bild für andere im Teilnehmer-Fenster setzen");
  await page.click(".sheet .avpick button:has-text('Entfernen')");
  await page.waitForFunction(() => !document.querySelector(".sheet .avpick .av img"));
  ok(true, "und wieder entfernen");
  ok(dialogs.length === 0, "kein nativer Dialog (" + dialogs.join(",") + ")");

  await browser.close();
  server.close();
  console.log(`\n${pass} ok, ${fail} fehlgeschlagen`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
