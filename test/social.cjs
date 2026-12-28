// Gemeinsame Einheiten, Aktivitaetsvorschlaege und der dezente Anstupser in fremden Meldungen.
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
const plus = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

(async () => {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => { received.push({ path: req.url, body: Buffer.concat(chunks) }); res.writeHead(201); res.end(); });
  });
  await new Promise((r) => server.listen(8902, "127.0.0.1", r));
  const PUSH = "http://127.0.0.1:8902";

  const s0 = await api("state");
  for (const m of s0.data.members) await api("member/" + m.id, "DELETE");
  for (const p of s0.data.plans || []) await api("plan/" + p.id, "DELETE");
  await api("settings", "POST", { required: 2, fine: 20, currency: "€", sickMax: 2, nudges: true });
  const anna = (await api("member", "POST", { name: "Anna" })).data.id;
  const ben = (await api("member", "POST", { name: "Ben" })).data.id;
  const chris = (await api("member", "POST", { name: "Chris" })).data.id;
  const dani = (await api("member", "POST", { name: "Dani" })).data.id;
  const dBen = await newDevice(), dChris = await newDevice(), dDani = await newDevice();
  await api("push/subscribe", "POST", { device: "dBen", member_id: ben, sub: { endpoint: PUSH + "/ben", keys: { p256dh: dBen.p256dh, auth: dBen.authB64 } } });
  await api("push/subscribe", "POST", { device: "dChris", member_id: chris, sub: { endpoint: PUSH + "/chris", keys: { p256dh: dChris.p256dh, auth: dChris.authB64 } } });
  await api("push/subscribe", "POST", { device: "dDani", member_id: dani, sub: { endpoint: PUSH + "/dani", keys: { p256dh: dDani.p256dh, auth: dDani.authB64 } } });

  console.log("\n== Gemeinsame Einheit: einer trägt ein ==");
  received.length = 0;
  const grp = await api("entry", "POST", {
    member_id: anna, date: plus(-1), kind: "workout", sport: "Bouldern",   // gestern: pro Tag zählt nur eine
    note: "Halle, zu dritt", with: [ben, chris], device: "dAnna",
  });
  ok(grp.data.group === 3, "ein Eintrag wird für drei Personen angelegt");
  let st = (await api("state")).data;
  ok(st.entries.filter((e) => e.sport === "Bouldern").length === 3, "jeder bekommt seine eigene Einheit gutgeschrieben");
  const gid = st.entries.find((e) => e.sport === "Bouldern").group_id;
  ok(gid && st.entries.filter((e) => e.group_id === gid).length === 3, "alle drei hängen an derselben Gruppe");
  ok(st.entries.filter((e) => e.group_id === gid && e.member_id === anna).length === 1, "die eintragende Person ist dabei");

  await sleep(1500);
  ok(received.length === 3, received.length + " Benachrichtigungen an die anderen Geräte");

  // Wer selbst dabei war, bekommt eine Bestätigung ...
  const anBen = await decrypt(dBen, received.find((r) => r.path === "/ben").body);
  ok(/z\u00e4hlt/i.test(anBen.body), "wer dabei war, erfährt, dass es für ihn zählt: „" + anBen.body + "“");
  ok(/\u{1F64C}/u.test(anBen.body), "und es wird gefeiert");
  ok(!/n\u00e4chste Mal dabei/i.test(anBen.body), "ohne Einladung zu etwas, wo er schon war");

  // ... wer nicht dabei war, eine Einladung.
  const anDani = await decrypt(dDani, received.find((r) => r.path === "/dani").body);
  ok(/Anna, Ben und Chris/.test(anDani.body) && /Bouldern/.test(anDani.body),
     "die anderen erfahren, wer was gemacht hat: „" + anDani.body + "“");
  ok(/zusammen|Gemeinsame|zu dritt|durchgezogen/.test(anDani.body), "und dass sie zusammen unterwegs waren");
  ok(/\u{1F64C}/u.test(anDani.body), "gemeinsamer Sport wird gefeiert");
  ok(/n\u00e4chste|dabei|mit dir|anschlie\u00dft/i.test(anDani.body), "und sie werden zum nächsten Mal eingeladen");

  console.log("\n== Leute nachträglich ergänzen ==");
  const solo = (await api("entry", "POST", { member_id: anna, date: today(), kind: "workout", sport: "Wandern", note: "Moritzberg", meta: { Dauer: "2:10 h" }, device: "dAnna" })).data.id;
  await api(`entry/${solo}/kudos`, "POST", { member_id: ben, device: "dBen" });
  await api(`entry/${solo}/kudos`, "POST", { member_id: dani, device: "dDani" });
  await api(`entry/${solo}/comment`, "POST", { member_id: dani, text: "Schön!", device: "dDani" });
  await sleep(1500);
  received.length = 0;
  const vorher = (await api("state")).data.stats[ben].week.done;
  const erg = await api(`entry/${solo}/crew`, "POST", { with: [ben, anna, 999999], device: "dAnna" });
  ok(erg.status === 200 && erg.data.added.join() === String(ben), "Ben wird ergänzt, Anna nicht doppelt, Unbekannte gar nicht");
  st = (await api("state")).data;
  let tour = st.entries.filter((e) => e.sport === "Wandern");
  ok(tour.length === 2 && tour[0].group_id && tour[0].group_id === tour[1].group_id, "beide hängen jetzt an einer Gruppe");
  const bens = tour.find((e) => e.member_id === ben);
  ok(bens.note === "Moritzberg" && bens.date === today() && /2:10/.test(bens.meta), "mit Datum, Kommentar und Werten");
  ok(st.stats[ben].week.done === vorher + 1, "die Einheit zählt für Bens Woche");
  ok(st.kudos.filter((k) => k.entry_id === solo).map((k) => k.member_id).join() === String(dani),
     "Danis Kudos bleiben, Bens fallen weg - es ist jetzt seine eigene Einheit");
  ok(st.comments.some((x) => x.entry_id === solo), "der Kommentar bleibt am Beitrag");
  await sleep(1500);
  ok(received.map((r) => r.path).sort().join() === "/ben,/chris,/dani", "alle anderen Geräte bekommen eine Nachricht");
  const ergBen = await decrypt(dBen, received.find((r) => r.path === "/ben").body);
  ok(/Wandern mit Anna heute/.test(ergBen.body) && /nichts mehr eintragen/.test(ergBen.body), "der Ergänzte: „" + ergBen.title + " – " + ergBen.body + "“");
  const ergDani = await decrypt(dDani, received.find((r) => r.path === "/dani").body);
  ok(ergDani.title === "🙌 Ben war auch dabei" && ergDani.body === "Wandern mit Anna heute.", "die anderen: „" + ergDani.title + " – " + ergDani.body + "“");
  ok(ergDani.tag === "entry-" + solo, "sie ersetzt auf dem Handy die erste Meldung zu dieser Einheit");
  received.length = 0;
  await Promise.all([1, 2, 3].map(() => api(`entry/${bens.id}/crew`, "POST", { with: [chris], device: "dAnna" })));
  tour = (await api("state")).data.entries.filter((e) => e.sport === "Wandern");
  ok(tour.filter((e) => e.member_id === chris).length === 1 && tour.length === 3, "gleichzeitig dreimal ergänzt zählt einmal");
  await sleep(1500);
  ok(received.map((r) => r.path).sort().join() === "/ben,/chris,/dani", "und meldet sich auch nur einmal");
  const zuBen = await decrypt(dBen, received.find((r) => r.path === "/ben").body);
  ok(zuBen.title === "🙌 Chris war auch dabei" && zuBen.body === "Wandern mit Anna und dir heute.", "wer schon dabei war, liest „dir“: " + zuBen.body);
  ok((await api(`entry/${solo}/crew`, "POST", { with: [ben] })).status === 400, "wer schon dabei ist, lässt sich nicht noch einmal ergänzen");
  ok((await api("entry/999999/crew", "POST", { with: [ben] })).status === 404, "unbekannter Eintrag wird abgelehnt");
  // Wieder entfernen. Das Foto haengt hier an Bens Eintrag und muss bleiben.
  const bild = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await api(`entry/${bens.id}/photo`, "POST", { photo: bild });
  received.length = 0;
  const weg = await api(`entry/${bens.id}/crew`, "POST", { without: [ben, anna], device: "dAnna" });
  ok(weg.status === 200 && weg.data.removed.join() === String(ben), "Ben wird entfernt, die eintragende Person bleibt");
  st = (await api("state")).data;
  tour = st.entries.filter((e) => e.sport === "Wandern");
  ok(tour.map((e) => e.member_id).sort().join() === [anna, chris].sort().join(), "Anna und Chris stehen weiter drin");
  ok(st.stats[ben].week.done === vorher, "für Bens Woche zählt sie nicht mehr");
  ok(tour.find((e) => e.id === solo).hasPhoto === 1, "das Foto bleibt an der Einheit");
  ok(st.comments.some((x) => x.entry_id === solo) && st.kudos.some((k) => k.entry_id === solo), "Kudos und Kommentare auch");
  await sleep(1500);
  const wegBen = await decrypt(dBen, received.find((r) => r.path === "/ben").body);
  ok(wegBen.title === "Du wurdest bei Wandern entfernt" && wegBen.body === "Wandern mit Anna und Chris heute: Die Einheit zählt nicht mehr für dich.", "der Entfernte: „" + wegBen.title + " – " + wegBen.body + "“");
  const wegChris = await decrypt(dChris, received.find((r) => r.path === "/chris").body);
  ok(wegChris.title === "Ben war doch nicht dabei" && wegChris.body === "Wandern mit Anna und dir heute.", "wer dabei bleibt: „" + wegChris.title + " – " + wegChris.body + "“");
  ok(received.length === 3, "alle anderen Geräte wissen Bescheid");
  received.length = 0;
  const tausch = await api(`entry/${solo}/crew`, "POST", { with: [ben], without: [chris], device: "dAnna" });
  ok(tausch.data.added.join() === String(ben) && tausch.data.removed.join() === String(chris), "Ergänzen und Entfernen geht in einem Schritt");
  await sleep(1500);
  const tauschDani = await decrypt(dDani, received.find((r) => r.path === "/dani").body);
  ok(tauschDani.title === "🙌 Ben war auch dabei" && tauschDani.body === "Wandern mit Anna heute. Chris war doch nicht dabei.", "und ergibt eine Meldung: „" + tauschDani.title + " – " + tauschDani.body + "“");
  await api(`entry/${solo}/crew`, "POST", { without: [ben], device: "dAnna" });
  tour = (await api("state")).data.entries.filter((e) => e.sport === "Wandern");
  ok(tour.length === 1 && tour[0].id === solo && !tour[0].group_id, "bleibt nur eine Person, ist es keine gemeinsame Einheit mehr");
  ok((await api(`entry/${solo}/crew`, "POST", { without: [anna] })).status === 400, "die eintragende Person allein lässt sich nicht entfernen");
  await api(`entry/${solo}/crew`, "POST", { with: [ben], device: "dAnna" });
  const krank = (await api("entry", "POST", { member_id: anna, date: today(), kind: "sick", units: 1, device: "dAnna" })).data.id;
  ok((await api(`entry/${krank}/crew`, "POST", { with: [ben] })).status === 400, "bei einer Krankmeldung geht es nicht");
  await api("entry/" + krank, "DELETE");
  await api("entry/" + solo, "DELETE");
  ok(!(await api("state")).data.entries.some((e) => e.sport === "Wandern"), "Löschen nimmt alle Ergänzten mit");
  const { crewChangedMessage } = require("../nudge.js");
  ok(/mit Anna gestern:/.test(crewChangedMessage({ added: ["Ben"], crew: ["Anna"], role: "added", sport: "Laufen", date: "2026-12-27", today: "2026-12-28" }).body), "am Tag danach heißt es „gestern“");
  ok(/mit Anna am 20\.12\.:/.test(crewChangedMessage({ added: ["Ben"], crew: ["Anna"], role: "added", sport: "Laufen", date: "2026-12-20", today: "2026-12-28" }).body), "bei älteren steht das Datum");
  ok(crewChangedMessage({ added: ["Ben", "Chris"], crew: ["Anna"], sport: "Laufen", date: "2026-12-28", today: "2026-12-28" }).title === "🙌 Ben und Chris waren auch dabei", "mehrere stehen in der Mehrzahl");

  console.log("\n== Gemeinsamen Eintrag löschen ==");
  const one = (await api("state")).data.entries.find((e) => e.group_id === gid);
  await api("entry/" + one.id, "DELETE");
  st = (await api("state")).data;
  ok(st.entries.filter((e) => e.group_id === gid).length === 0, "die ganze Gruppe verschwindet, nicht nur einer");

  console.log("\n== Dezenter Anstupser in fremden Meldungen ==");
  received.length = 0;
  await api("entry", "POST", { member_id: anna, date: today(), kind: "workout", sport: "Laufen", device: "dAnna" });
  await sleep(1500);
  const toBen = await decrypt(dBen, received.find((r) => r.path === "/ben").body);
  const { behindHint } = require("../nudge.js");
  const days = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
  const quiet = days.filter((_, i) => !behindHint({ dow: i, required: 2, credit: 0, recipientId: 2, authorId: 1 }));
  ok(quiet.join() === "Mo,Di", "gestupst wird erst ab Mittwoch, vorher still (" + quiet.join(", ") + ")");
  ok(behindHint({ dow: 4, required: 2, credit: 1, recipientId: 2, authorId: 1 }) === " Dir fehlt noch eine.",
     "bei einer fehlenden Einheit im Singular");
  ok(behindHint({ dow: 4, required: 3, credit: 0, recipientId: 2, authorId: 1 }) === " Dir fehlen noch 3.",
     "bei mehreren mit Zahl");
  ok(behindHint({ dow: 4, required: 2, credit: 2, recipientId: 2, authorId: 1 }) === "", "wer durch ist, bekommt nichts");
  ok(behindHint({ dow: 4, required: 2, credit: 0, recipientId: 1, authorId: 1 }) === "", "sich selbst stupst niemand");
  ok(behindHint({ dow: 4, required: 2, credit: 0, recipientId: null, authorId: 1 }) === "",
     "Ger\u00e4te ohne Person bekommen keinen pers\u00f6nlichen Zusatz");
  const dow = (new Date().getUTCDay() + 6) % 7;
  if (dow >= 2) {
    ok(/fehl(t|en) (dir|noch)/i.test(toBen.body), "wer hinterherhinkt, wird mitgenommen: „" + toBen.body + "“");
    ok(toBen.body.length < 190, "die Nachricht bleibt kurz genug (" + toBen.body.length + " Zeichen)");
  } else {
    ok(!/fehl/i.test(toBen.body), "früh in der Woche wird nicht gestupst: „" + toBen.body + "“");
    ok(/\?|schau|zieh|zusammen|funke/i.test(toBen.body), "stattdessen eine Einladung: „" + toBen.body + "“");
  }
  // Ben holt auf, dann darf nichts mehr angehängt werden
  // (zwei verschiedene Tage dieser Woche, pro Tag zählt nur eine Einheit)
  const andererTag = plus(dow ? -1 : 1);
  await api("entry", "POST", { member_id: ben, date: today(), kind: "workout", sport: "Laufen", device: "dBen" });
  await api("entry", "POST", { member_id: ben, date: andererTag, kind: "workout", sport: "Laufen", device: "dBen" });
  received.length = 0;
  await api("entry", "POST", { member_id: anna, date: andererTag, kind: "workout", sport: "Laufen", device: "dAnna" });
  await sleep(1500);
  const after = await decrypt(dBen, received.find((r) => r.path === "/ben").body);
  ok(!/fehl/i.test(after.body), "wer sein Ziel hat, wird nicht gestupst: „" + after.body + "“");

  console.log("\n== Aktivität vorschlagen ==");
  received.length = 0;
  const plan = await api("plan", "POST", {
    member_id: chris, sport: "Schwimmen", date: plus(2), time: "18:30",
    note: "Hallenbad, Treffpunkt Kasse", dateText: "übermorgen", device: "dChris",
  });
  ok(plan.status === 200 && plan.data.id, "Vorschlag angelegt");
  await sleep(1500);
  ok(received.some((r) => r.path === "/ben"), "die anderen werden gefragt");
  const invite = await decrypt(dBen, received.find((r) => r.path === "/ben").body);
  ok(/Chris schlägt Schwimmen vor/.test(invite.body) && /18:30/.test(invite.body),
     "Einladung nennt Person, Sportart und Zeit: „" + invite.body + "“");

  st = (await api("state")).data;
  const p1 = st.plans.find((p) => p.id === plan.data.id);
  ok(p1 && p1.joined.includes(chris), "wer vorschlägt, ist automatisch dabei");
  await api("plan/" + plan.data.id + "/join", "POST", { member_id: anna });
  await api("plan/" + plan.data.id + "/join", "POST", { member_id: ben });
  st = (await api("state")).data;
  ok(st.plans.find((p) => p.id === plan.data.id).joined.length === 3, "weitere können zusagen");
  await api("plan/" + plan.data.id + "/join", "POST", { member_id: ben, leave: true });
  st = (await api("state")).data;
  ok(st.plans.find((p) => p.id === plan.data.id).joined.length === 2, "und die Zusage wieder zurücknehmen");

  console.log("\n== Zusagen, Absagen, Rückfragen ==");
  const pid = plan.data.id;
  const pushesTo = async (who, dev) => Promise.all(received.filter((r) => r.path === "/" + who).map((r) => decrypt(dev, r.body)));
  // Ben sagt zu: Chris (hat vorgeschlagen) und Dani erfahren es, Ben selbst nicht.
  received.length = 0;
  let r = await api("plan/" + pid + "/join", "POST", { member_id: ben, status: "yes", device: "dBen" });
  ok(r.status === 200 && r.data.status === "yes", "Zusage mit status: yes");
  await sleep(1500);
  const [toChris] = await pushesTo("chris", dChris), [toDani] = await pushesTo("dani", dDani);
  ok(toChris && /Ben ist dabei/.test(toChris.title) && /deinem Vorschlag/.test(toChris.body),
     "wer vorgeschlagen hat, erfährt von der Zusage: „" + (toChris && toChris.title + " – " + toChris.body) + "“");
  ok(toDani && /Ben ist dabei/.test(toDani.title) && /Vorschlag von Chris/.test(toDani.body) && /Jetzt dabei:/.test(toDani.body),
     "die anderen auch, mit allen, die dabei sind: „" + (toDani && toDani.body) + "“");
  ok(toDani && toDani.tag === "plan-" + pid, "Push ersetzt den zum selben Vorschlag (tag)");
  ok(!received.some((r) => r.path === "/ben"), "wer zusagt, bekommt selbst nichts");

  // Noch einmal zusagen ändert nichts und pusht nicht.
  received.length = 0;
  await api("plan/" + pid + "/join", "POST", { member_id: ben, status: "yes", device: "dBen" });
  await sleep(1000);
  ok(received.length === 0, "doppelte Zusage pusht nicht noch einmal");

  // Dani sagt ab, ohne vorher zugesagt zu haben: nur Chris und wer dabei ist, erfährt es.
  received.length = 0;
  r = await api("plan/" + pid + "/join", "POST", { member_id: dani, status: "no", device: "dDani" });
  ok(r.status === 200 && r.data.status === "no", "Absage mit status: no");
  await sleep(1500);
  const [noChris] = await pushesTo("chris", dChris), [noBen] = await pushesTo("ben", dBen);
  ok(noChris && /Dani sagt ab/.test(noChris.title) && /Noch dabei: du/.test(noChris.body),
     "Absage geht an die, die dabei sind: „" + (noChris && noChris.title + " – " + noChris.body) + "“");
  ok(!!noBen, "auch an Ben, der zugesagt hat");
  ok(!received.some((r) => r.path === "/dani"), "wer absagt, bekommt selbst nichts");
  st = (await api("state")).data;
  let pp = st.plans.find((p) => p.id === pid);
  ok(pp.declined.includes(dani) && !pp.joined.includes(dani), "Absage steht im Zustand unter declined");

  // Ben wechselt von Zusage zu Absage.
  await api("plan/" + pid + "/join", "POST", { member_id: ben, status: "no", device: "dBen" });
  st = (await api("state")).data; pp = st.plans.find((p) => p.id === pid);
  ok(pp.declined.includes(ben) && !pp.joined.includes(ben), "von Zusage auf Absage wechseln");
  // und nimmt die Antwort zurück: kein Push
  received.length = 0;
  await api("plan/" + pid + "/join", "POST", { member_id: ben, status: null, device: "dBen" });
  await sleep(1000);
  st = (await api("state")).data; pp = st.plans.find((p) => p.id === pid);
  ok(!pp.declined.includes(ben) && !pp.joined.includes(ben), "Antwort zurücknehmen");
  ok(received.length > 0, "auch das Zurücknehmen einer Antwort wird gemeldet");
  // Zusage zurücknehmen ("doch nicht") ist eine Absage und wird gemeldet.
  await api("plan/" + pid + "/join", "POST", { member_id: ben, status: "yes", device: "dBen" });
  await sleep(1000);
  received.length = 0;
  await api("plan/" + pid + "/join", "POST", { member_id: ben, status: null, device: "dBen" });
  await sleep(1500);
  const [backChris] = await pushesTo("chris", dChris);
  ok(backChris && /Ben sagt ab/.test(backChris.title), "zurückgenommene Zusage meldet eine Absage: „" + (backChris && backChris.title + " – " + backChris.body) + "“");
  ok(!received.some((r) => r.path === "/ben"), "wer zurücknimmt, bekommt selbst nichts");
  const [backDani] = await pushesTo("dani", dDani);
  ok(backDani && /Ben sagt ab/.test(backDani.title), "auch wer nicht dabei ist, erfährt den neuen Stand");
  // Absage zurücknehmen wird auch gemeldet.
  await api("plan/" + pid + "/join", "POST", { member_id: dani, status: "no", device: "dDani" });
  await sleep(1000);
  received.length = 0;
  await api("plan/" + pid + "/join", "POST", { member_id: dani, status: null, device: "dDani" });
  await sleep(1500);
  const [openChris] = await pushesTo("chris", dChris);
  ok(openChris && /Dani hat die Absage zurückgenommen/.test(openChris.title), "zurückgenommene Absage wird gemeldet: „" + (openChris && openChris.title) + "“");
  await api("plan/" + pid + "/join", "POST", { member_id: dani, status: "no", device: "dDani" });
  ok((await api("plan/" + pid + "/join", "POST", { member_id: ben, status: "vielleicht" })).status === 400, "unbekannte Antwort abgelehnt");
  ok((await api("plan/999999/join", "POST", { member_id: ben, status: "yes" })).status === 404, "unbekannter Vorschlag: 404");

  // Rückfrage von Dani: alle anderen (Standard "alle") bekommen sie, mit Text.
  received.length = 0;
  r = await api("plan/" + pid + "/comment", "POST", { member_id: dani, text: "Geht auch 19:30?", device: "dDani" });
  ok(r.status === 200 && r.data.id && r.data.plan_id === pid, "Kommentar zum Vorschlag angelegt");
  await sleep(1500);
  const [cChris] = await pushesTo("chris", dChris), [cBen] = await pushesTo("ben", dBen);
  ok(cChris && /Dani zu deinem Vorschlag \(Schwimmen\)/.test(cChris.title) && cChris.body === "Geht auch 19:30?",
     "Kommentar-Push an Chris: „" + (cChris && cChris.title + " – " + cChris.body) + "“");
  ok(cBen && /Dani zu Chris’ Vorschlag/.test(cBen.title), "und an die anderen: „" + (cBen && cBen.title) + "“");
  ok(!received.some((r) => r.path === "/dani"), "wer schreibt, bekommt selbst nichts");
  // Ben will Kommentare nur, wo es ihn betrifft - seine Antwort ist zurückgenommen, also nichts.
  await api("member/" + ben + "/prefs", "POST", { comments: "mine" });
  received.length = 0;
  await api("plan/" + pid + "/comment", "POST", { member_id: chris, text: "Klar, 19:30 passt.", device: "dChris" });
  await sleep(1500);
  ok(!received.some((r) => r.path === "/ben"), "„nur meine“: kein Push zu fremden Vorschlägen");
  const [cDani] = await pushesTo("dani", dDani);
  ok(cDani && /Chris zu Schwimmen/.test(cDani.title), "Antwort der vorschlagenden Person: „" + (cDani && cDani.title) + "“");
  await api("member/" + ben + "/prefs", "POST", { comments: "all" });
  ok((await api("plan/" + pid + "/comment", "POST", { member_id: dani, text: "   " })).status === 400, "leerer Kommentar abgelehnt");
  st = (await api("state")).data;
  ok(st.planComments.filter((c) => c.plan_id === pid).length === 2, "Kommentare stehen im Zustand");
  const cid = st.planComments.find((c) => c.plan_id === pid).id;
  await api("plan-comment/" + cid, "DELETE");
  st = (await api("state")).data;
  ok(st.planComments.filter((c) => c.plan_id === pid).length === 1, "Kommentar löschen");
  ok((await api("plan", "POST", { member_id: chris, date: "quatsch" })).status === 400, "ohne gültiges Datum kein Vorschlag");

  const old = await api("plan", "POST", { member_id: chris, sport: "Laufen", date: plus(-5), device: "dChris" });
  st = (await api("state")).data;
  ok(!st.plans.some((p) => p.id === old.data.id), "vergangene Vorschläge tauchen nicht mehr auf");

  // Vorschlag streichen: alle anderen erfahren es.
  const tmp = await api("plan", "POST", { member_id: dani, sport: "Yoga", date: plus(1), device: "dDani" });
  await api("plan/" + tmp.data.id + "/join", "POST", { member_id: ben, status: "yes", device: "dBen" });
  await sleep(1000);
  received.length = 0;
  await fetch(BASE + "/api/plan/" + tmp.data.id, { method: "DELETE", headers: { "content-type": "application/json", "x-pin": PIN }, body: JSON.stringify({ device: "dDani" }) });
  await sleep(1500);
  const [gone] = await pushesTo("ben", dBen);
  ok(gone && /Dani streicht Yoga/.test(gone.title) && /Du warst dabei/.test(gone.body), "gestrichener Vorschlag wird gemeldet: „" + (gone && gone.title + " – " + gone.body) + "“");
  ok(!received.some((r) => r.path === "/dani"), "wer streicht, bekommt selbst nichts");

  console.log("\n== In der App ==");
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ ...devices["iPhone 13"], locale: "de-DE" });
  await ctx.addInitScript((v) => { localStorage.pin = v; localStorage.installLater = String(Date.now()); }, PIN);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.click('button:has-text("Anna")');
  await page.waitForTimeout(400);

  await page.click('nav a[href="#feed"]');
  await page.waitForSelector(".plan");
  ok((await page.textContent(".plan")).includes("Schwimmen"), "Vorschlag steht oben im Feed");
  ok((await page.textContent(".plan")).includes("Dabei:"), "zeigt, wer schon zugesagt hat");
  const card = `.plan[data-plan="${pid}"]`;
  ok((await page.textContent(card)).includes("Abgesagt:"), "zeigt, wer abgesagt hat");
  ok((await page.textContent(card)).includes("Geht auch") || (await page.textContent(card)).includes("19:30 passt"), "zeigt die letzten Kommentare");
  // Anna ist dabei (oben per API) - Absagen per Knopf
  await page.click(`${card} button:has-text("Kann nicht")`);
  await page.waitForTimeout(900);
  st = (await api("state")).data; pp = st.plans.find((p) => p.id === pid);
  ok(pp.declined.includes(anna) && !pp.joined.includes(anna), "Absagen geht per Knopf");
  ok(await page.$eval(`${card} button:has-text("Kann nicht")`, (b) => b.getAttribute("aria-pressed") === "true"), "die eigene Antwort ist markiert");
  await page.click(`${card} button[aria-label="Bin dabei"]`);
  await page.waitForTimeout(900);
  st = (await api("state")).data; pp = st.plans.find((p) => p.id === pid);
  ok(pp.joined.includes(anna) && !pp.declined.includes(anna), "Zusagen geht per Knopf");
  await page.click(`${card} button[aria-label="Bin dabei"]`);
  await page.waitForTimeout(900);
  st = (await api("state")).data; pp = st.plans.find((p) => p.id === pid);
  ok(!pp.joined.includes(anna) && !pp.declined.includes(anna), "nochmal tippen nimmt die Antwort zurück");
  await page.click(`${card} button[aria-label^="Kommentieren"]`);
  await page.waitForSelector("#cmtText");
  await page.fill("#cmtText", "Ich komme später nach");
  await page.click("#cmtSend");
  await page.waitForSelector('#cmtList :text("Ich komme später nach")');
  st = (await api("state")).data;
  ok(st.planComments.some((c) => c.plan_id === pid && c.member_id === anna && c.text === "Ich komme später nach"), "Kommentar zum Vorschlag aus der App");
  await page.click('#form button:has-text("Schließen")');
  await page.waitForTimeout(500);
  ok((await page.textContent(card)).includes("Ich komme später nach"), "Kommentar steht danach auf der Karte");

  await page.click('button:has-text("Gemeinsame Einheit vorschlagen")');
  await page.waitForSelector("#pSport");
  await page.fill("#pSport", "Tennis");
  await page.fill("#pDate", plus(1));
  await page.fill("#pTime", "17:00");
  await page.click('button:has-text("Vorschlagen")');
  await page.waitForSelector('.plan:has-text("Tennis")');
  ok(true, "neuer Vorschlag lässt sich in der App anlegen");

  await page.click('nav a[href="#add"]');
  await page.waitForSelector("#sport");
  const visibleCrew = await page.$$eval("[data-crew]", (els) => els.filter((e) => e.style.display !== "none").map((e) => e.textContent));
  ok(visibleCrew.length === 3, "beim Eintrag stehen die anderen zur Auswahl (" + visibleCrew.join(", ") + ")");
  const hidden = await page.$$eval("[data-crew]", (els) => els.filter((e) => e.style.display === "none").length);
  ok(hidden === 1, "sich selbst kann man nicht als Mitmacher wählen");
  await page.fill("#sport", "Volleyball");
  await page.click('[data-crew="' + ben + '"]');
  ok(await page.$eval('[data-crew="' + ben + '"]', (e) => e.classList.contains("on")), "Auswahl ist sichtbar");
  await page.click("#saveBtn:not([disabled])");
  await page.waitForTimeout(1600);
  st = (await api("state")).data;
  const vb = st.entries.filter((e) => e.sport === "Volleyball");
  ok(vb.length === 2, "die Einheit landet bei beiden");
  await page.click('nav a[href="#feed"]');
  await page.waitForSelector('.post:has-text("Volleyball")');
  const post = await page.textContent('.post:has-text("Volleyball")');
  ok(/Anna & Ben|Ben & Anna/.test(post), "im Feed steht ein Beitrag für beide: " + post.replace(/\s+/g, " ").trim().slice(0, 50));
  ok((await page.$$('.post:has-text("Volleyball")')).length === 1, "und nicht zweimal derselbe");

  const tiny = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await api("entry", "POST", { member_id: anna, date: today(), kind: "workout", sport: "Tanzen", photo: tiny, with: [chris], device: "dAnna" });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector('.post:has-text("Tanzen")');
  ok((await page.$$('.post:has-text("Tanzen") img.ph')).length === 1, "das Foto taucht im Sammelbeitrag auf");

  // Zu einer Einheit ohne Bild - etwa einer automatisch uebernommenen - soll
  // sich eines nachtragen lassen.
  // Die Karte mittig holen, sonst liegt der Knopf unter der Leiste unten.
  await page.locator('.post:has(.act:has-text("Volleyball")) > .who button[title="Aktionen"]').evaluate((b) => b.scrollIntoView({ block: "center" }));
  await page.locator('.post:has(.act:has-text("Volleyball")) > .who button[title="Aktionen"]').click();
  await page.waitForSelector("#form.on");
  ok(await page.locator('#form button:has-text("Foto hinzuf\u00fcgen")').isVisible(),
     "Eintraege ohne Bild bieten an, eines hinzuzuf\u00fcgen");
  await page.click('#form button:has-text("Abbrechen")');
  await page.waitForFunction(() => !document.getElementById("form").classList.contains("on"));
  await page.locator('.post:has(.act:has-text("Tanzen")) > .who button[title="Aktionen"]').click();
  await page.waitForSelector("#form.on");
  ok(await page.locator('#form button:has-text("Foto tauschen")').isVisible(),
     "und Eintraege mit Bild, es zu tauschen");
  ok(errors.length === 0, "keine JavaScript-Fehler" + (errors.length ? ": " + errors[0] : ""));

  await browser.close();
  server.close();
  console.log(`\n${pass} ok, ${fail} fehlgeschlagen\n`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
