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
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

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
  await page.locator(".opinion .chip", { hasText: "Za drogo" }).click();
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
  await page.getByRole("button", { name: "Dodaj" }).click();
  await page.getByPlaceholder(/sypialnia przechodnia/).fill("ciemne MEBLE");
  await page.getByRole("button", { name: "Dodaj" }).click();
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
    const data = JSON.parse(localStorage.getItem("mieszkania-demo"));
    data.spaces[id].offers["x"] = { id: "x", mode: "wynajem", status: "nowa", dzielnica: '<img src=x onerror="window.__xss=1">',
      link: "javascript:window.__xss=1", cena: 1, dodano: "2099-01-01" };
    localStorage.setItem("mieszkania-demo", JSON.stringify(data));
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
