// Motivationsnachrichten: wer diese Woche hinterherhinkt, bekommt einen Schubs –
// personalisiert nach Serie, bevorzugten Sportarten, Gruppenlage und Wetter.

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DOW_DE = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];

// Sportarten, die bei Regen funktionieren – und solche, die ins Freie gehören.
const INDOOR = new Set([
  "Krafttraining", "Gerätetraining", "Fitnessstudio", "Calisthenics", "Functional Training",
  "Zirkeltraining", "HIIT", "Crossfit", "Seilspringen", "Bauch-Beine-Po", "Rudern",
  "Ruderergometer", "Crosstrainer", "Stepper", "Indoor-Cycling", "Spinning", "Laufband",
  "Yoga", "Pilates", "Stretching", "Mobility", "Rückentraining", "Physiotherapie",
  "Tanzen", "Zumba", "Aerobic", "Schwimmen", "Aquafitness", "Bouldern", "Klettern",
  "Boxen", "Kickboxen", "Kampfsport", "Judo", "Karate", "Taekwondo", "Ringen", "Fechten",
  "Turnen", "Tischtennis", "Badminton", "Squash", "Handball", "Basketball", "Volleyball",
  "Eislaufen", "Eishockey", "Tauchen",
]);
const OUTDOOR = new Set([
  "Laufen", "Joggen", "Trailrunning", "Gehen", "Spazieren", "Nordic Walking", "Wandern",
  "Radfahren", "Rennrad", "Mountainbike", "Gravelbike", "E-Bike", "Fußball", "Golf",
  "Reiten", "Surfen", "Stand-up-Paddling", "Kitesurfen", "Segeln", "Kajak", "Kanu",
  "Inlineskaten", "Skateboard", "Skifahren", "Snowboard", "Langlauf", "Skitour",
  "Schneeschuhwandern", "Rodeln", "Freiwasserschwimmen", "Beachvolleyball",
  "Leichtathletik", "Treppensteigen", "Gartenarbeit", "Bogenschießen", "Hockey",
  "Rugby", "Baseball", "Tennis", "Padel",
]);
const FALLBACK_INDOOR = ["Krafttraining", "Yoga", "Schwimmen"];
const FALLBACK_OUTDOOR = ["Laufen", "Radfahren", "ein zügiger Spaziergang"];

// Kleiner deterministischer Hash – gleiche Woche, gleiche Person, gleicher Text.
const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
};
const pick = (arr, seed) => arr[seed % arr.length];
const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

export function localParts(date, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz, weekday: "short", hour: "2-digit", hour12: false,
      year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(date).map((p) => [p.type, p.value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour) % 24,
    dow: DOW.indexOf(parts.weekday),
  };
}

// Wann genau jemand seinen Schubs bekommt: variiert pro Person und Woche.
export function slotFor(memberId, week, kind) {
  const h = hash(memberId + "|" + week + "|" + kind);
  if (kind === "start") return { dow: h & 1 ? 3 : 4, hour: 11 + ((h >>> 1) % 4) };   // Mi oder Do, 11–14 Uhr
  if (kind === "push") return { dow: h & 1 ? 5 : 6, hour: 9 + ((h >>> 1) % 5) };     // Fr oder Sa, 9–13 Uhr
  return { dow: 0, hour: 10 + ((h >>> 1) % 3) };                                      // So, 10–12 Uhr
}

/* ---------- Wetter (Open-Meteo, ohne Schlüssel) ---------- */

async function cached(db, key, ttlSeconds, load) {
  const now = Math.floor(Date.now() / 1000);
  const row = await db.prepare("SELECT v,exp FROM cache WHERE k=?").bind(key).first();
  if (row && row.exp > now) {
    try { return JSON.parse(row.v); } catch {}
  }
  const value = await load();
  if (value !== null && value !== undefined) {
    await db.prepare("INSERT OR REPLACE INTO cache(k,v,exp) VALUES(?,?,?)")
      .bind(key, JSON.stringify(value), now + ttlSeconds).run();
  }
  return value;
}

export async function geocode(db, place, fetchImpl = fetch) {
  if (!place) return null;
  return cached(db, "geo:" + place.toLowerCase(), 30 * 864e2, async () => {
    const url = "https://geocoding-api.open-meteo.com/v1/search?count=1&language=de&format=json&name=" +
      encodeURIComponent(place);
    const res = await fetchImpl(url);
    if (!res.ok) return null;
    const data = await res.json();
    const hit = data?.results?.[0];
    return hit ? { lat: hit.latitude, lon: hit.longitude, name: hit.name } : null;
  });
}

