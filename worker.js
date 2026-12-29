import { sendPush } from "./push.js";
import { localParts, slotFor, favourites, buildMessage, entryMessage, geocode, forecast, behindHint, kudosMessage, commentMessage, whenText, planReplyMessage, planCancelMessage, planCommentMessage, crewChangedMessage } from "./nudge.js";
import { settle, weekOf, extraEntries } from "./stats.js";
import * as icu from "./icu.js";
import { report, parseMeta } from "./report.js";
import { migrate } from "./migrate.js";
import indexHtml from "./public/index.html";
import swJs from "./public/sw.js";
import manifestJson from "./public/manifest.json";
import iconSvg from "./public/icon.svg";
import icon192 from "./public/icon-192.png";
import icon512 from "./public/icon-512.png";
import iconMaskable from "./public/icon-maskable.png";

const HTML = "text/html; charset=utf-8";

// Jede Datei bekommt ein ETag aus ihrem Inhalt. Gecacht wird mit Rueckfrage:
// unveraenderte Dateien kosten nur ein 304, geaenderte sind sofort da.
// (Vorher lagen die Icons mit "immutable" ein Jahr im Browsercache - ein
// neues Logo waere bei niemandem angekommen.)
function etagOf(data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let a = 2166136261, b = 1099511628;
  for (let i = 0; i < bytes.length; i++) {
    a = Math.imul(a ^ bytes[i], 16777619);
    b = Math.imul((b + bytes[i]) ^ (b >>> 7), 2654435761);
  }
  return `"${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}${bytes.length.toString(36)}"`;
}

// Die Icons werden unter /icon.svg?v=... verlinkt. Aendert sich das Zeichen,
// aendert sich die Adresse - sonst haelt ein Browser, der die alte Datei schon
// als "unveraenderlich" gespeichert hat, sie fuer immer fest.
const ICON_V = etagOf(iconSvg).replace(/"/g, "").slice(0, 10);
const withVersion = (text) => text.split("__V__").join(ICON_V);

const ASSETS = Object.fromEntries(
  Object.entries({
    "/index.html": [withVersion(indexHtml), HTML],
    "/sw.js": [withVersion(swJs), "text/javascript; charset=utf-8"],
    "/manifest.json": [withVersion(manifestJson), "application/manifest+json; charset=utf-8"],
    "/icon.svg": [iconSvg, "image/svg+xml"],
    "/icon-192.png": [icon192, "image/png"],
    "/icon-512.png": [icon512, "image/png"],
    "/icon-maskable.png": [iconMaskable, "image/png"],
  }).map(([path, [body, type]]) => [path, { body, type, etag: etagOf(body) }])
);

function serveAsset(path, req) {
  const hit = ASSETS[path === "/" ? "/index.html" : path] || ASSETS["/index.html"];
  const headers = {
    "content-type": hit.type,
    "cache-control": "no-cache",
    etag: hit.etag,
  };
  if (path === "/sw.js") headers["service-worker-allowed"] = "/";
  // Der Rand komprimiert und schwaecht dabei das ETag ("W/..."), manchmal faellt es ganz weg.
  const asked = (req?.headers.get("if-none-match") || "")
    .split(",").map((t) => t.trim().replace(/^W\//, ""));
  if (asked.includes(hit.etag)) return new Response(null, { status: 304, headers });
  return new Response(hit.body, { headers });
}

async function serveAvatar(env, id, v) {
  const none = () => new Response("", { status: 404, headers: { "cache-control": "no-store" } });
  if (!env.DB) return none();
  let row;
  try {
    await migrate(env.DB);
    row = await env.DB.prepare("SELECT avatar FROM members WHERE id=? AND avatar_v=?").bind(id, v).first();
  } catch (e) {
    console.log("Profilbild nicht lesbar", String(e));
    return new Response("", { status: 503, headers: { "cache-control": "no-store" } });
  }
  const hit = row?.avatar && row.avatar.match(AVATAR_RE);
  if (!hit) return none();
  const raw = atob(row.avatar.slice(row.avatar.indexOf(",") + 1));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Response(bytes, {
    headers: { "content-type": "image/" + hit[1], "cache-control": "public, max-age=31536000, immutable" },
  });
}

const DEFAULTS = { required: 2, fine: 20, currency: "€", start: "", sickMax: 2, nudges: 1, place: "Nürnberg", tz: "Europe/Berlin", bonus: 0, bonusCost: 3, bonusSince: "", creditSteps: [1, 0.5, 0.3], creditMax: 9 };
const KINDS = ["workout", "sick"];
const INSERT_ENTRY =
  "INSERT INTO entries(member_id,date,kind,units,sport,note,meta,photo,created,group_id) VALUES(?,?,?,?,?,?,?,?,?,?)";
const MAX_PHOTO = 700000;
// Profilbilder kommen in der App auf 256 x 256 Pixel verkleinert an (~20 KB).
const MAX_AVATAR = 200000;
const AVATAR_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
// Adresse eines Profilbilds. Sie liegt ausserhalb von /api/ und braucht keine
// PIN, denn das Handy holt das Bild einer Benachrichtigung selbst ab - ohne
// PIN-Header. Dafuer steht eine Kennung aus dem Bildinhalt drin: Wer die
// Adresse nicht aus der App kennt, kann sie nicht raten. Und ein neues Bild
// hat eine neue Adresse, kann also ewig im Cache liegen.
const avatarUrl = (m) => (m && m.avatar_v ? `/avatar/${m.id}-${m.avatar_v}.jpg` : null);
// Kürzere Einheiten werden beim automatischen Import übergangen.
const IMPORT_MIN_MINUTES = 20;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const today = () => new Date().toISOString().slice(0, 10);
// Der heutige Tag in der Zeitzone der Gruppe. Mit today() (UTC) begann die
// neue Woche in Deutschland erst montags um 1 bzw. 2 Uhr - bis dahin zeigte
// die App am Montag noch die alte Woche als laufend an.
const localToday = (tz) => {
  try { return localParts(new Date(), tz || DEFAULTS.tz).date; } catch { return today(); }
};
const validTz = (tz) => {
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
};
const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const clean = (s, max) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

async function firstDay(db) {
  const row = await db
    .prepare("SELECT (SELECT min(joined) FROM members WHERE joined IS NOT NULL AND joined <> '') AS j, (SELECT min(date) FROM entries) AS e")
    .first();
  const day = [row?.j, row?.e].find(isDate);
  return weekOf(day || today());
}

async function loadSettings(db) {
  const out = { ...DEFAULTS };
  const { results } = await db.prepare("SELECT k,v FROM settings").all();
  for (const row of results) {
    // Abgeschaffte Einstellungen bleiben in der Datenbank liegen - hier enden sie.
    if (!(row.k in DEFAULTS)) continue;
    try { out[row.k] = JSON.parse(row.v); } catch {}
  }
  // Ein leer gespeicherter Ort soll nicht den Standardort aushebeln.
  if (!out.place) out.place = DEFAULTS.place;
  // Ohne gespeicherten Start beginnt die Challenge mit dem ersten Teilnehmer
  // (ersatzweise dem ersten Eintrag). Frueher galt hier "diese Woche" - damit
  // fing die Challenge jeden Montag von vorn an, und alle abgeschlossenen
  // Wochen, Einheiten und Guthaben fielen aus der Abrechnung.
  if (!isDate(out.start)) out.start = await firstDay(db);
  return out;
}

// Wie weit jemand diese Woche ist - fuer den dezenten Zusatz in fremden Meldungen.
async function weekStanding(db) {
  const settings = await loadSettings(db);
  const here = localParts(new Date(), settings.tz);
  const week = weekOf(here.date);
  const rows = (await db.prepare("SELECT member_id,date,kind,units FROM entries WHERE date >= ?").bind(week).all()).results;
  const required = Number(settings.required) || 2;
  const sickMax = settings.sickMax ?? required;
  const per = new Map();
  for (const e of rows) {
    const cur = per.get(e.member_id) || { days: new Set(), sick: 0 };
    if (e.kind === "sick") cur.sick += e.units || 1; else cur.days.add(e.date);   // eine Einheit pro Tag
    per.set(e.member_id, cur);
  }
  const credit = (id) => { const c = per.get(id); return c ? c.days.size + Math.min(c.sick, sickMax) : 0; };
  return { required, credit, dow: (here.dow + 6) % 7 };   // dow: 0 = Montag
}

// Profilbild einer Person als Adresse fuer die Benachrichtigung (oder null).
async function iconOf(db, memberId) {
  const row = await db.prepare("SELECT id,avatar_v FROM members WHERE id=?").bind(memberId).first().catch(() => null);
  return avatarUrl(row);
}

// Ein Push an ein Gerät. Meldet der Push-Dienst das Abo als erloschen
// (404/410), fliegt es raus. Liefert den Status zurück.
async function deliver(env, db, sub, payload) {
  const status = await sendPush(env, sub, payload);
  if (status === 404 || status === 410) await db.prepare("DELETE FROM subs WHERE device=?").bind(sub.device).run();
  return status;
}

// Wer an dem Tag schon vor diesem Eintrag eine Einheit hatte. Pro Tag zählt nur
// eine - die Meldung soll dann keinen neuen Punkt versprechen.
async function hadUnit(db, date, beforeId) {
  const { results } = await db
    .prepare("SELECT DISTINCT member_id FROM entries WHERE date=? AND kind!='sick' AND id<?").bind(date, beforeId).all();
  return new Set(results.map((r) => r.member_id));
}

async function notify(env, db, entry, who, fromDevice) {
  if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE) return;
  const { results } = await db
    .prepare("SELECT * FROM subs WHERE device != ?")
    .bind(fromDevice || "")
    .all();
  if (!results.length) return;
  // Das Bild der Person, die Sport gemacht hat
  const icon = await iconOf(db, entry.member_id);

  // Wie weit der Empfänger selbst ist - ab Wochenmitte wird das erwähnt.
  let missing = () => 0;
  if (entry.kind !== "sick") {
    try {
      const { required, credit, dow } = await weekStanding(db);
      missing = (memberId) =>
        behindHint({ dow, required, credit: credit(memberId), recipientId: memberId, authorId: entry.member_id })
          ? Math.max(0, required - credit(memberId))
          : 0;
    } catch (e) { console.log("Wochenstand nicht lesbar", String(e)); }
  }
  const crewIds = entry.crewIds || [entry.member_id];
  const had = entry.kind === "sick" ? new Set() : await hadUnit(db, entry.date, entry.id);
  const allHad = crewIds.every((id) => had.has(id));

  await Promise.all(
    results.map(async (s) => {
      try {
        await deliver(env, db, s, {
          title: "Das Programm",
          body: entryMessage({
            who,
            kind: entry.kind,
            sport: entry.sport,
            note: entry.note,
            meta: entry.meta,
            crew: entry.crew || 1,
            yours: crewIds.includes(s.member_id),
            extra: crewIds.includes(s.member_id) ? had.has(s.member_id) : allHad,
            behind: missing(s.member_id),
            // Pro Eintrag und Empfänger ein anderer Text, aber stabil.
            seed: ((entry.id || 0) * 2654435761 + (s.member_id || 0) * 97) >>> 0,
          }),
          icon,
          tag: "entry-" + entry.id,
          url: "/#feed",
        });
      } catch (e) {
        console.log("push failed", s.device, String(e));
      }
    })
  );
}

// Der Beitrag hinter einem Eintrag: bei einer gemeinsamen Einheit alle
// Eintraege der Gruppe, Schluessel ist der Eintrag der eintragenden Person.
async function postOf(db, entryId) {
  const row = await db.prepare("SELECT id,member_id,kind,sport,group_id FROM entries WHERE id=?").bind(entryId).first();
  if (!row) return null;
  const rows = row.group_id
    ? (await db.prepare("SELECT id,member_id FROM entries WHERE group_id=? ORDER BY id").bind(row.group_id).all()).results
    : [row];
  return { key: rows[0].id, ids: rows.map((r) => r.id), crew: rows.map((r) => r.member_id), author: rows[0].member_id,
           kind: row.kind, sport: row.sport };
}

// Wer zu Kudos oder Kommentaren einen Push bekommt. Standard: die ganze
// Gruppe. Jeder kann es fuer sich auf "nur meine Eintraege" oder "aus" stellen.
// involved: Personen, die es direkt betrifft (Eintrag, beim Kommentar auch wer mitredet)
const PUSH_PREFS = ["all", "mine", "off"];
async function audience(db, column, actorId, involved) {
  const { results } = await db.prepare(`SELECT id,${column} AS pref FROM members WHERE id != ?`).bind(actorId).all();
  return results
    .filter((m) => {
      const pref = PUSH_PREFS.includes(m.pref) ? m.pref : "all";
      return pref === "all" || (pref === "mine" && involved.includes(m.id));
    })
    .map((m) => m.id);
}

// Push an bestimmte Personen - an alle ihre Geraete, ausser dem, von dem es kam.
async function pushTo(env, db, memberIds, fromDevice, payload) {
  if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE || !memberIds.length) return 0;
  const { results } = await db
    .prepare(`SELECT * FROM subs WHERE device != ? AND member_id IN (${memberIds.map(() => "?").join(",")})`)
    .bind(fromDevice || "", ...memberIds).all();
  await Promise.all(results.map(async (s) => {
    try { await deliver(env, db, s, payload(s.member_id)); }
    catch (e) { console.log("push failed", s.device, String(e)); }
  }));
  return results.length;
}

// Benachrichtigung zu einem Vorschlag fuer eine gemeinsame Einheit.
async function notifyPlan(env, db, plan, proposer, fromDevice) {
  if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE) return;
  const { results } = await db.prepare("SELECT * FROM subs WHERE device != ?").bind(fromDevice || "").all();
  const icon = await iconOf(db, plan.member_id);
  const when = plan.time ? `${plan.dateText} um ${plan.time}` : plan.dateText;
  const body = `${proposer} schlägt ${plan.sport || "eine Einheit"} vor – ${when}. Wer ist dabei?`;
  await Promise.all(results.map(async (s) => {
    try { await deliver(env, db, s, { title: "Das Programm", body, icon, tag: "plan-" + plan.id, url: "/#feed" }); }
    catch (e) { console.log("push failed", s.device, String(e)); }
  }));
}

