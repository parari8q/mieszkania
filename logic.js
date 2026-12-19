// Czysta logika aplikacji (bez DOM i bez Firebase), testowana w tests/logic.test.mjs.

export const DISTRICTS = [
  "Bemowo", "Białołęka", "Bielany", "Mokotów", "Ochota", "Praga-Południe", "Praga-Północ",
  "Rembertów", "Śródmieście", "Targówek", "Ursus", "Ursynów", "Wawer", "Wesoła",
  "Wilanów", "Włochy", "Wola", "Żoliborz"
];

export const STATUSES = ["nowa", "ulubiona", "odrzucona", "nieaktualna"];

export function defaultCriteria(mode = "wynajem") {
  return {
    mode: mode === "kupno" ? "kupno" : "wynajem",
    city: "Warszawa",
    roomsMin: 2,
    areaMin: 35,
    districts: {},
    balcony: "mile",
    elevator: false,
    avoidGroundFloor: false,
    nearMetro: false,
    parking: false,
    rent: { maxTotal: 3600, exceptionMax: 3900, moveIn: "2027-01-01", furnished: true, pets: false, minMonths: 12 },
    buy: { maxPrice: 750000, exceptionMax: 800000, maxPerM2: 0, market: "oba", condition: "do zamieszkania", mortgage: true, developer: true },
    avoid: [],
    notes: "",
    perDay: 10,
    schedule: defaultSchedule(),
    strategyName: MAIN_STRATEGY_NAME,
    strategies: []
  };
}

/** Uzupełnia zapisane kryteria o brakujące pola z domyślnych (np. po dodaniu nowych opcji). */
export function mergeDefaults(c) {
  const d = defaultCriteria(c?.mode);
  const out = {
    ...d,
    ...(c || {}),
    mode: d.mode,
    districts: { ...(c?.districts || {}) },
    avoid: Array.isArray(c?.avoid) ? c.avoid : [],
    rent: { ...d.rent, ...(c?.rent || {}) },
    buy: { ...d.buy, ...(c?.buy || {}) },
    schedule: normalizeSchedule(c?.schedule)
  };
  delete out.rent.variants; delete out.buy.variants;
  out.strategyName = cleanName(c?.strategyName) || MAIN_STRATEGY_NAME;
  out.strategies = normalizeStrategies(c, out);
  return out;
}

/** Pełne dni od daty RRRR-MM-DD do `now`; null, gdy brak lub zła data. */
export function daysSince(dateStr, now = new Date()) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split("-").map(Number);
  const start = Date.UTC(y, m - 1, d);
  const check = new Date(start);
  if (check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today - start) / 86400000));
}

const num = (v) => (typeof v === "number" && isFinite(v) ? v : 0);
const isNum = (v) => typeof v === "number" && isFinite(v);

/** Koszt do porównań: przy wynajmie najem + czynsz + szacowane media, przy kupnie cena. */
export function totalCost(o, mode) {
  return mode === "kupno" ? num(o.cena) : num(o.cena) + num(o.czynsz) + num(o.media);
}

/**
 * Pełny koszt miesięczny wynajmu w jednej liczbie i jego składniki.
 * `media` to szacunek przeglądu (prąd, gaz, internet poza czynszem; 0 = wliczone).
 * known = false, gdy nie wiadomo, ile wyniosą media (stare oferty bez pola `media`).
 */
export function monthlyCost(o) {
  const parts = [{ label: "najem", value: num(o.cena) }];
  if (num(o.czynsz) > 0) parts.push({ label: "czynsz", value: num(o.czynsz) });
  if (num(o.media) > 0) parts.push({ label: "media", value: num(o.media), estimate: true });
  // Czynsz nieznany: brak kwoty, a ogłoszenie nie mówi, że jest wliczony (czynszWliczony albo media 0 = wszystko w cenie).
  // Wtedy suma jest niepełna i strona musi to powiedzieć, zamiast udawać pełny koszt.
  const rentUnknown = !(num(o.czynsz) > 0) && o.czynszWliczony !== true && o.media !== 0;
  return { total: parts.reduce((s, p) => s + p.value, 0), parts, known: isNum(o.media), rentUnknown };
}

