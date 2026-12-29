// Automatischer Import über intervals.icu: Übersetzung, Doppelte, Grenzen,
// und die Gegenprobe, dass Import und Datei-Upload dieselben Werte anzeigen.
const http = require("node:http");
const BASE = process.env.BASE || "http://127.0.0.1:8787";
require("../scripts/guard.cjs").requireScratchTarget(BASE);
const PIN = process.env.PIN || "";
let pass = 0, fail = 0;
const ok = (x, m) => (x ? (pass++, console.log("  ✓ " + m)) : (fail++, console.log("  ✗ " + m)));
const api = (p, method = "GET", body) =>
  fetch(BASE + "/api/" + p, { method, headers: { "content-type": "application/json", "x-pin": PIN },
    body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));

const icu = require("../icu.js");
const today = () => new Date().toISOString().slice(0, 10);

(async () => {
  console.log("\n== Aktivität übersetzen ==");
  const lauf = icu.mapActivity({
    id: "i987", type: "Run", name: "Morgenlauf am Kanal", start_date_local: today() + "T07:12:00",
    moving_time: 2640, distance: 8200, total_elevation_gain: 64, average_heartrate: 151, calories: 540,
  });
  ok(lauf.sport === "Laufen", "Run wird zu Laufen");
  ok(lauf.extId === "icu:i987", "bekommt eine eindeutige Kennung");
  ok(lauf.date === today(), "Datum aus der Ortszeit");
  ok(lauf.note === "Morgenlauf am Kanal", "Titel wird zum Kommentar");
  ok(lauf.minutes === 44, "Dauer in Minuten (" + lauf.minutes + ")");
  ok(lauf.meta.Distanz === "8,20 km", "Distanz von Metern in Kilometer (" + lauf.meta.Distanz + ")");
  ok(lauf.meta.Dauer === "44 min", "Dauer lesbar");
  ok(lauf.meta.Tempo === "5:22 /km", "Laufen bekommt min/km (" + lauf.meta.Tempo + ")");
  ok(lauf.meta.Anstieg === "64 hm", "Anstieg übernommen");
  ok(lauf.meta.Puls === "151 bpm" && lauf.meta.kcal === "540", "Puls und Kalorien übernommen");

  const rad = icu.mapActivity({ id: 5, type: "Ride", name: "Feierabendrunde", start_date_local: today() + "T17:00:00",
    moving_time: 2700, distance: 18000, total_elevation_gain: 140 });
  ok(rad.sport === "Radfahren" && rad.meta.Schnitt === "24,0 km/h", "Radfahren bekommt km/h (" + rad.meta.Schnitt + ")");
  ok(!rad.meta.Tempo, "und kein Tempo in Minuten");

  const schwimm = icu.mapActivity({ id: 6, type: "Swim", start_date_local: today() + "T10:00:00",
    moving_time: 1800, distance: 1500 });
  ok(schwimm.meta.Tempo.includes("/100 m"), "Schwimmen rechnet je 100 Meter (" + schwimm.meta.Tempo + ")");

  const watt = icu.mapActivity({ id: 11, type: "VirtualRide", name: "MyWhoosh", start_date_local: today() + "T18:00:00",
    distance: 29150, moving_time: 3629, total_elevation_gain: 40, average_heartrate: 150, calories: 520,
    icu_average_watts: 143, icu_weighted_avg_watts: 145.4 });
  ok(watt.meta.NP === "145 W" && watt.meta["Ø Leistung"] === "143 W", "Watt übernommen (NP " + watt.meta.NP + ", Ø " + watt.meta["Ø Leistung"] + ")");
  ok(watt.meta.Distanz === "29,15 km", "Distanz bleibt gespeichert, die Zahlen-Seite braucht sie");
  ok(!lauf.meta.NP && !lauf.meta["Ø Leistung"], "ohne Leistungsmesser keine Watt");

  const unbekannt = icu.mapActivity({ id: 7, type: "Pickleball", start_date_local: today() + "T10:00:00", moving_time: 3600 });
  ok(unbekannt.sport === "Pickleball", "unbekannte Sportart wird unverändert übernommen");
  const sonst = icu.mapActivity({ id: 8, type: "Other", start_date_local: today() + "T10:00:00", moving_time: 3600 });
  ok(sonst.sport === "", "„Other“ bleibt leer statt „Other“ anzuzeigen");

  const leer = icu.mapActivity({ id: 9, type: "Yoga", start_date_local: today() + "T10:00:00", moving_time: 2400 });
  ok(!leer.meta.Distanz && leer.meta.Dauer === "40 min", "ohne Strecke bleibt die Dauer stehen");

  console.log("\n== Ski und Snowboard: nur die Abfahrten ==");
  // Echte Werte vom 29.12.2026: die Uhr nennt 21,18 km und 3:32:47 h für neun
  // Abfahrten, die Gesamtstrecke der Datei sind 33,08 km mit Lift.
  const ABFAHRTEN = [[1141.74, 795], [1090.6, 1171], [5096.98, 2981], [601.16, 1064], [3360.3, 2339],
    [1531.81, 952], [4024.01, 1511], [316.6, 260], [3932.38, 1692]];
  const TAG = [{ type: "RECOVERY", distance: 73.2, moving_time: 158 },
    ...ABFAHRTEN.flatMap(([distance, moving_time]) => [{ type: "WORK", distance, moving_time }, { type: "RECOVERY", distance: 1323, moving_time: 700 }])];
  const board = icu.mapActivity({ id: 12, type: "Snowboard", start_date_local: today() + "T10:00:00",
    moving_time: 14460, distance: 33080, total_elevation_gain: 3707, average_heartrate: 90, calories: 1098 });
  const runs = icu.sumRuns(TAG, 33080);
  const piste = icu.withRuns(board.meta, runs, board.sport);
  ok(piste.Distanz === "21,10 km", "Distanz zählt nur die Abfahrten (" + piste.Distanz + ")");
  ok(piste["Mit Lift"] === "33,08 km", "die Gesamtstrecke bleibt daneben stehen");
  ok(piste.Schnitt === "5,9 km/h", "der Schnitt gilt für die Abfahrten (" + piste.Schnitt + ")");
  ok(piste.Dauer === board.meta.Dauer && piste.Puls === "90 bpm" && piste.Anstieg === "3707 hm" && piste.kcal === "1098", "Dauer, Puls, Anstieg und kcal bleiben");
  ok(icu.sumRuns([{ type: "WORK", distance: 20000, moving_time: 9000 }], 33080) === null, "ein einziges Intervall ohne Lift sagt nichts aus");
  ok(icu.sumRuns([], 33080) === null && icu.sumRuns(undefined, 33080) === null, "ohne Intervalle bleibt alles beim Alten");
  ok(icu.withRuns(board.meta, null, "Snowboard") === board.meta, "ohne Abfahrten bleibt die Gesamtstrecke");
  ok(!icu.hasLift("Skitour") && !icu.hasLift("Langlauf") && !icu.hasLift("Radfahren"), "Skitour, Langlauf und Rad sind nicht betroffen");

  console.log("\n== Gleiche Werte wie beim Datei-Upload ==");
  // Der Browser rechnet beim Hochladen einer GPX-Datei selbst. Beide Wege
  // müssen dasselbe anzeigen, sonst sieht ein importierter Lauf anders aus
  // als ein hochgeladener.
  const { chromium } = require("/opt/node-tools/node_modules/playwright");
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.addInitScript((v) => { localStorage.pin = v; localStorage.installLater = String(Date.now()); }, PIN);
  await page.goto(BASE, { waitUntil: "networkidle" });

  const cases = [
    { km: 8.2, sec: 2640, climb: 64, hr: 151, kcal: 540, sport: "Laufen" },
    { km: 18, sec: 2700, climb: 140, hr: 0, kcal: 0, sport: "Radfahren" },
    { km: 1.5, sec: 1800, climb: 0, hr: 0, kcal: 0, sport: "Schwimmen" },
    { km: 0, sec: 2400, climb: 0, hr: 0, kcal: 0, sport: "Yoga" },
    { km: 42.2, sec: 12600, climb: 310, hr: 162, kcal: 2800, sport: "" },
    { km: 29.15, sec: 3629, climb: 40, hr: 150, kcal: 520, np: 145.4, watts: 143, sport: "Indoor-Cycling" },
  ];
  for (const c of cases) {
    const { sport, ...raw } = c;
    const inBrowser = await page.evaluate(([r, sp]) => JSON.stringify(buildMeta(r, sp)), [raw, sport]);
    const inWorker = JSON.stringify(icu.buildMeta(raw, sport));
    ok(inBrowser === inWorker, `${sport || "ohne Sportart"}: beide Wege zeigen dasselbe` +
       (inBrowser === inWorker ? "" : `\n      Browser: ${inBrowser}\n      Worker:  ${inWorker}`));
  }

  // Feed-Karte: mit Watt stehen NP und Ø Leistung groß da, Strecke, Schnitt
  // und Anstieg verschwinden. Ohne Watt bleibt alles wie gehabt.
  const card = (raw, sport) => page.evaluate(([r, sp]) => {
    const box = document.createElement("div");
    box.innerHTML = metrics(Object.entries(buildMeta(r, sp)));
    return { big: [...box.querySelectorAll(".mrow span")].map(s => s.textContent), all: box.textContent };
  }, [raw, sport]);
  const mitWatt = await card({ km: 29.15, sec: 3629, climb: 40, hr: 150, kcal: 520, np: 145, watts: 143 }, "Indoor-Cycling");
  ok(mitWatt.big.join() === "NP,Ø Leistung,Dauer", "mit Watt: NP, Ø Leistung, Dauer groß (" + mitWatt.big.join() + ")");
  ok(!/km|hm/.test(mitWatt.all), "mit Watt: keine Kilometer, kein Anstieg (" + mitWatt.all + ")");
  ok(mitWatt.all.includes("Puls 150 bpm"), "Puls bleibt klein darunter");
  const ohneWatt = await card({ km: 29.15, sec: 3629, climb: 40, hr: 150, kcal: 520 }, "Indoor-Cycling");
  ok(ohneWatt.big.join() === "Distanz,Dauer,Schnitt" && ohneWatt.all.includes("Anstieg 40 hm"), "ohne Watt bleibt die Karte, wie sie war");
  await browser.close();

  console.log("\n== Zugangsdaten ==");
  const s0 = await api("state");
  for (const m of s0.data.members) await api("member/" + m.id, "DELETE");
  const anna = (await api("member", "POST", { name: "Anna" })).data.id;
  ok((await api("link", "POST", { member_id: anna, athlete_id: "", api_key: "" })).status === 400,
     "ohne Athleten-ID und Schlüssel geht nichts");
  ok((await api("link", "POST", { member_id: 999999, athlete_id: "i1", api_key: "x" })).status === 400,
     "unbekannter Teilnehmer wird abgelehnt");
  const bad = await api("link", "POST", { member_id: anna, athlete_id: "i0", api_key: "bestimmt-falsch" });
  ok(bad.status === 400 && /stimmt nicht|gibt es nicht|antwortet|nicht erreichbar/.test(bad.data.error || "") && !/internal error/.test(bad.data.error || ""),
     "falsche Zugangsdaten werden sofort gemeldet: „" + (bad.data.error || "") + "“");
  ok(!(await api("state")).data.links.length, "und nichts gespeichert");

  console.log("\n== Import ==");
  // Ein kleiner Dienst, der sich wie intervals.icu verhält.
  let activities = [];
  let lastAuth = "";
  const intervals = {}, asked = [];
  const server = http.createServer((req, res) => {
    // Reste früherer Suiten können hierher noch Pushes schicken - die zählen nicht.
    if (req.url.startsWith("/api/v1/")) lastAuth = req.headers.authorization || "";
    const u = new URL(req.url, "http://x");
    res.setHeader("content-type", "application/json");
    const iv = u.pathname.match(/\/activity\/([^/]+)\/intervals$/);
    if (iv) { asked.push(iv[1]); return res.end(JSON.stringify({ id: iv[1], icu_intervals: intervals[iv[1]] || [] })); }
    if (u.pathname.endsWith("/profile")) return res.end(JSON.stringify({ athlete: { name: "Anna Beispiel" } }));
    res.end(JSON.stringify(activities));
  });
  await new Promise((r) => server.listen(8903, "127.0.0.1", r));
  // Der Worker spricht nur mit dem Testdienst, wenn .dev.vars ihn nennt:
  //   ICU_BASE=http://127.0.0.1:8903/api/v1
  // Eigene Kennungen je Lauf: gelöschte merkt sich die Datenbank dauerhaft.
  const run = Date.now();
  activities = [{ id: "a" + run, type: "Run", name: "Testlauf", start_date_local: today() + "T07:00:00", moving_time: 2400, distance: 7000 }];
  const linked = await api("link", "POST", { member_id: anna, athlete_id: "i1", api_key: "geheim" });
  if (linked.status !== 200) {
    console.log("  – Import übersprungen: ICU_BASE fehlt in .dev.vars (" + (linked.data?.error || linked.status) + ")");
  } else {
    ok(lastAuth === "Basic " + Buffer.from("API_KEY:geheim").toString("base64"), "Anmeldung mit API_KEY und Schlüssel");
    const imported = () => api("state").then((r) => r.data.entries.filter((e) => e.note === "Testlauf"));
    let found = await imported();
    ok(found.length === 1 && found[0].sport === "Laufen", "die Einheit wird beim Verbinden übernommen");
    await api("link/sync", "POST", { member_id: anna });
    ok((await imported()).length === 1, "ein zweiter Abgleich legt sie nicht doppelt an");

    await api("entry/" + found[0].id, "DELETE");
    await api("link/sync", "POST", { member_id: anna });
    ok((await imported()).length === 0, "gelöscht bleibt gelöscht - der Abgleich holt sie nicht zurück");

    activities.push({ id: "b" + run, type: "Ride", name: "Neue Runde", start_date_local: today() + "T17:00:00", moving_time: 3600, distance: 25000 });
    const r = await api("link/sync", "POST", { member_id: anna });
    ok(r.data.imported.length === 1 && r.data.imported[0].sport === "Radfahren", "neue Einheiten kommen weiter an");
    // Der Import kennt nur eine Person - die anderen kommen von Hand dazu.
    const cleo = (await api("member", "POST", { name: "Cleo" })).data.id;
    const runde = () => api("state").then((r) => r.data.entries.filter((e) => e.note === "Neue Runde"));
    const quelle = (await runde())[0].id;
    ok((await api(`entry/${quelle}/crew`, "POST", { with: [cleo] })).status === 200, "zu einer übernommenen Einheit lässt sich jemand ergänzen");
    await api("link/sync", "POST", { member_id: anna });
    ok((await runde()).length === 2, "der nächste Abgleich lässt die Ergänzung in Ruhe");
    await api("entry/" + (await runde())[0].id, "DELETE");
    await api("link/sync", "POST", { member_id: anna });
    ok((await runde()).length === 0, "gelöscht verschwindet sie bei beiden und kommt nicht zurück");

    console.log("\n== Import: Ski-Distanz aus den Abfahrten ==");
    const ski = (id, name) => ({ id: id + run, type: "Snowboard", name, start_date_local: today() + "T10:00:00", moving_time: 14460, distance: 33080 });
    const named = (n) => api("state").then((r) => r.data.entries.filter((e) => e.note === n).map((e) => ({ ...e, meta: JSON.parse(e.meta) })));
    const sync = () => api("link/sync", "POST", { member_id: anna });
    intervals["c" + run] = TAG;
    activities.push(ski("c", "Pistentag"));
    await sync();
    const [tag] = await named("Pistentag");
    ok(tag.meta.Distanz === "21,10 km" && tag.meta["Mit Lift"] === "33,08 km", "neu übernommen: gleich mit der Strecke der Abfahrten");
    await sync();
    ok(asked.filter((x) => x === "c" + run).length === 1, "danach wird nicht noch einmal gefragt");

    // Noch nicht ausgewertet: erst Gesamtstrecke, später nachgetragen.
    activities.push(ski("d", "Spät ausgewertet"));
    await sync();
    const [spaet] = await named("Spät ausgewertet");
    ok(spaet.meta.Distanz === "33,08 km" && !spaet.meta["Mit Lift"], "ohne Intervalle steht erst einmal die Gesamtstrecke");
    const before = asked.length;
    await sync();
    ok(asked.length === before, "und es wird nicht bei jedem Abgleich neu gefragt");

    // Schon vorhanden, ohne Abfahrten und mit jemandem dabei: als Rad
    // übernommen und umbenannt, so steht ein Eintrag mit Gesamtstrecke da.
    intervals["e" + run] = TAG;
    activities.push({ ...ski("e", "Altbestand"), type: "Ride" });
    await sync();
    const alt = (await named("Altbestand"))[0];
    ok(alt.meta.Distanz === "33,08 km" && !asked.includes("e" + run), "beim Rad bleibt die Gesamtstrecke, ohne Nachfrage");
    await api(`entry/${alt.id}/crew`, "POST", { with: [cleo] });
    const edited = await api("entry/" + alt.id, "POST", { date: today(), kind: "workout", sport: "Snowboard", note: "Altbestand" });
    await sync();
    const neu = await named("Altbestand");
    ok(edited.status === 200 && neu.length === 2 && neu.every((e) => e.meta.Distanz === "21,10 km" && e.meta["Mit Lift"] === "33,08 km"),
       "vorhandene Ski-Einträge werden nachgezogen, auch bei denen, die dabei waren (" + neu.map((e) => e.meta.Distanz).join(", ") + ")");
    ok(neu.every((e) => e.meta.Dauer === alt.meta.Dauer), "die Dauer bleibt dabei gleich");
    await api("link/remove", "POST", { member_id: anna });
  }
  server.close();

  console.log("\n== Wie schnell eine Einheit ankommt ==");
  const fs = require("node:fs");
  const toml = fs.readFileSync(__dirname + "/../wrangler.toml", "utf8");
  const cron = (toml.match(/crons\s*=\s*\[\s*"([^"]+)"/) || [])[1];
  ok(cron === "*/2 * * * *", "der Server sieht alle zwei Minuten nach (" + cron + ")");

  ok((await api("link/sync", "POST", { member_id: anna, force: false })).status === 200,
     "die App darf beim Öffnen selbst nachfragen");
  ok((await api("link/sync", "POST", { member_id: anna })).status === 200,
     "und der Knopf in den Einstellungen auch");

  {
    // Beim Öffnen fragt die App nur nach, wenn für die Person überhaupt eine
    // Verbindung besteht - sonst waere es eine Anfrage ins Leere.
    const { chromium, devices } = require("/opt/node-tools/node_modules/playwright");
    const browser = await chromium.launch({ args: ["--no-sandbox"] });
    const ctx = await browser.newContext({ ...devices["iPhone 13"], locale: "de-DE" });
    await ctx.addInitScript((v) => { localStorage.pin = v; localStorage.installLater = String(Date.now()); }, PIN);
    const page = await ctx.newPage();
    let syncs = 0;
    page.on("request", (r) => { if (r.url().includes("/api/link/sync")) syncs++; });
    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.click('button:has-text("Anna")');
    await page.waitForTimeout(1500);
    ok(syncs === 0, "ohne Verbindung fragt die App gar nicht erst nach (" + syncs + ")");
    ok(typeof (await page.evaluate(() => typeof catchUp)) === "string"
       && (await page.evaluate(() => typeof catchUp)) === "function",
       "die Nachfrage beim Öffnen ist eingebaut");
    await browser.close();
  }

  console.log("\n== Dauer-Untergrenze ==");
  ok((await api("state")).data.settings.importMin === undefined,
     "die Untergrenze ist fest verdrahtet und keine Einstellung mehr");
  const kurz = icu.mapActivity({ id: 10, type: "Walk", start_date_local: today() + "T10:00:00", moving_time: 480 });
  ok(kurz.minutes === 8, "ein 8-Minuten-Spaziergang wird als 8 min erkannt");
  ok(kurz.minutes < 20, "und läge damit unter der Grenze von 20 Minuten");

  console.log("\n== Foto nachtragen ==");
  // Eine automatisch übernommene Einheit hat kein Bild - man soll eines anhängen können.
  const auto = await api("entry", "POST", { member_id: anna, date: today(), kind: "workout", sport: "Laufen", device: "import" });
  const tiny = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  ok((await api("state")).data.entries.find((e) => e.id === auto.data.id).hasPhoto === 0, "zunächst ohne Bild");
  ok((await api("entry/" + auto.data.id + "/photo", "POST", { photo: tiny })).status === 200, "Bild lässt sich anhängen");
  ok(!!(await api("state")).data.entries.find((e) => e.id === auto.data.id).hasPhoto, "und ist danach da");
  ok((await fetch(BASE + "/api/photo/" + auto.data.id, { headers: { "x-pin": PIN } }).then((r) => r.text())) === tiny,
     "das Bild kommt unverändert zurück");
  ok((await api("entry/999999/photo", "POST", { photo: tiny })).status === 404, "unbekannter Eintrag wird abgelehnt");
  ok((await api("entry/" + auto.data.id + "/photo", "POST", { photo: "kein-bild" })).status === 400, "Unsinn wird abgelehnt");
  ok((await api("entry/" + auto.data.id + "/photo", "POST", { photo: "data:image/jpeg;base64," + "A".repeat(800000) })).status === 413,
     "zu große Bilder werden abgelehnt");
  ok((await api("entry/" + auto.data.id + "/photo", "POST", { photo: null })).status === 200, "und wieder entfernen geht auch");

  console.log("\n== Standort fürs Wetter ==");
  ok((await api("member/" + anna + "/geo", "POST", { lat: 48.14, lon: 11.58 })).status === 200, "Koordinaten lassen sich hinterlegen");
  ok(!!(await api("state")).data.members.find((m) => m.id === anna).hasGeo, "der Zustand sagt, dass ein Standort da ist");
  ok(!JSON.stringify((await api("state")).data.members).includes("48.14"), "die genauen Koordinaten stehen nicht im Zustand");
  ok((await api("member/" + anna + "/geo", "POST", { lat: 999, lon: 0 })).status === 400, "unbrauchbare Koordinaten werden abgelehnt");
  ok((await api("member/" + anna + "/geo", "POST", {})).status === 400, "leere Angaben auch");

  console.log("\n== Schlüssel bleibt geheim ==");
  const st = await api("state");
  ok(!JSON.stringify(st.data).includes("api_key"), "der Zustand enthält kein Schlüsselfeld");
  ok((st.data.links || []).every((l) => !("api_key" in l)), "und auch keinen Schlüsselwert");

  console.log(`\n${pass} ok, ${fail} fehlgeschlagen\n`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
