// Rangliste: geschaffte Wochen, Serie, Rekord - und das Sortieren.
// Medaillen gehen immer nach geschafften Wochen, egal wonach sortiert ist.
const { settle } = require("../stats.js");
const BASE = process.env.BASE || "http://127.0.0.1:8787";
require("../scripts/guard.cjs").requireScratchTarget(BASE);
const PIN = process.env.PIN || "";
const { chromium, devices } = require("/opt/node-tools/node_modules/playwright");
let pass = 0, fail = 0;
const ok = (x, m) => (x ? (pass++, console.log("  ✓ " + m)) : (fail++, console.log("  ✗ " + m)));
const api = (p, method = "GET", body) =>
  fetch(BASE + "/api/" + p, { method, headers: { "content-type": "application/json", "x-pin": PIN },
    body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));

const monday = (back) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 7 * back); return d.toISOString().slice(0, 10); };

// Pro Tag zählt eine Einheit - mehrere in einer Woche liegen an verschiedenen Tagen.
const tag = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);

(async () => {
  console.log("\n== Wochen und Serien ==");
  const M = [{ id: 1, name: "A", joined: monday(5) }];
  const settings = { required: 2, fine: 20, sickMax: 2, start: monday(5), bonus: 0 };
  // Muster über fünf abgeschlossene Wochen, dann die laufende.
  const bauen = (muster) => {
    const e = [];
    muster.forEach((voll, i) => {
      const date = monday(muster.length - 1 - i);
      for (let k = 0; k < (voll ? 2 : 1); k++) e.push({ member_id: 1, date: tag(date, k), kind: "workout" });
    });
    return e;
  };
  const lauf = (muster) => settle({ members: M, entries: bauen(muster), settings, today: new Date().toISOString().slice(0, 10) })[1];

  let r = lauf([true, true, true, true, false, false]);
  ok(r.weeksDone === 4, "vier von sechs Wochen geschafft (" + r.weeksDone + "/" + r.weeks + ")");
  ok(r.bestStreak === 4, "der Rekord ist die längste Serie (" + r.bestStreak + ")");
  ok(r.streak === 0, "die aktuelle Serie ist gerissen (" + r.streak + ")");

  r = lauf([true, false, true, true, true, true]);
  ok(r.streak === 4 && r.bestStreak === 4, "eine laufende Serie zählt mit (" + r.streak + "/" + r.bestStreak + ")");
  r = lauf([false, false, false, false, false, false]);
  ok(r.weeksDone === 0 && r.bestStreak === 0, "wer nie durchkommt, hat keinen Rekord");
  r = lauf([true, true, true, true, true, true]);
  ok(r.weeksDone === 5 && r.weeks === 5, "wer immer durchkommt, hat alle abgeschlossenen Wochen (" + r.weeksDone + "/" + r.weeks + ")");
  ok(r.bestStreak === 6 && r.streak === 6, "die laufende Woche zählt in der Serie schon mit (" + r.streak + ")");

  console.log("\n== Die erste Woche der echten Gruppe ==");
  // So stand es am 2.12.2026: Woche ab 23.11. abgeschlossen, alle mit mindestens
  // zwei Einheiten, Philipp mit fünf an vier Tagen (Sonntag zwei). Die laufende Woche hat schon Einträge.
  {
    const G = [["Franz", 96], ["Philipp", 97], ["Simone", 98], ["Svenja", 99]].map(([name, id]) => ({ id, name, joined: "2026-11-24" }));
    const e = (id, ...dates) => dates.map((date) => ({ member_id: id, date, kind: "workout" }));
    const entries = [
      ...e(96, "2026-11-23", "2026-11-28", "2026-12-01"),
      ...e(97, "2026-11-24", "2026-11-26", "2026-11-28", "2026-11-29", "2026-11-29", "2026-12-02"),
      ...e(98, "2026-11-28", "2026-11-29"),
      ...e(99, "2026-11-23", "2026-11-29"),
    ];
    const set = { required: 2, fine: 20, sickMax: 2, start: "2026-11-23", bonus: 1, bonusCost: 3,
      bonusSince: "2026-11-24", creditSteps: [1, 0.5, 0.3], creditMax: 9 };
    const g = settle({ members: G, entries, settings: set, today: "2026-12-02" });
    ok(G.every((m) => g[m.id].weeksDone === 1 && g[m.id].weeks === 1), "alle haben die erste Woche geschafft (1/1)");
    ok(g[97].sessions === 5 && g[96].sessions === 3 && g[98].sessions === 2,
       "Einheiten zählen seit dem Start, nicht nur diese Woche (" + G.map((m) => g[m.id].sessions).join("/") + ")");
    ok(g[97].credits === 1.5, "Philipps vier Tage bringen 1 + 0,5 Guthaben, die zweite Einheit am Sonntag nichts (" + g[97].credits + ")");
    ok(g[96].credits === 0 && g[99].credits === 0, "wer genau das Ziel schafft, sammelt nichts");
  }

  console.log("\n== In der App ==");
  const s0 = await api("state");
  for (const m of s0.data.members) await api("member/" + m.id, "DELETE");
  for (const x of s0.data.expenses) await api("expense/" + x.id, "DELETE");
  await api("settings", "POST", { required: 2, fine: 20, sickMax: 2, start: monday(3), bonus: false });

  // Anna: wenige Wochen, aber viele Einheiten. Ben: mehr Wochen, weniger Einheiten.
  const anna = (await api("member", "POST", { name: "Anna", joined: monday(3) })).data.id;
  const ben = (await api("member", "POST", { name: "Ben", joined: monday(3) })).data.id;
  const eintrag = (id, back, n) => Promise.all(Array.from({ length: n }, (_, i) =>
    api("entry", "POST", { member_id: id, date: tag(monday(back), i), kind: "workout", sport: "Laufen", device: "x" })));
  await eintrag(anna, 3, 7);          // eine Woche, viele Einheiten
  for (const b of [3, 2, 1]) await eintrag(ben, b, 2);   // drei Wochen sauber durch

  const st = (await api("state")).data.stats;
  ok(st[anna].sessions === 7 && st[anna].weeksDone === 1, "Anna: viele Einheiten, eine Woche");
  ok(st[ben].sessions === 6 && st[ben].weeksDone === 3, "Ben: weniger Einheiten, drei Wochen");
  ok(st[ben].bestStreak === 3, "Bens Rekord steht bei 3 (" + st[ben].bestStreak + ")");

  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ ...devices["iPhone 13"], locale: "de-DE" });
  await ctx.addInitScript((v) => { localStorage.pin = v; localStorage.installLater = String(Date.now()); }, PIN);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.click('button:has-text("Anna")');
  const karte = page.locator('.card:has(h2:has-text("Rangliste"))');
  await karte.waitFor();

  const kopf = (await karte.locator("tr").first().textContent()).replace(/\s+/g, " ");
  ok(/Wochen/.test(kopf) && /Einheiten/.test(kopf) && /Rekord/.test(kopf), "die Spalten stehen da: " + kopf.trim());
  ok(!/Angesammelt|€/.test(kopf), "die Euro-Spalte ist weg");
  ok(!/\u{1F525}/u.test(kopf), "die aktuelle Serie steht nur im Wochenstand, nicht doppelt");

  const zeilen = () => karte.locator("tr:not(:first-child)").allTextContents()
    .then((xs) => xs.map((x) => x.replace(/\s+/g, " ").trim()));
  let z = await zeilen();
  ok(/^🥇 Ben/.test(z[0]), "Standard: Ben führt mit den meisten geschafften Wochen (" + z[0] + ")");
  ok(/3\/3/.test(z[0]), "seine geschafften und gesamten Wochen stehen zusammen (" + z[0] + ")");
  ok(/^🥈 Anna/.test(z[1]), "Anna ist Zweite (" + z[1] + ")");

  await karte.locator('th:has-text("Einheiten")').click();
  z = await zeilen();
  ok(/Anna/.test(z[0]), "nach Einheiten sortiert steht Anna oben (" + z[0] + ")");
  ok(/^🥈 Anna/.test(z[0]) && /^🥇 Ben/.test(z[1]),
     "die Medaillen bleiben trotzdem an den geschafften Wochen (" + z[0] + " | " + z[1] + ")");

  await karte.locator('th:has-text("Einheiten")').click();
  z = await zeilen();
  ok(/Ben/.test(z[0]), "ein zweiter Tipp dreht die Richtung (" + z[0] + ")");

  await karte.locator('th:has-text("Rekord")').click();
  z = await zeilen();
  ok(/Ben/.test(z[0]), "nach Rekord sortiert führt Ben");

  console.log("\n== Ohne festen Start ==");
  // Ohne gespeicherten Start fing die Challenge jeden Montag neu an - alle
  // abgeschlossenen Wochen und Einheiten fielen aus der Abrechnung.
  await api("settings", "POST", { start: null, bonus: true });
  // Carla: genauso viele Wochen wie Ben, aber mehr Einheiten - sie steht vor ihm.
  const carla = (await api("member", "POST", { name: "Carla", joined: monday(3) })).data.id;
  for (const b of [3, 2, 1]) await eintrag(carla, b, 3);
  const s1 = (await api("state")).data;
  ok(s1.settings.start === monday(3), "der Start ist der erste Beitritt (" + s1.settings.start + ")");
  ok(s1.stats[ben].weeksDone === 3 && s1.stats[ben].weeks === 3, "die abgeschlossenen Wochen bleiben (" + s1.stats[ben].weeksDone + "/" + s1.stats[ben].weeks + ")");
  ok(s1.stats[anna].sessions === 7, "die Einheiten der Vorwochen zählen weiter (" + s1.stats[anna].sessions + ")");

  await page.reload({ waitUntil: "networkidle" });
  await karte.waitFor();
  z = await zeilen();
  ok(/^🥇 Carla/.test(z[0]) && /^🥈 Ben/.test(z[1]),
     "bei gleich vielen Wochen entscheiden die Einheiten (" + z[0] + " | " + z[1] + ")");
  const kopf2 = (await karte.locator("tr").first().textContent());
  ok(/✨/.test(kopf2), "die Guthaben-Spalte steht da, auch wenn noch niemand welches hat");
  await karte.locator('th:has-text("✨")').click();
  ok((await zeilen()).length === 3, "nach Guthaben lässt sich sortieren");

  console.log("\n== Gleichstand ==");
  // Dora: genau wie Ben - gleich viele Wochen und Einheiten. Sie teilen sich
  // Platz 2, Anna rückt auf Platz 4 (1, 2, 2, 4).
  const dora = (await api("member", "POST", { name: "Dora", joined: monday(3) })).data.id;
  for (const b of [3, 2, 1]) await eintrag(dora, b, 2);
  const s2 = (await api("state")).data.stats;
  ok(s2[dora].weeksDone === s2[ben].weeksDone && s2[dora].sessions === s2[ben].sessions, "Dora und Ben liegen gleichauf");
  await page.reload({ waitUntil: "networkidle" });
  await karte.waitFor();
  z = await zeilen();
  const zeile = (n) => z.find((x) => x.includes(n)) || "";
  ok(/^🥇 Carla/.test(zeile("Carla")), "Carla bleibt vorn (" + zeile("Carla") + ")");
  ok(/^🥈 Ben/.test(zeile("Ben")) && /^🥈 Dora/.test(zeile("Dora")),
     "bei gleichen Wochen und Einheiten gibt es die Medaille doppelt (" + zeile("Ben") + " | " + zeile("Dora") + ")");
  ok(/^4\. Anna/.test(zeile("Anna")), "danach wird Platz 3 übersprungen (" + zeile("Anna") + ")");
  // Gleichstand weiter hinten: Emil wie Anna -> beide 4.
  const emil = (await api("member", "POST", { name: "Emil", joined: monday(3) })).data.id;
  await eintrag(emil, 3, 7);
  await page.reload({ waitUntil: "networkidle" });
  await karte.waitFor();
  z = await zeilen();
  ok(/^4\. Anna/.test(zeile("Anna")) && /^4\. Emil/.test(zeile("Emil")),
     "auch hinter dem Podest teilen sich Gleichauf-Liegende den Platz (" + zeile("Anna") + " | " + zeile("Emil") + ")");
  await karte.locator('th:has-text("Rekord")').click();
  z = await zeilen();
  ok(/^🥈 Ben/.test(zeile("Ben")) && /^🥈 Dora/.test(zeile("Dora")), "geteilte Plätze bleiben beim Umsortieren");

  ok(errors.length === 0, "keine JavaScript-Fehler" + (errors.length ? ": " + errors[0] : ""));
  await browser.close();
  console.log(`\n${pass} ok, ${fail} fehlgeschlagen\n`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