export async function forecast(db, geo, tz, fetchImpl = fetch) {
  if (!geo) return null;
  const key = `wx:${geo.lat.toFixed(2)},${geo.lon.toFixed(2)}`;
  return cached(db, key, 3 * 3600, async () => {
    const url = "https://api.open-meteo.com/v1/forecast?forecast_days=4" +
      `&latitude=${geo.lat}&longitude=${geo.lon}&timezone=${encodeURIComponent(tz)}` +
      "&daily=weather_code,temperature_2m_max,precipitation_probability_max";
    const res = await fetchImpl(url);
    if (!res.ok) return null;
    const d = (await res.json())?.daily;
    if (!d?.time?.length) return null;
    return d.time.map((date, i) => ({
      date,
      code: d.weather_code[i],
      temp: Math.round(d.temperature_2m_max[i]),
      rain: d.precipitation_probability_max[i] ?? 0,
    }));
  });
}

const isWet = (day) => day && (day.rain >= 55 || (day.code >= 51 && day.code <= 99));
const isSnow = (day) => day && day.code >= 71 && day.code <= 77;

/* ---------- Textbausteine ---------- */

// Häufigste Sportarten der Person, neuere Einträge zählen mehr.
export function favourites(entries, memberId, today) {
  const score = new Map();
  for (const e of entries) {
    if (e.member_id !== memberId || e.kind === "sick" || !e.sport) continue;
    const age = Math.max(0, Math.round((Date.parse(today) - Date.parse(e.date)) / 864e5));
    if (age > 120) continue;
    score.set(e.sport, (score.get(e.sport) || 0) + (age <= 28 ? 3 : age <= 70 ? 2 : 1));
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s);
}

// Vorschlag am Ende der Nachricht. Vorgeschlagen wird, was die Person selbst
// macht: an trockenen Tagen ihre häufigste Sportart, bei Regen oder Schnee die
// häufigste, die nicht ins Freie gehört. Eine fremde Sportart aus der
// Ersatzliste kommt nur, wenn ihre Historie nichts Passendes hergibt.
function suggestion(favs, weather, seed) {
  const today = weather?.[0];
  const top = favs[0];
  const inside = favs.find((s) => !OUTDOOR.has(s));

  // Ohne Wetterbezug, nur die eigene Sportart.
  const own = (s) => pick([
    `Wie wär's mit ${s}? Das machst du doch gern.`,
    `${cap(s)} hat dir bisher gutgetan – wieder mal?`,
    `Vielleicht ${s}, wie zuletzt? Das tut dir gut.`,
  ], seed);

  if (!weather) {
    if (top) return own(top);
    return pick([
      "Schon 30 Minuten zählen.",
      "Ein zügiger Spaziergang zählt auch.",
      "Irgendwas ist besser als nichts.",
    ], seed);
  }

  if (isSnow(today)) {
    const s = inside || pick(FALLBACK_INDOOR, seed);
    return `Draußen Schnee bei ${today.temp}° – ${s} geht trotzdem.`;
  }

  if (isWet(today)) {
    const dry = weather.slice(1).find((d) => !isWet(d));
    const drinnen = inside || pick(FALLBACK_INDOOR, seed);
    if (dry && OUTDOOR.has(top)) {
      const day = DOW_DE[new Date(dry.date + "T12:00:00Z").getUTCDay()];
      return pick([
        `Heute Regen, ${day} trocken: ${top} dann – oder heute ${drinnen}.`,
        `Heute nass, ${day} bei ${dry.temp}° trocken. Oder du nimmst ${drinnen}.`,
      ], seed);
    }
    return pick([
      `Draußen regnet's, drinnen nicht: ${drinnen}?`,
      `Regen heute. ${drinnen} macht das wett.`,
    ], seed);
  }

  // Trocken: wer sonst drinnen trainiert, bekommt kein Laufen untergeschoben.
  if (top && !OUTDOOR.has(top)) return own(top);
  const out = top || pick(FALLBACK_OUTDOOR, seed);
  if (today.temp >= 22) return `${today.temp}° und trocken – ${out} wäre genau richtig.`;
  if (today.temp <= 4) return `${today.temp}°, aber trocken. ${cap(out)} und du bist warm.`;
  return pick([
    `${today.temp}° und trocken – ${out}?`,
    `Trocken heute, ${today.temp}°. Gute Bedingungen für ${out}.`,
    `Kein Regen heute: ${out}.`,
  ], seed);
}