// Wer zu- oder abgesagt hat und wer vorgeschlagen hat, mit Namen.
async function planPeople(db, plan) {
  const { results } = await db.prepare("SELECT id,name FROM members").all();
  const name = (id) => results.find((r) => r.id === id)?.name || "";
  const { results: joins } = await db.prepare("SELECT member_id,status FROM plan_joins WHERE plan_id=? ORDER BY rowid").bind(plan.id).all();
  const going = joins.filter((j) => j.status !== "no").map((j) => j.member_id);
  const settings = await loadSettings(db);
  return { all: results.map((r) => r.id), name, going, when: whenText(plan.date, localToday(settings.tz), plan.time) };
}

// Jede Aenderung am Stand eines Vorschlags erfahren alle anderen, damit
// jeder weiss, wer gerade dabei ist.
async function notifyPlanReply(env, db, plan, actorId, state, fromDevice) {
  const p = await planPeople(db, plan);
  const to = p.all.filter((id) => id !== actorId);
  const icon = await iconOf(db, actorId);
  return pushTo(env, db, to, fromDevice, (rid) => ({
    ...planReplyMessage({ who: p.name(actorId), state, sport: plan.sport, when: p.when, mine: rid === plan.member_id,
      proposer: p.name(plan.member_id), going: p.going.filter((id) => id !== rid).map(p.name), youIn: p.going.includes(rid) }),
    icon, tag: "plan-" + plan.id, url: "/#feed",
  }));
}

// Vorschlag gestrichen: alle anderen erfahren es. Laeuft vor dem Loeschen,
// damit noch bekannt ist, wer dabei war.
async function notifyPlanCancel(env, db, plan, fromDevice) {
  const p = await planPeople(db, plan);
  const icon = await iconOf(db, plan.member_id);
  return pushTo(env, db, p.all.filter((id) => id !== plan.member_id), fromDevice, (rid) => ({
    ...planCancelMessage({ who: p.name(plan.member_id), sport: plan.sport, when: p.when, youIn: p.going.includes(rid) }),
    icon, tag: "plan-" + plan.id, url: "/#feed",
  }));
}

// Kommentar: wie bei Einheiten nach der Einstellung fuer Kommentare. "Nur
// meine" heisst hier: selbst vorgeschlagen, geantwortet oder mitgeredet.
async function notifyPlanComment(env, db, plan, writer, text, fromDevice) {
  const p = await planPeople(db, plan);
  const { results: talkers } = await db.prepare("SELECT DISTINCT member_id FROM plan_comments WHERE plan_id=?").bind(plan.id).all();
  const { results: answered } = await db.prepare("SELECT member_id FROM plan_joins WHERE plan_id=?").bind(plan.id).all();
  const involved = [plan.member_id, ...answered.map((a) => a.member_id), ...talkers.map((t) => t.member_id)];
  const to = await audience(db, "push_comments", writer.id, involved);
  const icon = await iconOf(db, writer.id);
  return pushTo(env, db, to, fromDevice, (rid) => ({
    ...planCommentMessage({ who: writer.name, text, sport: plan.sport, when: p.when, mine: rid === plan.member_id,
      proposer: p.name(plan.member_id) }),
    icon, tag: "plan-talk-" + plan.id, url: "/#feed",
  }));
}

