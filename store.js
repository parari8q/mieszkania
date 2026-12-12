// Warstwa danych: Firestore, a bez konfiguracji tryb demo w localStorage.
import { parseFirebaseConfig } from "./logic.js";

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
const LS_KEY = "mieszkania-demo";
const listeners = new Set();
function demoLoad() {
  try { return JSON.parse(localStorage.getItem(LS_KEY)) || { spaces: {} }; }
  catch { return { spaces: {} }; }
}
function demoSave(data) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(data)); } catch { /* brak miejsca lub blokada */ }
  listeners.forEach((fn) => fn());
}

/* ---------- API ---------- */
export async function getSpace(id) {
  if (DEMO) return demoLoad().spaces[id]?.doc || null;
  const { db, api } = await firestore();
  const snap = await api.getDoc(api.doc(db, "spaces", id));
  return snap.exists() ? snap.data() : null;
}

export async function createSpace(id, doc, starterOffers = []) {
  if (DEMO) {
    const data = demoLoad();
    const offers = {};
    starterOffers.forEach((o) => { offers[o.id] = o; });
    data.spaces[id] = { doc, offers };
    demoSave(data);
    return;
  }
  const { db, api } = await firestore();
  await api.setDoc(api.doc(db, "spaces", id), doc);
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
  if (DEMO) {
    const fire = () => cb(demoLoad().spaces[id]?.doc || null);
    listeners.add(fire); fire();
    return () => listeners.delete(fire);
  }
  let unsub = () => {};
  firestore().then(({ db, api }) => {
    unsub = api.onSnapshot(api.doc(db, "spaces", id), (s) => cb(s.exists() ? s.data() : null), onError);
  }).catch(onError);
  return () => unsub();
}

export function watchOffers(id, cb, onError) {
  if (DEMO) {
    const fire = () => cb(Object.values(demoLoad().spaces[id]?.offers || {}));
    listeners.add(fire); fire();
    return () => listeners.delete(fire);
  }
  let unsub = () => {};
  firestore().then(({ db, api }) => {
    unsub = api.onSnapshot(api.collection(db, "spaces", id, "offers"),
      (qs) => cb(qs.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
  }).catch(onError);
  return () => unsub();
}

export async function updateOffer(spaceId, offerId, patch) {
  if (DEMO) {
    const data = demoLoad();
    const o = data.spaces[spaceId].offers[offerId];
    data.spaces[spaceId].offers[offerId] = { ...o, ...patch };
    demoSave(data);
    return;
  }
  const { db, api } = await firestore();
  await api.updateDoc(api.doc(db, "spaces", spaceId, "offers", offerId), patch);
}
