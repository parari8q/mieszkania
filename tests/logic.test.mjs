import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DISTRICTS, STATUSES, defaultCriteria, mergeDefaults, daysSince, totalCost, pricePerM2, buildingYear, statusOf, modeOf,
  countByStatus, filterOffers, sortOffers, nextDistrictState, addAvoid, buildRejectOpinion, safeUrl,
  randomId, isValidSpaceId, parseFirebaseConfig,
  monthlyCost, priceChange, flagsOf, normStreet, sameFlat, groupDuplicates, otherListings,
  normalizeVariants, parseSpaceLink, strategiesOf, offerStrategies, newStrategy, normalizeStrategies
} from "../logic.js";

const NOW = new Date(2026, 11, 12, 15, 0); // 12.12.2026, czas lokalny

test("domyślne kryteria dla obu trybów", () => {
  assert.equal(defaultCriteria().mode, "wynajem");
  assert.equal(defaultCriteria("kupno").mode, "kupno");
  assert.equal(defaultCriteria("cokolwiek").mode, "wynajem");
  const c = defaultCriteria();
  assert.ok(c.rent.exceptionMax >= c.rent.maxTotal, "wyjątki nie mogą być niższe od budżetu");
  assert.ok(c.buy.exceptionMax >= c.buy.maxPrice);
  assert.deepEqual(c.avoid, []);
});

test("domyślne kryteria nie współdzielą obiektów", () => {
  const a = defaultCriteria(); const b = defaultCriteria();
  a.rent.maxTotal = 1; a.districts.Wola = "want";
  assert.equal(b.rent.maxTotal, 3600);
  assert.deepEqual(b.districts, {});
});

test("mergeDefaults uzupełnia braki i zachowuje zapisane wartości", () => {
  const m = mergeDefaults({ mode: "kupno", rent: { maxTotal: 4000 }, districts: { Wola: "avoid" } });
  assert.equal(m.mode, "kupno");
  assert.equal(m.rent.maxTotal, 4000);
  assert.equal(m.rent.minMonths, 12);
  assert.equal(m.buy.market, "oba");
  assert.equal(m.districts.Wola, "avoid");
  assert.deepEqual(mergeDefaults(null), defaultCriteria());
  assert.deepEqual(mergeDefaults({ avoid: "zły typ" }).avoid, []);
});

test("daysSince liczy pełne dni i odrzuca złe daty", () => {
  assert.equal(daysSince("2026-12-12", NOW), 0);
  assert.equal(daysSince("2026-12-11", NOW), 1);
  assert.equal(daysSince("2026-11-12", NOW), 30);
  assert.equal(daysSince("2026-12-20", NOW), 0, "data z przyszłości daje 0");
  assert.equal(daysSince("", NOW), null);
  assert.equal(daysSince(undefined, NOW), null);
  assert.equal(daysSince("2026-02-30", NOW), null);
  assert.equal(daysSince("12.12.2026", NOW), null);
});

test("daysSince przez zmianę czasu (marzec) nadal daje pełne dni", () => {
  assert.equal(daysSince("2027-03-27", new Date(2027, 2, 30, 12)), 3);
});

test("totalCost i cena za m²", () => {
  assert.equal(totalCost({ cena: 2700, czynsz: 800 }, "wynajem"), 3500);
  assert.equal(totalCost({ cena: 2700 }, "wynajem"), 2700);
  assert.equal(totalCost({ cena: 700000, czynsz: 600 }, "kupno"), 700000);
  assert.equal(totalCost({ cena: "2700", czynsz: null }, "wynajem"), 0, "tekst zamiast liczby nie psuje sumy");
  assert.equal(pricePerM2({ cena: 700000, metraz: 50 }), 14000);
  assert.equal(pricePerM2({ cena: 700000, metraz: 0 }), null);
});

test("status i tryb mają bezpieczne wartości domyślne", () => {
  assert.equal(statusOf({}), "nowa");
  assert.equal(statusOf({ status: "dziwny" }), "nowa");
  assert.equal(statusOf({ status: "ulubiona" }), "ulubiona");
  assert.equal(modeOf({}), "wynajem");
  assert.equal(modeOf({ mode: "kupno" }), "kupno");
});

