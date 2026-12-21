// Schema anlegen und nachziehen. Laeuft vor jeder API-Anfrage und jedem Cron,
// aber nur bis es einmal pro Isolate geklappt hat.
//
// Wichtig: Hier wird bewusst KEIN Promise ueber Anfragen hinweg geteilt.
// Frueher stand `migrated = db.batch(...)` auf Modulebene, und jede weitere
// Anfrage hat auf dieses Promise gewartet. Brach die Anfrage ab, die es
// angestossen hatte (App geschlossen, Netz weg), konnte es in Workers nie mehr
// erfuellt werden – jede folgende Anfrage desselben Isolates scheiterte mit
// "This promise was created by a request that has since ended". Jetzt merkt
// sich das Modul nur ein Ja/Nein; I/O gehoert immer der eigenen Anfrage.
// Laufen zwei Anfragen gleichzeitig los, migrieren eben beide – alles darin
// ist wiederholbar (IF NOT EXISTS, doppelte Spalten werden verschluckt).

export const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS members(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, joined TEXT)",
  "CREATE TABLE IF NOT EXISTS entries(id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER NOT NULL, date TEXT NOT NULL, kind TEXT NOT NULL, units INTEGER DEFAULT 1, sport TEXT, note TEXT, meta TEXT, photo TEXT, created TEXT)",
  "CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT, title TEXT, amount REAL)",
  "CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT)",
  "CREATE TABLE IF NOT EXISTS subs(device TEXT PRIMARY KEY, member_id INTEGER, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created TEXT)",
  "CREATE INDEX IF NOT EXISTS idx_entries_member ON entries(member_id, date)",
  "CREATE TABLE IF NOT EXISTS nudges(member_id INTEGER, week TEXT, kind TEXT, sent TEXT, PRIMARY KEY(member_id, week, kind))",
  "CREATE TABLE IF NOT EXISTS cache(k TEXT PRIMARY KEY, v TEXT, exp INTEGER)",
  "CREATE TABLE IF NOT EXISTS plans(id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER NOT NULL, sport TEXT, date TEXT NOT NULL, time TEXT, note TEXT, created TEXT)",
  "CREATE TABLE IF NOT EXISTS plan_joins(plan_id INTEGER NOT NULL, member_id INTEGER NOT NULL, PRIMARY KEY(plan_id, member_id))",
  "CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER, date TEXT NOT NULL, kind TEXT, text TEXT, created TEXT)",
  // Eine Verbindung je Person. Der Schluessel verlaesst die Datenbank nie.
  "CREATE TABLE IF NOT EXISTS links(member_id INTEGER PRIMARY KEY, athlete_id TEXT NOT NULL, api_key TEXT NOT NULL, name TEXT, last_check TEXT, connected TEXT)",
  // Kudos und Kommentare haengen am Beitrag. Bei einer gemeinsamen Einheit
  // ist das der Eintrag der Person, die eingetragen hat (kleinste id der Gruppe).
  "CREATE TABLE IF NOT EXISTS kudos(entry_id INTEGER NOT NULL, member_id INTEGER NOT NULL, created TEXT, PRIMARY KEY(entry_id, member_id))",
  "CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY AUTOINCREMENT, entry_id INTEGER NOT NULL, member_id INTEGER NOT NULL, text TEXT NOT NULL, created TEXT)",
  "CREATE INDEX IF NOT EXISTS idx_comments_entry ON comments(entry_id, id)",
  // Geloeschte Importe: wer eine uebernommene Einheit loescht, will sie nicht
  // beim naechsten Abgleich zurueck. Der Import ueberspringt diese Kennungen.
  "CREATE TABLE IF NOT EXISTS dropped(ext_id TEXT PRIMARY KEY, deleted TEXT)",
  // Rueckfragen und Antworten zu einem Vorschlag fuer eine gemeinsame Einheit
  "CREATE TABLE IF NOT EXISTS plan_comments(id INTEGER PRIMARY KEY AUTOINCREMENT, plan_id INTEGER NOT NULL, member_id INTEGER NOT NULL, text TEXT NOT NULL, created TEXT)",
  "CREATE INDEX IF NOT EXISTS idx_plan_comments ON plan_comments(plan_id, id)",
];

// Nachträgliche Spalten: SQLite kennt kein ADD COLUMN IF NOT EXISTS,
// ein zweiter Versuch scheitert also und wird bewusst verschluckt.
export const ALTERS = [
  "ALTER TABLE entries ADD COLUMN sport TEXT",
  "ALTER TABLE entries ADD COLUMN group_id TEXT",
  "ALTER TABLE entries ADD COLUMN ext_id TEXT",
  "ALTER TABLE expenses ADD COLUMN member_id INTEGER",
  "ALTER TABLE members ADD COLUMN lat REAL",
  "ALTER TABLE members ADD COLUMN lon REAL",
  // Wer welche Pushes zu Kudos und Kommentaren will: all, mine oder off (leer = all)
  "ALTER TABLE members ADD COLUMN push_kudos TEXT",
  "ALTER TABLE members ADD COLUMN push_comments TEXT",
  // Profilbild: das Bild selbst (data:-URL, quadratisch, klein) und eine
  // Kennung aus seinem Inhalt, die in der Bildadresse steht.
  "ALTER TABLE members ADD COLUMN avatar TEXT",
  "ALTER TABLE members ADD COLUMN avatar_v TEXT",
  // Antwort auf einen Vorschlag: yes = dabei, no = abgesagt (leer = yes, so
  // bleiben die Zusagen von vorher gueltig)
  "ALTER TABLE plan_joins ADD COLUMN status TEXT",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_entries_ext ON entries(ext_id) WHERE ext_id IS NOT NULL",
];

let migrated = false;

export async function migrate(db) {
  if (migrated) return;
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  await Promise.all(ALTERS.map((a) => db.prepare(a).run().catch(() => {})));
  migrated = true;
}

// Nur fuer Tests: so tun, als sei der Isolate frisch.
export function resetMigrated() {
  migrated = false;
}