export default {
  // Alle zwei Minuten (wrangler.toml): Import, dann Anstupser - wer dran ist,
  // entscheidet runNudges anhand der lokalen Zeit und der Tabelle `nudges`.
  async scheduled(event, env, ctx) {
    if (!env.DB) return;
    const when = new Date(event.scheduledTime || Date.now());
    ctx.waitUntil(
      migrate(env.DB)
        .then(async () => {
          const found = await syncAll(env, env.DB, null, null, { force: true });
          if (found.length) console.log("Importiert", JSON.stringify(found));
          const sent = await runNudges(env, env.DB, when);
          if (sent.length) console.log("Nudges", JSON.stringify(sent.map((x) => x.member + ": " + x.body)));
          const settings = await env.DB.prepare("SELECT v FROM settings WHERE k='tz'").first().catch(() => null);
          let tz = "Europe/Berlin";
          try { if (settings?.v) tz = JSON.parse(settings.v) || tz; } catch {}
          const here = localParts(when, tz);
          if (here.dow === 0 && here.hour === 20) {
            const books = await bonusReport(env, env.DB, when);
            if (books.length) console.log("Guthaben", JSON.stringify(books.map((x) => x.member)));
          }
        })
        .catch((e) => console.log("Nudge-Lauf fehlgeschlagen", String(e?.stack || e)))
    );
  },

  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;

    if (!path.startsWith("/api/")) {
      if (method !== "GET" && method !== "HEAD") return new Response("Method not allowed", { status: 405 });
      const av = path.match(/^\/avatar\/(\d+)-([a-z0-9]+)\.jpg$/);
      if (av) return serveAvatar(env, av[1], av[2]);
      return serveAsset(path, req);
    }
    if (!env.DB) return json({ error: "Keine D1-Datenbank gebunden (wrangler.toml)." }, 500);
    const pinOf = v => String(v || "").trim().toLowerCase();
    if (env.PIN && pinOf(req.headers.get("x-pin")) !== pinOf(env.PIN)) return json({ error: "pin" }, 401);

    const db = env.DB;
    try {
      await migrate(db);
      let body = {};
      if (method === "POST") {
        try {
          body = (await req.json()) || {};
        } catch {
          return json({ error: "Ungültiger Request-Body." }, 400);
        }
      }

      // --- Gesamtzustand ---
      if (path === "/api/state" && method === "GET") {
        const all = (sql) => db.prepare(sql).all().then((r) => r.results);
        const settings = await loadSettings(db);
        const [members, entries, expenses, plans, joins, events, links, kudos, comments, planComments] = await Promise.all([
          all("SELECT id,name,joined,(lat IS NOT NULL) AS hasGeo,push_kudos,push_comments,avatar_v FROM members ORDER BY id")
            .then((rows) => rows.map(({ avatar_v, ...m }) => ({ ...m, avatar: avatarUrl({ id: m.id, avatar_v }) }))),
          all(
            "SELECT id,member_id,date,kind,units,sport,note,meta,created,group_id,(photo IS NOT NULL) AS hasPhoto FROM entries ORDER BY date DESC, id DESC"
          ),
          all("SELECT id,date,title,amount,member_id FROM expenses ORDER BY date DESC, id DESC"),
          all("SELECT id,member_id,sport,date,time,note FROM plans WHERE date >= date('now','-1 day') ORDER BY date, time"),
          all("SELECT plan_id,member_id,status FROM plan_joins"),
          all("SELECT id,member_id,date,kind,text FROM events ORDER BY date DESC, id DESC LIMIT 60"),
          all("SELECT member_id,name,last_check,connected FROM links"),
          all("SELECT entry_id,member_id FROM kudos ORDER BY created"),
          all("SELECT id,entry_id,member_id,text,created FROM comments ORDER BY id"),
          all("SELECT id,plan_id,member_id,text,created FROM plan_comments WHERE plan_id IN (SELECT id FROM plans WHERE date >= date('now','-1 day')) ORDER BY id"),
        ]);
        const extra = extraEntries(entries);
        const said = (p, yes) => joins.filter((j) => j.plan_id === p.id && (j.status === "no") !== yes).map((j) => j.member_id);
        return json({
          settings,
          members,
          // extra: zusätzliche Einheit am selben Tag, zählt nicht. Der Wert ist
          // die id der Einheit, die für diese Person an dem Tag zählt.
          entries: entries.map((e) => (extra.has(e.id) ? { ...e, extra: extra.get(e.id) } : e)),
          expenses,
          plans: plans.map((p) => ({ ...p, joined: said(p, true), declined: said(p, false) })),
          planComments,
          events,
          stats: settle({ members, entries, expenses, settings, today: localToday(settings.tz) }),
          links,
          kudos,
          comments,
          vapidPublicKey: env.VAPID_PUBLIC || null,
        });
      }

      // --- Foto ---
      let m;
      if ((m = path.match(/^\/api\/photo\/(\d+)$/)) && method === "GET") {
        const row = await db.prepare("SELECT photo FROM entries WHERE id=?").bind(m[1]).first();
        if (!row?.photo) return new Response("", { status: 404 });
        return new Response(row.photo, {
          headers: { "content-type": "text/plain", "cache-control": "private, max-age=31536000" },
        });
      }

      // --- Eintrag anlegen ---
      if (path === "/api/entry" && method === "POST") {
        const memberId = Number(body.member_id);
        if (!Number.isInteger(memberId)) return json({ error: "Teilnehmer fehlt." }, 400);
        const member = await db.prepare("SELECT id,name FROM members WHERE id=?").bind(memberId).first();
        if (!member) return json({ error: "Teilnehmer unbekannt." }, 400);

        const kind = KINDS.includes(body.kind) ? body.kind : "workout";
        const date = isDate(body.date) ? body.date : today();
        const units = kind === "sick" ? Math.min(Math.max(Number(body.units) || 1, 1), 10) : 1;
        const note = clean(body.note, 300);
        const sport = kind === "sick" ? null : clean(body.sport, 40) || null;
        const photo = typeof body.photo === "string" && body.photo.startsWith("data:image/") ? body.photo : null;
        if (photo && photo.length > MAX_PHOTO) return json({ error: "Foto zu groß." }, 413);
        let meta = null;
        if (body.meta && typeof body.meta === "object") {
          const picked = {};
          for (const [k, v] of Object.entries(body.meta).slice(0, 8)) picked[clean(k, 24)] = clean(v, 32);
          meta = JSON.stringify(picked);
        }

        // Mitmacher: einer dokumentiert, alle bekommen ihren Eintrag.
        let withIds = [];
        if (kind !== "sick" && Array.isArray(body.with)) {
          const wanted = [...new Set(body.with.map(Number).filter((n) => Number.isInteger(n) && n !== memberId))].slice(0, 20);
          if (wanted.length) {
            const rows = await db
              .prepare(`SELECT id,name FROM members WHERE id IN (${wanted.map(() => "?").join(",")})`)
              .bind(...wanted).all();
            withIds = rows.results;
          }
        }
        const groupId = withIds.length ? crypto.randomUUID() : null;
        const stamp = new Date().toISOString();

        const res = await db.prepare(INSERT_ENTRY)
          .bind(memberId, date, kind, units, sport, note, meta, photo, stamp, groupId).run();
        const id = res.meta?.last_row_id;

        if (withIds.length) {
          await db.batch(withIds.map((m) =>
            db.prepare(INSERT_ENTRY).bind(m.id, date, kind, units, sport, note, meta, null, stamp, groupId)));
        }

        const names = [member.name, ...withIds.map((m) => m.name)];
        const who = names.length > 1
          ? names.slice(0, -1).join(", ") + " und " + names[names.length - 1]
          : names[0];

        ctx.waitUntil(
          notify(env, db,
            { id, date, kind, note, sport, member_id: memberId, meta: meta ? JSON.parse(meta) : null,
              crew: names.length, crewIds: [memberId, ...withIds.map((x) => x.id)] },
            who, clean(body.device, 64)
          ).catch((e) => console.log("notify failed", String(e)))
        );
        return json({ ok: true, id, group: withIds.length + 1 });
      }

      // --- Loeschen ---
      if ((m = path.match(/^\/api\/(entry|member|expense)\/(\d+)$/)) && method === "DELETE") {
        const table = { entry: "entries", member: "members", expense: "expenses" }[m[1]];
        if (m[1] === "entry") {
          // Der ganze Beitrag geht, bei einer gemeinsamen Einheit also alle
          // Eintraege der Runde - und mit ihm Kudos und Kommentare.
          const post = await postOf(db, m[2]);
          if (post) {
            const marks = post.ids.map(() => "?").join(",");
            await db.batch([
              // Uebernommene Einheiten merken, sonst holt der Import sie zurueck.
              db.prepare(`INSERT OR IGNORE INTO dropped(ext_id,deleted) SELECT ext_id,? FROM entries WHERE id IN (${marks}) AND ext_id IS NOT NULL`)
                .bind(new Date().toISOString(), ...post.ids),
              ...["kudos", "comments", "entries"].map((t) =>
                db.prepare(`DELETE FROM ${t} WHERE ${t === "entries" ? "id" : "entry_id"} IN (${marks})`).bind(...post.ids)),
            ]);
          }
          return json({ ok: true });
        }
        await db.prepare(`DELETE FROM ${table} WHERE id=?`).bind(m[2]).run();
        if (m[1] === "member") {
          await db.batch([
            db.prepare("DELETE FROM kudos WHERE member_id=? OR entry_id IN (SELECT id FROM entries WHERE member_id=?)").bind(m[2], m[2]),
            db.prepare("DELETE FROM comments WHERE member_id=? OR entry_id IN (SELECT id FROM entries WHERE member_id=?)").bind(m[2], m[2]),
            db.prepare("DELETE FROM entries WHERE member_id=?").bind(m[2]),
            db.prepare("UPDATE subs SET member_id=NULL WHERE member_id=?").bind(m[2]),
            db.prepare("DELETE FROM plan_joins WHERE member_id=? OR plan_id IN (SELECT id FROM plans WHERE member_id=?)").bind(m[2], m[2]),
            db.prepare("DELETE FROM plan_comments WHERE member_id=? OR plan_id IN (SELECT id FROM plans WHERE member_id=?)").bind(m[2], m[2]),
            db.prepare("DELETE FROM plans WHERE member_id=?").bind(m[2]),
            db.prepare("DELETE FROM links WHERE member_id=?").bind(m[2]),
            db.prepare("UPDATE expenses SET member_id=NULL WHERE member_id=?").bind(m[2]),
          ]);
        }
        return json({ ok: true });
      }

      // --- Teilnehmer ---
      if (path === "/api/member" && method === "POST") {
        const name = clean(body.name, 40);
        if (!name) return json({ error: "Name fehlt." }, 400);
        if (body.id) {
          const joined = isDate(body.joined) ? body.joined : null;
          await db
            .prepare("UPDATE members SET name=?, joined=COALESCE(?,joined) WHERE id=?")
            .bind(name, joined, Number(body.id))
            .run();
          return json({ ok: true, id: Number(body.id) });
        }
        const res = await db
          .prepare("INSERT INTO members(name,joined) VALUES(?,?)")
          .bind(name, isDate(body.joined) ? body.joined : today())
          .run();
        return json({ ok: true, id: res.meta?.last_row_id });
      }

      // Welche Pushes zu Kudos und Kommentaren jemand bekommen will
      if ((m = path.match(/^\/api\/member\/(\d+)\/prefs$/)) && method === "POST") {
        const sets = [], vals = [];
        for (const [key, col] of [["kudos", "push_kudos"], ["comments", "push_comments"]]) {
          if (!(key in body)) continue;
          if (!PUSH_PREFS.includes(body[key])) return json({ error: "Unbekannte Einstellung." }, 400);
          sets.push(`${col}=?`); vals.push(body[key]);
        }
        if (!sets.length) return json({ error: "Nichts zu ändern." }, 400);
        const res = await db.prepare(`UPDATE members SET ${sets.join(",")} WHERE id=?`).bind(...vals, m[1]).run();
        if (!res.meta?.changes) return json({ error: "Teilnehmer unbekannt." }, 404);
        return json({ ok: true });
      }

      // Profilbild setzen oder (avatar: null) entfernen
      if ((m = path.match(/^\/api\/member\/(\d+)\/avatar$/)) && method === "POST") {
        const avatar = body.avatar === null ? null : String(body.avatar || "");
        if (avatar !== null && !AVATAR_RE.test(avatar)) return json({ error: "Kein Bild." }, 400);
        if (avatar && avatar.length > MAX_AVATAR) return json({ error: "Bild zu groß." }, 413);
        const v = avatar ? crypto.randomUUID().replace(/-/g, "").slice(0, 16) : null;
        const res = await db.prepare("UPDATE members SET avatar=?, avatar_v=? WHERE id=?").bind(avatar, v, m[1]).run();
        if (!res.meta?.changes) return json({ error: "Teilnehmer unbekannt." }, 404);
        return json({ ok: true, avatar: avatarUrl({ id: Number(m[1]), avatar_v: v }) });
      }

      // Standort des Geräts - grob reicht, er dient nur dem Wetterhinweis.
      if ((m = path.match(/^\/api\/member\/(\d+)\/geo$/)) && method === "POST") {
        const lat = Number(body.lat), lon = Number(body.lon);
        if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
          return json({ error: "Koordinaten unbrauchbar." }, 400);
        await db.prepare("UPDATE members SET lat=?, lon=? WHERE id=?")
          .bind(Math.round(lat * 100) / 100, Math.round(lon * 100) / 100, m[1]).run();
        return json({ ok: true });
      }

      // Eintrag ändern. Gehört er zu einer gemeinsamen Einheit, ändert sich
      // die ganze Gruppe mit - es war ja dieselbe Runde.
      if ((m = path.match(/^\/api\/entry\/(\d+)$/)) && method === "POST") {
        const row = await db.prepare("SELECT * FROM entries WHERE id=?").bind(m[1]).first();
        if (!row) return json({ error: "Eintrag unbekannt." }, 404);

        const kind = KINDS.includes(body.kind) ? body.kind : row.kind;
        const date = isDate(body.date) ? body.date : row.date;
        const units = kind === "sick" ? Math.min(Math.max(Number(body.units) || 1, 1), 10) : 1;
        const sport = kind === "sick" ? null : (clean(body.sport, 40) || null);
        const note = clean(body.note, 300);

        const where = row.group_id ? "group_id=?" : "id=?";
        const key = row.group_id || row.id;
        await db.prepare(`UPDATE entries SET date=?, kind=?, units=?, sport=?, note=? WHERE ${where}`)
          .bind(date, kind, units, sport, note, key).run();
        return json({ ok: true, changed: row.group_id ? "gruppe" : "einzeln" });
      }

      // Nachträglich ändern, wer dabei war - etwa bei einer automatisch
      // übernommenen Einheit, die ja nur eine Person kennt. with ergänzt,
      // without entfernt. Wer eingetragen hat, bleibt: An diesem Eintrag
      // hängen Import, Kudos und Kommentare.
      if ((m = path.match(/^\/api\/entry\/(\d+)\/crew$/)) && method === "POST") {
        const post = await postOf(db, m[1]);
        if (!post) return json({ error: "Eintrag unbekannt." }, 404);
        if (post.kind === "sick") return json({ error: "Bei einer Krankmeldung ist niemand dabei." }, 400);
        const ids = (list) => new Set((Array.isArray(list) ? list : []).slice(0, 20).map(Number));
        const plus = ids(body.with), minus = ids(body.without);
        const { results: people } = await db.prepare("SELECT id,name FROM members").all();
        const fresh = people.filter((p) => plus.has(p.id) && !post.crew.includes(p.id));
        const gone = people.filter((p) => minus.has(p.id) && post.crew.includes(p.id) && p.id !== post.author);
        if (!fresh.length && !gone.length) return json({ error: "Nichts zu ändern." }, 400);

        // Alles in einem Rutsch, und jede Zeile prueft selbst, ob die Person
        // schon dabei ist: Ergaenzen zwei Handys gleichzeitig, zaehlt es einmal.
        const stamp = new Date().toISOString();
        const sameGroup = "group_id=(SELECT group_id FROM entries WHERE id=?)";
        const goneMarks = gone.map(() => "?").join(",");
        const res = await db.batch([
          db.prepare("UPDATE entries SET group_id=? WHERE id=? AND group_id IS NULL").bind(crypto.randomUUID(), post.key),
          ...fresh.map((p) => db
            .prepare("INSERT INTO entries(member_id,date,kind,units,sport,note,meta,photo,created,group_id) " +
                     "SELECT ?,date,kind,units,sport,note,meta,NULL,?,group_id FROM entries AS e WHERE id=? " +
                     "AND NOT EXISTS (SELECT 1 FROM entries AS x WHERE x.group_id=e.group_id AND x.member_id=?)")
            .bind(p.id, stamp, post.key, p.id)),
          // Ein nachgereichtes Foto kann am Eintrag eines Mitmachers haengen.
          // Es gehoert zur Einheit und zieht um, bevor der Eintrag geht.
          ...(gone.length ? [db
            .prepare(`UPDATE entries SET photo=(SELECT photo FROM entries WHERE ${sameGroup} AND member_id IN (${goneMarks}) AND photo IS NOT NULL LIMIT 1) ` +
                     "WHERE id=? AND photo IS NULL")
            .bind(post.key, ...gone.map((p) => p.id), post.key)] : []),
          ...gone.map((p) => db.prepare(`DELETE FROM entries WHERE ${sameGroup} AND member_id=? AND id!=?`).bind(post.key, p.id, post.key)),
          // Bleibt nur eine Person uebrig, ist es keine gemeinsame Einheit mehr.
          db.prepare("UPDATE entries SET group_id=NULL WHERE id=? AND NOT EXISTS (SELECT 1 FROM entries AS x WHERE x.group_id=entries.group_id AND x.id!=entries.id)")
            .bind(post.key),
          // Fuer die eigene Einheit gibt es keine Kudos - auch nicht im Nachhinein.
          ...fresh.map((p) => db.prepare("DELETE FROM kudos WHERE entry_id=? AND member_id=?").bind(post.key, p.id)),
        ]);
        const firstGone = 1 + fresh.length + 1;
        const added = fresh.filter((_, i) => res[1 + i].meta?.changes).map((p) => p.id);
        const removed = gone.filter((_, i) => res[firstGone + i].meta?.changes).map((p) => p.id);

        if (added.length || removed.length) ctx.waitUntil((async () => {
          const { date } = await db.prepare("SELECT date FROM entries WHERE id=?").bind(post.key).first();
          const settings = await loadSettings(db);
          const icon = await iconOf(db, post.author);
          // Wer an dem Tag noch eine andere Einheit hat - pro Tag zählt nur eine.
          const { results: sameDay } = await db
            .prepare("SELECT DISTINCT member_id FROM entries WHERE date=? AND kind!='sick' AND id!=? AND (group_id IS NULL OR group_id IS NOT (SELECT group_id FROM entries WHERE id=?))")
            .bind(date, post.key, post.key).all();
          const stayed = post.crew.filter((id) => !removed.includes(id));
          const names = (list) => list.map((id) => people.find((p) => p.id === id)?.name).filter(Boolean);
          await pushTo(env, db, people.map((p) => p.id), clean(body.device, 64), (rid) => {
            const role = added.includes(rid) ? "added" : removed.includes(rid) ? "removed" : "";
            const others = (list) => list.filter((id) => id !== rid);
            return {
              ...crewChangedMessage({
                added: names(others(added)), removed: names(others(removed)), role,
                crew: [...names(others(role === "added" ? [...stayed, ...added] : stayed)), ...(stayed.includes(rid) ? ["dir"] : [])],
                sport: post.sport, date, today: localToday(settings.tz), other: sameDay.some((o) => o.member_id === rid) }),
              icon, tag: "entry-" + post.key, url: "/#feed",
            };
          });
        })().catch((e) => console.log("crew push failed", String(e))));
        return json({ ok: true, added, removed });
      }

      // Foto nachträglich anhängen - etwa zu einer automatisch übernommenen Einheit.
      if ((m = path.match(/^\/api\/entry\/(\d+)\/photo$/)) && method === "POST") {
        const photo = typeof body.photo === "string" && body.photo.startsWith("data:image/") ? body.photo : null;
        if (!photo && body.photo !== null) return json({ error: "Kein Bild." }, 400);
        if (photo && photo.length > MAX_PHOTO) return json({ error: "Foto zu groß." }, 413);
        const res = await db.prepare("UPDATE entries SET photo=? WHERE id=?").bind(photo, m[1]).run();
        if (!res.meta?.changes) return json({ error: "Eintrag unbekannt." }, 404);
        return json({ ok: true });
      }

      // --- Ausgaben ---
      if (path === "/api/expense" && method === "POST") {
        const amount = Number(body.amount);
        if (!isFinite(amount) || amount === 0) return json({ error: "Betrag fehlt." }, 400);
        const payer = Number(body.member_id);
        const who = Number.isInteger(payer)
          ? await db.prepare("SELECT id FROM members WHERE id=?").bind(payer).first()
          : null;
        await db
          .prepare("INSERT INTO expenses(date,title,amount,member_id) VALUES(?,?,?,?)")
          .bind(isDate(body.date) ? body.date : today(), clean(body.title, 60) || "Ausgabe", amount, who?.id ?? null)
          .run();
        return json({ ok: true });
      }

      // --- Einstellungen ---
      if (path === "/api/settings" && method === "POST") {
        const stmts = [];
        for (const key of Object.keys(DEFAULTS)) {
          if (!(key in body)) continue;
          let v = body[key];
          if (key === "currency") v = clean(v, 4) || "€";
          else if (key === "place") v = clean(v, 60);
          else if (key === "tz") { v = clean(v, 40); if (!v || !validTz(v)) continue; }
          else if (key === "nudges" || key === "bonus") v = v ? 1 : 0;
          else if (key === "creditSteps") {
            // Was die erste, zweite, dritte ... Einheit über dem Ziel bringt.
            const list = (Array.isArray(v) ? v : [])
              .map((x) => Math.round((Number(x) || 0) * 10) / 10)
              .filter((x) => x >= 0 && x <= 9)
              .slice(0, 10);
            if (!list.length) continue;
            v = list;
          }
          else if (key === "bonusSince") { if (!isDate(v)) continue; }
          else if (key === "start") {
            // Leer heisst: kein fester Start, die Challenge beginnt mit dem ersten Teilnehmer.
            if (v === null || v === "") { stmts.push(db.prepare("DELETE FROM settings WHERE k='start'")); continue; }
            if (!isDate(v)) continue;
          }
          else {
            v = Number(v);
            if (!isFinite(v) || v < 0) continue;
            if (key === "required") v = Math.min(Math.max(Math.round(v), 1), 21);
            if (key === "sickMax") v = Math.min(Math.max(Math.round(v), 0), 21);
            if (key === "bonusCost") v = Math.min(Math.max(Math.round(v), 1), 20);
            if (key === "creditMax") v = Math.min(Math.max(Math.round(v * 10) / 10, 1), 99);
          }
          stmts.push(db.prepare("INSERT OR REPLACE INTO settings(k,v) VALUES(?,?)").bind(key, JSON.stringify(v)));
        }
        // Beim Einschalten merken wir uns den Tag, ab dem gesammelt wird.
        // Beim Ausschalten vergessen wir ihn wieder: solange die Regel aus ist,
        // gilt sie nicht - auch nicht rueckwirkend, wenn sie spaeter wiederkommt.
        if ("bonus" in body) {
          if (body.bonus) {
            const seen = await db.prepare("SELECT v FROM settings WHERE k='bonusSince'").first();
            if (!seen?.v || seen.v === '""')
              stmts.push(db.prepare("INSERT OR REPLACE INTO settings(k,v) VALUES('bonusSince',?)").bind(JSON.stringify(today())));
          } else {
            stmts.push(db.prepare("DELETE FROM settings WHERE k='bonusSince'"));
          }
        }
        if (stmts.length) await db.batch(stmts);
        return json({ ok: true });
      }

      // --- Push-Anmeldung pro Geraet ---
      if (path === "/api/push/subscribe" && method === "POST") {
        const device = clean(body.device, 64);
        const s = body.sub;
        if (!device || !s?.endpoint || !s?.keys?.p256dh || !s?.keys?.auth)
          return json({ error: "Subscription unvollständig." }, 400);
        await db
          .prepare(
            "INSERT OR REPLACE INTO subs(device,member_id,endpoint,p256dh,auth,created) VALUES(?,?,?,?,?,?)"
          )
          .bind(
            device,
            Number(body.member_id) || null,
            String(s.endpoint).slice(0, 600),
            String(s.keys.p256dh).slice(0, 200),
            String(s.keys.auth).slice(0, 100),
            new Date().toISOString()
          )
          .run();
        return json({ ok: true });
      }

      if (path === "/api/push/unsubscribe" && method === "POST") {
        await db.prepare("DELETE FROM subs WHERE device=?").bind(clean(body.device, 64)).run();
        return json({ ok: true });
      }

      // --- Testbenachrichtigung an dieses Geraet ---
      if (path === "/api/push/test" && method === "POST") {
        const sub = await db.prepare("SELECT * FROM subs WHERE device=?").bind(clean(body.device, 64)).first();
        if (!sub) return json({ error: "Dieses Gerät ist nicht angemeldet." }, 404);
        if (!env.VAPID_PUBLIC) return json({ error: "Keine VAPID-Keys hinterlegt." }, 500);
        const status = await deliver(env, db, sub, {
          title: "Das Programm",
          body: "Push funktioniert auf diesem Gerät. 🏃",
          tag: "test",
        });
        if (status === 404 || status === 410)
          return json({ error: "Subscription abgelaufen – bitte neu aktivieren." }, 410);
        return json({ ok: status < 300, status });
      }

      // --- Kudos: an- und abschalten ---
      if ((m = path.match(/^\/api\/entry\/(\d+)\/kudos$/)) && method === "POST") {
        const memberId = Number(body.member_id);
        const giver = await db.prepare("SELECT id,name FROM members WHERE id=?").bind(memberId).first();
        if (!giver) return json({ error: "Erst auswählen, wer du bist." }, 400);
        const post = await postOf(db, m[1]);
        if (!post) return json({ error: "Eintrag unbekannt." }, 404);
        if (post.crew.includes(memberId)) return json({ error: "Für die eigene Einheit gibt es keine Kudos." }, 400);
        if (body.off) {
          await db.prepare("DELETE FROM kudos WHERE entry_id=? AND member_id=?").bind(post.key, memberId).run();
          return json({ ok: true, entry_id: post.key, on: false });
        }
        const res = await db.prepare("INSERT OR IGNORE INTO kudos(entry_id,member_id,created) VALUES(?,?,?)")
          .bind(post.key, memberId, new Date().toISOString()).run();
        // Pro Person und Beitrag nur einmal pushen - auch wenn jemand an- und wieder abschaltet.
        const first = res.meta?.changes
          ? (await db.prepare("INSERT OR IGNORE INTO cache(k,v,exp) VALUES(?,?,NULL)")
              .bind(`kudos-push:${post.key}:${memberId}`, "1").run()).meta?.changes
          : 0;
        if (first) {
          const { results: all } = await db
            .prepare("SELECT m.name FROM kudos k JOIN members m ON m.id=k.member_id WHERE k.entry_id=? ORDER BY k.created DESC")
            .bind(post.key).all();
          const givers = all.map((r) => r.name);
          const { results: crewRows } = await db
            .prepare(`SELECT id,name FROM members WHERE id IN (${post.crew.map(() => "?").join(",")})`).bind(...post.crew).all();
          const owners = post.crew.map((id) => crewRows.find((r) => r.id === id)?.name).filter(Boolean);
          const to = await audience(db, "push_kudos", memberId, post.crew);
          // Die anderen sehen, wer gefeiert wird; wer gefeiert wird, sieht, von wem.
          const [ownerIcon, giverIcon] = await Promise.all([iconOf(db, post.author), iconOf(db, memberId)]);
          ctx.waitUntil(pushTo(env, db, to, clean(body.device, 64), (rid) => ({
            title: "Das Programm",
            body: kudosMessage({ givers, sport: post.sport, kind: post.kind, crew: post.crew.length,
              mine: post.crew.includes(rid), owners }),
            icon: post.crew.includes(rid) ? giverIcon : ownerIcon,
            tag: "kudos-" + post.key, url: "/#feed",
          })).catch((e) => console.log("kudos push failed", String(e))));
        }
        return json({ ok: true, entry_id: post.key, on: true });
      }

      // --- Kommentar schreiben ---
      if ((m = path.match(/^\/api\/entry\/(\d+)\/comment$/)) && method === "POST") {
        const memberId = Number(body.member_id);
        const writer = await db.prepare("SELECT id,name FROM members WHERE id=?").bind(memberId).first();
        if (!writer) return json({ error: "Erst auswählen, wer du bist." }, 400);
        const text = String(body.text ?? "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 500);
        if (!text) return json({ error: "Kommentar ist leer." }, 400);
        const post = await postOf(db, m[1]);
        if (!post) return json({ error: "Eintrag unbekannt." }, 404);
        const res = await db.prepare("INSERT INTO comments(entry_id,member_id,text,created) VALUES(?,?,?,?)")
          .bind(post.key, memberId, text, new Date().toISOString()).run();
        const id = res.meta?.last_row_id;

        // Wer den Eintrag gemacht hat und wer schon mitredet, erfaehrt davon.
        const { results: talkers } = await db.prepare("SELECT DISTINCT member_id FROM comments WHERE entry_id=?").bind(post.key).all();
        const involved = [...new Set([...post.crew, ...talkers.map((t) => t.member_id)])];
        const to = await audience(db, "push_comments", memberId, involved);
        const author = await db.prepare("SELECT name FROM members WHERE id=?").bind(post.author).first();
        const icon = await iconOf(db, memberId);
        ctx.waitUntil(pushTo(env, db, to, clean(body.device, 64), (rid) => ({
          ...commentMessage({ who: writer.name, text, sport: post.sport, kind: post.kind, crew: post.crew.length,
            mine: post.crew.includes(rid), author: author?.name }),
          icon,
          tag: "comment-" + post.key, url: "/#feed",
        })).catch((e) => console.log("comment push failed", String(e))));
        return json({ ok: true, id, entry_id: post.key });
      }

      // --- Kommentar loeschen ---
      if ((m = path.match(/^\/api\/comment\/(\d+)$/)) && method === "DELETE") {
        await db.prepare("DELETE FROM comments WHERE id=?").bind(m[1]).run();
        return json({ ok: true });
      }

      // Gemeinsame Einheit vorschlagen
      if (path === "/api/plan" && method === "POST") {
        const memberId = Number(body.member_id);
        const proposer = await db.prepare("SELECT id,name FROM members WHERE id=?").bind(memberId).first();
        if (!proposer) return json({ error: "Teilnehmer unbekannt." }, 400);
        if (!isDate(body.date)) return json({ error: "Datum fehlt." }, 400);
        const time = /^\d{2}:\d{2}$/.test(String(body.time || "")) ? body.time : null;
        const res = await db
          .prepare("INSERT INTO plans(member_id,sport,date,time,note,created) VALUES(?,?,?,?,?,?)")
          .bind(memberId, clean(body.sport, 40) || null, body.date, time, clean(body.note, 200), new Date().toISOString())
          .run();
        const id = res.meta?.last_row_id;
        await db.prepare("INSERT OR IGNORE INTO plan_joins(plan_id,member_id) VALUES(?,?)").bind(id, memberId).run();
        ctx.waitUntil(
          notifyPlan(env, db, { id, member_id: memberId, sport: clean(body.sport, 40), time, dateText: clean(body.dateText, 30) || body.date },
            proposer.name, clean(body.device, 64)).catch((e) => console.log("plan push failed", String(e)))
        );
        return json({ ok: true, id });
      }

      // Auf einen Vorschlag antworten: status "yes" (dabei), "no" (abgesagt)
      // oder null (Antwort zuruecknehmen). leave: true ist die alte Form von null.
      if ((m = path.match(/^\/api\/plan\/(\d+)\/join$/)) && method === "POST") {
        const memberId = Number(body.member_id);
        if (!Number.isInteger(memberId)) return json({ error: "Teilnehmer fehlt." }, 400);
        const status = body.leave ? null : body.status === undefined ? "yes" : body.status;
        if (![null, "yes", "no"].includes(status)) return json({ error: "Unbekannte Antwort." }, 400);
        const plan = await db.prepare("SELECT id,member_id,sport,date,time FROM plans WHERE id=?").bind(m[1]).first();
        if (!plan) return json({ error: "Vorschlag unbekannt." }, 404);
        const before = await db.prepare("SELECT status FROM plan_joins WHERE plan_id=? AND member_id=?").bind(plan.id, memberId).first();
        const was = before ? (before.status === "no" ? "no" : "yes") : null;
        if (status === null) await db.prepare("DELETE FROM plan_joins WHERE plan_id=? AND member_id=?").bind(plan.id, memberId).run();
        else await db.prepare("INSERT INTO plan_joins(plan_id,member_id,status) VALUES(?,?,?) ON CONFLICT(plan_id,member_id) DO UPDATE SET status=excluded.status")
          .bind(plan.id, memberId, status).run();
        // Jede echte Aenderung wird gemeldet. Eine zurueckgenommene Zusage
        // ("doch nicht") ist eine Absage, eine zurueckgenommene Absage heisst "offen".
        const state = status || (was === "yes" ? "no" : "open");
        if (status !== was) ctx.waitUntil(notifyPlanReply(env, db, plan, memberId, state, clean(body.device, 64))
          .catch((e) => console.log("plan reply push failed", String(e))));
        return json({ ok: true, status });
      }

      if ((m = path.match(/^\/api\/plan\/(\d+)$/)) && method === "DELETE") {
        const plan = await db.prepare("SELECT id,member_id,sport,date,time FROM plans WHERE id=?").bind(m[1]).first();
        // Nur kuenftige Vorschlaege melden - aufraeumen alter Eintraege bleibt still.
        const tz = (await loadSettings(db)).tz;
        if (plan && plan.date >= localToday(tz)) {
          // Erst die Pushes vorbereiten, dann loeschen: danach weiss niemand mehr, wer dabei war.
          await notifyPlanCancel(env, db, plan, null).catch((e) => console.log("plan cancel push failed", String(e)));
        }
        await db.batch([
          db.prepare("DELETE FROM plans WHERE id=?").bind(m[1]),
          db.prepare("DELETE FROM plan_joins WHERE plan_id=?").bind(m[1]),
          db.prepare("DELETE FROM plan_comments WHERE plan_id=?").bind(m[1]),
        ]);
        return json({ ok: true });
      }

      // Rueckfrage oder Antwort unter einem Vorschlag
      if ((m = path.match(/^\/api\/plan\/(\d+)\/comment$/)) && method === "POST") {
        const memberId = Number(body.member_id);
        const writer = await db.prepare("SELECT id,name FROM members WHERE id=?").bind(memberId).first();
        if (!writer) return json({ error: "Erst auswählen, wer du bist." }, 400);
        const text = String(body.text ?? "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 500);
        if (!text) return json({ error: "Kommentar ist leer." }, 400);
        const plan = await db.prepare("SELECT id,member_id,sport,date,time FROM plans WHERE id=?").bind(m[1]).first();
        if (!plan) return json({ error: "Vorschlag unbekannt." }, 404);
        const res = await db.prepare("INSERT INTO plan_comments(plan_id,member_id,text,created) VALUES(?,?,?,?)")
          .bind(plan.id, memberId, text, new Date().toISOString()).run();
        ctx.waitUntil(notifyPlanComment(env, db, plan, writer, text, clean(body.device, 64))
          .catch((e) => console.log("plan comment push failed", String(e))));
        return json({ ok: true, id: res.meta?.last_row_id, plan_id: plan.id });
      }

      if ((m = path.match(/^\/api\/plan-comment\/(\d+)$/)) && method === "DELETE") {
        await db.prepare("DELETE FROM plan_comments WHERE id=?").bind(m[1]).run();
        return json({ ok: true });
      }

      // Zahlen für die Auswertungsseite - eigener Aufruf, damit der
      // Startzustand schlank bleibt.
      if (path === "/api/report" && method === "GET") {
        const all = (sql) => db.prepare(sql).all().then((r) => r.results);
        const settings = await loadSettings(db);
        const [members, entries] = await Promise.all([
          all("SELECT id,name,joined FROM members ORDER BY id"),
          all("SELECT member_id,date,kind,units,sport,meta,group_id FROM entries"),
        ]);
        return json(report({ members, entries, settings, today: localToday(settings.tz) }));
      }

      /* ---------- Automatischer Import ---------- */

      // Zugangsdaten hinterlegen. Wird sofort gegengeprueft, damit niemand
      // mit einem Tippfehler dasteht und sich wundert, warum nichts kommt.
      if (path === "/api/link" && method === "POST") {
        const memberId = Number(body.member_id);
        const member = await db.prepare("SELECT id,name FROM members WHERE id=?").bind(memberId).first();
        if (!member) return json({ error: "Teilnehmer unbekannt." }, 400);
        const athlete = clean(body.athlete_id, 40);
        const key = String(body.api_key || "").trim().slice(0, 200);
        if (!athlete || !key) return json({ error: "Athleten-ID und Schlüssel werden beide gebraucht." }, 400);

        let name = "";
        try {
          name = await icu.verify({ athlete_id: athlete, api_key: key, base: env.ICU_BASE });
        } catch (e) {
          return json({ error: String(e.message || e) }, 400);
        }
        await db
          .prepare("INSERT OR REPLACE INTO links(member_id,athlete_id,api_key,name,last_check,connected) VALUES(?,?,?,?,NULL,?)")
          .bind(memberId, athlete, key, name || null, new Date().toISOString())
          .run();
        const found = await syncMember(env, db, memberId, ctx);
        return json({ ok: true, name, imported: found });
      }

      if (path === "/api/link/remove" && method === "POST") {
        await db.prepare("DELETE FROM links WHERE member_id=?").bind(Number(body.member_id)).run();
        return json({ ok: true });
      }

      // Jetzt nachsehen: der Knopf in den Einstellungen fragt sofort, die App
      // beim Oeffnen nur, wenn das letzte Mal lange genug her ist.
      if (path === "/api/link/sync" && method === "POST") {
        const only = body.member_id ? Number(body.member_id) : null;
        const force = body.force !== false;
        return json({ ok: true, imported: await syncAll(env, db, ctx, only, { force }) });
      }

      // Guthaben-Meldung ansehen oder ausloesen
      if (path === "/api/bonus-report" && method === "POST") {
        const when = body.now && !isNaN(Date.parse(body.now)) ? new Date(body.now) : new Date();
        return json({ ok: true, reports: await bonusReport(env, db, when, { dry: !body.send }) });
      }

      // Vorschau der faelligen Motivationsnachrichten; mit send=true wirklich schicken.
      if (path === "/api/nudges" && method === "POST") {
        const when = body.now && !isNaN(Date.parse(body.now)) ? new Date(body.now) : new Date();
        const res = await runNudges(env, db, when, {
          dry: !body.send,
          force: ["start", "push", "last"].includes(body.force) ? body.force : null,
        });
        return json({ ok: true, nudges: res });
      }

      return json({ error: "Unbekannter Endpunkt." }, 404);
    } catch (err) {
      console.log("API-Fehler", path, String(err?.stack || err));
      return json({ error: "Serverfehler: " + String(err?.message || err) }, 500);
    }
  },
};


/* ---------- Automatischer Import ---------- */

// Holt die Einheiten einer Person und legt an, was noch fehlt.
async function syncMember(env, db, memberId, ctx) {
  const link = await db.prepare("SELECT * FROM links WHERE member_id=?").bind(memberId).first();
  if (!link) return [];
  const member = await db.prepare("SELECT id,name FROM members WHERE id=?").bind(memberId).first();
  if (!member) return [];

  // Beim ersten Mal zwei Wochen zurueck, danach reicht ein Tag Ueberlappung.
  const days = link.last_check ? 2 : 14;
  const oldest = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);

  const access = { ...link, base: env.ICU_BASE };
  let list;
  try {
    list = await icu.activitiesSince(access, oldest);
  } catch (e) {
    console.log("Import für", member.name, "fehlgeschlagen:", String(e.message || e));
    return [];
  }
  await db.prepare("UPDATE links SET last_check=? WHERE member_id=?")
    .bind(new Date().toISOString(), memberId).run();

  const added = [];
  for (const act of list) {
    const m = icu.mapActivity(act);
    if (!isDate(m.date) || m.minutes < IMPORT_MIN_MINUTES) continue;

    // Neue Ski-Einheit: gleich mit den Abfahrten eintragen, damit auch die
    // Benachrichtigung stimmt. Klappt das nicht, holt fixRuns es spaeter nach.
    if (icu.hasLift(m.sport) && m.meta?.Distanz &&
        !(await db.prepare("SELECT 1 FROM entries WHERE ext_id=? UNION SELECT 1 FROM dropped WHERE ext_id=?").bind(m.extId, m.extId).first())) {
      const runs = await icu.runsOf(access, m.extId, act.distance || act.icu_distance).catch(() => null);
      m.meta = icu.withRuns(m.meta, runs, m.sport);
    }

    // Geloeschte Einheiten (Tabelle dropped) bleiben geloescht.
    const res = await db
      .prepare("INSERT OR IGNORE INTO entries(member_id,date,kind,units,sport,note,meta,photo,created,ext_id) " +
               "SELECT ?,?,?,1,?,?,?,NULL,?,? WHERE NOT EXISTS (SELECT 1 FROM dropped WHERE ext_id=?)")
      .bind(member.id, m.date, "workout", m.sport || null, m.note || "",
            m.meta ? JSON.stringify(m.meta) : null, new Date().toISOString(), m.extId, m.extId)
      .run();
    if (!res.meta?.changes) {                  // kannten wir schon oder wurde geloescht
      await addPower(db, m);
      continue;
    }

    added.push({ member: member.name, sport: m.sport, date: m.date, minutes: m.minutes });
    const sending = notify(env, db,
      { id: res.meta.last_row_id, date: m.date, kind: "workout", note: m.note, sport: m.sport, member_id: member.id, meta: m.meta },
      member.name, "import").catch((e) => console.log("notify", String(e)));
    if (ctx) ctx.waitUntil(sending); else await sending;
  }
  await fixRuns(db, access, member.id).catch((e) => console.log("Abfahrten für", member.name, String(e?.message || e)));
  return added;
}

