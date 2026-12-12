import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DISTRICTS, STATUSES, defaultCriteria, mergeDefaults, daysSince, totalCost, pricePerM2, statusOf, modeOf,
  countByStatus, filterOffers, sortOffers, nextDistrictState, addAvoid, buildRejectOpinion, safeUrl,
  randomId, isValidSpaceId, parseFirebaseConfig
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
