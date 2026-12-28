// Einträge ändern und löschen - über die API und in der App.
const BASE = process.env.BASE || "http://127.0.0.1:8787";
require("../scripts/guard.cjs").requireScratchTarget(BASE);
const PIN = process.env.PIN || "";
const { chromium, devices } = require("/opt/node-tools/node_modules/playwright");
let pass = 0, fail = 0;
const ok = (x, m) => (x ? (pass++, console.log("  ✓ " + m)) : (fail++, console.log("  ✗ " + m)));
const api = (p, method = "GET", body) =>
  fetch(BASE + "/api/" + p, { method, headers: { "content-type": "application/json", "x-pin": PIN },
    body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
const today = () => new Date().toISOString().slice(0, 10);
const gestern = () => new Date(Date.now() - 864e5).toISOString().slice(0, 10);
const entryById = async (id) => (await api("state")).data.entries.find((e) => e.id === id);

// Ändern, Foto und Löschen liegen hinter dem Knopf "Aktionen" am Beitrag.
const act = async (page, text, label) => {
  await page.locator(`.post:has-text("${text}") button[title="Aktionen"]`).first().click();
  await page.waitForSelector("#form.on");
  await page.locator(`#form button:has-text("${label}")`).click();
};
(async () => {
  const s0 = await api("state");
  for (const m of s0.data.members) await api("member/" + m.id, "DELETE");
  const anna = (await api("member", "POST", { name: "Anna" })).data.id;
  const ben = (await api("member", "POST", { name: "Ben" })).data.id;

  console.log("\n== Ändern ==");
  const e1 = (await api("entry", "POST", { member_id: anna, date: today(), kind: "workout", sport: "Laufen", note: "zu schnell getippt", device: "x" })).data.id;
  ok((await api("entry/" + e1, "POST", { sport: "Radfahren", note: "doch Rad", date: gestern(), kind: "workout" })).status === 200,
     "Eintrag lässt sich ändern");
  let e = await entryById(e1);
  ok(e.sport === "Radfahren" && e.note === "doch Rad" && e.date === gestern(),
     "Sportart, Kommentar und Datum sind übernommen");

  ok((await api("entry/" + e1, "POST", { kind: "sick", units: 2 })).status === 200, "auch in eine Krankmeldung");
  e = await entryById(e1);
  ok(e.kind === "sick" && e.units === 2, "mit der richtigen Zahl an Einheiten");
  ok(e.sport === null, "die Sportart wird dabei entfernt");

  ok((await api("entry/" + e1, "POST", { kind: "workout", sport: "Yoga" })).status === 200, "und wieder zurück");
  ok((await entryById(e1)).kind === "workout", "Krankmeldung wieder zur Einheit gemacht");
  ok((await api("entry/999999", "POST", { sport: "X" })).status === 404, "unbekannter Eintrag wird abgelehnt");
  await api("entry/" + e1, "POST", { date: "quatsch", sport: "Yoga" });
  ok(/^\d{4}-\d{2}-\d{2}$/.test((await entryById(e1)).date), "ein unsinniges Datum wird ignoriert statt gespeichert");

  console.log("\n== Gemeinsame Einheit ==");
  const grp = await api("entry", "POST", { member_id: anna, date: today(), kind: "workout", sport: "Bouldern", with: [ben], device: "x" });
  const alle = (await api("state")).data.entries.filter((x) => x.sport === "Bouldern");
  ok(alle.length === 2, "zwei Einträge für die gemeinsame Runde");
  const res = await api("entry/" + alle[0].id, "POST", { sport: "Klettern", note: "war doch Klettern", kind: "workout" });
  ok(res.data.changed === "gruppe", "die Änderung betrifft die ganze Gruppe");
  const danach = (await api("state")).data.entries.filter((x) => x.group_id === grp.data && x.group_id);
  const geklettert = (await api("state")).data.entries.filter((x) => x.sport === "Klettern");
  ok(geklettert.length === 2, "beide Einträge sind geändert (" + geklettert.length + ")");
  ok(geklettert.every((x) => x.note === "war doch Klettern"), "auch der Kommentar bei beiden");

  console.log("\n== Löschen ==");
  const e2 = (await api("entry", "POST", { member_id: anna, date: today(), kind: "workout", sport: "Laufen", device: "x" })).data.id;
  ok((await api("entry/" + e2, "DELETE")).status === 200, "Eintrag lässt sich löschen");
  ok(!(await entryById(e2)), "und ist danach weg");
  await api("entry/" + geklettert[0].id, "DELETE");
  ok((await api("state")).data.entries.filter((x) => x.sport === "Klettern").length === 0,
     "beim Löschen einer gemeinsamen Einheit verschwinden beide");

  console.log("\n== In der App ==");
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ ...devices["iPhone 13"], locale: "de-DE" });
  await ctx.addInitScript((v) => { localStorage.pin = v; localStorage.installLater = String(Date.now()); }, PIN);
  const page = await ctx.newPage();
  const errors = [];
  let nativeDialogs = 0;
  page.on("pageerror", (e) => errors.push(String(e)));
  // Die Nachfrage ist ein Fenster in der App; ein nativer Dialog waere ein Fehler.
  page.on("dialog", (d) => { nativeDialogs++; d.dismiss(); });
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.click('button:has-text("Anna")');
  await page.waitForTimeout(400);

  await page.click('nav a[href="#feed"]');
  await page.waitForSelector(".post");
  await page.locator('.post >> nth=0').locator('button[title="Aktionen"]').click();
  await page.waitForSelector("#form.on");
  ok(await page.isVisible('#form button:has-text("Ändern")'), "jeder Eintrag hat einen Ändern-Knopf");
  ok(await page.isVisible('#form button:has-text("Löschen")'), "und einen zum Löschen");
  await page.click('#form button:has-text("Abbrechen")');
  await page.waitForFunction(() => !document.getElementById("form").classList.contains("on"));

  await act(page, "Yoga", "Ändern");
  await page.waitForSelector('h1:has-text("Eintrag ändern")');
  ok(true, "der Ändern-Knopf öffnet das Formular");
  ok(await page.inputValue("#sport") === "Yoga", "die Sportart ist vorbelegt");
  ok(await page.isDisabled("#who"), "die Person lässt sich nachträglich nicht umhängen");
  ok(!(await page.$("#file")), "und es gibt kein Dateifeld mehr");
  ok(!(await page.$('[data-crew]')), "auch keine Mitmacher-Auswahl");

  await page.fill("#sport", "Pilates");
  await page.fill("#note", "in Ruhe nachgetragen");
  await page.click('button:has-text("Änderungen speichern")');
  await page.waitForSelector('.post:has-text("Pilates")');
  ok(true, "die Änderung landet im Feed");
  const geaendert = (await api("state")).data.entries.find((x) => x.sport === "Pilates");
  ok(geaendert && geaendert.note === "in Ruhe nachgetragen", "und steht so in der Datenbank");

  await act(page, "Pilates", "Ändern");
  await page.waitForSelector('h1:has-text("Eintrag ändern")');
  await page.click('button:has-text("Abbrechen")');
  await page.waitForSelector(".post");
  ok(await page.isVisible('.post:has-text("Pilates")'), "Abbrechen ändert nichts");

  await act(page, "Pilates", "Ändern");
  await page.waitForSelector('h1:has-text("Eintrag ändern")');
  await page.click('button:has-text("Eintrag löschen")');
  await page.waitForSelector("#ask.on");
  ok(/Pilates/.test(await page.textContent("#ask")), "auch hier wird vorher gefragt");
  await page.click('#ask button:has-text("Löschen")');
  await page.waitForTimeout(1200);
  ok(!(await api("state")).data.entries.some((x) => x.sport === "Pilates"), "Löschen aus der Bearbeitung heraus geht auch");
  ok(nativeDialogs === 0, "nirgends ein nativer Browser-Dialog");

  await page.click('nav a[href="#add"]');
  await page.waitForSelector("#sport");
  ok((await page.textContent('h1')).includes("Neuer Eintrag"), "danach ist das Formular wieder leer für einen neuen Eintrag");
  ok(!!(await page.$("#file")), "und das Dateifeld ist zurück");

  console.log("\n== Leute ergänzen ==");
  await api("entry", "POST", { member_id: anna, date: today(), kind: "workout", sport: "Wandern", device: "x" });
  await api("entry", "POST", { member_id: ben, date: today(), kind: "workout", sport: "Tennis", device: "x" });
  await page.evaluate(() => load());
  await page.click('nav a[href="#feed"]');
  await page.waitForSelector('.post:has-text("Wandern")');
  await act(page, "Wandern", "Leute ergänzen");
  await page.waitForSelector("[data-crewedit]");
  ok((await page.locator("[data-crewedit]").allTextContents()).join() === "Ben", "zur Wahl steht nur, wer noch nicht dabei ist");
  ok(await page.isDisabled("#crewSave"), "ohne Auswahl lässt sich nichts speichern");
  await page.click(`[data-crewedit="${ben}"]`);
  ok(/Ben hat an dem Tag schon einen Eintrag \(Tennis\)/.test(await page.textContent("#crewHint")), "ein eigener Eintrag am selben Tag wird erwähnt");
  await page.waitForTimeout(400);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + "/ergaenzen.png" });
  await page.click("#crewSave");
  await page.waitForSelector('.post:has-text("Anna & Ben"):has-text("Wandern")');
  ok(true, "im Feed steht danach „Anna & Ben“");
  await page.waitForFunction(() => !document.getElementById("form").innerHTML);
  await act(page, "Wandern", "Leute ergänzen oder entfernen");
  const benKnopf = `[data-crewedit="${ben}"]`;
  await page.waitForSelector(benKnopf);
  ok(await page.getAttribute(benKnopf, "aria-pressed") === "true", "wer dabei ist, ist beim nächsten Mal schon angewählt");
  await page.click(benKnopf);
  ok(/Für Ben zählt die Einheit dann nicht mehr/.test(await page.textContent("#crewHint")), "Abwählen sagt, was passiert");
  await page.waitForTimeout(400);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + "/entfernen.png" });
  await page.click("#crewSave");
  await page.waitForFunction(() => ![...document.querySelectorAll(".post")].some((p) => p.textContent.includes("Anna & Ben")));
  ok((await api("state")).data.entries.filter((x) => x.sport === "Wandern").length === 1, "danach steht nur noch Anna drin");

  console.log("\n== Foto tauschen ==");
  // Fotos liegen lange im Browser-Cache. Wer eines tauscht, muss danach das
  // neue sehen - nicht das alte aus dem Cache.
  const rot = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const mitFoto = (await api("entry", "POST", { member_id: anna, date: today(), kind: "workout", sport: "Rudern", photo: rot, device: "x" })).data.id;
  await page.evaluate(() => load());
  await page.click('nav a[href="#feed"]');
  const img = `img[data-photo="${mitFoto}"]`;
  await page.waitForFunction((sel) => document.querySelector(sel)?.src.startsWith("data:"), img);
  ok((await page.getAttribute(img, "src")) === rot, "das erste Foto wird angezeigt");
  await page.evaluate(async (id) => {
    const cv = document.createElement("canvas"); cv.width = cv.height = 8;
    const g = cv.getContext("2d"); g.fillStyle = "#00f"; g.fillRect(0, 0, 8, 8);
    const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
    photoFor = id;
    await uploadPhoto(new File([blob], "blau.png", { type: "image/png" }));
  }, mitFoto);
  const neu = await fetch(BASE + "/api/photo/" + mitFoto, { headers: { "x-pin": PIN } }).then((r) => r.text());
  ok(neu !== rot && neu.startsWith("data:image/jpeg"), "der Server hat das neue Foto");
  await page.waitForFunction((sel) => document.querySelector(sel)?.src.startsWith("data:"), img);
  ok((await page.getAttribute(img, "src")) === neu, "und die App zeigt es sofort, nicht das alte aus dem Cache");
  await api("entry/" + mitFoto, "DELETE");

  ok(errors.length === 0, "keine JavaScript-Fehler" + (errors.length ? ": " + errors[0] : ""));
  await browser.close();
  console.log(`\n${pass} ok, ${fail} fehlgeschlagen\n`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