const OFFERS = [
  { id: "a", mode: "wynajem", status: "nowa", cena: 3000, czynsz: 500, metraz: 40, dodano: "2026-12-10", dataOgloszenia: "2026-12-01", ocena: 2 },
  { id: "b", mode: "wynajem", status: "ulubiona", cena: 2500, czynsz: 700, metraz: 52, dodano: "2026-12-12", dataOgloszenia: "2026-11-01", ocena: 5 },
  { id: "c", mode: "wynajem", status: "odrzucona", cena: 2000, czynsz: 600, metraz: 35, dodano: "2026-12-11" },
  { id: "d", status: "nieaktualna", cena: 2800, metraz: 38, dodano: "2026-12-09" },
  { id: "e", mode: "kupno", status: "nowa", cena: 650000, metraz: 45, dodano: "2026-12-12" }
];

test("liczniki statusów są rozdzielone między tryby", () => {
  assert.deepEqual(countByStatus(OFFERS, "wynajem"), { nowa: 1, ulubiona: 1, odrzucona: 1, nieaktualna: 1, aktywne: 2 });
  assert.deepEqual(countByStatus(OFFERS, "kupno"), { nowa: 1, ulubiona: 0, odrzucona: 0, nieaktualna: 0, aktywne: 1 });
});

test("filtrowanie: aktywne to nowe i ulubione, bez innego trybu", () => {
  assert.deepEqual(filterOffers(OFFERS, "wynajem", "aktywne").map((o) => o.id), ["a", "b"]);
  assert.deepEqual(filterOffers(OFFERS, "wynajem", "nieaktualna").map((o) => o.id), ["d"]);
  assert.deepEqual(filterOffers(OFFERS, "kupno", "nowa").map((o) => o.id), ["e"]);
});

test("sortowanie po każdym kluczu i bez mutacji wejścia", () => {
  const list = OFFERS.slice(0, 3);
  const before = list.map((o) => o.id);
  assert.deepEqual(sortOffers(list, "newest", "wynajem").map((o) => o.id), ["b", "c", "a"]);
  assert.deepEqual(sortOffers(list, "cheap", "wynajem").map((o) => o.id), ["c", "b", "a"]);
  assert.deepEqual(sortOffers(list, "big", "wynajem").map((o) => o.id), ["b", "a", "c"]);
  assert.deepEqual(sortOffers(list, "long", "wynajem", NOW).map((o) => o.id), ["b", "a", "c"]);
  assert.deepEqual(sortOffers(list, "rating", "wynajem").map((o) => o.id), ["b", "a", "c"]);
  assert.deepEqual(sortOffers(list, "nieznany", "wynajem").map((o) => o.id), ["b", "c", "a"]);
  assert.deepEqual(list.map((o) => o.id), before);
});

test("cykl dzielnic wraca do stanu obojętnego", () => {
  let s;
  s = nextDistrictState(s); assert.equal(s, "want");
  s = nextDistrictState(s); assert.equal(s, "avoid");
  s = nextDistrictState(s); assert.equal(s, undefined);
});

test("lista dzielnic: 18 unikalnych dzielnic Warszawy", () => {
  assert.equal(DISTRICTS.length, 18);
  assert.equal(new Set(DISTRICTS).size, 18);
});

test("addAvoid pomija puste i duplikaty, nie mutuje listy", () => {
  const base = [{ text: "Sypialnia przechodnia", auto: false }];
  assert.equal(addAvoid(base, "  "), base);
  assert.equal(addAvoid(base, "sypialnia PRZECHODNIA "), base);
  const next = addAvoid(base, "Ciemne meble", true);
  assert.notEqual(next, base);
  assert.equal(base.length, 1);
  assert.deepEqual(next[1], { text: "Ciemne meble", auto: true });
});

test("opinia przy odrzuceniu łączy powody i komentarz", () => {
  assert.equal(buildRejectOpinion(new Set(["Za drogo", "Mała kuchnia"]), " ciemno "), "Za drogo, Mała kuchnia. ciemno");
  assert.equal(buildRejectOpinion([], ""), "");
  assert.equal(buildRejectOpinion(["Za małe"], ""), "Za małe");
});