function opener(kind, ctx, seed) {
  const { name, streak, left, days, required, fine, currency, aheadOf, done = 1 } = ctx;
  const unit = (n) => (n === 1 ? "Einheit" : "Einheiten");

  if (kind === "last") {
    return pick([
      `Letzter Tag, ${name}. Noch ${left} ${unit(left)}, sonst sind ${fine} ${currency} weg. Du schaffst das!`,
      `Heute zählt's, ${name}: noch ${left} ${unit(left)}, dann bleiben die ${fine} ${currency} bei dir. Wir glauben an dich.`,
      `Sonntag. Noch ${left} ${unit(left)} zwischen dir und ${fine} ${currency} – das kriegst du hin, ${name}.`,
    ], seed);
  }

  if (kind === "push" && done <= 0) {
    // Freitag oder Samstag und noch nichts eingetragen.
    const base = [
      `Noch ${left} ${unit(left)} bis Sonntag, ${name}. Das schaffst du locker – und danach fühlst du dich richtig gut.`,
      `Das Wochenende reicht noch gut für ${left} ${unit(left)}, ${name}. Jede Einheit zählt, auch eine kurze.`,
      `Noch ${days} Tage, noch ${left} ${unit(left)}, ${name}. Der erste Schritt ist der schwerste – heute anfangen?`,
    ];
    if (streak >= 2) base.unshift(`Deine Serie steht bei ${streak} Wochen. Noch ${left} ${unit(left)} bis Sonntag, um sie zu halten.`);
    return pick(base, seed);
  }

  if (kind === "push") {
    const base = [
      `Stark, der Anfang ist gemacht, ${name}! Noch ${left} ${unit(left)}, dann ist die Woche sauber.`,
      `Fast geschafft, ${name}: noch ${left} ${unit(left)} in ${days} ${days === 1 ? "Tag" : "Tagen"}. Du bist auf einem guten Weg.`,
      `Eine hast du schon – gut gemacht! Noch ${left} und die Woche zählt.`,
    ];
    if (streak >= 3) base.push(`${streak} Wochen am Stück – noch ${left} ${unit(left)}, dann sind es ${streak + 1}.`);
    return pick(base, seed);
  }

  const base = [
    `${required} ${unit(required)}, ${days} Tage. Geht noch ganz locker, ${name} – du packst das.`,
    `Diese Woche steht noch die Null, ${name}. Kein Stress, da ist noch viel Zeit.`,
    `Noch ${days} Tage für ${required} ${unit(required)}, ${name}. Schon eine halbe Stunde bringt dich weiter.`,
  ];
  if (streak >= 2) {
    base.unshift(`🔥 ${streak} Wochen am Stück – und diese Woche noch nichts.`);
    base.unshift(`Deine Serie steht bei ${streak} Wochen. Noch ${days} Tage, um sie zu halten.`);
  }
  if (aheadOf) base.push(`${aheadOf} ist diese Woche schon durch. Du hast noch ${days} Tage.`);
  return pick(base, seed);
}

/* ---------- Meldung über einen neuen Eintrag ---------- */

// Was an der Einheit bemerkenswert ist - kurz, sonst passt es nicht ins Banner.
function detailOf(meta) {
  if (!meta) return "";
  const km = meta.Distanz, dauer = meta.Dauer, hm = meta.Anstieg;
  if (km && dauer) return `${km} in ${dauer}`;
  if (km) return km;
  if (dauer && hm) return `${dauer}, ${hm}`;
  if (dauer) return dauer;
  return hm || "";
}

// "war Laufen" klingt richtig, "war Krafttraining" nicht - deshalb nur bei
// Sportarten, die wie ein Verb gebaut sind.
const verbal = (sport) => /e[nr]$/.test(sport || "");
const zahlwort = (n) => ["null", "allein", "zweit", "dritt", "viert", "fünft", "sechst", "siebt", "acht"][n] || (n + "."); 

/**
 * Die Nachricht, die alle anderen bekommen, wenn jemand etwas einträgt.
 * Soll neugierig machen statt Protokoll zu führen: was war los, was ist
 * dabei herausgekommen, und ein Anstoß, selbst loszuziehen.
 *
 * @param crew    wie viele zusammen unterwegs waren
 * @param yours   war der Empfänger selbst dabei?
 * @param behind  wie viele Einheiten dem Empfänger noch fehlen (0 = keine)
 * @param extra   gab es an dem Tag schon eine Einheit? Pro Tag zählt nur eine.
 *                Gemeint ist der Empfänger, wenn er dabei war, sonst alle, die es waren.
 */
