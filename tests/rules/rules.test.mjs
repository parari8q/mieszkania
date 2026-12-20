// Testy reguł Firestore na emulatorze: npm run test:rules (potrzebna Java).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs } from "firebase/firestore";

const ID = "abcdefghijkmnopq";
let env, db;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-mieszkania",
    firestore: { rules: readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8"), host: "127.0.0.1", port: 8080 }
  });
  db = env.unauthenticatedContext().firestore();
});
after(async () => { await env?.cleanup(); });

const space = { name: "Test", criteria: { mode: "wynajem" }, createdAt: "2026-12-12" };

test("utworzenie i odczyt wyszukiwarki z długim identyfikatorem", async () => {
  await assertSucceeds(setDoc(doc(db, "spaces", ID), space));
  await assertSucceeds(getDoc(doc(db, "spaces", ID)));
});

test("krótki identyfikator jest odrzucany", async () => {
  await assertFails(setDoc(doc(db, "spaces", "krotki"), space));
  await assertFails(getDoc(doc(db, "spaces", "krotki")));
});

test("nie da się pobrać listy wszystkich wyszukiwarek", async () => {
  await assertFails(getDocs(collection(db, "spaces")));
});

test("nieznane pola w dokumencie wyszukiwarki są odrzucane", async () => {
  await assertFails(setDoc(doc(db, "spaces", ID), { ...space, admin: true }));
  await assertSucceeds(setDoc(doc(db, "spaces", ID), { lastReview: "2026-12-12T15:00", criteriaUpdatedAt: "x" }, { merge: true }));
});

test("wyszukiwarki nie da się usunąć", async () => {
  await assertFails(deleteDoc(doc(db, "spaces", ID)));
});

test("oferty: dodanie, lista, zmiana statusu, bez usuwania", async () => {
  const o = doc(db, "spaces", ID, "offers", "otodom-ID1");
  await assertSucceeds(setDoc(o, { status: "nowa", cena: 2700 }));
  await assertSucceeds(getDocs(collection(db, "spaces", ID, "offers")));
  await assertSucceeds(updateDoc(o, { status: "odrzucona", opinia: "Za drogo" }));
  await assertFails(deleteDoc(o));
});

test("oferta z ogromną liczbą pól jest odrzucana", async () => {
  const big = Object.fromEntries(Array.from({ length: 80 }, (_, i) => ["p" + i, i]));
  await assertFails(setDoc(doc(db, "spaces", ID, "offers", "olx-X"), big));
});

const P = "profil123456";
const profile = { name: "Ania", criteria: { mode: "wynajem" }, createdAt: "2026-12-12" };

test("profile: utworzenie, lista, zmiana kryteriów i archiwizacja", async () => {
  await assertSucceeds(setDoc(doc(db, "spaces", ID), space));
  await assertSucceeds(setDoc(doc(db, "spaces", ID, "profiles", P), profile));
  await assertSucceeds(getDocs(collection(db, "spaces", ID, "profiles")));
  await assertSucceeds(setDoc(doc(db, "spaces", ID, "profiles", P), { criteria: { mode: "kupno" }, criteriaUpdatedAt: "x", lastReview: "y" }, { merge: true }));
  await assertSucceeds(updateDoc(doc(db, "spaces", ID, "profiles", P), { archived: true }));
  await assertFails(deleteDoc(doc(db, "spaces", ID, "profiles", P)));
});

test("profile: obce pola, krótki identyfikator i za długa nazwa są odrzucane", async () => {
  await assertFails(setDoc(doc(db, "spaces", ID, "profiles", "p2profil0001"), { ...profile, admin: true }));
  await assertFails(setDoc(doc(db, "spaces", ID, "profiles", "krotki"), profile));
  await assertFails(setDoc(doc(db, "spaces", ID, "profiles", "p3profil0001"), { ...profile, name: "x".repeat(31) }));
  await assertFails(setDoc(doc(db, "spaces", ID, "profiles", "p4profil0001"), { ...profile, name: 5 }));
});

test("profile: oferty profilu dodaje się i ocenia, nie da się ich usunąć", async () => {
  const o = doc(db, "spaces", ID, "profiles", P, "offers", "olx-ID1");
  await assertSucceeds(setDoc(o, { status: "nowa", cena: 3000 }));
  await assertSucceeds(getDocs(collection(db, "spaces", ID, "profiles", P, "offers")));
  await assertSucceeds(updateDoc(o, { status: "ulubiona", ocena: 5 }));
  await assertFails(deleteDoc(o));
});

test("profile wyszukiwarki z krótkim identyfikatorem są niedostępne", async () => {
  await assertFails(getDocs(collection(db, "spaces", "krotki", "profiles")));
});

