// Testy end-to-end w prawdziwej przeglądarce (Chromium), w trybie demo (bez Firebase).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, extname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".png": "image/png" };

let server, base, browser;

before(async () => {
  server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    // Testy zawsze w trybie demo, niezależnie od prawdziwej konfiguracji w repozytorium.
    if (path === "/firebase-config.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" }).end('export const firebaseConfig = { apiKey: "WKLEJ_KLUCZ" };');
      return;
    }
    const file = join(ROOT, path === "/" ? "index.html" : path);
    if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream" }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, ...opts });
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/fonts\.g/.test(m.location().url || "")) page.errors.push(m.text()); });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  return page;
}

async function createSpace(page, name = "Test") {
  await page.goto(base);
  await page.getByPlaceholder("np. Mieszkanie dla Ani").fill(name);
  await page.getByRole("button", { name: "Utwórz wyszukiwarkę" }).click();
  await page.waitForURL(/\?s=[a-z0-9]{12,}/);
  await page.locator(".offer").first().waitFor();
}
const statusTab = (page, label) => page.locator(".toolbar .segmented button", { hasText: label });
const offers = (page) => page.locator(".offer");

test("tworzenie wyszukiwarki pokazuje oferty i nazwę", async () => {
  const page = await newPage();
  await createSpace(page, "Mieszkanie dla Ani");
  assert.match(page.url(), /\?s=[a-z0-9]{16}$/);
  assert.equal(await page.locator("#spaceName").textContent(), "Mieszkanie dla Ani");
  assert.equal(await page.title(), "Mieszkanie dla Ani");
  assert.equal(await offers(page).count(), 3);
  assert.match(await statusTab(page, "Do oceny").textContent(), /\(3\)/);
  assert.equal(await page.locator(".fact", { hasText: "budynek z 1996" }).count(), 1, "rok budowy na karcie");
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("polubienie przenosi ofertę do ulubionych i zostaje po odświeżeniu", async () => {
  const page = await newPage();
  await createSpace(page);
  await offers(page).first().getByRole("button", { name: /Podoba mi się/ }).click();
  await statusTab(page, "Ulubione").click();
  assert.equal(await offers(page).count(), 1);
  await page.reload();
  await page.locator(".offer").first().waitFor();
  await statusTab(page, "Ulubione").click();
  assert.equal(await offers(page).count(), 1);
  assert.match(await offers(page).first().getByRole("button", { name: /Ulubione/ }).textContent(), /♥/);
  await page.context().close();
});

test("odrzucenie z powodem i przywrócenie", async () => {
  const page = await newPage();
  await createSpace(page);
  const first = offers(page).first();
  const title = await first.locator("h3").textContent();
  await first.getByRole("button", { name: "Nie pasuje" }).click();
  const reason = page.locator(".opinion .chip", { hasText: "Za drogo" });
  await reason.click();
  // wybrany powód jest zaznaczony na zielono, a nie przekreślony
  assert.match(await reason.getAttribute("class"), /\bwant\b/);
  assert.equal(await reason.getAttribute("aria-pressed"), "true");
  assert.notEqual(await reason.evaluate((n) => getComputedStyle(n).textDecorationLine), "line-through");
  await page.locator(".opinion textarea").fill("ciemna kuchnia");
  await page.getByRole("button", { name: "Odrzuć ofertę" }).click();
  assert.equal(await offers(page).count(), 2);
  await statusTab(page, "Odrzucone").click();
  assert.equal(await offers(page).count(), 1);
  assert.equal(await offers(page).first().locator("h3").textContent(), title);
  assert.match(await offers(page).first().textContent(), /Twoja opinia: Za drogo\. ciemna kuchnia/);
  await offers(page).first().getByRole("button", { name: "Przywróć" }).click();
  assert.equal(await offers(page).count(), 0);
  await statusTab(page, "Do oceny").click();
  assert.equal(await offers(page).count(), 3);
  await page.context().close();
});

test("anulowanie odrzucenia nic nie zmienia", async () => {
  const page = await newPage();
  await createSpace(page);
  await offers(page).first().getByRole("button", { name: "Nie pasuje" }).click();
  await page.getByRole("button", { name: "Anuluj" }).click();
  assert.equal(await offers(page).count(), 3);
  assert.equal(await page.locator(".opinion").count(), 0);
  await page.context().close();
});

test("ocena gwiazdkami zapisuje się i daje się wyczyścić", async () => {
  const page = await newPage();
  await createSpace(page);
  const stars = offers(page).first().locator(".stars button");
  await stars.nth(3).click();
  assert.equal(await offers(page).first().locator(".stars button.on").count(), 4);
  await page.reload(); await page.locator(".offer").first().waitFor();
  assert.equal(await offers(page).first().locator(".stars button.on").count(), 4);
  await offers(page).first().locator(".stars button").nth(3).click();
  assert.equal(await offers(page).first().locator(".stars button.on").count(), 0);
  await page.context().close();
});

test("sortowanie od najtańszych", async () => {
  const page = await newPage();
  await createSpace(page);
  await page.locator(".toolbar select").selectOption("cheap");
  const prices = await page.locator(".price b").allTextContents();
  const nums = prices.map((p) => Number(p.replace(/\D/g, "")));
  assert.deepEqual(nums, [...nums].sort((a, b) => a - b));
  await page.context().close();
});

test("kryteria: zapis, odczyt po odświeżeniu i cofanie", async () => {
  const page = await newPage();
  await createSpace(page);
  await page.locator('.tab[data-view="criteria"]').click();
  assert.ok(await page.locator(".save-bar").isHidden());
  const budget = page.locator(".card", { hasText: "Budżet" }).locator("input").first();
  await budget.fill("4100");
  await page.locator(".chip", { hasText: "Targówek" }).click();
  await page.locator(".chip", { hasText: "Targówek" }).click();
  await page.locator(".chip", { hasText: "Mokotów" }).click();
  await page.getByPlaceholder(/sypialnia przechodnia/).fill("Ciemne meble");
  await page.getByRole("button", { name: "Dodaj", exact: true }).click();
  await page.getByPlaceholder(/sypialnia przechodnia/).fill("ciemne MEBLE");
  await page.getByRole("button", { name: "Dodaj", exact: true }).click();
  assert.match(await page.locator("#toast").textContent(), /już jest/);
  assert.ok(await page.locator(".save-bar").isVisible());
  await page.locator(".save-bar").getByRole("button", { name: "Zapisz" }).click();
  await page.reload();
  await page.locator('.tab[data-view="criteria"]').click();
  assert.equal(await page.locator(".card", { hasText: "Budżet" }).locator("input").first().inputValue(), "4100");
  assert.match(await page.locator(".chip", { hasText: "Targówek" }).getAttribute("class"), /avoid/);
  assert.match(await page.locator(".chip", { hasText: "Mokotów" }).getAttribute("class"), /want/);
  assert.equal(await page.locator(".chip.tag").count(), 1);
  // cofnięcie niezapisanej zmiany
  await page.locator(".chip", { hasText: "Wola" }).click();
  await page.locator(".save-bar").getByRole("button", { name: "Cofnij" }).click();
  assert.doesNotMatch(await page.locator(".chip", { hasText: "Wola" }).getAttribute("class"), /want/);
  // budżet widoczny na liście ofert
  await page.locator('.tab[data-view="offers"]').click();
  assert.match(await page.locator(".stat").nth(3).textContent(), /4\s?100 zł/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("przełączenie na kupno zmienia oferty i pola kryteriów", async () => {
  const page = await newPage();
  await createSpace(page);
  await page.locator(".section-head .segmented button", { hasText: "Kupno" }).click();
  await page.getByRole("heading", { name: "Oferty sprzedaży" }).waitFor();
  assert.equal(await offers(page).count(), 0);
  await page.locator('.tab[data-view="criteria"]').click();
  assert.ok(await page.getByText("Maksymalna cena").isVisible());
  assert.ok(await page.getByText("Rynek").isVisible());
  assert.ok(await page.getByText("Nowe w stanie deweloperskim").isVisible());
  assert.equal(await page.getByText("Wprowadzka od").count(), 0);
  await page.context().close();
});

test("zły i nieznany link pokazują czytelny komunikat", async () => {
  const page = await newPage();
  await page.goto(base + "?s=abc");
  assert.match(await page.locator(".empty").textContent(), /niepełny albo uszkodzony/);
  await page.goto(base + "?s=abcdefghijkmnopq");
  assert.match(await page.locator(".empty").textContent(), /Nie ma wyszukiwarki/);
  await page.context().close();
});

test("tekst z bazy jest wyświetlany jako tekst, nie jako HTML", async () => {
  const page = await newPage();
  await createSpace(page);
  const id = new URL(page.url()).searchParams.get("s");
  await page.evaluate((id) => {
    const data = JSON.parse(localStorage.getItem("mieszkania-demo-v2"));
    const prof = Object.values(data.spaces[id].profiles)[0];
    prof.offers["x"] = { id: "x", mode: "wynajem", status: "nowa", dzielnica: '<img src=x onerror="window.__xss=1">',
      link: "javascript:window.__xss=1", cena: 1, dodano: "2099-01-01" };
    localStorage.setItem("mieszkania-demo-v2", JSON.stringify(data));
  }, id);
  await page.reload(); await page.locator(".offer").first().waitFor();
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  assert.match(await offers(page).first().locator("h3").textContent(), /<img/);
  assert.equal(await offers(page).first().getByText("Otwórz ogłoszenie").count(), 0, "link javascript: nie może być klikalny");
  await page.context().close();
});

test("telefon: brak poziomego przewijania na każdej zakładce", async () => {
  const page = await newPage({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  await createSpace(page);
  for (const view of ["offers", "criteria", "about"]) {
    await page.locator(`.tab[data-view="${view}"]`).click();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `zakładka ${view} wystaje o ${overflow}px`);
  }
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("zakładka Jak to działa: zmiana nazwy", async () => {
  const page = await newPage();
  await createSpace(page, "Stara");
  await page.locator('.tab[data-view="about"]').click();
  const nameInput = page.locator(".card", { hasText: "Nazwa" }).locator("input");
  await nameInput.fill("Nowa nazwa");
  await page.locator(".card", { hasText: "Nazwa" }).getByRole("button", { name: "Zapisz" }).click();
  await page.waitForFunction(() => document.querySelector("#spaceName").textContent === "Nowa nazwa");
  assert.match(await page.locator(".share input").first().inputValue(), /\?s=/);
  await page.context().close();
});

/* ---------- profile ---------- */
const profileChip = (page, name) => page.locator(".profile-chip", { hasText: name });
async function addProfile(page, name, mode) {
  await page.locator(".profile-chip.add").click();
  await page.getByLabel("Nazwa nowego profilu").fill(name);
  if (mode) await page.locator(".profile-form .segmented button", { hasText: mode }).click();
  await page.locator(".profile-form").getByRole("button", { name: "Dodaj" }).click();
  await page.waitForFunction((n) => document.querySelector(".profile-chip.is-active")?.textContent.includes(n), name);
}

test("pierwszy profil ma imię z formularza startowego", async () => {
  const page = await newPage();
  await page.goto(base);
  await page.getByPlaceholder("np. Mieszkanie dla Ani").fill("Wspólne");
  await page.getByPlaceholder("np. Ania").fill("Ania");
  await page.getByRole("button", { name: "Utwórz wyszukiwarkę" }).click();
  await page.locator(".offer").first().waitFor();
  assert.match(await page.locator(".profile-chip.is-active").textContent(), /Ania/);
  assert.equal(await page.locator(".profile-chip:not(.add)").count(), 1);
  await page.context().close();
});

test("nowy profil ma własne kryteria i własne oferty", async () => {
  const page = await newPage();
  await createSpace(page);
  await addProfile(page, "Kuba", "Kupno");
  // po dodaniu od razu kryteria nowego profilu
  await page.getByRole("heading", { name: "Kryteria: Kuba" }).waitFor();
  assert.ok(await page.getByText("Maksymalna cena").isVisible(), "Kuba szuka do kupna");
  await page.locator(".card", { hasText: "Budżet" }).locator("input").first().fill("650000");
  await page.locator(".chip", { hasText: "Wola" }).click();
  await page.locator(".save-bar").getByRole("button", { name: "Zapisz" }).click();
  await page.locator('.tab[data-view="offers"]').click();
  assert.equal(await offers(page).count(), 0, "nowy profil nie ma ofert innego profilu");
  // pierwszy profil bez zmian
  await profileChip(page, "Profil 1").click();
  assert.equal(await offers(page).count(), 3);
  await page.locator('.tab[data-view="criteria"]').click();
  assert.ok(await page.getByText("Budżet miesięczny").isVisible(), "Profil 1 nadal szuka wynajmu");
  assert.doesNotMatch(await page.locator(".chip", { hasText: "Wola" }).getAttribute("class"), /want/);
  // i wracamy do Kuby: zapisane kryteria są na miejscu
  await profileChip(page, "Kuba").click();
  assert.equal(await page.locator(".card", { hasText: "Budżet" }).locator("input").first().inputValue(), "650000");
  assert.match(await page.locator(".chip", { hasText: "Wola" }).getAttribute("class"), /want/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("oceny jednego profilu nie zmieniają ofert drugiego", async () => {
  const page = await newPage();
  await createSpace(page);
  await addProfile(page, "Kuba");
  // Kuba nie ma ofert; wracamy do Profil 1 i lubimy ofertę
  await page.locator('.tab[data-view="offers"]').click();
  await profileChip(page, "Profil 1").click();
  await offers(page).first().getByRole("button", { name: /Podoba mi się/ }).click();
  assert.match(await statusTab(page, "Ulubione").textContent(), /\(1\)/);
  await profileChip(page, "Kuba").click();
  await page.locator(".first-search").waitFor();
  assert.equal(await offers(page).count(), 0);
  await profileChip(page, "Profil 1").click();
  assert.match(await statusTab(page, "Ulubione").textContent(), /\(1\)/);
  await page.context().close();
});

test("urządzenie pamięta wybrany profil, a link z &p= otwiera konkretny profil", async () => {
  const page = await newPage();
  await createSpace(page);
  await addProfile(page, "Kuba");
  await page.reload();
  await page.locator(".profile-chip.is-active").waitFor();
  assert.match(await page.locator(".profile-chip.is-active").textContent(), /Kuba/, "po odświeżeniu ten sam profil");
  // link do Profilu 1 z zakładki Jak to działa
  await profileChip(page, "Profil 1").click();
  await page.locator('.tab[data-view="about"]').click();
  const profileLink = await page.locator(".share input").nth(1).inputValue();
  assert.match(profileLink, /\?s=[a-z0-9]+&p=[a-z0-9]+$/);
  await profileChip(page, "Kuba").click();
  // nowe urządzenie (osobna przeglądarka z tym samym localStorage demo) otwiera link do Profilu 1
  await page.goto(profileLink);
  await page.locator(".profile-chip.is-active").waitFor();
  assert.match(await page.locator(".profile-chip.is-active").textContent(), /Profil 1/);
  await page.context().close();
});

test("nazwa profilu: walidacja, zmiana nazwy i usuwanie", async () => {
  const page = await newPage();
  await createSpace(page);
  await page.locator(".profile-chip.add").click();
  await page.getByLabel("Nazwa nowego profilu").fill("profil 1");
  await page.locator(".profile-form").getByRole("button", { name: "Dodaj" }).click();
  assert.match(await page.locator("#toast").textContent(), /już jest/);
  await page.getByLabel("Nazwa nowego profilu").fill("Kuba");
  await page.locator(".profile-form").getByRole("button", { name: "Dodaj" }).click();
  await page.waitForFunction(() => document.querySelector(".profile-chip.is-active")?.textContent.includes("Kuba"));
  await page.locator('.tab[data-view="about"]').click();
  const card = page.locator(".card", { has: page.getByRole("heading", { name: "Profil „Kuba”" }) });
  await card.locator("input").fill("Jakub");
  await card.getByRole("button", { name: "Zmień nazwę" }).click();
  await page.waitForFunction(() => document.querySelector(".profile-chip.is-active")?.textContent.includes("Jakub"));
  page.once("dialog", (d) => d.accept());
  await page.getByRole("heading", { name: "Profil „Jakub”" }).waitFor();
  await page.getByRole("button", { name: "Usuń ten profil" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".profile-chip:not(.add)").length === 1);
  assert.match(await page.locator(".profile-chip.is-active").textContent(), /Profil 1/);
  // ostatniego profilu nie da się usunąć
  assert.equal(await page.getByRole("button", { name: "Usuń ten profil" }).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("przełączenie profilu z niezapisanymi kryteriami pyta o zgodę", async () => {
  const page = await newPage();
  await createSpace(page);
  await addProfile(page, "Kuba");
  await page.locator(".chip", { hasText: "Ursus" }).click();
  page.once("dialog", (d) => d.dismiss());
  await profileChip(page, "Profil 1").click();
  assert.match(await page.locator(".profile-chip.is-active").textContent(), /Kuba/, "anulowanie zostawia profil");
  assert.ok(await page.locator(".save-bar").isVisible());
  await page.context().close();
});

test("telefon: pasek profili nie rozpycha strony", async () => {
  const page = await newPage({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  await createSpace(page);
  for (const n of ["Kuba", "Zosia", "Babcia Halina"]) await addProfile(page, n);
  await page.locator('.tab[data-view="offers"]').click();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `strona wystaje o ${overflow}px`);
  await page.context().close();
});

/* ---------- wyszukiwanie i harmonogram ---------- */
test("nowy profil: duży przycisk pierwszego wyszukiwania, zlecenie zostaje po odświeżeniu", async () => {
  const page = await newPage();
  await createSpace(page);
  await addProfile(page, "Kuba");
  await page.locator('.tab[data-view="offers"]').click();
  const card = page.locator(".first-search");
  await card.waitFor();
  assert.match(await card.textContent(), /Pierwsze wyszukiwanie/);
  await card.getByRole("button", { name: "Wyszukaj pierwsze oferty" }).click();
  await page.waitForFunction(() => /Zlecono o \d{2}:\d{2}/.test(document.querySelector(".first-search")?.textContent || ""));
  assert.ok(await card.getByRole("button", { name: "Zlecono" }).isDisabled());
  await page.reload();
  await page.locator(".first-search").waitFor();
  assert.ok(await page.getByRole("button", { name: "Zlecono" }).isDisabled());
  // „Sprawdź kryteria” prowadzi do harmonogramu
  await page.getByRole("button", { name: "Sprawdź kryteria" }).click();
  await page.locator("#schedule").waitFor();
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("profil z ofertami: pasek z przyciskiem Wyszukaj teraz i następnym terminem", async () => {
  const page = await newPage();
  await createSpace(page);
  const bar = page.locator(".search-bar");
  assert.match(await bar.textContent(), /Następne automatycznie: (dziś|jutro) o (13|19):00/);
  await bar.getByRole("button", { name: "Wyszukaj teraz" }).click();
  await page.waitForFunction(() => document.querySelector(".search-bar")?.classList.contains("busy"));
  assert.match(await bar.textContent(), /Zlecono o/);
  await page.context().close();
});

test("harmonogram: dni, godzina i wyłączenie zapisują się w kryteriach profilu", async () => {
  const page = await newPage();
  await createSpace(page);
  await page.locator(".search-bar").getByRole("button", { name: "Harmonogram" }).click();
  const card = page.locator("#schedule");
  for (const d of ["Wt", "Śr", "Pt", "So", "Nd"]) await card.locator(".chip.day", { hasText: d }).click();
  await card.getByLabel("Godzina wyszukiwania").selectOption("13");
  assert.match(await card.locator(".section-head .hint").textContent(), /Następne wyszukiwanie: .* o 13:00/);
  assert.match(await card.locator(".section-head .hint").textContent(), /(pn|cz|jutro|dziś)/);
  await page.locator(".save-bar").getByRole("button", { name: "Zapisz" }).click();
  await page.reload();
  await page.locator('.tab[data-view="criteria"]').click();
  const on = await page.locator("#schedule .chip.day.want").allTextContents();
  assert.deepEqual(on, ["Pn", "Cz"]);
  assert.equal(await page.locator("#schedule").getByLabel("Godzina wyszukiwania").inputValue(), "13");
  // wyłączenie automatu
  await page.locator("#schedule .toggle-row input").uncheck();
  assert.ok(await page.locator("#schedule .schedule-body").isHidden());
  await page.locator(".save-bar").getByRole("button", { name: "Zapisz" }).click();
  await page.locator('.tab[data-view="offers"]').click();
  assert.match(await page.locator(".search-bar").textContent(), /Automatyczne wyszukiwanie jest wyłączone/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("notka z ostatniego wyszukiwania jest widoczna nad ofertami", async () => {
  const page = await newPage();
  await createSpace(page);
  const id = new URL(page.url()).searchParams.get("s");
  await page.evaluate((id) => {
    const data = JSON.parse(localStorage.getItem("mieszkania-demo-v2"));
    const prof = Object.values(data.spaces[id].profiles)[0];
    prof.doc.lastReviewAt = new Date().toISOString();
    prof.doc.lastReviewNote = "Przejrzano 46 ofert, dodano 0. Najczęściej: do remontu (18). <b>x</b>";
    localStorage.setItem("mieszkania-demo-v2", JSON.stringify(data));
  }, id);
  await page.reload();
  const note = page.locator(".review-note");
  await note.waitFor();
  assert.match(await note.textContent(), /Przejrzano 46 ofert, dodano 0\. Najczęściej: do remontu \(18\)\. <b>x<\/b>/);
  assert.match(await page.locator(".search-bar").textContent(), /Ostatnie wyszukiwanie:/);
  await page.context().close();
});

test("karta oferty: pełny koszt, zmiana ceny, okolica i czerwone flagi z uzasadnieniem", async () => {
  const page = await newPage();
  await createSpace(page);
  const bemowo = offers(page).filter({ has: page.locator("h3", { hasText: "Bemowo" }) });
  const price = bemowo.locator(".price");
  assert.equal((await price.locator("b").textContent()).replace(/\s/g, ""), "3700zł", "najem + czynsz + media w jednej liczbie");
  assert.match(await price.textContent(), /najem 2\s?700 \+ czynsz 800 \+ media ok\. 200/);
  assert.match(await price.locator(".price-down").textContent(), /taniej o 200\s*zł od 28\.11/);
  await bemowo.locator("summary").click();
  assert.match(await bemowo.locator("details").textContent(), /2\s?900 zł \(28\.11\) → 2\s?700 zł \(5\.12\)/);
  assert.match(await bemowo.locator(".offer-area").textContent(), /Księcia Janusza/);
  assert.equal(await bemowo.locator(".flags").count(), 0, "bez flag nie ma ramki");

  const bielany = offers(page).filter({ has: page.locator("h3", { hasText: "Bielany" }) });
  assert.equal(await bielany.locator(".badge.flag").count(), 1);
  assert.equal(await bielany.locator(".flags li").count(), 2);
  assert.match(await bielany.locator(".flags").textContent(), /mediana 3100 zł/);

  const muranow = offers(page).filter({ has: page.locator("h3", { hasText: "Śródmieście" }) });
  assert.match(await muranow.locator(".price").textContent(), /realnie ok\. 3700/, "stare oferty bez pola media jak dotąd");
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("duplikaty: jedno mieszkanie z dwóch ogłoszeń to jedna karta, a decyzja dotyczy obu", async () => {
  const page = await newPage();
  await createSpace(page);
  assert.equal(await offers(page).count(), 3, "4 ogłoszenia, 3 mieszkania");
  const bemowo = offers(page).filter({ has: page.locator("h3", { hasText: "Bemowo" }) });
  assert.equal(await bemowo.count(), 1);
  assert.equal(await bemowo.locator(".also-on a", { hasText: "OLX" }).getAttribute("href"), "https://www.olx.pl/");
  await bemowo.getByRole("button", { name: "Nie pasuje" }).click();
  await bemowo.getByRole("button", { name: "Odrzuć ofertę" }).click();
  assert.equal(await offers(page).count(), 2, "odrzucenie chowa oba ogłoszenia");
  assert.match(await statusTab(page, "Odrzucone").textContent(), /\(1\)/);
  await statusTab(page, "Odrzucone").click();
  assert.equal(await offers(page).count(), 1);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("strategie: pełne kryteria pod własną nazwą i filtr ofert po strategii", async () => {
  const page = await newPage();
  await createSpace(page);
  const id = new URL(page.url()).searchParams.get("s");
  await page.locator('.tab[data-view="criteria"]').click();
  assert.equal(await page.locator(".strategy-heading").count(), 0, "z jedną strategią bez dodatkowego nagłówka");
  await page.getByRole("button", { name: "+ Nowa strategia" }).click();
  await page.getByLabel("Nazwa strategii").fill("Większe");
  // ta sama karta Budżet i Mieszkanie, ale dla nowej strategii
  await page.locator(".card", { hasText: "Budżet miesięczny" }).locator("input").first().fill("4500");
  await page.locator(".card", { hasText: "Liczba pokoi" }).getByRole("button", { name: "więcej" }).first().click();
  await page.locator(".chip", { hasText: "Ursynów" }).click();
  assert.match(await page.locator(".strategy-heading").textContent(), /Większe/);
  await page.locator(".save-bar").getByRole("button", { name: "Zapisz" }).click();
  await page.reload();
  await page.locator('.tab[data-view="criteria"]').click();
  // główna bez zmian
  assert.equal(await page.locator(".card", { hasText: "Budżet miesięczny" }).locator("input").first().inputValue(), "3600");
  assert.doesNotMatch(await page.locator(".chip", { hasText: "Ursynów" }).getAttribute("class"), /want/);
  await page.locator(".strategy-chips .chip", { hasText: "Większe" }).click();
  assert.equal(await page.locator(".card", { hasText: "Budżet miesięczny" }).locator("input").first().inputValue(), "4500");
  assert.equal(await page.locator(".card", { hasText: "Liczba pokoi" }).locator(".stepper span").first().textContent(), "3");
  assert.match(await page.locator(".chip", { hasText: "Ursynów" }).getAttribute("class"), /want/);
  const sid = await page.evaluate((id) => {
    const data = JSON.parse(localStorage.getItem("mieszkania-demo-v2"));
    const prof = Object.values(data.spaces[id].profiles)[0];
    const st = prof.doc.criteria.strategies[0].id;
    prof.offers["big"] = { id: "big", mode: "wynajem", status: "nowa", dzielnica: "Ursynów", ulica: "Puławska 1", pokoje: 3, metraz: 60,
      cena: 3800, czynsz: 400, media: 200, dodano: "2099-01-01", strategie: [st] };
    localStorage.setItem("mieszkania-demo-v2", JSON.stringify(data));
    return st;
  }, id);
  assert.ok(sid);
  await page.reload(); await page.locator(".offer").first().waitFor();
  assert.equal(await offers(page).count(), 4);
  assert.match(await offers(page).first().locator(".fact.strategy").textContent(), /Większe/);
  await page.getByLabel("Strategia").selectOption({ label: "Większe" });
  assert.equal(await offers(page).count(), 1);
  assert.match(await statusTab(page, "Do oceny").textContent(), /\(1\)/);
  await page.getByLabel("Strategia").selectOption({ label: "Główna" });
  assert.equal(await offers(page).count(), 3, "stare oferty bez strategii należą do głównej");
  // usunięcie strategii
  await page.locator('.tab[data-view="criteria"]').click();
  await page.locator(".strategy-chips .chip", { hasText: "Większe" }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Usuń strategię" }).click();
  await page.locator(".save-bar").getByRole("button", { name: "Zapisz" }).click();
  assert.equal(await page.locator(".strategy-chips .chip", { hasText: "Większe" }).count(), 0);
  await page.locator('.tab[data-view="offers"]').click();
  assert.equal(await page.getByLabel("Strategia").count(), 0, "z jedną strategią bez filtra");
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("ustawienia: ciemny motyw i większy tekst zostają po odświeżeniu", async () => {
  const page = await newPage();
  await createSpace(page);
  const html = page.locator("html");
  assert.equal(await html.getAttribute("data-theme"), "light");
  await page.getByRole("button", { name: "Ustawienia" }).click();
  assert.match(await page.locator("h1").textContent(), /Ustawienia/);
  await page.getByRole("button", { name: "Ciemny" }).click();
  await page.getByRole("button", { name: "Większy" }).click();
  assert.equal(await html.getAttribute("data-theme"), "dark");
  assert.equal(await page.locator('meta[name="theme-color"]').getAttribute("content"), "#1E2320");
  await page.reload(); await page.locator(".offer").first().waitFor();
  assert.equal(await html.getAttribute("data-theme"), "dark");
  assert.equal(await html.getAttribute("data-text"), "large");
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.equal(bg, "rgb(30, 35, 32)");
  await page.getByRole("button", { name: "Ustawienia" }).click();
  await page.getByRole("button", { name: "Jasny" }).click();
  assert.equal(await html.getAttribute("data-theme"), "light");
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("motyw systemowy idzie za ustawieniem telefonu", async () => {
  const page = await newPage({ colorScheme: "dark" });
  await createSpace(page);
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await page.context().close();
});

test("instalacja: manifest z ikonami, service worker i powrót do ostatniej wyszukiwarki", async () => {
  const page = await newPage();
  await createSpace(page);
  const search = new URL(page.url()).search;
  const manifest = await page.evaluate(async () => {
    const href = document.querySelector('link[rel="manifest"]').href;
    const m = await (await fetch(href)).json();
    const icons = await Promise.all(m.icons.map(async (i) => (await fetch(new URL(i.src, href))).headers.get("content-type")));
    return { ...m, iconTypes: icons };
  });
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.icons.some((i) => i.sizes === "192x192") && manifest.icons.some((i) => i.sizes === "512x512"));
  assert.ok(manifest.icons.some((i) => i.purpose === "maskable"));
  assert.deepEqual([...new Set(manifest.iconTypes)], ["image/png"]);
  const sw = await page.evaluate(async () => (await navigator.serviceWorker.ready).active?.scriptURL || "");
  assert.match(sw, /sw\.js$/);
  // start z ikony: adres z manifestu bez ?s= wraca do ostatniej wyszukiwarki
  await page.goto(new URL(manifest.start_url, base).href);
  await page.waitForURL((u) => u.search === search);
  await page.locator(".offer").first().waitFor();
  // zwykłe wejście na stronę główną nadal pokazuje tworzenie nowej wyszukiwarki
  await page.goto(base);
  await page.getByPlaceholder("np. Mieszkanie dla Ani").waitFor();
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("inne urządzenie: link z Ustawień otwiera te same profile, a strona startowa przyjmuje wklejony link", async () => {
  const page = await newPage();
  await createSpace(page, "Wspólna");
  await page.getByRole("button", { name: "Ustawienia" }).click();
  const link = await page.getByLabel("Link do wyszukiwarki").inputValue();
  assert.equal(link, page.url().split("&")[0]);
  // drugie urządzenie: osobna przeglądarka bez danych, start z ikony bez linku
  const other = await newPage();
  await other.goto(base + "?app=1");
  await other.getByText("Masz już wyszukiwarkę?").waitFor();
  await other.getByLabel("Link do wyszukiwarki").fill("zły tekst");
  await other.getByRole("button", { name: "Otwórz", exact: true }).click();
  assert.match(await other.locator("#toast").textContent(), /nie wygląda na link/);
  assert.equal(await other.getByText("Wróć do ostatnio otwartej").count(), 0);
  await other.getByLabel("Link do wyszukiwarki").fill(link);
  await other.getByRole("button", { name: "Otwórz", exact: true }).click();
  await other.waitForURL(/\?s=/);
  assert.equal(new URL(other.url()).searchParams.get("s"), new URL(link).searchParams.get("s"));
  // app.js zapamiętuje wyszukiwarkę dopiero po wczytaniu konfiguracji (top-level await), czasem już po zdarzeniu load
  await other.waitForFunction(() => localStorage.getItem("mieszkania-ostatnia"));
  // od teraz ikona otwiera ją od razu
  await other.goto(base + "?app=1");
  await other.waitForURL(/\?s=/, { waitUntil: "commit" });
  await other.goto(base);
  await other.getByText("Wróć do ostatnio otwartej").waitFor();
  assert.deepEqual([...page.errors, ...other.errors], []);
  await page.context().close(); await other.context().close();
});

test("zgłoszenie błędu: wysłanie z Ustawień, lista ze statusem, dane techniczne i ochrona przed HTML", async () => {
  const page = await newPage({ viewport: { width: 390, height: 844 } });
  await createSpace(page);
  await page.getByRole("button", { name: "Kryteria" }).click();
  await page.getByRole("button", { name: "Ustawienia" }).click();
  const card = page.locator("#zglos-blad");
  assert.equal(await card.locator("select").inputValue(), "criteria", "podpowiada widok, z którego przyszedł");
  await card.getByRole("button", { name: "Wyślij zgłoszenie" }).click();
  assert.equal(await page.locator(".report").count(), 0, "pusty opis nie jest wysyłany");
  await page.evaluate(() => console.error(new Error("testowy wyjątek")));
  await card.getByLabel("Opis problemu").fill('<img src=x onerror="window.hacked=1"> Zapis kryteriów nie działa');
  await card.getByRole("button", { name: "Wyślij zgłoszenie" }).click();
  await page.locator(".report").first().waitFor();
  assert.match(await page.locator(".report .report-badge").first().textContent(), /Czeka na sprawdzenie/);
  assert.match(await page.locator(".report-text").first().textContent(), /<img src=x/);
  assert.equal(await page.evaluate(() => window.hacked), undefined);
  assert.equal(await card.getByLabel("Opis problemu").inputValue(), "", "pole czyści się po wysłaniu");
  const saved = await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem("mieszkania-demo-v2"));
    return Object.values(Object.values(d.spaces)[0].reports)[0];
  });
  assert.equal(saved.status, "nowe");
  assert.equal(saved.gdzie, "Kryteria");
  assert.equal(saved.ekran, "390x844");
  assert.match(saved.wersja, /^\d{10}$/);
  assert.ok(saved.bledy.some((b) => b.includes("testowy wyjątek")));
  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(sw <= 390, "bez poziomego przewijania na telefonie");
  await page.context().close();
});

test("oferta bez kwoty czynszu pokazuje, że koszt jest bez czynszu", async () => {
  const page = await newPage();
  await createSpace(page);
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem("mieszkania-demo-v2"));
    const sp = Object.values(d.spaces)[0];
    const prof = Object.values(sp.profiles)[0];
    const o = Object.values(prof.offers)[0];
    delete o.czynsz; o.media = 300; o.cena = 3000;
    localStorage.setItem("mieszkania-demo-v2", JSON.stringify(d));
  });
  await page.reload(); await page.locator(".offer").first().waitFor();
  const warn = page.locator(".price-warn");
  assert.equal(await warn.count(), 1);
  assert.match(await warn.textContent(), /bez czynszu/);
  assert.match(await warn.locator("xpath=..").textContent(), /czynsz \?/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("nieaktywny profil: status, wyraźny komunikat, wznowienie i wyłączenie w Ustawieniach", async () => {
  const page = await newPage();
  await page.clock.install({ time: new Date("2027-01-20T12:00:00Z") });
  await createSpace(page);
  const id = new URL(page.url()).searchParams.get("s");
  await page.evaluate((id) => {
    const data = JSON.parse(localStorage.getItem("mieszkania-demo-v2"));
    const prof = Object.values(data.spaces[id].profiles)[0];
    prof.doc.createdAt = "2027-01-05T10:00:00Z";
    prof.doc.lastActivityAt = "2027-01-10T10:00:00Z";
    localStorage.setItem("mieszkania-demo-v2", JSON.stringify(data));
  }, id);
  await page.reload();
  const banner = page.locator(".inactive-banner");
  await banner.waitFor();
  assert.match(await banner.textContent(), /jest nieaktywny.*Od 10 dni nic tu nie zmieniono.*wstrzymane/);
  assert.match(await page.locator(".profile-chip.is-active").textContent(), /nieaktywny/);
  assert.match(await page.locator(".search-bar").textContent(), /wstrzymane \(profil nieaktywny\)/);

  // ocena oferty to zmiana: profil wraca do aktywnych
  await offers(page).first().getByRole("button", { name: /Podoba mi się/ }).click();
  await page.waitForFunction(() => !document.querySelector(".inactive-banner"));
  assert.equal(await page.locator(".chip-status").count(), 0);

  // znowu nieaktywny, tym razem przycisk „Wznów wyszukiwanie”
  await page.evaluate((id) => {
    const data = JSON.parse(localStorage.getItem("mieszkania-demo-v2"));
    Object.values(data.spaces[id].profiles)[0].doc.lastActivityAt = "2027-01-10T10:00:00Z";
    localStorage.setItem("mieszkania-demo-v2", JSON.stringify(data));
  }, id);
  await page.reload();
  await banner.getByRole("button", { name: "Wznów wyszukiwanie" }).click();
  await page.waitForFunction(() => !document.querySelector(".inactive-banner"));
  assert.match(await page.locator(".search-bar").textContent(), /Zlecono/);

  // wyłączenie w Ustawieniach
  await page.evaluate((id) => {
    const data = JSON.parse(localStorage.getItem("mieszkania-demo-v2"));
    const doc = Object.values(data.spaces[id].profiles)[0].doc;
    doc.lastActivityAt = "2027-01-10T10:00:00Z"; delete doc.searchRequestedAt;
    localStorage.setItem("mieszkania-demo-v2", JSON.stringify(data));
  }, id);
  await page.reload();
  await banner.getByRole("button", { name: "Ustawienia" }).click();
  const card = page.locator("#inactivity");
  assert.match(await card.textContent(), /nieaktywny: wyszukiwanie wstrzymane \(10 dni bez zmian\)/);
  await card.getByRole("button", { name: "Nie wstrzymuj" }).click();
  await page.waitForFunction(() => /nie wstrzymuje się/.test(document.querySelector("#inactivity").textContent));
  await page.locator('.tab[data-view="offers"]').click();
  assert.equal(await banner.count(), 0);
  const crit = await page.evaluate((id) => Object.values(JSON.parse(localStorage.getItem("mieszkania-demo-v2")).spaces[id].profiles)[0].doc.criteria, id);
  assert.equal(crit.pauseInactive, false);
  assert.ok(crit.rent && crit.schedule, "reszta kryteriów została");
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("filtry ofert: dzielnica, bez pośrednika, cena, licznik, pamięć i czyszczenie", async () => {
  const page = await newPage();
  await createSpace(page);
  assert.equal(await offers(page).count(), 3);
  await page.getByRole("button", { name: "Filtry", exact: true }).click();
  const panel = page.locator(".filters");
  await panel.getByRole("button", { name: "Bielany" }).click();
  assert.equal(await offers(page).count(), 1);
  assert.match(await offers(page).first().textContent(), /Bielany/);
  await panel.getByRole("button", { name: "Bielany" }).click();
  await panel.getByLabel("Bez pośrednika").check();
  assert.equal(await offers(page).count(), 1);
  await panel.getByLabel("Bez pośrednika").uncheck();
  await panel.getByLabel("Miesięcznie do (zł)").fill("3700");
  await panel.getByLabel("Miesięcznie do (zł)").press("Enter");
  // pełne koszty: Bemowo 3700, Bielany 3350, Śródmieście 3550
  await page.waitForFunction(() => document.querySelectorAll(".offer").length === 3);
  await page.locator(".filters").getByLabel("Miesięcznie do (zł)").fill("3600");
  await page.locator(".filters").getByLabel("Miesięcznie do (zł)").press("Enter");
  await page.waitForFunction(() => document.querySelectorAll(".offer").length === 2);
  assert.match(await statusTab(page, "Do oceny").textContent(), /\(2\)/);
  await page.locator(".filters").getByRole("button", { name: "Gotowe" }).click();
  assert.match(await page.locator(".filter-summary").textContent(), /do 3600 zł\/mies\./);
  assert.match(await page.locator(".filter-btn").textContent(), /Filtry \(1\)/);
  await page.reload();
  await offers(page).first().waitFor();
  assert.equal(await offers(page).count(), 2, "filtry zostają po odświeżeniu");
  await page.locator(".filter-summary").getByRole("button", { name: "Wyczyść" }).click();
  assert.equal(await offers(page).count(), 3);
  assert.equal(await page.locator(".filter-summary").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("filtry: brak wyników pokazuje przycisk czyszczenia", async () => {
  const page = await newPage();
  await createSpace(page);
  await page.getByRole("button", { name: "Filtry", exact: true }).click();
  await page.locator(".filters").getByLabel("Metraż od (m²)").fill("200");
  await page.locator(".filters").getByLabel("Metraż od (m²)").press("Enter");
  await page.getByText("Nic nie pasuje do filtrów").waitFor();
  await page.locator(".empty").getByRole("button", { name: "Wyczyść filtry" }).click();
  assert.equal(await offers(page).count(), 3);
  await page.context().close();
});