export function entryMessage({ who, kind, sport, note, meta, crew = 1, yours = false, behind = 0, extra: again = false, seed = 0 }) {
  if (kind === "sick") {
    return pick([
      `${who} hat sich für diese Woche krankgemeldet. Gute Besserung!`,
      `${who} hat sich diese Woche krankgemeldet – gute Besserung.`,
    ], seed);
  }

  const act = sport || "eine Einheit";
  const detail = detailOf(meta);
  const extra = detail ? ` ${detail}.` : note ? ` „${note.slice(0, 60)}“` : "";

  // Wer selbst dabei war, bekommt eine Bestätigung statt einer Einladung.
  if (yours && crew > 1 && again)
    return `Eure Runde ${act} ist eingetragen. 🙌 Du hattest an dem Tag schon eine Einheit, sie zählt für dich nicht extra.`;
  if (yours && crew > 1) {
    return pick([
      `Eure Runde ${act} ist eingetragen – zählt auch für dich. 🙌`,
      `${act} zu ${zahlwort(crew)} ist drin. Zählt für dich mit. 🙌`,
      `Eingetragen: ${act}, gemeinsam.${extra} Zählt auch für dich. 🙌`,
    ], seed);
  }

  // Noch eine Einheit am selben Tag: erzählen ja, aber nicht als neuen Punkt.
  if (again) {
    const mehr = crew > 1 ? "haben" : "hat";
    return `${pick([
      `${who} ${mehr} noch ${act} drangehängt.`,
      `Noch nicht genug: ${who} ${mehr} auch noch ${act} gemacht.`,
    ], seed)}${extra} Zählt nicht extra, Respekt gibt's trotzdem. 💪`;
  }

  // Gemeinsamer Sport ist das Beste, was die Gruppe tun kann - das darf man feiern.
  if (crew > 1) {
    const feier = [
      `🙌 ${who} waren zusammen ${act}!`,
      `Gemeinsame Runde: ${who} waren ${act}. 🙌`,
      `${who} haben ${act} zusammen durchgezogen – so geht das! 🙌`,
      `Zu ${zahlwort(crew)} unterwegs: ${who} waren ${act}. 🙌`,
    ];
    const dazu = behind > 0
      ? [behind === 1 ? "Dir fehlt noch eine – beim nächsten Mal mit?" : `Dir fehlen noch ${behind}. Nächstes Mal mit?`]
      : ["Beim nächsten Mal dabei?",
         "Wer schließt sich das nächste Mal an?",
         "Das nächste Mal zu einem mehr?",
         "Sowas geht auch mit dir."];
    return `${pick(feier, seed)}${extra} ${pick(dazu, seed >>> 3)}`;
  }

  const heads = [`${who} hat ${act} gemacht.`,
                 `${who} hat ${act} abgehakt.`,
                 `Neu von ${who}: ${act}.`,
                 `${act} von ${who} steht im Feed.`];
  if (verbal(act)) heads.push(`${who} war ${act}.`);

  const calls = [
    "Schau rein, vielleicht springt der Funke über.",
    "Na, wer zieht nach?",
    "Lust mitzuziehen?",
    "Macht die nächste doch zusammen.",
    "Schau dir die Runde an – oder plant die nächste gemeinsam.",
    "Zieh nach, dann steht ihr beide gut da.",
  ];
  const nudged = [
    behind === 1 ? "Dir fehlt noch eine – vielleicht heute?" : `Dir fehlen noch ${behind}. Mitziehen?`,
    behind === 1 ? "Eine fehlt dir noch. Wie wär's?" : `Noch ${behind} für dich. Zieh nach.`,
  ];

  const tail = behind > 0 ? pick(nudged, seed >>> 3) : pick(calls, seed >>> 3);
  return `${pick(heads, seed)}${extra} ${tail}`;
}

export function buildMessage(kind, ctx, favs, weather, seed) {
  const head = opener(kind, ctx, seed);
  const tail = suggestion(favs, weather, seed >>> 5);
  return { title: "Das Programm", body: `${head} ${tail}`, tag: "nudge-" + ctx.week + "-" + kind, url: "/#feed" };
}

