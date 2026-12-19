// Warstwa danych: Firestore, a bez konfiguracji tryb demo w localStorage.
//
// Układ danych:
//   spaces/{spaceId}                                  { name, createdAt }
//   spaces/{spaceId}/profiles/{profileId}             { name, criteria, createdAt, criteriaUpdatedAt, lastReview, archived, lastActivityAt }
//   spaces/{spaceId}/profiles/{profileId}/offers/{id} oferta
import { parseFirebaseConfig } from "./logic.js?v=2026121901";

// Konfigurację czytamy jako tekst, więc działa z "export const" i bez "export" (tak ją podaje Firebase).
async function loadConfig() {
  try {
    const res = await fetch(new URL("./firebase-config.js", import.meta.url), { cache: "no-cache" });
    return res.ok ? parseFirebaseConfig(await res.text()) : {};
  } catch { return {}; }
}
export const firebaseConfig = await loadConfig();

export const DEMO = !firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("WKLEJ");

let fs = null; // { db, api }

async function firestore() {
  if (fs) return fs;
  const appMod = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js");
  const api = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js");
  const app = appMod.initializeApp(firebaseConfig);
  fs = { db: api.getFirestore(app), api };
  return fs;
}

/* ---------- tryb demo ---------- */
const LS_KEY = "mieszkania-demo-v2";
const listeners = new Set();
function demoLoad() {
  try { return JSON.parse(localStorage.getItem(LS_KEY)) || { spaces: {} }; }
  catch { return { spaces: {} }; }
}
function demoSave(data) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(data)); } catch { /* brak miejsca lub blokada */ }
  listeners.forEach((fn) => fn());
}
function demoListen(fire) {
  listeners.add(fire); fire();
  return () => listeners.delete(fire);
}

/* ---------- wyszukiwarka ---------- */
export async function createSpace(id, doc, profile) {
  if (DEMO) {
    const data = demoLoad();
    const offers = {};
    (profile.starterOffers || []).forEach((o) => { offers[o.id] = o; });
    data.spaces[id] = { doc, profiles: { [profile.id]: { doc: profile.doc, offers } } };
    demoSave(data);
    return;
  }
  const { db, api } = await firestore();
  await api.setDoc(api.doc(db, "spaces", id), doc);
  await api.setDoc(api.doc(db, "spaces", id, "profiles", profile.id), profile.doc);
}

export async function saveSpace(id, patch) {
  if (DEMO) {
    const data = demoLoad();
    data.spaces[id].doc = { ...data.spaces[id].doc, ...patch };
    demoSave(data);
    return;
  }
  const { db, api } = await firestore();
  await api.setDoc(api.doc(db, "spaces", id), patch, { merge: true });
}

export function watchSpace(id, cb, onError) {
  if (DEMO) return demoListen(() => cb(demoLoad().spaces[id]?.doc || null));
  let unsub = () => {};
  firestore().then(({ db, api }) => {
    unsub = api.onSnapshot(api.doc(db, "spaces", id), (s) => cb(s.exists() ? s.data() : null), onError);
  }).catch(onError);
  return () => unsub();
}

/* ---------- profile ---------- */
export function watchProfiles(spaceId, cb, onError) {
  if (DEMO) {
    return demoListen(() => {
      const ps = demoLoad().spaces[spaceId]?.profiles || {};
      cb(Object.entries(ps).map(([id, p]) => ({ id, ...p.doc })));
    });
  }
  let unsub = () => {};
  firestore().then(({ db, api }) => {
    unsub = api.onSnapshot(api.collection(db, "spaces", spaceId, "profiles"),
      (qs) => cb(qs.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
  }).catch(onError);
  return () => unsub();
}

export async function createProfile(spaceId, profileId, doc) {
  if (DEMO) {
    const data = demoLoad();
    data.spaces[spaceId].profiles[profileId] = { doc, offers: {} };
    demoSave(data);
    return;
  }
  const { db, api } = await firestore();
  await api.setDoc(api.doc(db, "spaces", spaceId, "profiles", profileId), doc);
}

export async function saveProfile(spaceId, profileId, patch) {
  if (DEMO) {
    const data = demoLoad();
    const p = data.spaces[spaceId].profiles[profileId];
    p.doc = { ...p.doc, ...patch };
    demoSave(data);
    return;
  }
  const { db, api } = await firestore();
  await api.setDoc(api.doc(db, "spaces", spaceId, "profiles", profileId), patch, { merge: true });
}

/* ---------- oferty profilu ---------- */
export function watchOffers(spaceId, profileId, cb, onError) {
  if (DEMO) return demoListen(() => cb(Object.values(demoLoad().spaces[spaceId]?.profiles?.[profileId]?.offers || {})));
  let unsub = () => {};
  firestore().then(({ db, api }) => {
    unsub = api.onSnapshot(api.collection(db, "spaces", spaceId, "profiles", profileId, "offers"),
      (qs) => cb(qs.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
  }).catch(onError);
  return () => unsub();
}

export async function updateOffer(spaceId, profileId, offerId, patch) {
  if (DEMO) {
    const data = demoLoad();
    const offers = data.spaces[spaceId].profiles[profileId].offers;
    offers[offerId] = { ...offers[offerId], ...patch };
    demoSave(data);
    return;
  }
  const { db, api } = await firestore();
  await api.updateDoc(api.doc(db, "spaces", spaceId, "profiles", profileId, "offers", offerId), patch);
}

/* ---------- zgłoszenia błędów (wspólne dla całej wyszukiwarki) ---------- */
// spaces/{spaceId}/reports/{id}  { opis, gdzie, profil, wersja, urzadzenie, ekran, bledy, createdAt, status, odpowiedz, sprawdzono }
export function watchReports(spaceId, cb, onError) {
  if (DEMO) return demoListen(() => cb(Object.entries(demoLoad().spaces[spaceId]?.reports || {}).map(([id, r]) => ({ id, ...r }))));
  let unsub = () => {};
  firestore().then(({ db, api }) => {
    unsub = api.onSnapshot(api.collection(db, "spaces", spaceId, "reports"),
      (qs) => cb(qs.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
  }).catch(onError);
  return () => unsub();
}

export async function addReport(spaceId, reportId, doc) {
  if (DEMO) {
    const data = demoLoad();
    const sp = data.spaces[spaceId];
    sp.reports = { ...(sp.reports || {}), [reportId]: doc };
    demoSave(data);
    return;
  }
  const { db, api } = await firestore();
  await api.setDoc(api.doc(db, "spaces", spaceId, "reports", reportId), doc);
}