// Ski-Einheiten, bei denen noch die Gesamtstrecke mit Lift steht, bekommen die
// Strecke der Abfahrten nachgetragen - auch bei denen, die dabei waren. Das
// trifft Importe von frueher und solche, die intervals.icu beim Import noch
// nicht ausgewertet hatte. Dauer und alles andere bleiben, wie sie sind.
const RUNS_DAYS = 14;
const RUNS_RETRY_MS = 15 * 60e3;

async function fixRuns(db, access, memberId) {
  const since = new Date(Date.now() - RUNS_DAYS * 864e5).toISOString().slice(0, 10);
  const { results } = await db
    .prepare("SELECT id,sport,meta,ext_id,group_id FROM entries WHERE member_id=? AND date>=? AND ext_id LIKE 'icu:%' AND meta IS NOT NULL")
    .bind(memberId, since).all();
  for (const row of results) {
    if (!icu.hasLift(row.sport)) continue;
    let meta;
    try { meta = JSON.parse(row.meta); } catch { continue; }
    if (!meta?.Distanz || meta[icu.WITH_LIFT]) continue;

    // Ohne erkennbare Abfahrten nicht bei jedem Lauf neu fragen.
    const key = "runs:" + row.ext_id;
    const now = Date.now();
    const tried = await db.prepare("SELECT exp FROM cache WHERE k=?").bind(key).first();
    if (tried?.exp > now) continue;
    await db.prepare("INSERT OR REPLACE INTO cache(k,v,exp) VALUES(?,?,?)").bind(key, "1", now + RUNS_RETRY_MS).run();

    const runs = await icu.runsOf(access, row.ext_id, parseMeta(row.meta).km * 1000).catch(() => null);
    if (!runs) continue;
    const next = JSON.stringify(icu.withRuns(meta, runs, row.sport));
    // Nur Eintraege mit genau diesen Werten: eigene Messwerte bleiben stehen.
    await db.prepare("UPDATE entries SET meta=? WHERE meta=? AND (id=? OR group_id=?)")
      .bind(next, row.meta, row.id, row.group_id).run();
  }
}