// Der kurze Zusatz, den eine fremde Meldung ab Wochenmitte bekommt.
// dow: 0 = Montag. Leer heisst: nichts anhaengen.
export function behindHint({ dow, required, credit, recipientId, authorId }) {
  if (dow < 2) return "";                      // Montag und Dienstag ist es zu frueh
  if (!recipientId || recipientId === authorId) return "";
  const left = required - credit;
  if (left <= 0) return "";                    // wer durch ist, wird in Ruhe gelassen
  if (left === 1) return " Dir fehlt noch eine.";
  return ` Dir fehlen noch ${left}.`;
}

/* ---------- Kudos und Kommentare ---------- */

// "Anna", "Anna und Ben", "Anna, Ben und Chris", "Anna, Ben und 3 weitere"
export function nameList(names, max = 3) {
  const list = names.filter(Boolean);
  if (list.length <= 1) return list[0] || "";
  if (list.length > max) return `${list.slice(0, max - 1).join(", ")} und ${list.length - max + 1} weitere`;
  return `${list.slice(0, -1).join(", ")} und ${list[list.length - 1]}`;
}

// Genitiv eines Namens: "Bens", aber "Chris’" und "Max’"
const genitive = (name) => (/[sßxz]$/i.test(name) ? name + "’" : name + "s");

/**
 * Push, wenn jemand Kudos gibt - an die Leute hinter dem Eintrag und,
 * je nach Einstellung, an den Rest der Gruppe.
 * Alle Kudos zu einem Eintrag landen unter demselben Tag, die Meldung
 * nennt deshalb immer alle, die bisher Kudos gegeben haben.
 *
 * @param givers  Namen, neuester zuerst
 * @param crew    wie viele hinter dem Eintrag stehen
 * @param mine    steht der Empfänger selbst hinter dem Eintrag?
 * @param owners  Namen der Leute hinter dem Eintrag (für alle anderen)
 */
export function kudosMessage({ givers, sport, kind, crew = 1, mine = true, owners = [] }) {
  const wer = nameList(givers);
  const viele = givers.length > 1;
  // Wer nicht dabei war, liest, wem die Kudos gelten.
  const wem = mine ? (crew > 1 ? "euch" : "dir") : nameList(owners, 4) || "jemandem";
  const eigen = mine ? (crew > 1 ? "eure Einheit" : "deine Einheit") : "die Einheit";
  const wofuer = kind === "sick" ? "" : ` für ${sport || eigen}`;
  return `${wer} ${viele ? "geben" : "gibt"} ${wem} Kudos${wofuer} 👏`;
}

/**
 * Push zu einem neuen Kommentar. Der Titel sagt, wer zu welchem Eintrag
 * schreibt, der Text ist der Kommentar selbst.
 *
 * @param mine    gehört der Eintrag dem Empfänger (oder war er dabei)?
 * @param author  Name der Person, die den Eintrag gemacht hat
 */
export function commentMessage({ who, text, sport, kind, crew = 1, mine = false, author = "" }) {
  const was = kind === "sick" ? "Krankmeldung" : "Einheit";
  const wessen = mine ? (crew > 1 ? "eurer" : "deiner") : author ? genitive(author) : "einer";
  const zusatz = kind === "sick" || !sport ? "" : ` (${sport})`;
  const t = String(text || "").replace(/\s+/g, " ").trim();
  // Antwortet die Person selbst, die eingetragen hat, waere "Ben zu Bens Einheit" holprig.
  const head = who === author && !mine ? `💬 ${who} antwortet${zusatz}` : `💬 ${who} zu ${wessen} ${was}${zusatz}`;
  return {
    title: head,
    body: t.length > 140 ? t.slice(0, 139) + "…" : t,
  };
}

/**
 * Push, wenn sich nachträglich ändert, wer bei einer Einheit dabei war. Die
 * Ergänzten erfahren, dass sie nichts mehr eintragen müssen, die Entfernten,
 * dass die Einheit für sie nicht mehr zählt, alle anderen den neuen Stand.
 *
 * @param added    Namen der Ergänzten
 * @param removed  Namen der Entfernten
 * @param crew     Namen der Übrigen, die dabei waren ("dir" für den Empfänger)
 * @param role     was mit dem Empfänger selbst passiert ist: "added", "removed" oder ""
 * @param other    hat der Empfänger an dem Tag noch eine andere Einheit? Pro Tag zählt nur eine.
 */
