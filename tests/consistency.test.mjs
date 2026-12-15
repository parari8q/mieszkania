// Testy spójności między stroną, regułami Firestore, pomocnikiem przeglądu i jego instrukcją.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { STATUSES, defaultCriteria, REPORT_STATUSES, REPORT_LABELS, buildReport } from "../logic.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const app = read("app.js");
const store = read("store.js");
const rules = read("firestore.rules");
const py = read("agent/firestore.py");
const guide = read("agent/PRZEGLAD.md");
const html = read("index.html");

test("index.html wskazuje istniejące pliki", () => {
  for (const m of html.matchAll(/(?:href|src)="([^"?]+\.(?:css|js))(?:\?v=\w+)?"/g)) {
    assert.ok(existsSync(join(ROOT, m[1])), `brak pliku ${m[1]}`);
  }
});

test("lokalne importy modułów istnieją", () => {
  for (const file of ["app.js", "store.js"]) {
    for (const m of read(file).matchAll(/from "\.\/([^"?]+)(?:\?v=\w+)?"/g)) {
      assert.ok(existsSync(join(ROOT, m[1])), `${file} importuje brakujący ${m[1]}`);
    }
  }
});

test("reguły pozwalają zapisać każde pole wyszukiwarki i profilu, które zapisują strona i pomocnik", () => {
  const lists = [...rules.matchAll(/hasOnly\(\[([^\]]+)\]\)/g)].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]))
    .filter((l) => !l.includes("opis")); // listy zgłoszeń błędów sprawdza osobny test
  assert.equal(lists.length, 2, "oczekiwane dwie listy pól: wyszukiwarka i profil");
  const [spaceAllowed, profileAllowed] = lists;
  const topKeys = (src, start) => {
    // klucze najwyższego poziomu obiektu zaczynającego się od nawiasu w pozycji start
    const keys = []; let depth = 0;
    for (let i = start; i < src.length; i++) {
      const ch = src[i];
      if (ch === "{" || ch === "(" || ch === "[") depth++;
      else if (ch === "}" || ch === ")" || ch === "]") { depth--; if (depth === 0) break; }
      else if (depth === 1) {
        const m = /^(\w+):/.exec(src.slice(i));
        if (m && !/\w/.test(src[i - 1])) { keys.push(m[1]); i += m[1].length; }
      }
    }
    return keys;
  };
  const after = (re) => [...app.matchAll(re)].flatMap((m) => topKeys(app, m.index + m[0].length - 1));
  const spaceWritten = new Set([...after(/saveSpace\(spaceId, \{/g), ...after(/const doc = \{/g)]);
  const profileWritten = new Set([
    ...after(/saveProfile\(spaceId, state\.profileId, \{/g),
    ...after(/createProfile\(spaceId, id, \{/g),
    ...after(/\n\s+doc: \{/g)
  ]);
  // pomocnik zapisuje tylko dokument profilu
  for (const m of py.matchAll(/"updateMask\.fieldPaths", "([\w.]+)"/g)) profileWritten.add(m[1].split(".")[0]);
  for (const m of py.matchAll(/"(\w+)": to_value\(/g)) profileWritten.add(m[1]);
  assert.ok(spaceWritten.has("name"), "nie znaleziono zapisów wyszukiwarki");
  assert.ok(["name", "criteria", "archived", "lastReview"].every((k) => profileWritten.has(k)), "nie znaleziono zapisów profilu");
  for (const k of spaceWritten) assert.ok(spaceAllowed.includes(k), `reguły wyszukiwarki nie pozwalają na pole ${k}`);
  for (const k of profileWritten) assert.ok(profileAllowed.includes(k), `reguły profilu nie pozwalają na pole ${k}`);
});

test("ścieżki danych są takie same w stronie, regułach i pomocniku", () => {
  assert.match(store, /"spaces", spaceId, "profiles", profileId, "offers"/);
  assert.match(rules, /match \/profiles\/\{profileId\}[\s\S]+match \/offers\/\{offerId\}/);
  assert.match(py, /"\/profiles\/" \+/);
  assert.match(py, /base\(\) \+ "\/offers"/);
});

test("instrukcja przeglądu obsługuje profile", () => {
  assert.ok(guide.includes("agent/firestore.py profiles"));
  assert.ok(guide.includes("--profile ID"));
  assert.ok(py.includes('"--profile"'));
});

test("statusy są takie same w stronie, pomocniku i instrukcji", () => {
  const pyStatuses = py.match(/status not in \(([^)]+)\)/)[1].match(/"(\w+)"/g).map((s) => s.replaceAll('"', ""));
  assert.deepEqual(pyStatuses, STATUSES);
  for (const s of STATUSES) assert.ok(guide.includes("`" + s + "`") || guide.includes(s), `instrukcja nie wspomina statusu ${s}`);
});

test("każde pole oferty z instrukcji jest obsłużone na stronie", () => {
  const table = guide.split("| pole | znaczenie |")[1].split("\n\n")[0];
  const fields = [...table.matchAll(/^\| `([^`]+)`(?:, `([^`]+)`)?(?:, `([^`]+)`)? \|/gm)].flatMap((m) => m.slice(1).filter(Boolean));
  assert.ok(fields.length >= 15, "nie znaleziono tabeli pól");
  const used = new Set([...app.matchAll(/\bo\.(\w+)/g)].map((m) => m[1]));
  for (const f of fields) {
    if (f === "id") continue;
    assert.ok(used.has(f) || app.includes(f), `strona nie wyświetla pola ${f}`);
  }
});

test("każde pole kryteriów opisane w instrukcji istnieje w domyślnych kryteriach", () => {
  const c = defaultCriteria();
  const paths = [...guide.matchAll(/`((?:rent|buy)\.\w+|roomsMin|areaMin|districts|balcony|elevator|avoidGroundFloor|nearMetro|parking|avoid|notes|perDay|mode)`/g)].map((m) => m[1]);
  assert.ok(paths.length > 15);
  for (const p of new Set(paths)) {
    const val = p.split(".").reduce((o, k) => (o ? o[k] : undefined), c);
    assert.notEqual(val, undefined, `instrukcja używa ${p}, którego nie ma w kryteriach`);
  }
});

test("pomocnik zna wszystkie polecenia opisane w instrukcji", () => {
  const cmds = new Set([...guide.matchAll(/agent\/firestore\.py (\w+)/g)].map((m) => m[1]));
  const table = py.match(/table = \{([\s\S]+?)\}/)[1];
  for (const c of cmds) {
    if (c === "--help") continue;
    assert.ok(table.includes(`"${c}"`), `brak polecenia ${c}`);
  }
});

test("strona zapisuje dane tylko przez warstwę store.js", () => {
  assert.ok(!/firebase-firestore/.test(app), "app.js nie powinien importować Firestore bezpośrednio");
  assert.ok(/firebasejs\/[\d.]+\/firebase-app\.js/.test(store));
  const vApp = store.match(/firebasejs\/([\d.]+)\/firebase-app/)[1];
  const vFs = store.match(/firebasejs\/([\d.]+)\/firebase-firestore/)[1];
  assert.equal(vApp, vFs, "wersje modułów Firebase muszą być takie same");
});

test("tekst z bazy nie trafia do innerHTML", () => {
  for (const f of ["app.js", "store.js", "logic.js"]) {
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(read(f)), `${f} używa HTML z tekstu`);
  }
});

test("konfiguracja Firebase ma wszystkie pola", () => {
  const cfg = read("firebase-config.js");
  for (const k of ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId"]) {
    assert.ok(cfg.includes(k + ":"), `brak ${k}`);
  }
});

test("identyfikator wyszukiwarki nie jest zapisany w repozytorium", () => {
  assert.ok(read(".gitignore").includes("agent/config.json"));
});

test("godziny harmonogramu są takie same w aplikacji i pomocniku", async () => {
  const { SCHEDULE_HOURS } = await import("../logic.js");
  const m = py.match(/SCHEDULE_HOURS = range\((\d+), (\d+)\)/);
  assert.ok(m, "brak SCHEDULE_HOURS w pomocniku");
  const pyHours = Array.from({ length: Number(m[2]) - Number(m[1]) }, (_, i) => Number(m[1]) + i);
  assert.deepEqual(pyHours, SCHEDULE_HOURS);
  assert.ok(guide.includes("agent/firestore.py due") && guide.includes("--profile ID start"));
});

test("manifest aplikacji wskazuje istniejące ikony, a service worker istniejące pliki", () => {
  const m = JSON.parse(read("manifest.webmanifest"));
  for (const i of m.icons) assert.ok(existsSync(join(ROOT, i.src)), `brak ikony ${i.src}`);
  assert.ok(html.includes('rel="manifest" href="manifest.webmanifest"'));
  const sw = read("sw.js");
  const shell = JSON.parse(sw.match(/const SHELL = (\[[\s\S]*?\]);/)[1]);
  for (const f of shell) if (f !== "./") assert.ok(existsSync(join(ROOT, f)), `sw.js zapisuje brakujący plik ${f}`);
  for (const f of ["app.js", "logic.js", "store.js", "styles.css", "settings.js"]) assert.ok(shell.includes(f), `sw.js nie zapisuje ${f}`);
});

test("pliki strony mają jedną, wspólną wersję w adresach (bez mieszania starych i nowych plików z pamięci przeglądarki)", () => {
  const refs = [
    ...[...html.matchAll(/(?:href|src)="((?:app|settings)\.js|styles\.css)(\?v=(\w+))?"/g)].map((m) => [m[1], m[3]]),
    ...["app.js", "store.js"].flatMap((f) => [...read(f).matchAll(/from "\.\/([\w.]+\.js)(\?v=(\w+))?"/g)].map((m) => [f + " → " + m[1], m[3]]))
  ];
  assert.ok(refs.length >= 6, "nie znaleziono odwołań do plików");
  for (const [name, v] of refs) assert.ok(v, `${name} bez ?v=`);
  assert.equal(new Set(refs.map((r) => r[1])).size, 1, "różne wersje: " + refs.map((r) => r.join("=")).join(", "));
});

test("zgłoszenia błędów: pola, statusy i ścieżki zgodne w stronie, regułach i pomocniku", () => {
  const block = rules.match(/match \/reports\/\{reportId\} \{([\s\S]+?)allow delete/)[1];
  const keyLists = [...block.matchAll(/hasOnly\(\[([^\]]+)\]\)/g)].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
  assert.equal(keyLists.length, 2, "reguły tworzenia i zmiany zgłoszenia");
  assert.deepEqual(keyLists[0], keyLists[1]);
  const { doc } = buildReport({ opis: "Nie działa zapis" });
  for (const k of [...Object.keys(doc), "odpowiedz", "sprawdzono"]) assert.ok(keyLists[0].includes(k), `reguły zgłoszeń nie pozwalają na pole ${k}`);
  const ruleStatuses = block.match(/status in \[([^\]]+)\]/)[1].match(/'([^']+)'/g).map((x) => x.replaceAll("'", ""));
  const pyStatuses = py.match(/REPORT_STATUSES = \(([^)]+)\)/)[1].match(/"([^"]+)"/g).map((x) => x.replaceAll('"', ""));
  assert.deepEqual(ruleStatuses, REPORT_STATUSES);
  assert.deepEqual(pyStatuses, REPORT_STATUSES);
  assert.deepEqual(Object.keys(REPORT_LABELS), REPORT_STATUSES);
  assert.match(store, /"spaces", spaceId, "reports"/);
  assert.match(py, /space_url\(\) \+ "\/reports"/);
  assert.ok(read("agent/ZGLOSZENIA.md").includes("agent/firestore.py reports"));
});