// Wattwerte kamen erst spaeter dazu. Bei schon importierten Einheiten werden
// sie nachgetragen, alle anderen Werte bleiben, wie sie sind - auch von Hand
// geaenderte.
async function addPower(db, m) {
  const add = {};
  if (m.meta?.NP) add.NP = m.meta.NP;
  if (m.meta?.["Ø Leistung"]) add["Ø Leistung"] = m.meta["Ø Leistung"];
  if (!Object.keys(add).length) return;
  const row = await db.prepare("SELECT id, meta FROM entries WHERE ext_id=?").bind(m.extId).first();
  if (!row) return;
  let meta = {};
  try { meta = row.meta ? JSON.parse(row.meta) : {}; } catch { return; }
  if (!meta || typeof meta !== "object" || meta.NP || meta["Ø Leistung"]) return;
  await db.prepare("UPDATE entries SET meta=? WHERE id=?").bind(JSON.stringify({ ...meta, ...add }), row.id).run();
}

// Mindestabstand zwischen zwei Anfragen an intervals.icu je Person. Der Cron
// laeuft alle zwei Minuten, die App fragt beim Oeffnen zusaetzlich nach - ohne
// diese Bremse wuerden viele geoeffnete Apps den Dienst unnoetig belasten.
const SYNC_MIN_GAP_MS = 90e3;