export function crewChangedMessage({ added = [], removed = [], crew, sport, date, today, role = "", other = false }) {
  const when = whenText(today, date) === "morgen" ? "gestern" : whenText(date, today);
  const was = `${sport || "Sporteinheit"} mit ${nameList(crew, 3)} ${when}`;
  if (role === "added")
    return { title: "🙌 Du warst dabei", body: other
      ? `${was}: Steht jetzt auch bei dir. Du hast an dem Tag schon eine Einheit, sie zählt nicht extra.`
      : `${was}: Die Einheit zählt jetzt auch für dich, du musst nichts mehr eintragen.` };
  if (role === "removed")
    return { title: `Du wurdest bei ${sport || "einer Einheit"} entfernt`, body: other
      ? `${was}: Dein Tag zählt trotzdem, du hast da noch eine andere Einheit.`
      : `${was}: Die Einheit zählt nicht mehr für dich.` };
  const weg = removed.length ? `${nameList(removed, 3)} ${removed.length > 1 ? "waren" : "war"} doch nicht dabei` : "";
  return added.length
    ? { title: `🙌 ${nameList(added, 3)} ${added.length > 1 ? "waren" : "war"} auch dabei`, body: `${was}.${weg ? ` ${weg}.` : ""}` }
    : { title: weg, body: `${was}.` };
}

/* ---------- Vorschläge für gemeinsame Einheiten ---------- */

/**
 * Wann ein Vorschlag stattfindet, in Worten: "heute um 18:00",
 * "morgen", "am Mittwoch", "am 24.12. um 9:30". today ist das lokale Datum.
 */
export function whenText(date, today, time) {
  const days = Math.round((Date.parse(date + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 864e5);
  let day;
  if (days === 0) day = "heute";
  else if (days === 1) day = "morgen";
  else if (days === 2) day = "übermorgen";
  else if (days > 2 && days < 7) day = "am " + DOW_DE[new Date(date + "T12:00:00Z").getUTCDay()];
  else { const [, m, d] = date.split("-"); day = `am ${Number(d)}.${Number(m)}.`; }
  return time ? `${day} um ${time}` : day;
}

/**
 * Push, wenn sich der Stand eines Vorschlags ändert: jemand sagt zu, sagt ab
 * (auch „doch nicht“ nach einer Zusage) oder nimmt eine Absage zurück.
 *
 * @param state    "yes" = dabei, "no" = abgesagt, "open" = Absage zurückgenommen
 * @param when     whenText(...)
 * @param mine     hat der Empfänger selbst vorgeschlagen?
 * @param proposer Name der Person, die vorgeschlagen hat
 * @param going    Namen aller, die jetzt dabei sind, ohne den Empfänger
 * @param youIn    ist der Empfänger selbst dabei?
 */
export function planReplyMessage({ who, state, sport, when, mine = false, proposer = "", going = [], youIn = false }) {
  const was = `${sport || "Gemeinsame Einheit"} ${when}`;
  const head = mine ? `Zu deinem Vorschlag: ${was}.` : `${was}${proposer ? ` (Vorschlag von ${proposer})` : ""}.`;
  const dabei = [...(youIn ? ["du"] : []), ...going];
  const stand = dabei.length ? `${state === "yes" ? "Jetzt" : "Noch"} dabei: ${nameList(dabei, 5)}.` : "Gerade ist niemand dabei.";
  const title = state === "yes" ? `🙌 ${who} ist dabei` : state === "no" ? `${who} sagt ab` : `${who} hat die Absage zurückgenommen`;
  return { title, body: `${head} ${stand}` };
}

/**
 * Push, wenn ein Vorschlag zurückgenommen wird.
 */
export function planCancelMessage({ who, sport, when, youIn = false }) {
  return {
    title: `${who} streicht ${sport || "die gemeinsame Einheit"}`,
    body: `${sport || "Gemeinsame Einheit"} ${when} findet nicht statt.${youIn ? " Du warst dabei." : ""}`,
  };
}

/**
 * Push zu einer Rückfrage oder Antwort unter einem Vorschlag.
 * Der Titel sagt, wer zu welchem Vorschlag schreibt, der Text ist der Kommentar.
 */
export function planCommentMessage({ who, text, sport, when, mine = false, proposer = "" }) {
  const zusatz = sport ? ` (${sport})` : "";
  const head = mine
    ? `💬 ${who} zu deinem Vorschlag${zusatz}`
    : who === proposer || !proposer
      ? `💬 ${who} zu ${sport || "der gemeinsamen Einheit"} ${when}`
      : `💬 ${who} zu ${genitive(proposer)} Vorschlag${zusatz}`;
  const t = String(text || "").replace(/\s+/g, " ").trim();
  return { title: head, body: t.length > 140 ? t.slice(0, 139) + "…" : t };
}