/**
 * Zmiana ceny z własnych zapisów przeglądu (`historiaCen`: [{data, cena}] od najstarszej).
 * Zwraca { first, last, diff, since } albo null, gdy cena się nie zmieniła lub brak danych.
 */
export function priceChange(o) {
  const h = (Array.isArray(o.historiaCen) ? o.historiaCen : []).filter((x) => x && num(x.cena) > 0);
  if (h.length < 2) return null;
  const first = h[0].cena, last = num(o.cena) || h[h.length - 1].cena;
  if (first === last) return null;
  return { first, last, diff: last - first, since: h[0].data || null, history: h };
}

/** Czerwone flagi: lista uzasadnień (tekstów), puste i nie-teksty pomijane, najwyżej 3. */
export function flagsOf(o) {
  return (Array.isArray(o.flagi) ? o.flagi : []).map((f) => (typeof f === "string" ? f.trim() : "")).filter(Boolean).slice(0, 3);
}

/* ---------- duplikaty ---------- */
/** Ulica do porównań: małe litery, bez polskich znaków, "ul.", nawiasów i dopisków po przecinku. */
export function normStreet(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l")
    .replace(/\([^)]*\)/g, " ").replace(/\b(ul|al|pl|os)\.?\s/g, " ").split(",")[0]
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Czy dwie oferty to najpewniej to samo mieszkanie (inny portal albo inny agent):
 * ta sama ulica, metraż ±1 m², te same pokoje i piętro (gdy znane), cena ±5%.
 */
export function sameFlat(a, b) {
  if (!a || !b || a.id === b.id || modeOf(a) !== modeOf(b)) return false;
  const split = (s) => { const t = normStreet(s); return { name: t.replace(/\d.*$/, "").trim(), no: (t.match(/\d+/) || [""])[0] }; };
  const sa = split(a.ulica), sb = split(b.ulica);
  if (sa.name.length < 4 || sa.name !== sb.name) return false;
  if (sa.no && sb.no && sa.no !== sb.no) return false; // numer budynku tylko, gdy oba go podają
  if (!(num(a.metraz) > 0 && num(b.metraz) > 0) || Math.abs(a.metraz - b.metraz) > 1) return false;
  if (isNum(a.pokoje) && isNum(b.pokoje) && a.pokoje !== b.pokoje) return false;
  if (isNum(a.pietro) && isNum(b.pietro) && a.pietro !== b.pietro) return false;
  const ca = num(a.cena), cb = num(b.cena);
  if (!(ca > 0 && cb > 0)) return false;
  return Math.abs(ca - cb) / Math.max(ca, cb) <= 0.05;
}

/** Łączy duplikaty w grupy; kolejność i oferta główna (pierwsza) zgodne z listą wejściową. */
export function groupDuplicates(list) {
  const groups = [];
  for (const o of list) {
    const g = groups.find((gr) => gr.some((x) => sameFlat(x, o)));
    if (g) g.push(o); else groups.push([o]);
  }
  return groups;
}

/** Inne ogłoszenia tego samego mieszkania: z grupy duplikatów i z pola `takzeNa`, bez powtórzeń linków. */
export function otherListings(group) {
  const [main, ...rest] = group;
  const seen = new Set([main.link]);
  const out = [];
  const push = (serwis, link) => {
    const url = safeUrl(link);
    if (!url || seen.has(url)) return;
    seen.add(url); out.push({ serwis: String(serwis || "ogłoszenie"), link: url });
  };
  for (const o of group) for (const t of Array.isArray(o.takzeNa) ? o.takzeNa : []) push(t?.serwis, t?.link);
  for (const o of rest) push(o.serwis, o.link);
  return out;
}

// Rok budowy jako krótki opis; przyszły rok to nowy budynek przed oddaniem.
export function buildingYear(o, now = new Date()) {
  const y = Number(o?.rokBudowy);
  if (!Number.isInteger(y) || y < 1800 || y > now.getFullYear() + 6) return null;
  return y > now.getFullYear() ? `oddanie ${y}` : `budynek z ${y}`;
}