test("profile: przycisk Wyszukaj i pola przeglądu są dozwolone", async () => {
  await assertSucceeds(setDoc(doc(db, "spaces", ID, "profiles", P), { searchRequestedAt: "2026-12-12T11:50:00Z" }, { merge: true }));
  await assertSucceeds(setDoc(doc(db, "spaces", ID, "profiles", P), { searchStartedAt: "x", lastReviewAt: "y", lastReview: "z", lastReviewNote: "Przejrzano 10 ofert" }, { merge: true }));
  await assertSucceeds(setDoc(doc(db, "spaces", ID, "profiles", P), { lastActivityAt: "2026-12-19T12:00:00Z" }, { merge: true }));
  await assertFails(setDoc(doc(db, "spaces", ID, "profiles", P), { searchHack: true }, { merge: true }));
});

test("zgłoszenia błędów: tworzenie tylko jako nowe, zmiana statusu, bez obcych pól i usuwania", async () => {
  await setDoc(doc(db, "spaces", ID), space);
  const r = doc(db, "spaces", ID, "reports", "zgloszenie01");
  const base = { opis: "Nie działa zapis", gdzie: "Kryteria", createdAt: "2026-12-15T20:00:00Z", bledy: [], status: "nowe" };
  await assertFails(setDoc(doc(db, "spaces", ID, "reports", "zgloszenie02"), { ...base, status: "naprawione" }));
  await assertFails(setDoc(doc(db, "spaces", ID, "reports", "zgloszenie03"), { ...base, admin: true }));
  await assertFails(setDoc(doc(db, "spaces", ID, "reports", "zgloszenie04"), { ...base, opis: "x".repeat(2001) }));
  await assertFails(setDoc(doc(db, "spaces", ID, "reports", "krotki"), base));
  await assertSucceeds(setDoc(r, base));
  await assertSucceeds(getDocs(collection(db, "spaces", ID, "reports")));
  await assertSucceeds(updateDoc(r, { status: "nie-blad", odpowiedz: "Tak działa.", sprawdzono: "2026-12-15T21:00:00Z" }));
  await assertFails(updateDoc(r, { status: "zamkniete" }));
  await assertFails(deleteDoc(r));
});

test("zgłoszenia innych aplikacji: tworzenie, lista, odpowiedź", async () => {
  const r = { opis: "Nakładka nie działa", gdzie: "Nakładka", status: "nowe", createdAt: "2026-12-15" };
  await assertSucceeds(setDoc(doc(db, "apps", "poe-crafting", "reports", "zgloszenie1"), r));
  await assertSucceeds(getDocs(collection(db, "apps", "poe-crafting", "reports")));
  await assertSucceeds(updateDoc(doc(db, "apps", "poe-crafting", "reports", "zgloszenie1"), { status: "nie-blad", odpowiedz: "To działa tak…" }));
  await assertFails(updateDoc(doc(db, "apps", "poe-crafting", "reports", "zgloszenie1"), { opis: "podmienione" }));
  await assertFails(updateDoc(doc(db, "apps", "poe-crafting", "reports", "zgloszenie1"), { status: "usuniete" }));
  await assertFails(deleteDoc(doc(db, "apps", "poe-crafting", "reports", "zgloszenie1")));
  // dashboard smarthome wysyla pelny zestaw pol
  const sh = { opis: "Nie mogę zmienić nazwy kategorii", gdzie: "Zadania · Dom", strona: "/SmartHome/dashboard.html", wersja: "2026122001",
    urzadzenie: "Mozilla/5.0", ekran: "412x915", bledy: ["12:00:00 TypeError"], createdAt: "2026-12-20T12:00:00Z", status: "nowe" };
  await assertSucceeds(setDoc(doc(db, "apps", "smarthome", "reports", "zgloszenie5"), sh));
  await assertSucceeds(getDocs(collection(db, "apps", "smarthome", "reports")));
  await assertSucceeds(updateDoc(doc(db, "apps", "smarthome", "reports", "zgloszenie5"), { status: "naprawione", odpowiedz: "Poprawione." }));
});

test("zgłoszenia innych aplikacji: nieznana aplikacja, zły status, obce pola", async () => {
  const r = { opis: "Coś", status: "nowe" };
  await assertFails(setDoc(doc(db, "apps", "obca", "reports", "zgloszenie2"), { ...r, opis: "Coś nie tak" }));
  await assertFails(getDocs(collection(db, "apps", "obca", "reports")));
  await assertFails(setDoc(doc(db, "apps", "poe-crafting", "reports", "zgloszenie3"), { opis: "Coś nie tak", status: "naprawione" }));
  await assertFails(setDoc(doc(db, "apps", "poe-crafting", "reports", "zgloszenie4"), { opis: "Coś nie tak", status: "nowe", admin: true }));
  await assertFails(getDocs(collection(db, "apps")));
});
