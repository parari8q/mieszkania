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
  await assertFails(setDoc(doc(db, "spaces", ID, "profiles", P), { searchHack: true }, { merge: true }));
});
