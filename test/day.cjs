// Pro Tag zählt eine Einheit. Weitere stehen mit auf der Feedkarte, bringen aber nichts extra.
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

const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

(async () => {
  console.log("\n== Rechnung ==");
  const { settle, extraEntries } = require("../stats.js");
  const { report } = require("../report.js");
  // Der 28.12.2026: gemeinsam auf dem Snowboard, danach allein gerudert und auf dem Rad.
  const E = [
    { id: 1, member_id: 1, date: "2026-12-28", kind: "workout", sport: "Yoga" },
    { id: 2, member_id: 1, date: "2026-12-28", kind: "workout", sport: "Snowboard", group_id: "g" },
    { id: 3, member_id: 2, date: "2026-12-28", kind: "workout", sport: "Snowboard", group_id: "g" },
    { id: 4, member_id: 1, date: "2026-12-28", kind: "workout", sport: "Ruderergometer" },
    { id: 5, member_id: 2, date: "2026-12-28", kind: "sick", units: 1 },
    { id: 6, member_id: 1, date: "2026-12-29", kind: "workout", sport: "Laufen" },
  ];
  const x = extraEntries(E);
  ok(x.size === 2 && x.get(1) === 2 && x.get(4) === 2, "die gemeinsame Einheit zählt, das allein Gemachte ist zusätzlich");
  ok(extraEntries(E.filter((e) => e.id !== 2 && e.id !== 3)).get(4) === 1, "ohne gemeinsame zählt die zuerst eingetragene");
  const M = [{ id: 1, name: "A" }, { id: 2, name: "B" }];
  const set = { required: 2, fine: 20, sickMax: 2, start: "2026-12-28", bonus: 1, creditSteps: [1, 0.5, 0.3], creditMax: 9 };
  const g = settle({ members: M, entries: E, settings: set, today: "2026-12-30" });
  ok(g[1].week.done === 2 && g[1].sessions === 2 && g[1].pending === 0, "vier Einheiten an zwei Tagen zählen als zwei, ohne Guthaben");
  ok(g[2].week.credit === 2, "eine Krankmeldung am selben Tag zählt weiter daneben");
  const r = report({ members: M, entries: E, settings: set, today: "2026-12-30" });
  ok(r.members[1].sessions === 2 && r.members[1].extras === 2, "Zahlen: zwei Einheiten, zwei zusätzliche");
  ok(r.members[1].sportCount === 4 && r.members[1].sports.length === 4, "bei den Sportarten stehen alle vier");
  ok(r.members[1].weeks.at(-1).units === 2 && r.team.stacked.at(-1).byMember[1] === 2, "auch im Wochenverlauf zählen zwei");

  const { entryMessage, crewChangedMessage } = require("../nudge.js");
  for (let seed = 0; seed < 4; seed++) {
    const t = entryMessage({ who: "Phil", kind: "workout", sport: "Rudern", extra: true, behind: 1, seed });
    ok(/nicht extra/.test(t) && !/fehlt/.test(t), "Push: „" + t + "“");
  }
  ok(/Dein Tag zählt trotzdem/.test(crewChangedMessage({ crew: ["A"], role: "removed", other: true, sport: "Laufen", date: "2026-12-28", today: "2026-12-28" }).body),
     "wer entfernt wird, aber noch etwas anderes hat, behält den Tag");

  console.log("\n== Im Worker, mit Pushes ==");
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => { received.push({ path: req.url, body: Buffer.concat(chunks) }); res.writeHead(201); res.end(); });
  });
  await new Promise((r) => server.listen(8905, "127.0.0.1", r));
  const s0 = await api("state");
  for (const m of s0.data.members) await api("member/" + m.id, "DELETE");
  for (const p of s0.data.plans || []) await api("plan/" + p.id, "DELETE");
  await api("settings", "POST", { required: 2, fine: 20, currency: "€", sickMax: 2, bonus: false, start: day(-30) });
  const add = async (name) => (await api("member", "POST", { name, joined: day(-30) })).data.id;
  const phil = await add("Phil"), svenja = await add("Svenja"), franz = await add("Franz");
  const devs = {};
  for (const [name, id] of [["svenja", svenja], ["franz", franz]]) {
    devs[name] = await newDevice();
    await api("push/subscribe", "POST", { device: "d-" + name, member_id: id,
      sub: { endpoint: "http://127.0.0.1:8905/" + name, keys: { p256dh: devs[name].p256dh, auth: devs[name].authB64 } } });
  }
  const pushTo = async (name) => {
    for (let i = 0; i < 20 && !received.some((q) => q.path === "/" + name); i++) await sleep(150);
    const hit = received.find((q) => q.path === "/" + name);
    return hit ? decrypt(devs[name], hit.body) : { body: "(nichts)" };
  };
  const entry = async (o) => { received.length = 0; return (await api("entry", "POST", { date: day(0), kind: "workout", device: "x", ...o })).data.id; };
  const state = async () => (await api("state")).data;

  const ski = await entry({ member_id: phil, sport: "Snowboard", with: [svenja], meta: { Distanz: "32,02 km", Dauer: "4:12 h", Schnitt: "7,6 km/h" } });
  ok(/zählt/i.test((await pushTo("svenja")).body), "die erste Einheit des Tages zählt ganz normal");
  const rudern = await entry({ member_id: phil, sport: "Ruderergometer", note: "Indoor-Rudern", meta: { Dauer: "28 min", Puls: "156 bpm", kcal: "338" } });
  const m1 = await pushTo("franz");
  ok(/Phil/.test(m1.body) && /Ruderergometer/.test(m1.body) && /nicht extra/.test(m1.body), "die zweite wird gemeldet, aber nicht als Punkt: „" + m1.body + "“");
  const rad = await entry({ member_id: phil, sport: "Indoor-Cycling", meta: { Distanz: "27,09 km", Dauer: "1:00 h", NP: "154 W", "Ø Leistung": "151 W" } });
  let st = await state();
  const ex = (id) => st.entries.find((e) => e.id === id).extra;
  ok(!ex(ski) && ex(rudern) === ski && ex(rad) === ski, "der Worker kennzeichnet die beiden zusätzlichen");
  ok(st.stats[phil].week.done === 1 && st.stats[svenja].week.done === 1, "beide stehen bei einer Einheit");

  // Franz ist beim zweiten Mal dabei: für ihn zählt es, für Phil nicht.
  const lauf = await entry({ member_id: phil, sport: "Laufen", with: [franz, svenja] });
  const m2 = await pushTo("franz"), m3 = await pushTo("svenja");
  ok(/zählt/i.test(m2.body) && !/nicht extra/.test(m2.body), "Franz bekommt sie gutgeschrieben: „" + m2.body + "“");
  ok(/für dich nicht extra/.test(m3.body), "Svenja hatte schon eine: „" + m3.body + "“");
  st = await state();
  ok(st.stats[franz].week.done === 1 && st.stats[phil].week.done === 1, "Franz hat eine, Phil bleibt bei einer");

  const allein = await entry({ member_id: phil, sport: "Yoga" });
  await pushTo("franz"); await sleep(300);
  received.length = 0;
  await api(`entry/${allein}/crew`, "POST", { with: [franz], device: "x" });
  const m4 = await pushTo("franz");
  ok(/zählt nicht extra/.test(m4.body), "nachträglich ergänzt, aber der Tag stand schon: „" + m4.body + "“");
  await sleep(300); received.length = 0;
  await api(`entry/${allein}/crew`, "POST", { without: [franz], device: "x" });
  const m5 = await pushTo("franz");
  ok(/Dein Tag zählt trotzdem/.test(m5.body), "und wieder entfernt: „" + m5.body + "“");
  await api("entry/" + allein, "DELETE");

  console.log("\n== Im Feed (Android) ==");
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ ...devices["Pixel 7"], locale: "de-DE", timezoneId: "Europe/Berlin" });
  await ctx.addInitScript(([pin, id]) => { localStorage.pin = pin; localStorage.me = id; localStorage.installLater = String(Date.now()); }, [PIN, phil]);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => { errors.push("nativer Dialog: " + d.message()); d.dismiss(); });
  await page.goto(BASE + "/#feed", { waitUntil: "networkidle" });
  await page.waitForSelector(".post");
  const text = async (sel) => (await page.locator(sel).first().textContent()).replace(/\s+/g, " ").trim();
  ok((await page.locator(".post").count()) === 2, "zwei Karten: der Tag von Phil und Svenja, dazu der Lauf mit Franz");
  const karte = '.post:has(.act:has-text("Snowboard"))';
  ok((await page.locator(karte + " .ex").count()) === 2, "Rudern und Radfahren stehen mit auf der Snowboard-Karte");
  ok(/Am selben Tag noch ?zählt nicht extra/.test(await text(karte + " .exh")), "klar gekennzeichnet: " + await text(karte + " .exh"));
  const ex1 = await text(`[data-extra="${rudern}"]`), ex2 = await text(`[data-extra="${rad}"]`);
  ok(/Ruderergometer · Phil allein/.test(ex1) && /28 min/.test(ex1), "wer es allein gemacht hat, steht dabei: " + ex1);
  ok(/154 W/.test(ex2) && !/27,09 km/.test(ex2), "Watt ersetzt auch hier die Strecke");
  ok(/Phil/.test(await text(karte + " > .who")) && /Svenja/.test(await text(karte + " > .who")), "oben stehen Phil und Svenja");
  const eigen = await text('.post:has(.act:has-text("Laufen"))');
  ok(/zählt nicht extra für (Svenja und Phil|Phil und Svenja)/.test(eigen), "beim Lauf mit Franz steht, für wen er nicht zählt");
  if (process.env.SHOT) await page.locator(karte).screenshot({ path: process.env.SHOT });

  await page.click(`[data-extra="${rudern}"] .more-btn`);
  ok(/Ruderergometer/.test(await text(".actions h3")), "das Menü an der zusätzlichen Einheit gehört zu ihr");
  await page.click('.actions button:has-text("Abbrechen")');
  await page.click(`[data-extra="${rudern}"] button[aria-label^="Kommentieren"]`);
  await page.fill("#cmtText", "Arme sind tot");
  await page.click("#cmtSend");
  await page.waitForSelector(`[data-extra="${rudern}"] .cmt:has-text("Arme sind tot")`);
  ok((await state()).comments.some((q) => q.entry_id === rudern), "Kommentare hängen an der einzelnen Einheit");
  await page.click('button:has-text("Schließen")');

  await page.click('button:has-text("Filtern")');
  await page.locator('select[onchange*="sport"]').selectOption("Ruderergometer");
  ok((await page.locator(".post").count()) === 1 && (await page.locator(karte).count()) === 1, "der Filter findet auch die zusätzliche Sportart");
  await page.evaluate(() => clearFilter());

  await page.click('nav a[href="#add"]');
  await page.waitForSelector("#dayHint:not(:empty)");
  ok(/Phil hat an dem Tag schon .*Pro Tag zählt eine Einheit/.test(await text("#dayHint")), "beim Eintragen steht es vorher: " + await text("#dayHint"));
  await page.click('button:has-text("Gestern")');
  ok((await text("#dayHint")) === "", "für einen freien Tag steht nichts da");

  await page.click('nav a[href="#home"]');
  await page.waitForSelector(".wk");
  ok(/Phil du .*1 \/ 2/.test(await text(".wk")), "Wochenstand: Phil steht bei 1 / 2");
  await page.click('nav a[href="#stats"]');
  await page.waitForSelector(".tile");
  const tiles = (await page.locator(".tile").allTextContents()).join(" | ").replace(/\s+/g, " ");
  ok(/^1 ?Einheiten/.test(tiles) && /3 ?zusätzlich/.test(tiles) && /4 ?Sportarten/.test(tiles), "Zahlen: " + tiles);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace(".png", "-zahlen.png") });

  // Wird die gezählte Einheit gelöscht, rückt die nächste nach.
  await api("entry/" + ski, "DELETE");
  st = await state();
  ok(st.stats[phil].week.done === 1 && !ex(lauf), "nach dem Löschen zählt die nächste Einheit des Tages");
  ok(errors.length === 0, "keine JavaScript-Fehler" + (errors.length ? ": " + errors[0] : ""));
  await browser.close();
  server.close();
  console.log(`\n${pass} ok, ${fail} fehlgeschlagen\n`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