async function syncAll(env, db, ctx, only = null, { force = false } = {}) {
  const rows = only
    ? (await db.prepare("SELECT member_id,last_check FROM links WHERE member_id=?").bind(only).all()).results
    : (await db.prepare("SELECT member_id,last_check FROM links").all()).results;
  const out = [];
  for (const r of rows) {
    if (!force && r.last_check && Date.now() - Date.parse(r.last_check) < SYNC_MIN_GAP_MS) continue;
    out.push(...(await syncMember(env, db, r.member_id, ctx)));
  }
  return out;
}

/* ---------- Guthaben: Sonntagsmeldung ---------- */

// Laeuft sonntags um 20 Uhr Ortszeit: wessen Woche nur noch das Guthaben rettet,
// bekommt es als Benachrichtigung und als Eintrag im Feed - einmal pro Woche.
export async function bonusReport(env, db, now, { dry = false } = {}) {
  const out = [];
  const settings = await loadSettings(db);
  if (!settings.bonus) return out;

  const tz = settings.tz || "Europe/Berlin";
  const here = localParts(now, tz);
  const week = weekOf(here.date);

  const [members, entries, subs] = await Promise.all([
    db.prepare("SELECT id,name,joined FROM members").all().then((r) => r.results),
    db.prepare("SELECT member_id,date,kind,units,sport FROM entries").all().then((r) => r.results),
    db.prepare("SELECT * FROM subs WHERE member_id IS NOT NULL").all().then((r) => r.results),
  ]);
  const ledger = settle({ members, entries, settings, today: here.date });

  for (const member of members) {
    const book = ledger[member.id];
    if (!book?.week?.canRescue) continue;

    const text = `Dir fehlt noch ${book.week.left === 1 ? "eine Einheit" : book.week.left + " Einheiten"}. ` +
      `Kommt heute nichts mehr, decken ${book.rescueCost} deiner ${book.credits} Guthaben die Woche ab.`;
    out.push({ member: member.name, member_id: member.id, text });
    if (dry) continue;

    const claim = await db
      .prepare("INSERT OR IGNORE INTO nudges(member_id,week,kind,sent) VALUES(?,?,?,?)")
      .bind(member.id, week, "bonus", new Date().toISOString())
      .run();
    if (!claim.meta?.changes) { out.pop(); continue; }

    await db.prepare("INSERT INTO events(member_id,date,kind,text,created) VALUES(?,?,?,?,?)")
      .bind(member.id, here.date, "bonus", text, new Date().toISOString()).run();

    for (const sub of subs.filter((x) => x.member_id === member.id)) {
      try { await deliver(env, db, sub, { title: "Das Programm", body: text, tag: "bonus-" + week, url: "/#feed" }); }
      catch (e) { console.log("Guthaben-Meldung fehlgeschlagen", String(e)); }
    }
  }
  return out;
}