test("safeUrl przepuszcza tylko poprawne https", () => {
  assert.equal(safeUrl("https://www.otodom.pl/pl/oferta/x-ID4Endf"), "https://www.otodom.pl/pl/oferta/x-ID4Endf");
  assert.equal(safeUrl("http://example.com"), null);
  assert.equal(safeUrl("javascript:alert(1)"), null);
  assert.equal(safeUrl("https://"), null);
  assert.equal(safeUrl(42), null);
});

test("identyfikatory wyszukiwarek są długie, losowe i poprawne", () => {
  const ids = new Set(Array.from({ length: 500 }, () => randomId()));
  assert.equal(ids.size, 500);
  for (const id of ids) assert.ok(isValidSpaceId(id), id);
  assert.equal(randomId(new Uint8Array([0, 1, 32, 33])), "ab9a");
  assert.ok(!isValidSpaceId("krotki"));
  assert.ok(!isValidSpaceId("ZLE-ZNAKI-1234567"));
  assert.ok(!isValidSpaceId(undefined));
});

test("statusy są kompletne", () => {
  assert.deepEqual(STATUSES, ["nowa", "ulubiona", "odrzucona", "nieaktualna"]);
});

test("konfiguracja Firebase działa z export i bez (tak jak podaje ją konsola Firebase)", () => {
  const body = `{\n  apiKey: "AIzaXYZ",\n  authDomain: "p.firebaseapp.com",\n  projectId: "p",\n  appId: "1:2:web:3"\n};`;
  const want = { apiKey: "AIzaXYZ", authDomain: "p.firebaseapp.com", projectId: "p", appId: "1:2:web:3" };
  assert.deepEqual(parseFirebaseConfig("export const firebaseConfig = " + body), want);
  assert.deepEqual(parseFirebaseConfig("// komentarz\nconst firebaseConfig = " + body), want);
  assert.deepEqual(parseFirebaseConfig("var firebaseConfig=" + body.replace(/"/g, "'")), want);
  assert.deepEqual(parseFirebaseConfig('const firebaseConfig = { "apiKey": "k", projectId: "p", };'), { apiKey: "k", projectId: "p" });
  assert.deepEqual(parseFirebaseConfig("/* stary: firebaseConfig = { apiKey: 'zly' } */ const firebaseConfig = { apiKey: 'dobry' };"), { apiKey: "dobry" });
  assert.deepEqual(parseFirebaseConfig(""), {});
  assert.deepEqual(parseFirebaseConfig("cokolwiek"), {});
  assert.deepEqual(parseFirebaseConfig(null), {});
});

test("prawdziwy plik firebase-config.js z repozytorium daje się odczytać", async () => {
  const { readFileSync } = await import("node:fs");
  const cfg = parseFirebaseConfig(readFileSync(new URL("../firebase-config.js", import.meta.url), "utf8"));
  assert.ok(cfg.apiKey && cfg.projectId, "brak apiKey albo projectId");
});

/* ---------- harmonogram ---------- */
import { normalizeSchedule, nextRun, describeRun, searchState, warsawParts, SCHEDULE_HOURS, everReviewed } from "../logic.js";

test("harmonogram: domyślny w kryteriach i porządkowanie złych danych", () => {
  assert.deepEqual(defaultCriteria().schedule, { enabled: true, days: [1, 2, 3, 4, 5, 6, 7], hour: 13 });
  assert.deepEqual(mergeDefaults({}).schedule.hour, 13);
  assert.deepEqual(normalizeSchedule({ enabled: false, days: [3, 3, 9, "1", 0], hour: 3 }), { enabled: false, days: [1, 3], hour: 13 });
  assert.deepEqual(normalizeSchedule({ days: [], hour: 22 }), { enabled: true, days: [], hour: 19 });
  assert.deepEqual(SCHEDULE_HOURS, [7, 13, 19]);
});

test("harmonogram: starsze godziny trafiają na najbliższą późniejszą porę przeglądu", () => {
  assert.deepEqual([7, 8, 13, 15, 19, 20, 22].map((h) => normalizeSchedule({ hour: h }).hour), [7, 13, 13, 19, 19, 19, 19]);
});

test("harmonogram: czas polski także zimą i latem", () => {
  assert.deepEqual(warsawParts(new Date("2026-12-12T11:50:00Z")), { weekday: 6, hour: 12, date: "2026-12-12" }); // UTC+1
  assert.deepEqual(warsawParts(new Date("2027-07-05T13:00:00Z")), { weekday: 1, hour: 15, date: "2027-07-05" }); // UTC+2
});

test("harmonogram: najbliższy termin i jego opis", () => {
  const sat = new Date("2026-12-12T11:50:00Z"); // sobota 12:50 w Warszawie
  const all = [1, 2, 3, 4, 5, 6, 7];
  assert.equal(describeRun(nextRun({ hour: 19, days: all }, sat), sat), "dziś o 19:00");
  assert.equal(describeRun(nextRun({ hour: 7, days: all }, sat), sat), "jutro o 7:00");
  assert.equal(describeRun(nextRun({ hour: 13, days: [1] }, sat), sat), "pn 14.12 o 13:00");
  assert.equal(describeRun(nextRun({ hour: 7, days: [6] }, sat), sat), "so 19.12 o 7:00");
  assert.equal(nextRun({ hour: 15, days: all }, sat).at.toISOString(), "2026-12-12T18:00:00.000Z");
  assert.equal(nextRun({ enabled: false, hour: 15, days: all }, sat), null);
  assert.equal(nextRun({ hour: 15, days: [] }, sat), null);
  assert.equal(describeRun(null), null);
});

test("stan wyszukiwania: zlecone, trwa, zakończone, zawieszone", () => {
  const now = new Date("2026-12-12T12:00:00Z");
  assert.equal(searchState({}, now).kind, "idle");
  assert.equal(searchState({ searchRequestedAt: "2026-12-12T11:50:00Z" }, now).kind, "requested");
  assert.equal(searchState({ searchRequestedAt: "2026-12-12T11:50:00Z", searchStartedAt: "2026-12-12T11:55:00Z" }, now).kind, "running");
  assert.equal(searchState({ searchRequestedAt: "2026-12-12T11:50:00Z", searchStartedAt: "2026-12-12T11:55:00Z", lastReviewAt: "2026-12-12T11:59:00Z" }, now).kind, "idle");
  // przegląd zaczął się 3 godziny temu i nie skończył: nie pokazujemy wiecznego "trwa"
  assert.equal(searchState({ searchStartedAt: "2026-12-12T09:00:00Z" }, now).kind, "idle");
  // nowe kliknięcie po zakończonym przeglądzie
  assert.equal(searchState({ lastReviewAt: "2026-12-12T10:00:00Z", searchRequestedAt: "2026-12-12T11:00:00Z" }, now).kind, "requested");
  assert.equal(searchState({ searchRequestedAt: "zła data" }, now).kind, "idle");
  assert.ok(everReviewed({ lastReview: "2026-12-11T15:00" }) && !everReviewed({}));
});

test("kupno: nowe w stanie deweloperskim domyślnie dopuszczone, zapisana wartość zostaje", () => {
  assert.equal(defaultCriteria("kupno").buy.developer, true);
  assert.equal(mergeDefaults({ mode: "kupno", buy: { maxPrice: 1 } }).buy.developer, true);
  assert.equal(mergeDefaults({ mode: "kupno", buy: { developer: false } }).buy.developer, false);
});

/* ---------- pełny koszt, historia ceny, flagi, duplikaty ---------- */
test("pełny koszt miesięczny: najem + czynsz + media w jednej liczbie", () => {
  const c = monthlyCost({ cena: 2700, czynsz: 800, media: 200 });
  assert.equal(c.total, 3700);
  assert.equal(c.known, true);
  assert.deepEqual(c.parts.map((p) => p.label), ["najem", "czynsz", "media"]);
  assert.equal(c.parts[2].estimate, true);
  assert.equal(totalCost({ cena: 2700, czynsz: 800, media: 200 }, "wynajem"), 3700, "sortowanie po pełnym koszcie");
  assert.equal(totalCost({ cena: 700000, czynsz: 600, media: 300 }, "kupno"), 700000);
  const incl = monthlyCost({ cena: 3500, czynsz: 0, media: 0 });
  assert.equal(incl.total, 3500); assert.equal(incl.known, true); assert.equal(incl.parts.length, 1);
  assert.equal(monthlyCost({ cena: 3000, czynsz: 500 }).known, false, "stare oferty bez szacunku mediów");
  assert.equal(monthlyCost({ cena: "x", media: "200" }).total, 0);
});

test("czynsz nieznany jest pokazywany jako brak, a nie jako wliczony", () => {
  assert.equal(monthlyCost({ cena: 2700, czynsz: 800, media: 200 }).rentUnknown, false);
  assert.equal(monthlyCost({ cena: 3000, media: 400 }).rentUnknown, true, "brak pola czynsz");
  assert.equal(monthlyCost({ cena: 3000, czynsz: 0, media: 400 }).rentUnknown, true, "0 bez potwierdzenia");
  assert.equal(monthlyCost({ cena: 3000, czynsz: 0, czynszWliczony: true, media: 200 }).rentUnknown, false);
  assert.equal(monthlyCost({ cena: 3500, czynsz: 0, media: 0 }).rentUnknown, false, "media 0 = wszystko wliczone");
});

test("historia ceny tylko z zapisanych obserwacji", () => {
  assert.equal(priceChange({ cena: 3000 }), null);
  assert.equal(priceChange({ cena: 3000, historiaCen: [{ data: "2026-12-01", cena: 3000 }] }), null);
  const ch = priceChange({ cena: 2800, historiaCen: [{ data: "2026-12-01", cena: 3000 }, { data: "2026-12-08", cena: 2800 }] });
  assert.deepEqual([ch.first, ch.last, ch.diff, ch.since], [3000, 2800, -200, "2026-12-01"]);
  assert.equal(priceChange({ cena: 3100, historiaCen: [{ cena: 3000 }, { cena: 3100 }] }).diff, 100);
  assert.equal(priceChange({ cena: 3000, historiaCen: [{ cena: 3200 }, { cena: 3000 }, { cena: 3000 }] }).diff, -200);
  assert.equal(priceChange({ cena: 3000, historiaCen: [{ cena: 3000 }, { cena: 3200 }, { cena: 3000 }] }), null, "powrót do ceny wyjściowej to brak zmiany");
  assert.equal(priceChange({ cena: 3000, historiaCen: "zepsute" }), null);
});

test("czerwone flagi: tylko niepuste teksty, najwyżej 3", () => {
  assert.deepEqual(flagsOf({}), []);
  assert.deepEqual(flagsOf({ flagi: [" Za tanio o 30% ", "", 5, null, "b", "c", "d"] }), ["Za tanio o 30%", "b", "c"]);
  assert.deepEqual(flagsOf({ flagi: "tekst" }), []);
});

test("ulica do porównań", () => {
  assert.equal(normStreet("ul. Łódzka 12 (Targówek), Bródno"), "lodzka 12");
  assert.equal(normStreet("Al. Jerozolimskie"), "jerozolimskie");
  assert.equal(normStreet(null), "");
});

test("to samo mieszkanie z dwóch portali", () => {
  const a = { id: "otodom-1", mode: "wynajem", ulica: "ul. Grochowska 12", metraz: 48, pokoje: 2, pietro: 3, cena: 3000 };
  const b = { id: "olx-1", mode: "wynajem", ulica: "Grochowska", metraz: 48.5, pokoje: 2, cena: 3100 };
  assert.ok(sameFlat(a, b));
  assert.ok(!sameFlat(a, a), "oferta nie jest swoim duplikatem");
  assert.ok(!sameFlat(a, { ...b, ulica: "Grochowska 14" }), "inny numer budynku");
  assert.ok(!sameFlat(a, { ...b, metraz: 50 }), "inny metraż");
  assert.ok(!sameFlat(a, { ...b, pokoje: 3 }), "inne pokoje");
  assert.ok(!sameFlat(a, { ...b, pietro: 4 }), "inne piętro");
  assert.ok(!sameFlat(a, { ...b, cena: 3300 }), "cena różna o ponad 5%");
  assert.ok(!sameFlat(a, { ...b, mode: "kupno" }), "inny tryb");
  assert.ok(!sameFlat({ ...a, ulica: "" }, { ...b, ulica: "" }), "bez ulicy nie zgadujemy");
});

test("grupowanie duplikatów i linki do innych ogłoszeń", () => {
  const a = { id: "a", mode: "wynajem", ulica: "Grochowska 12", metraz: 48, pokoje: 2, cena: 3000, serwis: "Otodom", link: "https://otodom.pl/a",
    takzeNa: [{ serwis: "Gratka", link: "https://gratka.pl/g" }, { serwis: "X", link: "javascript:alert(1)" }] };
  const b = { id: "b", mode: "wynajem", ulica: "Grochowska", metraz: 48, pokoje: 2, cena: 2950, serwis: "OLX", link: "https://olx.pl/b" };
  const c = { id: "c", mode: "wynajem", ulica: "Wolska", metraz: 48, pokoje: 2, cena: 3000, serwis: "OLX", link: "https://olx.pl/c" };
  const g = groupDuplicates([a, c, b]);
  assert.deepEqual(g.map((x) => x.map((o) => o.id)), [["a", "b"], ["c"]]);
  assert.deepEqual(otherListings(g[0]), [{ serwis: "Gratka", link: "https://gratka.pl/g" }, { serwis: "OLX", link: "https://olx.pl/b" }]);
  assert.deepEqual(otherListings([{ ...b, takzeNa: [{ serwis: "OLX", link: "https://olx.pl/b" }] }]), [], "bez powtórzenia własnego linku");
  const counts = countByStatus([a, b, c], "wynajem");
  assert.equal(counts.nowa, 2, "duplikat liczy się raz");
  assert.equal(counts.aktywne, 2);
});

test("strategie: główna i dodatkowe z pełnymi kryteriami", () => {
  const c = mergeDefaults({ mode: "wynajem", roomsMin: 2, districts: { Wola: "want" }, rent: { maxTotal: 3600 },
    strategies: [{ id: "duze1234", name: " Większe ", roomsMin: 3, rent: { maxTotal: 4500 }, districts: { Mokotów: "avoid" } },
      { id: "duze1234", name: "duplikat" }, { id: "ZŁE", name: "x" }, null] });
  const all = strategiesOf(c);
  assert.deepEqual(all.map((x) => [x.id, x.name]), [["main", "Główna"], ["duze1234", "Większe"]]);
  const big = all[1];
  assert.equal(big.roomsMin, 3);
  assert.equal(big.rent.maxTotal, 4500);
  assert.equal(big.rent.minMonths, 12, "brakujące pola z kryteriów głównych");
  assert.equal(big.areaMin, c.areaMin);
  assert.deepEqual(big.districts, { Mokotów: "avoid" });
  assert.equal(mergeDefaults({ strategyName: "  Blisko pracy " }).strategyName, "Blisko pracy");
});

test("strategie: kopia nie dzieli obiektów z główną", () => {
  const c = mergeDefaults({ districts: { Wola: "want" } });
  const st = newStrategy(c, "abcd1234", "Druga");
  st.rent.maxTotal = 9999; st.districts.Wola = "avoid";
  assert.equal(c.rent.maxTotal, 3600);
  assert.equal(c.districts.Wola, "want");
});

test("strategie: stare warianty zamieniają się w strategie", () => {
  assert.deepEqual(normalizeVariants([{ roomsMin: 3, max: 4500 }, { roomsMin: 2, max: 0 }, null]), [{ roomsMin: 3, max: 4500 }]);
  const c = mergeDefaults({ mode: "wynajem", roomsMin: 2, rent: { maxTotal: 3600, variants: [{ roomsMin: 3, max: 4500 }] } });
  assert.equal(c.rent.variants, undefined);
  assert.deepEqual(c.strategies.map((x) => [x.id, x.name, x.roomsMin, x.rent.maxTotal]), [["wr34500", "Od 3 pok. do 4500 zł", 3, 4500]]);
  assert.equal(normalizeStrategies({ strategies: Array.from({ length: 9 }, (_, i) => ({ id: "strat" + i })) }, c).length, 4, "najwyżej 4 dodatkowe");
});

test("oferta należy do strategii z pola strategie, a bez niego do głównej", () => {
  const c = mergeDefaults({ strategies: [{ id: "duze1234", name: "Większe" }] });
  assert.deepEqual(offerStrategies({}, c), ["main"]);
  assert.deepEqual(offerStrategies({ strategie: ["duze1234"] }, c), ["duze1234"]);
  assert.deepEqual(offerStrategies({ strategie: ["main", "duze1234", "usunieta"] }, c), ["main", "duze1234"]);
  assert.deepEqual(offerStrategies({ strategie: ["usunieta"] }, c), ["main"], "usunięta strategia: oferta wraca do głównej");
});

test("link do istniejącej wyszukiwarki", () => {
  assert.equal(parseSpaceLink("https://parari8q.github.io/mieszkania/?s=abcdefghijkm2345"), "?s=abcdefghijkm2345");
  assert.equal(parseSpaceLink(" https://x.pl/m/?s=abcdefghijkm2345&p=profil1234 "), "?s=abcdefghijkm2345&p=profil1234");
  assert.equal(parseSpaceLink("?s=abcdefghijkm2345&p=ZŁY"), "?s=abcdefghijkm2345", "zły profil pomijamy");
  assert.equal(parseSpaceLink("abcdefghijkm2345"), "?s=abcdefghijkm2345", "sam identyfikator");
  for (const bad of ["", "https://x.pl/", "?s=krotki", "javascript:alert(1)", null]) assert.equal(parseSpaceLink(bad), null);
});

test("zgłoszenie błędu: walidacja, przycięcie pól, status nowe", async () => {
  const { buildReport, sortReports, reportStatus, REPORT_MAX } = await import("../logic.js");
  assert.ok(buildReport({ opis: "  a " }).error);
  const now = new Date("2026-12-15T20:00:00Z");
  const { doc } = buildReport({ opis: " x".repeat(3000), gdzie: "Oferty", bledy: ["1", "2", "3", "4", "5", "6", "y".repeat(500)] }, now);
  assert.equal(doc.status, "nowe");
  assert.equal(doc.createdAt, "2026-12-15T20:00:00.000Z");
  assert.ok(doc.opis.length <= REPORT_MAX);
  assert.equal(doc.bledy.length, 5);
  assert.equal(doc.bledy[4].length, 300);
  assert.deepEqual(sortReports([{ createdAt: "2026-01-01" }, { createdAt: "2026-02-01" }]).map((r) => r.createdAt), ["2026-02-01", "2026-01-01"]);
  assert.equal(reportStatus({ status: "dziwny" }), "nowe");
  assert.equal(reportStatus({ status: "naprawione" }), "naprawione");
});

test("buildingYear opisuje rok budowy i odrzuca nierealne wartości", () => {
  assert.equal(buildingYear({ rokBudowy: 1975 }, NOW), "budynek z 1975");
  assert.equal(buildingYear({ rokBudowy: 2026 }, NOW), "budynek z 2026");
  assert.equal(buildingYear({ rokBudowy: 2027 }, NOW), "oddanie 2027");
  assert.equal(buildingYear({ rokBudowy: "1936" }, NOW), "budynek z 1936");
  for (const bad of [undefined, null, 0, "", "lata 70.", 1500, 2099, 1975.5]) assert.equal(buildingYear({ rokBudowy: bad }, NOW), null);
});

/* ---------- nieaktywne profile ---------- */
import { activityState, lastActivity, needsActivityTouch, INACTIVE_DAYS, INACTIVITY_SINCE } from "../logic.js";

test("profil bez zmian przez 7 dni jest nieaktywny", () => {
  const p = { lastActivityAt: "2027-01-01T10:00:00Z", criteria: {} };
  assert.equal(INACTIVE_DAYS, 7);
  let a = activityState(p, new Date("2027-01-06T10:00:00Z"));
  assert.deepEqual([a.inactive, a.idleDays, a.daysLeft], [false, 5, 2]);
  a = activityState(p, new Date("2027-01-08T10:00:00Z"));
  assert.deepEqual([a.inactive, a.idleDays], [true, 7]);
  // dowolna zmiana człowieka odnawia aktywność
  assert.equal(activityState({ ...p, criteriaUpdatedAt: "2027-01-07T10:00:00Z" }, new Date("2027-01-08T10:00:00Z")).inactive, false);
  assert.equal(activityState({ ...p, searchRequestedAt: "2027-01-07T10:00:00Z" }, new Date("2027-01-08T10:00:00Z")).inactive, false);
  // przegląd (lastReviewAt) się nie liczy
  assert.equal(activityState({ ...p, lastReviewAt: "2027-01-07T10:00:00Z" }, new Date("2027-01-08T10:00:00Z")).inactive, true);
});

test("wstrzymywanie można wyłączyć, a stare profile liczą się od wprowadzenia funkcji", () => {
  const off = { lastActivityAt: "2027-01-01T10:00:00Z", criteria: { pauseInactive: false } };
  const a = activityState(off, new Date("2027-03-01T10:00:00Z"));
  assert.equal(a.enabled, false); assert.equal(a.inactive, false);
  assert.equal(lastActivity({ createdAt: "2026-10-01T10:00:00Z" }).toISOString(), new Date(INACTIVITY_SINCE).toISOString());
  assert.equal(activityState({}, new Date("2026-12-25T10:00:00Z")).inactive, false);
});

test("aktywność zapisujemy najwyżej raz na godzinę", () => {
  const now = new Date("2027-01-01T12:00:00Z");
  assert.equal(needsActivityTouch({}, now), true);
  assert.equal(needsActivityTouch({ lastActivityAt: "2027-01-01T11:30:00Z" }, now), false);
  assert.equal(needsActivityTouch({ lastActivityAt: "2027-01-01T10:30:00Z" }, now), true);
});

/* ---------- filtry ofert ---------- */
import { applyFilters, normalizeFilters, activeFilterCount, filterOptions, EMPTY_FILTERS } from "../logic.js";

const F_OFFERS = [
  { id: "a", dzielnica: "Mokotów", cena: 3000, czynsz: 600, media: 200, metraz: 45, pokoje: 2, balkon: true, prywatnie: true, serwis: "OLX" },
  { id: "b", dzielnica: "Wola", cena: 2800, czynsz: 500, media: 0, metraz: 38, pokoje: 2, balkon: false, prywatnie: false, serwis: "Otodom" },
  { id: "c", dzielnica: "Ochota", cena: 3400, czynsz: 700, metraz: 55, pokoje: 3, balkon: true, serwis: "Otodom" }
];
const ids = (xs) => xs.map((o) => o.id);

test("filtry: każdy z osobna i razem", () => {
  assert.deepEqual(ids(applyFilters(F_OFFERS, EMPTY_FILTERS, "wynajem")), ["a", "b", "c"]);
  assert.deepEqual(ids(applyFilters(F_OFFERS, { maxPrice: 3500 }, "wynajem")), ["b"]); // pełny koszt: 3800, 3300, 4100
  assert.deepEqual(ids(applyFilters(F_OFFERS, { maxPrice: 3000 }, "kupno")), ["a", "b"]);
  assert.deepEqual(ids(applyFilters(F_OFFERS, { minArea: 40 }, "wynajem")), ["a", "c"]);
  assert.deepEqual(ids(applyFilters(F_OFFERS, { minRooms: 3 }, "wynajem")), ["c"]);
  assert.deepEqual(ids(applyFilters(F_OFFERS, { districts: ["Wola", "Ochota"] }, "wynajem")), ["b", "c"]);
  assert.deepEqual(ids(applyFilters(F_OFFERS, { balcony: true, privateOnly: true }, "wynajem")), ["a"]);
  assert.deepEqual(ids(applyFilters(F_OFFERS, { source: "otodom" }, "wynajem")), ["b", "c"]);
  assert.deepEqual(ids(applyFilters(F_OFFERS, { source: "Otodom", balcony: true, minRooms: 2 }, "wynajem")), ["c"]);
});

test("filtry: porządkowanie śmieci i licznik", () => {
  assert.deepEqual(normalizeFilters(null), EMPTY_FILTERS);
  const n = normalizeFilters({ maxPrice: "abc", minArea: "-5", minRooms: "2", districts: ["Wola", 7, ""], balcony: "tak" });
  assert.deepEqual([n.maxPrice, n.minArea, n.minRooms, n.districts, n.balcony], [null, null, 2, ["Wola"], false]);
  assert.equal(activeFilterCount(EMPTY_FILTERS), 0);
  assert.equal(activeFilterCount({ maxPrice: 3000, districts: ["Wola", "Ochota"], privateOnly: true }), 3);
  assert.deepEqual(filterOptions(F_OFFERS), { districts: ["Mokotów", "Ochota", "Wola"], sources: ["OLX", "Otodom"] });
});
