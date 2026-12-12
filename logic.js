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
    buy: { maxPrice: 750000, exceptionMax: 800000, maxPerM2: 0, market: "oba", condition: "do zamieszkania", mortgage: true },
    avoid: [],
    notes: "",
    perDay: 10
  };
}

/** Uzupełnia zapisane kryteria o brakujące pola z domyślnych (np. po dodaniu nowych opcji). */
export function mergeDefaults(c) {
  const d = defaultCriteria(c?.mode);
  return {
    ...d,
    ...(c || {}),
    mode: d.mode,
    districts: { ...(c?.districts || {}) },
    avoid: Array.isArray(c?.avoid) ? c.avoid : [],
    rent: { ...d.rent, ...(c?.rent || {}) },
    buy: { ...d.buy, ...(c?.buy || {}) }
  };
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

/** Koszt do porównań: przy wynajmie najem + czynsz, przy kupnie cena. */
export function totalCost(o, mode) {
  const num = (v) => (typeof v === "number" && isFinite(v) ? v : 0);
  return mode === "kupno" ? num(o.cena) : num(o.cena) + num(o.czynsz);
}

export function pricePerM2(o) {
  return o.cena > 0 && o.metraz > 0 ? Math.round(o.cena / o.metraz) : null;
}

export const statusOf = (o) => (STATUSES.includes(o.status) ? o.status : "nowa");
export const modeOf = (o) => (o.mode === "kupno" ? "kupno" : "wynajem");

export function countByStatus(offers, mode) {
  const c = { nowa: 0, ulubiona: 0, odrzucona: 0, nieaktualna: 0 };
  for (const o of offers) if (modeOf(o) === mode) c[statusOf(o)]++;
  c.aktywne = c.nowa + c.ulubiona;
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