/* ---------- Motivationsnachrichten ---------- */

// Was jetzt gerade anstünde. `dry` liefert es zurück, ohne zu senden.
export async function runNudges(env, db, now, { dry = false, force = null } = {}) {
  const out = [];
  const settings = await loadSettings(db);
  if (!settings.nudges && !force) return out;
  if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE) return out;

  const tz = settings.tz || "Europe/Berlin";
  const here = localParts(now, tz);
  const week = weekOf(here.date);
  const required = Number(settings.required) || 2;

  // Alle Eintraege, nicht nur die letzten Monate: Serie und Guthaben haengen
  // an der ganzen Geschichte und muessen genau das ergeben, was die App zeigt.
  const [members, entries, subs] = await Promise.all([
    db.prepare("SELECT id,name,joined,lat,lon FROM members").all().then((r) => r.results),
    db.prepare("SELECT member_id,date,kind,units,sport FROM entries").all().then((r) => r.results),
    db.prepare("SELECT * FROM subs WHERE member_id IS NOT NULL").all().then((r) => r.results),
  ]);
  if (!members.length) return out;

  const daysLeft = 7 - ((here.dow + 6) % 7);
  const ledger = settle({ members, entries, settings, today: here.date });
  const finished = members.filter((m) => ledger[m.id].week.credit >= required);

  // Wetter: der Standort der Person, sonst der in den Einstellungen hinterlegte Ort.
  const geoCache = new Map();
  const weatherFor = async (member) => {
    const key = member.lat != null ? member.lat + "," + member.lon : "place";
    if (geoCache.has(key)) return geoCache.get(key);
    let out = null;
    try {
      const geo = member.lat != null
        ? { lat: member.lat, lon: member.lon }
        : settings.place ? await geocode(db, settings.place) : null;
      out = geo ? await forecast(db, geo, tz) : null;
    } catch (e) { console.log("Wetter nicht abrufbar", String(e)); }
    geoCache.set(key, out);
    return out;
  };

  for (const member of members) {
    const devices = subs.filter((x) => x.member_id === member.id);
    if (!devices.length && !dry) continue;

    const book = ledger[member.id];
    const credit = book.week.credit;
    if (credit >= required) continue;

    // Mo-Do: wer noch bei null steht, bekommt den Anstoss Mi/Do ("start").
    // Ab Freitag gilt fuer alle, die ihr Ziel nicht haben, der Schubs Fr/Sa
    // ("push") - auch wenn sie immer noch bei null stehen. Vorher hing das
    // nur am Stand: wer Freitag noch nichts hatte, blieb bei "start", dessen
    // Fenster schon vorbei war, und bekam bis Sonntag gar nichts.
    const kind = force || (credit === 0 && here.dow >= 1 && here.dow <= 4 ? "start" : "push");
    const effective = force || (here.dow === 0 && credit < required ? "last" : kind);
    const slot = slotFor(member.id, week, effective);
    if (!force && (here.dow !== slot.dow || here.hour !== slot.hour)) continue;

    if (!dry && !force) {
      const claim = await db
        .prepare("INSERT OR IGNORE INTO nudges(member_id,week,kind,sent) VALUES(?,?,?,?)")
        .bind(member.id, week, effective, new Date().toISOString())
        .run();
      if (!claim.meta?.changes) continue; // in dieser Woche schon geschickt
    }

    const ahead = finished.filter((m) => m.id !== member.id);
    const msg = buildMessage(
      effective,
      {
        name: member.name,
        week,
        dow: here.dow,
        days: daysLeft,
        left: Math.max(1, required - credit),
        done: credit,
        required,
        fine: settings.fine,
        currency: settings.currency,
        streak: book.streak,
        aheadOf: ahead.length ? ahead[0].name : null,
      },
      favourites(entries, member.id, here.date),
      await weatherFor(member),
      (member.id * 2654435761 + Number(week.replace(/-/g, ""))) >>> 0
    );

    if (settings.bonus && book.week.canRescue) {
      msg.body += ` Oder ${book.rescueCost} deiner ${book.credits} Guthaben springen ein.`;
    }

    out.push({ member: member.name, member_id: member.id, kind: effective, devices: devices.length, ...msg });
    if (dry) continue;

    for (const sub of devices) {
      try {
        const status = await deliver(env, db, sub, msg);
        // Sonst sieht man nicht, ob der Push-Dienst (FCM, Apple) abgelehnt hat.
        if (status < 200 || status >= 300)
          console.log("Nudge abgelehnt", member.name, new URL(sub.endpoint).host, status);
      } catch (e) { console.log("Nudge fehlgeschlagen", String(e)); }
    }
  }
  return out;
}

