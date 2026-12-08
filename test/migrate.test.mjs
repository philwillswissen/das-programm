// Schema-Migration ohne geteilte Promises.
//
// Hintergrund: Cloudflare Workers erfuellt ein Promise nur innerhalb der
// Anfrage, die es angelegt hat. Frueher hielt worker.js die laufende Migration
// als Promise auf Modulebene. Brach die erste Anfrage ab, wartete jede weitere
// auf ein Promise, das nie mehr fertig wird, und bekam stattdessen
// "This promise was created by a request that has since ended".
//
// Hier wird das nachgestellt: Die erste Anfrage bekommt eine Datenbank, deren
// Antwort nie ankommt (= Anfrage abgebrochen). Die zweite Anfrage muss mit
// ihrer eigenen Datenbank trotzdem durchkommen.
import { migrate, resetMigrated, SCHEMA, ALTERS } from "../migrate.js";

let pass = 0, fail = 0;
const ok = (c, m) => (c ? (pass++, console.log("  ✓ " + m)) : (fail++, console.log("  ✗ " + m)));
const within = (p, ms) => Promise.race([p.then(() => "fertig", (e) => "Fehler: " + e.message), new Promise((r) => setTimeout(() => r("haengt"), ms))]);

// Eine D1-Attrappe. `hang` laesst batch() nie antworten, `failBatch` wirft.
function fakeDb({ hang = false, failBatch = false } = {}) {
  const calls = { batch: 0, run: 0 };
  return {
    calls,
    prepare: (sql) => ({ sql, run: async () => { calls.run++; if (/ALTER/.test(sql)) throw new Error("duplicate column"); } }),
    batch: (stmts) => {
      calls.batch++;
      if (hang) return new Promise(() => {});
      if (failBatch) return Promise.reject(new Error("D1 nicht erreichbar"));
      return Promise.resolve(stmts.map(() => ({ success: true })));
    },
  };
}

console.log("\n== Migration ==");

resetMigrated();
const verlassen = fakeDb({ hang: true });
migrate(verlassen); // erste Anfrage: bricht ab, ihr Promise bleibt fuer immer offen
const zweite = fakeDb();
ok((await within(migrate(zweite), 500)) === "fertig", "zweite Anfrage wartet nicht auf die abgebrochene erste");
ok(zweite.calls.batch === 1, "zweite Anfrage migriert mit ihrer eigenen Datenbank");

const dritte = fakeDb();
await migrate(dritte);
ok(dritte.calls.batch === 0 && dritte.calls.run === 0, "danach fasst der Isolate das Schema nicht mehr an");

resetMigrated();
const kaputt = fakeDb({ failBatch: true });
ok((await within(migrate(kaputt), 500)).startsWith("Fehler"), "ein Fehler beim Anlegen kommt bei der Anfrage an");
const danach = fakeDb();
await migrate(danach);
ok(danach.calls.batch === 1, "nach einem Fehler versucht die nächste Anfrage es neu");

resetMigrated();
const a = fakeDb(), b = fakeDb();
const both = await within(Promise.all([migrate(a), migrate(b)]), 500);
ok(both === "fertig" && a.calls.batch === 1 && b.calls.batch === 1, "zwei gleichzeitige Anfragen migrieren jede für sich");
ok(a.calls.run === ALTERS.length, "doppelte Spalten werden verschluckt (" + ALTERS.length + " Nachträge)");
ok(SCHEMA.every((s) => /IF NOT EXISTS/.test(s)), "jede Schemazeile ist wiederholbar (IF NOT EXISTS)");

// Kein Modul des Workers darf ein Promise auf Modulebene ablegen.
const { readFileSync } = await import("node:fs");
const files = ["worker.js", "migrate.js", "stats.js", "nudge.js", "icu.js", "report.js", "push.js"];
const shared = files.flatMap((f) =>
  readFileSync(new URL("../" + f, import.meta.url), "utf8").split("\n")
    .map((line, i) => [f + ":" + (i + 1), line])
    .filter(([, line]) => /^(let|var)\s/.test(line)));
ok(shared.every(([, l]) => /^let migrated = false;$/.test(l)), "keine weiteren veränderlichen Werte auf Modulebene" + (shared.length > 1 ? " – " + shared.map((s) => s[0]).join(", ") : ""));

console.log(`\n${pass} ok, ${fail} fehlgeschlagen`);
process.exit(fail ? 1 : 0);