export function pricePerM2(o) {
  return o.cena > 0 && o.metraz > 0 ? Math.round(o.cena / o.metraz) : null;
}

export const statusOf = (o) => (STATUSES.includes(o.status) ? o.status : "nowa");
export const modeOf = (o) => (o.mode === "kupno" ? "kupno" : "wynajem");

/** Liczba ofert w każdym statusie; duplikaty tego samego mieszkania liczą się raz. */
export function countByStatus(offers, mode) {
  const c = {};
  for (const s of STATUSES) c[s] = groupDuplicates(filterOffers(offers, mode, s)).length;
  c.aktywne = groupDuplicates(filterOffers(offers, mode, "aktywne")).length;
  return c;
}

export function filterOffers(offers, mode, status) {
  return offers.filter((o) => {
    if (modeOf(o) !== mode) return false;
    const s = statusOf(o);
    return status === "aktywne" ? (s === "nowa" || s === "ulubiona") : s === status;
  });
}

export function sortOffers(list, key, mode, now = new Date()) {
  const days = (o) => daysSince(o.dataOgloszenia, now) ?? -1;
  const sorters = {
    newest: (a, b) => String(b.dodano || "").localeCompare(String(a.dodano || "")),
    cheap: (a, b) => totalCost(a, mode) - totalCost(b, mode),
    big: (a, b) => (b.metraz || 0) - (a.metraz || 0),
    long: (a, b) => days(b) - days(a),
    rating: (a, b) => (b.ocena || 0) - (a.ocena || 0)
  };
  return [...list].sort(sorters[key] || sorters.newest);
}

/** Kolejny stan dzielnicy po kliknięciu: obojętne -> chcę -> odrzucam -> obojętne. */
export function nextDistrictState(current) {
  if (current === "want") return "avoid";
  if (current === "avoid") return undefined;
  return "want";
}

/** Dodaje pozycję do listy Czego unikać, pomijając puste i duplikaty (bez względu na wielkość liter). */
export function addAvoid(list, text, auto = false) {
  const t = String(text || "").trim();
  if (!t) return list;
  if (list.some((a) => a.text.trim().toLowerCase() === t.toLowerCase())) return list;
  return [...list, { text: t, auto }];
}

export function buildRejectOpinion(reasons, text) {
  return [[...reasons].join(", "), String(text || "").trim()].filter(Boolean).join(". ");
}

/** Tylko adresy https są bezpieczne jako link. */
export function safeUrl(u) {
  if (typeof u !== "string" || !u.startsWith("https://")) return null;
  try { new URL(u); return u; } catch { return null; }
}

const ID_ALPHABET = "abcdefghijkmnopqrstuvwxyz23456789";
export function randomId(bytes = crypto.getRandomValues(new Uint8Array(16))) {
  return Array.from(bytes, (b) => ID_ALPHABET[b % ID_ALPHABET.length]).join("");
}
export const isValidSpaceId = (id) => typeof id === "string" && /^[a-z0-9]{12,40}$/.test(id);

/**
 * Odczytuje obiekt firebaseConfig z tekstu pliku firebase-config.js, bez wykonywania kodu.
 * Działa z "export const firebaseConfig = {...}", "const firebaseConfig = {...}" (tak podaje Firebase)
 * i z komentarzami, apostrofami albo przecinkiem na końcu. Gdy się nie da, zwraca {} (tryb demo).
 */
export function parseFirebaseConfig(src) {
  if (typeof src !== "string") return {};
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'])\/\/.*$/gm, "$1");
  const at = code.search(/firebaseConfig\s*=\s*\{/);
  if (at < 0) return {};
  const start = code.indexOf("{", at);
  const end = code.indexOf("}", start);
  if (end < 0) return {};
  const out = {};
  const body = code.slice(start + 1, end);
  for (const m of body.matchAll(/["']?([A-Za-z_$][\w$]*)["']?\s*:\s*(?:"([^"]*)"|'([^']*)')/g)) {
    out[m[1]] = m[2] ?? m[3];
  }
  return out;
}

/* ---------- profile ---------- */
export const MAX_PROFILES = 8;

/** Aktywne (nieusunięte) profile w kolejności utworzenia. */
export function activeProfiles(list) {
  return (list || []).filter((p) => !p.archived)
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")) || String(a.id).localeCompare(String(b.id)));
}

/** Wybiera profil: z linku (?p=), potem zapamiętany na tym urządzeniu, potem pierwszy. */
export function pickProfile(list, fromUrl, remembered) {
  const act = activeProfiles(list);
  for (const id of [fromUrl, remembered]) if (id && act.some((p) => p.id === id)) return id;
  return act[0]?.id || null;
}

/** Nazwa nowego profilu: przycięta, niepusta i różna od istniejących (bez względu na wielkość liter). */
export function profileNameError(name, list) {
  const n = String(name || "").trim();
  if (!n) return "Wpisz nazwę profilu";
  if (n.length > 30) return "Nazwa może mieć najwyżej 30 znaków";
  if (activeProfiles(list).some((p) => String(p.name || "").trim().toLowerCase() === n.toLowerCase())) return "Taki profil już jest";
  if (activeProfiles(list).length >= MAX_PROFILES) return `Można mieć najwyżej ${MAX_PROFILES} profili`;
  return null;
}

export const isValidProfileId = (id) => typeof id === "string" && /^[a-z0-9]{8,40}$/.test(id);


/* ---------- harmonogram i wyszukiwanie ---------- */
// Przegląd (GitHub Action z oceną przez Gemini) rusza co 6 godzin o tych porach (czas polski, kilka minut po pełnej).
export const SCHEDULE_HOURS = [7, 13, 19];

/** Zapisana godzina → pora przeglądu, która ją obsłuży (starsze profile mają dowolne godziny 7–22). */
export function slotHour(h) {
  const n = Number(h);
  if (!Number.isFinite(n) || n < 7 || n > 22) return null;
  return SCHEDULE_HOURS.find((x) => x >= n) ?? SCHEDULE_HOURS[SCHEDULE_HOURS.length - 1];
}
export const WEEKDAYS = ["Pn", "Wt", "Śr", "Cz", "Pt", "So", "Nd"]; // 1..7 jak ISO
const TZ = "Europe/Warsaw";

export function defaultSchedule() {
  return { enabled: true, days: [1, 2, 3, 4, 5, 6, 7], hour: 13 };
}

export function normalizeSchedule(s) {
  const d = defaultSchedule();
  if (!s || typeof s !== "object") return d;
  const days = Array.isArray(s.days) ? [...new Set(s.days.map(Number).filter((x) => x >= 1 && x <= 7))].sort() : d.days;
  const hour = slotHour(s.hour) ?? d.hour;
  return { enabled: s.enabled !== false, days, hour };
}

/** Dzień tygodnia (1 = poniedziałek) i godzina w czasie polskim. */
export function warsawParts(date) {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", hour: "numeric", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  const wd = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday) + 1;
  return { weekday: wd, hour: Number(p.hour), date: `${p.year}-${p.month}-${p.day}` };
}

/** Najbliższy termin z harmonogramu (pełna godzina czasu polskiego) albo null. */
export function nextRun(schedule, now = new Date()) {
  const s = normalizeSchedule(schedule);
  if (!s.enabled || !s.days.length) return null;
  const t = new Date(now.getTime());
  t.setUTCMinutes(0, 0, 0);
  for (let i = 0; i < 24 * 8; i++) {
    t.setTime(t.getTime() + 3600e3);
    const p = warsawParts(t);
    if (p.hour === s.hour && s.days.includes(p.weekday)) return { at: new Date(t), weekday: p.weekday, hour: p.hour, date: p.date };
  }
  return null;
}

/** Krótki opis terminu, np. "dziś o 15:00", "jutro o 9:00", "pn 14.12 o 15:00". */
export function describeRun(run, now = new Date()) {
  if (!run) return null;
  const today = warsawParts(now).date;
  const tomorrow = warsawParts(new Date(now.getTime() + 24 * 3600e3)).date;
  const [, m, d] = run.date.split("-");
  const day = run.date === today ? "dziś" : run.date === tomorrow ? "jutro" : `${WEEKDAYS[run.weekday - 1].toLowerCase()} ${d}.${m}`;
  return `${day} o ${run.hour}:00`;
}

const ts = (v) => { const t = Date.parse(v || ""); return Number.isNaN(t) ? 0 : t; };

/**
 * Stan ręcznego wyszukiwania profilu:
 *  "requested" – kliknięto Wyszukaj, przegląd jeszcze nie ruszył,
 *  "running"   – przegląd trwa (zaczął się w ciągu ostatnich 90 minut),
 *  "idle"      – nic nie czeka.
 */
export function searchState(profile, now = new Date()) {
  const done = ts(profile?.lastReviewAt);
  const started = ts(profile?.searchStartedAt);
  const requested = ts(profile?.searchRequestedAt);
  if (started > done && now.getTime() - started < 90 * 60e3) return { kind: "running", since: new Date(started) };
  if (requested > done && requested > started) return { kind: "requested", since: new Date(requested) };
  return { kind: "idle" };
}

/** Czy profil był już kiedykolwiek przeszukany. */
export const everReviewed = (profile) => Boolean(profile?.lastReviewAt || profile?.lastReview);

/* ---------- strategie ---------- */
// Profil może mieć kilka nazwanych strategii, np. "2 pokoje blisko pracy" i "Większe za więcej".
// Każda ma pełne kryteria mieszkania (budżet, pokoje, metraż, dzielnice, balkon, winda...).
// Wspólne dla profilu zostają: tryb (wynajem/kupno), harmonogram, lista Czego unikać, uwagi i limit ofert dziennie.
// Główna strategia to pola kryteriów najwyższego poziomu (id "main"), dodatkowe są w criteria.strategies.
export const MAIN_STRATEGY = "main";
export const MAIN_STRATEGY_NAME = "Główna";
export const MAX_STRATEGIES = 4; // dodatkowe, poza główną
export const STRATEGY_KEYS = ["roomsMin", "areaMin", "districts", "balcony", "elevator", "avoidGroundFloor", "nearMetro", "parking", "rent", "buy"];

function cleanName(n) { return String(n || "").trim().slice(0, 30); }

/** Pola strategii skopiowane z kryteriów (głębokie kopie, żeby edycja jednej nie zmieniała drugiej). */
export function strategyFields(c) {
  const out = {};
  for (const k of STRATEGY_KEYS) out[k] = c[k] && typeof c[k] === "object" ? JSON.parse(JSON.stringify(c[k])) : c[k];
  return out;
}

/** Dodatkowe strategie: uzupełnione o brakujące pola z głównych kryteriów; stare warianty {roomsMin, max} zamienione na strategie. */
export function normalizeStrategies(raw, main) {
  const list = Array.isArray(raw?.strategies) ? raw.strategies : [];
  const out = [];
  const seen = new Set([MAIN_STRATEGY]);
  for (const st of list) {
    if (!st || typeof st !== "object") continue;
    let id = /^[a-z0-9]{4,20}$/.test(st.id) ? st.id : null;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const base = strategyFields(main);
    const s = { ...base, ...strategyFields({ ...base, ...st }), id, name: cleanName(st.name) || `Strategia ${out.length + 2}` };
    s.rent = { ...main.rent, ...(st.rent || {}) }; delete s.rent.variants;
    s.buy = { ...main.buy, ...(st.buy || {}) }; delete s.buy.variants;
    s.districts = { ...(st.districts || {}) };
    out.push(s);
  }
  // przeniesienie starych wariantów (pokoje od N do kwoty X) na strategie
  for (const [key, maxKey] of [["rent", "maxTotal"], ["buy", "maxPrice"]]) {
    for (const v of normalizeVariants(raw?.[key]?.variants)) {
      const id = `w${key[0]}${v.roomsMin}${v.max}`.slice(0, 20);
      if (seen.has(id)) continue;
      seen.add(id);
      const s = { ...strategyFields(main), id, name: `Od ${v.roomsMin} pok. do ${v.max} zł`, roomsMin: v.roomsMin };
      s[key] = { ...s[key], [maxKey]: v.max, exceptionMax: v.max };
      out.push(s);
    }
  }
  return out.slice(0, MAX_STRATEGIES);
}

/** Wszystkie strategie profilu (główna pierwsza): [{id, name, ...pola}]. */
export function strategiesOf(c) {
  if (!c) return [];
  return [{ ...strategyFields(c), id: MAIN_STRATEGY, name: cleanName(c.strategyName) || MAIN_STRATEGY_NAME },
    ...(Array.isArray(c.strategies) ? c.strategies : [])];
}

/** Strategie, do których przegląd przypisał ofertę; stare oferty bez tego pola należą do głównej. */
export function offerStrategies(o, c) {
  const known = new Set(strategiesOf(c).map((s) => s.id));
  const ids = (Array.isArray(o.strategie) ? o.strategie : []).filter((x) => known.has(x));
  return ids.length ? ids : [MAIN_STRATEGY];
}

/** Nowa strategia: kopia kryteriów głównej z nową nazwą. */
export function newStrategy(c, id, name) {
  return { ...strategyFields(c), id, name: cleanName(name) || "Nowa strategia" };
}

/* stare warianty {roomsMin, max}: tylko do przeniesienia na strategie */
export function normalizeVariants(list) {
  return (Array.isArray(list) ? list : [])
    .map((v) => ({ roomsMin: Math.min(6, Math.max(1, Math.round(Number(v?.roomsMin) || 0))), max: Math.round(Number(v?.max) || 0) }))
    .filter((v) => v.max > 0 && Number(v.roomsMin) >= 1);
}

/**
 * Z wklejonego linku (albo samego identyfikatora) robi część adresu "?s=...[&p=...]" albo null.
 * Pozwala otworzyć istniejącą wyszukiwarkę w zainstalowanej aplikacji, która startuje bez linku.
 */
export function parseSpaceLink(text) {
  const t = String(text || "").trim();
  if (!t) return null;
  if (isValidSpaceId(t)) return "?s=" + t;
  let q;
  try { q = new URL(t, "https://x.invalid/").searchParams; } catch { return null; }
  const s = q.get("s"), p = q.get("p");
  if (!isValidSpaceId(s)) return null;
  return "?s=" + s + (isValidProfileId(p) ? "&p=" + p : "");
}

/* ---------- zgłoszenia błędów ---------- */
// nowe → (Claude sprawdza) → w-trakcie (to błąd, naprawa trwa) → naprawione; albo nie-blad (wyjaśnienie w odpowiedzi)
export const REPORT_STATUSES = ["nowe", "w-trakcie", "naprawione", "nie-blad"];
export const REPORT_LABELS = { "nowe": "Czeka na sprawdzenie", "w-trakcie": "Błąd, naprawa w toku", "naprawione": "Naprawione", "nie-blad": "To nie błąd" };
export const REPORT_MAX = 2000;
export const reportStatus = (r) => (REPORT_STATUSES.includes(r?.status) ? r.status : "nowe");

// Gotowy dokument zgłoszenia; zwraca { error } albo { doc }.
export function buildReport({ opis, gdzie, profil, wersja, urzadzenie, ekran, bledy }, now = new Date()) {
  const text = String(opis || "").trim();
  if (text.length < 3) return { error: "Opisz krótko, co się stało." };
  const cut = (s, n) => String(s || "").slice(0, n);
  return {
    doc: {
      opis: cut(text, REPORT_MAX),
      gdzie: cut(gdzie, 40),
      profil: cut(profil, 30),
      wersja: cut(wersja, 20),
      urzadzenie: cut(urzadzenie, 300),
      ekran: cut(ekran, 20),
      bledy: (Array.isArray(bledy) ? bledy : []).slice(-5).map((b) => cut(b, 300)),
      createdAt: now.toISOString(),
      status: "nowe"
    }
  };
}

// Najnowsze najpierw.
export const sortReports = (list) => [...list].sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

/* ---------- nieaktywne profile ---------- */
// Profil, w którym przez INACTIVE_DAYS dni nikt niczego nie zmienił (oceny, statusy, kryteria, „Wyszukaj”),
// dostaje status „nieaktywny” i automatyczne wyszukiwanie dla niego się wstrzymuje.
// Wyłącza się to w Ustawieniach per profil (criteria.pauseInactive = false).
// Ta sama reguła jest w agent/firestore.py (due_reason).
export const INACTIVE_DAYS = 7;
// Bezczynności sprzed wprowadzenia tej funkcji nie liczymy (stare profile nie mają lastActivityAt).
export const INACTIVITY_SINCE = "2026-12-19T00:00:00Z";

/** Ostatnia zmiana w profilu zrobiona przez człowieka (Date). */
export function lastActivity(profile) {
  const t = Math.max(ts(INACTIVITY_SINCE), ts(profile?.lastActivityAt), ts(profile?.criteriaUpdatedAt),
    ts(profile?.searchRequestedAt), ts(profile?.createdAt));
  return new Date(t);
}

export const pausesWhenInactive = (profile) => profile?.criteria?.pauseInactive !== false;

/**
 * Stan aktywności profilu:
 *  { enabled, inactive, idleDays (pełne dni bez zmian), daysLeft (do wstrzymania), last (Date) }
 */
export function activityState(profile, now = new Date()) {
  const last = lastActivity(profile);
  const idleMs = Math.max(0, now.getTime() - last.getTime());
  const idleDays = Math.floor(idleMs / 86400000);
  const enabled = pausesWhenInactive(profile);
  const inactive = enabled && idleMs >= INACTIVE_DAYS * 86400000;
  return { enabled, inactive, idleDays, daysLeft: Math.max(0, INACTIVE_DAYS - idleDays), last };
}

/** Czy zapisać lastActivityAt: nie częściej niż raz na godzinę. */
export const needsActivityTouch = (profile, now = new Date()) =>
  now.getTime() - ts(profile?.lastActivityAt) > 60 * 60e3;

/* ---------- filtry ofert ---------- */
export const EMPTY_FILTERS = { districts: [], maxPrice: null, minArea: null, minRooms: null, balcony: false, privateOnly: false, source: "" };

/** Uporządkowane filtry (z localStorage mogą przyjść śmieci). */
export function normalizeFilters(f) {
  const pos = (v) => { const n = Number(v); return v !== null && v !== "" && isFinite(n) && n > 0 ? n : null; };
  return {
    districts: Array.isArray(f?.districts) ? f.districts.filter((d) => typeof d === "string" && d).slice(0, 30) : [],
    maxPrice: pos(f?.maxPrice), minArea: pos(f?.minArea), minRooms: pos(f?.minRooms),
    balcony: f?.balcony === true, privateOnly: f?.privateOnly === true,
    source: typeof f?.source === "string" ? f.source : ""
  };
}

/** Ile filtrów jest włączonych (do licznika na przycisku). */
export function activeFilterCount(f) {
  const n = normalizeFilters(f);
  return (n.districts.length ? 1 : 0) + (n.maxPrice ? 1 : 0) + (n.minArea ? 1 : 0) + (n.minRooms ? 1 : 0)
    + (n.balcony ? 1 : 0) + (n.privateOnly ? 1 : 0) + (n.source ? 1 : 0);
}

/** Oferty spełniające filtry. Cena: przy wynajmie pełny koszt miesięczny, przy kupnie cena. */
export function applyFilters(offers, f, mode) {
  const n = normalizeFilters(f);
  return offers.filter((o) => {
    if (n.districts.length && !n.districts.includes(o.dzielnica || "")) return false;
    if (n.maxPrice && totalCost(o, mode) > n.maxPrice) return false;
    if (n.minArea && !(Number(o.metraz) >= n.minArea)) return false;
    if (n.minRooms && !(Number(o.pokoje) >= n.minRooms)) return false;
    if (n.balcony && !o.balkon) return false;
    if (n.privateOnly && o.prywatnie !== true) return false;
    if (n.source && String(o.serwis || "").toLowerCase() !== n.source.toLowerCase()) return false;
    return true;
  });
}

/** Wartości do wyboru w filtrach: dzielnice i portale obecne w ofertach, alfabetycznie. */
export function filterOptions(offers) {
  const uniq = (xs) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b, "pl"));
  return { districts: uniq(offers.map((o) => o.dzielnica)), sources: uniq(offers.map((o) => o.serwis)) };
}
