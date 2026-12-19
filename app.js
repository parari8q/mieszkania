import {
  DEMO, createSpace, saveSpace, watchSpace, watchProfiles, createProfile, saveProfile, watchOffers, updateOffer,
  watchReports, addReport
} from "./store.js?v=2026121902";
import {
  DISTRICTS, defaultCriteria, mergeDefaults, daysSince, pricePerM2, buildingYear, statusOf, countByStatus,
  filterOffers, sortOffers, nextDistrictState, addAvoid, buildRejectOpinion, safeUrl, randomId, isValidSpaceId,
  activeProfiles, pickProfile, profileNameError, isValidProfileId, parseSpaceLink,
  SCHEDULE_HOURS, WEEKDAYS, normalizeSchedule, nextRun, describeRun, searchState, everReviewed, warsawParts,
  monthlyCost, priceChange, flagsOf, groupDuplicates, otherListings,
  strategiesOf, offerStrategies, newStrategy, MAIN_STRATEGY, MAIN_STRATEGY_NAME, MAX_STRATEGIES,
  REPORT_LABELS, REPORT_MAX, reportStatus, buildReport, sortReports,
  INACTIVE_DAYS, activityState, needsActivityTouch,
  normalizeFilters, activeFilterCount, applyFilters, filterOptions, EMPTY_FILTERS
} from "./logic.js?v=2026121902";

/* ---------- stałe ---------- */
const REJECT_REASONS = ["Za drogo", "Za małe", "Brzydkie wnętrze", "Zła lokalizacja", "Zły układ", "Mała kuchnia", "Ciemne meble", "Podejrzane"];
const STATUS_TABS = [
  { key: "nowa", label: "Do oceny" },
  { key: "ulubiona", label: "Ulubione" },
  { key: "aktywne", label: "Wszystkie" },
  { key: "odrzucona", label: "Odrzucone" },
  { key: "nieaktualna", label: "Nieaktualne" }
];

/* ---------- pomocnicze ---------- */
const $app = document.getElementById("app");
const $tabs = document.getElementById("tabs");
const $toast = document.getElementById("toast");
const $spaceName = document.getElementById("spaceName");

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "html") continue; // celowo nieobsługiwane: tylko textContent
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    n.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return n;
}
const fmt = new Intl.NumberFormat("pl-PL");
const clock = (d) => new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", hour: "2-digit", minute: "2-digit" }).format(d);
const dateTime = (d) => new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);
const money = (v) => (v || v === 0) ? `${fmt.format(Math.round(v))} zł` : "brak danych";
const shortDate = (d) => { const m = /^\d{4}-(\d{2})-(\d{2})/.exec(d || ""); return m ? `${Number(m[2])}.${m[1]}` : ""; };
function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => $toast.classList.remove("show"), 2200);
}
function clone(o) { return JSON.parse(JSON.stringify(o)); }

/* ---------- stan ---------- */
const params = new URLSearchParams(location.search);
const spaceId = params.get("s");
const PROFILE_KEY = "mieszkania-profil-" + spaceId;
const remembered = () => { try { return localStorage.getItem(PROFILE_KEY); } catch { return null; } };
const remember = (id) => { try { localStorage.setItem(PROFILE_KEY, id); } catch { /* blokada */ } };
const state = {
  space: null,
  profiles: [],     // wszystkie profile (także usunięte)
  profileId: null,
  profile: null,    // bieżący profil z kryteriami
  addingProfile: false,
  offers: [],
  view: "offers",
  status: "nowa",
  sort: "newest",
  strategy: "all",  // filtr ofert po strategii
  strategyEdit: "main", // strategia edytowana w kryteriach
  draft: null,      // edytowane kryteria
  dirty: false,
  openOpinion: null,
  prevView: "offers", // widok sprzed wejścia w Ustawienia (podpowiedź „gdzie” w zgłoszeniu)
  reports: [],
  reportsError: false,
  reportDraft: "",
  filters: { ...EMPTY_FILTERS }, // filtry ofert bieżącego profilu (pamiętane na tym urządzeniu)
  filtersOpen: false
};
const FILTERS_KEY = (pid) => "mieszkania-filtry-" + spaceId + "-" + pid;
const loadFilters = (pid) => { try { return normalizeFilters(JSON.parse(localStorage.getItem(FILTERS_KEY(pid)))); } catch { return { ...EMPTY_FILTERS }; } };
function setFilters(patch) {
  state.filters = normalizeFilters({ ...state.filters, ...patch });
  try { localStorage.setItem(FILTERS_KEY(state.profileId), JSON.stringify(state.filters)); } catch { /* blokada */ }
  render();
}
const APP_VERSION = new URL(import.meta.url).searchParams.get("v") || "dev";

let migrating = false;
let unsubOffers = () => {};

/* ---------- start ---------- */
// Ostatnio otwierana wyszukiwarka: aplikacja z ekranu głównego startuje od adresu bez ?s=, więc wraca do niej.
const LAST_SPACE_KEY = "mieszkania-ostatnia";
if (spaceId && isValidSpaceId(spaceId)) { try { localStorage.setItem(LAST_SPACE_KEY, location.search); } catch { /* blokada */ } }
const lastSpace = () => { try { return localStorage.getItem(LAST_SPACE_KEY); } catch { return null; } };
if (!spaceId && params.has("app") && lastSpace()) location.replace("./" + lastSpace());
else if (!spaceId) renderLanding();
else if (!isValidSpaceId(spaceId)) { $app.replaceChildren(errorBox("Ten link jest niepełny albo uszkodzony.")); }
else start();

async function start() {
  $tabs.hidden = false;
  $tabs.addEventListener("click", (e) => {
    const b = e.target.closest(".tab");
    if (!b) return;
    if (state.view === "criteria" && state.dirty && b.dataset.view !== "criteria") {
      if (!window.confirm("Masz niezapisane zmiany w kryteriach. Wyjść bez zapisu?")) return;
      state.dirty = false; state.draft = null;
    }
    if (b.dataset.view === "settings" && state.view !== "settings") state.prevView = state.view;
    state.view = b.dataset.view;
    [...$tabs.children].forEach((t) => t.classList.toggle("is-active", t === b));
    render();
    window.scrollTo({ top: 0 });
  });

  const timer = setTimeout(() => {
    if (!state.space) $app.replaceChildren(errorBox("Nie udało się wczytać danych. Sprawdź połączenie i odśwież stronę."));
  }, 10000);

  const fail = (err) => { clearTimeout(timer); console.error(err); $app.replaceChildren(errorBox("Brak dostępu do danych (" + (err.code || "błąd") + ").")); };
  let profilesStarted = false;

  watchSpace(spaceId, (doc) => {
    clearTimeout(timer);
    if (!doc) { $app.replaceChildren(errorBox("Nie ma wyszukiwarki pod tym linkiem. Sprawdź, czy link jest pełny.")); return; }
    state.space = doc;
    $spaceName.textContent = doc.name || "Szukam mieszkania";
    document.title = doc.name || "Szukam mieszkania";
    if (!profilesStarted) {
      profilesStarted = true;
      watchProfiles(spaceId, onProfiles, fail);
      watchReports(spaceId, (list) => {
        state.reports = sortReports(list); state.reportsError = false;
        if (state.view === "settings") updateReportList();
      }, (err) => { console.warn(err); state.reportsError = true; if (state.view === "settings") updateReportList(); });
    }
    else safeRender();
  }, fail);
}

async function onProfiles(list) {
  state.profiles = list;
  if (!activeProfiles(list).length) {
    // Starsza wyszukiwarka bez profili albo wszystkie usunięte: tworzymy pierwszy profil.
    if (migrating) return;
    migrating = true;
    const id = randomId().slice(0, 12);
    await createProfile(spaceId, id, {
      name: "Profil 1", criteria: mergeDefaults(state.space?.criteria), createdAt: new Date().toISOString()
    }).catch((e) => { console.error(e); $app.replaceChildren(errorBox("Nie udało się utworzyć profilu.")); });
    migrating = false;
    return;
  }
  const urlP = params.get("p");
  const id = pickProfile(list, isValidProfileId(urlP) ? urlP : null, state.profileId || remembered());
  if (id !== state.profileId) switchProfile(id);
  else { setProfileDoc(); safeRender(); }
}

function switchProfile(id) {
  state.profileId = id;
  remember(id);
  state.draft = null; state.dirty = false; state.openOpinion = null; state.status = "nowa";
  state.offers = [];
  state.filters = loadFilters(id); state.filtersOpen = false;
  setProfileDoc();
  unsubOffers();
  unsubOffers = watchOffers(spaceId, id, (offers) => {
    state.offers = offers;
    if (state.view === "offers") render();
  }, (err) => console.error(err));
  render();
}

function setProfileDoc() {
  const p = state.profiles.find((x) => x.id === state.profileId);
  state.profile = p ? { ...p, criteria: mergeDefaults(p.criteria) } : null;
}

function safeRender() {
  if (state.view !== "criteria" || !state.dirty) render();
}

function errorBox(msg) {
  return el("div", { class: "card empty" }, el("h3", {}, "Coś poszło nie tak"), el("p", {}, msg));
}

function render() {
  if (!state.space || !state.profile) return;
  const v = state.view;
  const nodes = [];
  if (DEMO) nodes.push(el("div", { class: "demo-banner" }, "Tryb demo: dane zapisują się tylko w tej przeglądarce. Po wklejeniu konfiguracji Firebase będą wspólne dla wszystkich z linkiem."));
  if (v !== "settings") nodes.push(profileBar());
  if (v === "offers" || v === "criteria") nodes.push(inactiveBanner());
  if (v === "settings") nodes.push(renderSettings());
  if (v === "offers") nodes.push(renderOffers());
  if (v === "criteria") nodes.push(renderCriteria());
  if (v === "about") nodes.push(renderAbout());
  $app.replaceChildren(...nodes);
}

/* ---------- ustawienia (tego urządzenia) ---------- */
const shareLink = () => location.origin + location.pathname + "?s=" + spaceId;

function renderSettings() {
  const S = window.mieszkaniaSettings;
  if (!S) return el("div", { class: "card" }, el("p", {}, "Ustawienia nie są dostępne w tej przeglądarce."));
  const cur = S.load();
  const row = (title, sub, control) => el("div", { class: "toggle-row" },
    el("div", {}, el("div", { class: "t-title" }, title), sub ? el("div", { class: "t-sub" }, sub) : null), control);

  const theme = segmented([["system", "Jak w telefonie"], ["light", "Jasny"], ["dark", "Ciemny"]], cur.theme, (t) => S.save({ theme: t }), "small");
  const text = segmented([["normal", "Zwykły"], ["large", "Większy"]], cur.text, (t) => S.save({ text: t }), "small");

  const installBox = el("div", {});
  const drawInstall = () => {
    let content;
    if (S.installed()) content = el("p", { class: "hint", style: "margin:0" }, "Aplikacja jest zainstalowana na tym urządzeniu.");
    else if (S.canInstall()) content = el("button", { class: "btn btn-primary btn-sm", onclick: async () => {
      if (await S.install()) toast("Zainstalowano. Ikona jest na ekranie głównym.");
      drawInstall();
    } }, "Zainstaluj aplikację");
    else content = el("p", { class: "hint", style: "margin:0" },
      /iPhone|iPad/.test(navigator.userAgent)
        ? "W Safari: przycisk Udostępnij, potem „Do ekranu początkowego”."
        : "W Chrome: menu ⋮, potem „Zainstaluj aplikację” albo „Dodaj do ekranu głównego”.");
    installBox.replaceChildren(content);
    window.addEventListener("mieszkania-install", drawInstall, { once: true });
  };
  drawInstall();

  return el("div", { class: "settings" },
    el("div", { class: "section-head" }, el("h1", {}, "Ustawienia"), el("span", { class: "hint" }, "Wygląd i instalacja dotyczą tylko tego urządzenia")),
    el("div", { class: "card section" },
      el("div", { class: "section-head" }, el("h2", {}, "Wygląd")),
      row("Motyw", "ciemny jest wygodniejszy wieczorem", theme),
      row("Wielkość tekstu", null, text)),
    el("div", { class: "card section" },
      el("div", { class: "section-head" }, el("h2", {}, "Na innym urządzeniu")),
      el("p", { class: "hint", style: "margin:0 0 12px" }, "Profile, kryteria i oferty są wspólne dla wszystkich urządzeń z tym linkiem. Otwórz go raz na komputerze albo drugim telefonie (albo wklej na stronie startowej aplikacji), a urządzenie go zapamięta."),
      el("div", { class: "add-tag" },
        el("input", { class: "input", readonly: true, value: shareLink(), "aria-label": "Link do wyszukiwarki", onfocus: (e) => e.target.select() }),
        el("button", { class: "btn", onclick: async () => {
          try { await navigator.clipboard.writeText(shareLink()); toast("Skopiowano link"); } catch { toast("Zaznacz link i skopiuj go ręcznie"); }
        } }, "Kopiuj"))),
    el("div", { class: "card section" },
      el("div", { class: "section-head" }, el("h2", {}, "Aplikacja na telefonie")),
      el("p", { class: "hint", style: "margin:0 0 12px" }, "Po instalacji wyszukiwarka ma własną ikonę na ekranie głównym, otwiera się na pełnym ekranie i od razu na tej wyszukiwarce."),
      installBox),
    inactivityCard(row),
    reportCard());
}

/** Ustawienie wspólne dla wszystkich urządzeń: wstrzymywanie wyszukiwania w nieaktywnych profilach. */
function inactivityCard(row) {
  const rows = activeProfiles(state.profiles).map((p) => {
    const act = activityState(p);
    const sub = !act.enabled ? "nie wstrzymuje się, szuka według harmonogramu"
      : act.inactive ? `nieaktywny: wyszukiwanie wstrzymane (${act.idleDays} ${dayWord(act.idleDays)} bez zmian)`
      : act.idleDays ? `aktywny, ostatnia zmiana ${act.idleDays} ${dayWord(act.idleDays)} temu` : "aktywny, zmiany dzisiaj";
    return row(p.name || "Bez nazwy", sub, segmented([["on", "Wstrzymuj"], ["off", "Nie wstrzymuj"]], act.enabled ? "on" : "off", async (v) => {
      try {
        await saveProfile(spaceId, p.id, { criteria: { ...(p.criteria || {}), pauseInactive: v === "on" } });
        if (v === "off") touchActivity(p.id);
        toast(v === "on" ? `„${p.name}”: wstrzymanie po ${INACTIVE_DAYS} dniach bez zmian` : `„${p.name}”: wyszukiwanie bez wstrzymywania`);
      } catch (e) { console.error(e); toast("Nie udało się zapisać"); }
    }, "small"));
  });
  return el("div", { class: "card section", id: "inactivity" },
    el("div", { class: "section-head" }, el("h2", {}, "Nieaktywne profile"), el("span", { class: "hint" }, "Wspólne dla wszystkich urządzeń")),
    el("p", { class: "hint", style: "margin:0 0 8px" }, `Gdy w profilu przez ${INACTIVE_DAYS} dni nikt niczego nie zmieni (oceny, odrzucenia, kryteria, „Wyszukaj teraz”), profil dostaje status „nieaktywny” i automatyczne wyszukiwanie dla niego się wstrzymuje. Wraca po dowolnej zmianie albo po kliknięciu „Wznów wyszukiwanie”.`),
    rows);
}

/* ---------- zgłoszenia błędów ---------- */
const REPORT_PLACES = [["offers", "Oferty"], ["criteria", "Kryteria"], ["about", "Jak to działa"], ["settings", "Ustawienia"], ["other", "Coś innego"]];
let $reportList = null;

function reportCard() {
  const where = el("select", { class: "input", "aria-label": "Gdzie wystąpił problem" },
    ...REPORT_PLACES.map(([v, l]) => el("option", { value: v, selected: v === state.prevView }, l)));
  const text = el("textarea", {
    class: "input", maxlength: String(REPORT_MAX), "aria-label": "Opis problemu",
    placeholder: "Co się stało i co próbowałeś/aś zrobić? Np. „Po kliknięciu Zapisz w Kryteriach nic się nie dzieje.”",
    oninput: (e) => { state.reportDraft = e.target.value; }
  });
  text.value = state.reportDraft;
  const send = el("button", { class: "btn btn-primary", onclick: async () => {
    const { doc, error } = buildReport({
      opis: text.value,
      gdzie: REPORT_PLACES.find(([v]) => v === where.value)?.[1],
      profil: state.profile?.name,
      wersja: APP_VERSION,
      urzadzenie: navigator.userAgent + (window.mieszkaniaSettings?.installed() ? " (aplikacja)" : ""),
      ekran: `${window.innerWidth}x${window.innerHeight}`,
      bledy: window.mieszkaniaErrors ? window.mieszkaniaErrors() : []
    });
    if (error) { toast(error); text.focus(); return; }
    send.disabled = true;
    const typed = text.value;
    state.reportDraft = ""; // przed zapisem: zapis może od razu przerysować widok
    try {
      await addReport(spaceId, randomId().slice(0, 16), doc);
      text.value = "";
      toast("Dziękujemy! Zgłoszenie zostanie sprawdzone w ciągu godziny.");
    } catch (e) {
      console.error(e);
      state.reportDraft = typed;
      toast("Nie udało się wysłać zgłoszenia. Spróbuj później.");
    } finally { send.disabled = false; }
  } }, "Wyślij zgłoszenie");
  $reportList = el("div", { class: "report-list" });
  updateReportList();
  return el("div", { class: "card section", id: "zglos-blad" },
    el("div", { class: "section-head" }, el("h2", {}, "Zgłoś błąd")),
    el("p", { class: "hint", style: "margin:0 0 12px" }, "Coś nie działa albo działa dziwnie? Opisz to. Claude sprawdza zgłoszenia co godzinę (7–22): prawdziwe błędy naprawia, a jeśli to nie błąd, odpisze tutaj, jak to działa. Zgłoszenia widzą wszyscy z tym linkiem."),
    el("label", { class: "field" }, el("span", { class: "label" }, "Gdzie"), where),
    el("label", { class: "field", style: "margin-top:10px" }, el("span", { class: "label" }, "Co się stało"), text),
    el("div", { style: "margin-top:10px" }, send),
    $reportList);
}

function updateReportList() {
  if (!$reportList) return;
  if (state.reportsError) {
    $reportList.replaceChildren(el("p", { class: "hint" }, "Lista zgłoszeń jest chwilowo niedostępna."));
    return;
  }
  if (!state.reports.length) { $reportList.replaceChildren(); return; }
  $reportList.replaceChildren(
    el("h3", {}, "Zgłoszenia"),
    ...state.reports.slice(0, 20).map((r) => {
      const st = reportStatus(r);
      const when = r.createdAt ? dateTime(new Date(r.createdAt)) : "";
      return el("div", { class: "report report-" + st },
        el("div", { class: "report-head" },
          el("span", { class: "badge report-badge" }, REPORT_LABELS[st]),
          el("span", { class: "hint" }, [when, r.gdzie, r.profil].filter(Boolean).join(" · "))),
        el("p", { class: "report-text" }, r.opis || ""),
        r.odpowiedz ? el("p", { class: "report-answer" }, el("b", {}, "Odpowiedź: "), r.odpowiedz) : null);
    }));
}

/* ---------- profile ---------- */
function profileBar() {
  const list = activeProfiles(state.profiles);
  const chips = list.map((p) => el("button", {
    type: "button", class: "profile-chip" + (p.id === state.profileId ? " is-active" : ""),
    "aria-pressed": p.id === state.profileId ? "true" : "false",
    onclick: () => {
      if (p.id === state.profileId) return;
      if (state.dirty && !window.confirm("Masz niezapisane zmiany w kryteriach. Przełączyć profil bez zapisu?")) return;
      switchProfile(p.id);
      toast("Profil: " + (p.name || ""));
    }
  }, el("span", { class: "avatar", "aria-hidden": "true" }, (p.name || "?").trim().charAt(0).toUpperCase()), p.name || "Bez nazwy",
    activityState(p).inactive ? el("span", { class: "chip-status" }, "nieaktywny") : null));

  let form = null;
  if (state.addingProfile) {
    const name = el("input", { class: "input", placeholder: "Imię lub nazwa profilu", maxlength: "30", "aria-label": "Nazwa nowego profilu" });
    let mode = state.profile?.criteria.mode || "wynajem";
    const add = async () => {
      const err = profileNameError(name.value, state.profiles);
      if (err) { toast(err); name.focus(); return; }
      const id = randomId().slice(0, 12);
      try {
        await createProfile(spaceId, id, { name: name.value.trim(), criteria: defaultCriteria(mode), createdAt: new Date().toISOString() });
        state.addingProfile = false;
        state.view = "criteria";
        [...$tabs.children].forEach((t) => t.classList.toggle("is-active", t.dataset.view === "criteria"));
        switchProfile(id);
        toast("Dodano profil. Ustaw jego kryteria.");
      } catch (e) { console.error(e); toast("Nie udało się dodać profilu"); }
    };
    name.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } if (e.key === "Escape") { state.addingProfile = false; render(); } });
    form = el("div", { class: "profile-form" }, name,
      segmented([["wynajem", "Wynajem"], ["kupno", "Kupno"]], mode, (m) => { mode = m; }, "small"),
      el("button", { class: "btn btn-primary btn-sm", onclick: add }, "Dodaj"),
      el("button", { class: "btn btn-sm btn-ghost", onclick: () => { state.addingProfile = false; render(); } }, "Anuluj"));
    setTimeout(() => name.focus(), 0);
  }
  return el("div", { class: "profile-bar", role: "group", "aria-label": "Profile" },
    el("span", { class: "profile-label" }, "Profil"),
    chips,
    state.addingProfile ? null : el("button", { type: "button", class: "profile-chip add", onclick: () => { state.addingProfile = true; render(); } }, "+ Dodaj profil"),
    form);
}

/* ---------- strona startowa ---------- */
function renderLanding() {
  $tabs.hidden = true;
  let mode = "wynajem";
  const name = el("input", { class: "input", placeholder: "np. Mieszkanie dla Ani", maxlength: "60" });
  const person = el("input", { class: "input", placeholder: "np. Ania", maxlength: "30" });
  const seg = segmented([["wynajem", "Wynajem"], ["kupno", "Kupno"]], mode, (m) => { mode = m; });
  const go = el("button", { class: "btn btn-primary", onclick: async () => {
    go.disabled = true;
    const id = randomId();
    const criteria = defaultCriteria(mode);
    const now = new Date().toISOString();
    const doc = { name: name.value.trim() || "Szukam mieszkania", createdAt: now };
    const profile = {
      id: randomId().slice(0, 12),
      doc: { name: person.value.trim() || "Profil 1", criteria, createdAt: now },
      starterOffers: DEMO ? demoOffers() : []
    };
    try {
      await createSpace(id, doc, profile);
      location.search = "?s=" + id;
    } catch (e) {
      console.error(e); go.disabled = false; toast("Nie udało się utworzyć. Spróbuj ponownie.");
    }
  } }, "Utwórz wyszukiwarkę");

  // Wyszukiwarka założona gdzie indziej: aplikacja z ikony startuje bez linku, więc trzeba go raz wkleić.
  const linkInput = el("input", { class: "input", placeholder: "Wklej link z ?s=…", "aria-label": "Link do wyszukiwarki" });
  const openLink = () => {
    const q = parseSpaceLink(linkInput.value);
    if (!q) { toast("To nie wygląda na link do wyszukiwarki"); return; }
    location.href = "./" + q;
  };
  linkInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); openLink(); } });
  const last = lastSpace();
  const existing = el("div", { class: "card existing", style: "max-width:460px;margin:0 auto 16px;text-align:left" },
    el("h3", { style: "margin:0 0 4px" }, "Masz już wyszukiwarkę?"),
    el("p", { class: "hint", style: "margin:0 0 10px" }, "Wklej jej link (np. z telefonu albo od osoby, która ją założyła). To urządzenie zapamięta go na stałe."),
    el("div", { class: "add-tag" }, linkInput, el("button", { class: "btn", onclick: openLink }, "Otwórz")),
    last ? el("a", { class: "btn btn-sm btn-ghost", style: "margin-top:10px", href: "./" + last }, "Wróć do ostatnio otwartej") : null);

  $app.replaceChildren(
    el("section", { class: "hero" },
      el("h1", {}, "Spokojne szukanie mieszkania"),
      el("p", { class: "lead" }, "Ustaw kryteria raz. Codziennie rano pojawią się tu nowe, dopasowane oferty z OLX i Otodom, a Twoje oceny uczą przegląd, czego unikać."),
      existing,
      el("p", { class: "hint", style: "margin:0 0 10px" }, "albo załóż nową:"),
      el("div", { class: "card", style: "max-width:460px;margin:0 auto;text-align:left" },
        el("div", { class: "field" }, el("label", {}, "Nazwa"), name),
        el("div", { class: "field", style: "margin-top:14px" }, el("label", {}, "Pierwszy profil", el("span", { class: "sub" }, " imię, kolejne osoby dodasz później")), person),
        el("div", { class: "field", style: "margin-top:14px" }, el("span", { class: "label" }, "Czego szukasz?"), seg),
        el("div", { style: "margin-top:18px" }, go)
      ),
      el("div", { class: "steps" },
        stepCard("1", "Profile i kryteria", "Każda osoba ma swój profil: budżet, metraż, dzielnice i to, czego chce unikać."),
        stepCard("2", "Codzienny przegląd", "Nowe pasujące oferty trafiają do zakładki Oferty."),
        stepCard("3", "Oceny", "Polub albo odrzuć z powodem. Kolejne przeglądy to uwzględniają.")
      )
    )
  );
}
function stepCard(n, t, d) {
  return el("div", { class: "card step", style: "text-align:left" }, el("b", {}, n), el("h3", { style: "margin:4px 0" }, t), el("p", { class: "hint", style: "margin:0" }, d));
}

/* ---------- oferty ---------- */
function renderOffers() {
  const c = state.profile.criteria;
  const strats = strategiesOf(c);
  if (state.strategy !== "all" && !strats.some((x) => x.id === state.strategy)) state.strategy = "all";
  const mine = state.strategy === "all" ? state.offers : state.offers.filter((o) => offerStrategies(o, c).includes(state.strategy));
  const counts = countByStatus(mine, c.mode);
  const nFilters = activeFilterCount(state.filters);
  const filtered = nFilters ? applyFilters(mine, state.filters, c.mode) : mine;
  const shownCounts = nFilters ? countByStatus(filtered, c.mode) : counts;
  // to samo mieszkanie z kilku portali lub od kilku agentów pokazujemy jako jedną kartę
  const groups = groupDuplicates(sortOffers(filterOffers(filtered, c.mode, state.status), state.sort, c.mode));

  const head = el("div", { class: "section-head" },
    el("div", {},
      el("h1", {}, c.mode === "kupno" ? "Oferty sprzedaży" : "Oferty wynajmu")
    ),
    segmented([["wynajem", "Wynajem"], ["kupno", "Kupno"]], c.mode, async (m) => {
      await saveProfile(spaceId, state.profileId, { criteria: { ...c, mode: m } });
      touchActivity();
      toast(m === "kupno" ? "Przełączono na kupno" : "Przełączono na wynajem");
    }, "small")
  );

  const stats = el("div", { class: "stats" },
    statBox(counts.nowa, "do oceny"), statBox(counts.ulubiona, "ulubionych"),
    statBox(counts.odrzucona, "odrzuconych"), statBox(c.mode === "kupno" ? money(c.buy.maxPrice) : money(c.rent.maxTotal), "budżet")
  );

  const statusSeg = el("div", { class: "segmented small" },
    STATUS_TABS.map((t) => el("button", {
      class: state.status === t.key ? "is-active" : "",
      onclick: () => { state.status = t.key; render(); }
    }, `${t.label} ${shownCounts[t.key] ? "(" + shownCounts[t.key] + ")" : ""}`))
  );
  const sortSel = el("select", { class: "input", onchange: (e) => { state.sort = e.target.value; render(); } },
    [["newest", "Najnowsze"], ["cheap", "Najtańsze"], ["big", "Największe"], ["long", "Najdłużej na rynku"], ["rating", "Najwyżej ocenione"]]
      .map(([v, l]) => el("option", { value: v, selected: state.sort === v }, l))
  );

  const body = groups.length
    ? el("div", { class: "offers" }, groups.map((g) => offerCard(g, c)))
    : nFilters && mine.length
    ? el("div", { class: "card empty" },
        el("h3", {}, "Nic nie pasuje do filtrów"),
        el("p", {}, "Poluzuj filtry albo wyczyść je, żeby zobaczyć wszystkie oferty."),
        el("button", { class: "btn btn-sm", onclick: () => setFilters(EMPTY_FILTERS) }, "Wyczyść filtry"))
    : el("div", { class: "card empty" },
        el("h3", {}, state.status === "nowa" ? "Wszystko ocenione" : "Pusto"),
        el("p", {}, state.status === "nowa" ? "Nowe oferty pojawią się po kolejnym przeglądzie." : "Nie ma tu jeszcze żadnych ofert."));

  const firstTime = !everReviewed(state.profile) && !mine.length;
  if (firstTime) return el("div", {}, head, searchPanel(true));
  const strategySel = strats.length > 1
    ? el("select", { class: "input", "aria-label": "Strategia", onchange: (e) => { state.strategy = e.target.value; render(); } },
        [["all", "Wszystkie strategie"], ...strats.map((x) => [x.id, x.name])].map(([v, l]) => el("option", { value: v, selected: state.strategy === v }, l)))
    : null;
  const filterBtn = el("button", {
    class: "btn btn-sm filter-btn" + (nFilters ? " is-on" : ""), "aria-expanded": String(state.filtersOpen),
    onclick: () => { state.filtersOpen = !state.filtersOpen; render(); }
  }, nFilters ? `Filtry (${nFilters})` : "Filtry");
  return el("div", {}, head, searchPanel(false), stats,
    el("div", { class: "toolbar" }, statusSeg, el("div", { class: "toolbar-selects" }, filterBtn, strategySel, sortSel)),
    state.filtersOpen ? filterPanel(mine, c.mode) : null,
    !state.filtersOpen && nFilters ? filterSummary(c.mode) : null,
    body);
}

/* ---------- filtry ofert ---------- */
function filterPanel(offers, mode) {
  const f = state.filters;
  const opts = filterOptions(offers.filter((o) => (o.mode === "kupno" ? "kupno" : "wynajem") === mode));
  // dzielnice wybrane wcześniej zostają na liście, nawet gdy zniknęły z ofert
  const districts = [...new Set([...opts.districts, ...f.districts])];
  const numInput = (key, label, placeholder) => {
    const inp = el("input", { class: "input", type: "number", inputmode: "numeric", min: "0", placeholder, "aria-label": label, value: f[key] ?? "" });
    inp.addEventListener("change", () => setFilters({ [key]: inp.value }));
    return el("div", { class: "field" }, el("label", {}, label), inp);
  };
  const check = (key, label) => el("label", { class: "check" },
    el("input", { type: "checkbox", checked: f[key], onchange: (e) => setFilters({ [key]: e.target.checked }) }), label);
  return el("div", { class: "card filters", role: "group", "aria-label": "Filtry ofert" },
    el("div", { class: "filter-grid" },
      numInput("maxPrice", mode === "kupno" ? "Cena do (zł)" : "Miesięcznie do (zł)", mode === "kupno" ? "np. 800000" : "np. 3600"),
      numInput("minArea", "Metraż od (m²)", "np. 40"),
      el("div", { class: "field" }, el("label", {}, "Pokoje"),
        segmented([["", "Dowolnie"], ["1", "1+"], ["2", "2+"], ["3", "3+"], ["4", "4+"]], f.minRooms ? String(f.minRooms) : "", (v) => setFilters({ minRooms: v || null }), "small")),
      opts.sources.length > 1 || f.source
        ? el("div", { class: "field" }, el("label", {}, "Portal"),
            segmented([["", "Wszystkie"], ...[...new Set([...opts.sources, f.source].filter(Boolean))].map((x) => [x, x])], f.source, (v) => setFilters({ source: v }), "small"))
        : null),
    districts.length > 1 || f.districts.length
      ? el("div", { class: "field" }, el("label", {}, "Dzielnice"),
          el("div", { class: "reasons" }, districts.map((d) => {
            const on = f.districts.includes(d);
            return el("button", { type: "button", class: "chip" + (on ? " want" : ""), "aria-pressed": String(on),
              onclick: () => setFilters({ districts: on ? f.districts.filter((x) => x !== d) : [...f.districts, d] }) }, d);
          })))
      : null,
    el("div", { class: "filter-foot" },
      el("div", { class: "filter-checks" }, check("balcony", "Z balkonem"), check("privateOnly", "Bez pośrednika")),
      el("div", { style: "display:flex;gap:8px" },
        activeFilterCount(f) ? el("button", { class: "btn btn-sm btn-ghost", onclick: () => setFilters(EMPTY_FILTERS) }, "Wyczyść") : null,
        el("button", { class: "btn btn-sm btn-primary", onclick: () => { state.filtersOpen = false; render(); } }, "Gotowe"))));
}

/** Zwinięte filtry: krótka lista włączonych, żeby było widać, czemu ofert jest mniej. */
function filterSummary(mode) {
  const f = state.filters;
  const parts = [];
  if (f.maxPrice) parts.push(`do ${money(f.maxPrice)}${mode === "kupno" ? "" : "/mies."}`);
  if (f.minArea) parts.push(`od ${fmt.format(f.minArea)} m²`);
  if (f.minRooms) parts.push(`${f.minRooms}+ pok.`);
  if (f.districts.length) parts.push(f.districts.join(", "));
  if (f.source) parts.push(f.source);
  if (f.balcony) parts.push("z balkonem");
  if (f.privateOnly) parts.push("bez pośrednika");
  return el("div", { class: "filter-summary" },
    el("span", {}, "Filtry: " + parts.join(" · ")),
    el("button", { class: "btn btn-sm btn-ghost", onclick: () => setFilters(EMPTY_FILTERS) }, "Wyczyść"));
}

/* ---------- wyszukiwanie: przycisk i status ---------- */
function searchPanel(first) {
  const now = new Date();
  const p = state.profile;
  const st = searchState(p, now);
  const sched = normalizeSchedule(p.criteria.schedule);
  const next = describeRun(nextRun(sched, now), now);
  const h = warsawParts(now).hour;
  const nextSlot = SCHEDULE_HOURS.find((x) => x > h);
  const startsWhen = nextSlot ? `około ${nextSlot}:10` : `jutro około ${SCHEDULE_HOURS[0]}:10`;

  const btn = el("button", {
    class: "btn btn-primary" + (first ? "" : " btn-sm"),
    disabled: st.kind !== "idle",
    onclick: async () => {
      btn.disabled = true;
      try {
        await saveProfile(spaceId, state.profileId, { searchRequestedAt: new Date().toISOString() });
        toast("Zlecono wyszukiwanie");
      } catch (e) { console.error(e); btn.disabled = false; toast("Nie udało się zlecić wyszukiwania"); }
    }
  }, st.kind === "requested" ? "Zlecono" : st.kind === "running" ? "Szukam…" : first ? "Wyszukaj pierwsze oferty" : "Wyszukaj teraz");

  let status;
  if (st.kind === "requested") status = `Zlecono o ${clock(st.since)}. Wyszukiwanie ruszy ${startsWhen}, a oferty pojawią się tu same.`;
  else if (st.kind === "running") status = `Trwa wyszukiwanie (od ${clock(st.since)}). Zwykle trwa kilka minut, oferty pojawią się tu same.`;
  else {
    const last = p.lastReviewAt ? dateTime(new Date(p.lastReviewAt)) : (p.lastReview || "").replace("T", ", ");
    const act = activityState(p, now);
    status = [last ? `Ostatnie wyszukiwanie: ${last}.` : null,
      act.inactive ? "Automatyczne wyszukiwanie wstrzymane (profil nieaktywny)."
        : next ? `Następne automatycznie: ${next}.` : "Automatyczne wyszukiwanie jest wyłączone.",
      !act.inactive && act.enabled && next && act.daysLeft <= 2
        ? `Bez zmian od ${act.idleDays} ${dayWord(act.idleDays)}: za ${act.daysLeft} ${dayWord(act.daysLeft)} wyszukiwanie się wstrzyma.` : null
    ].filter(Boolean).join(" ");
  }
  const toSchedule = el("button", { class: "btn btn-sm btn-ghost", onclick: () => goTo("criteria", "schedule") }, first ? "Sprawdź kryteria" : "Harmonogram");

  if (first) {
    return el("div", { class: "card first-search" },
      el("h2", {}, "Pierwsze wyszukiwanie"),
      el("p", {}, st.kind === "idle"
        ? `Ustaw kryteria profilu „${p.name || ""}”, a potem kliknij przycisk. Przegląd przejdzie przez najnowsze ogłoszenia na OLX, Otodom i Adresowo i dopisze tu najlepiej pasujące.`
        : status),
      st.kind === "idle" ? el("p", { class: "hint" }, `Wyszukiwanie ruszy ${startsWhen} (przegląd rusza co 6 godzin: ${SCHEDULE_HOURS.map((x) => x + ":00").join(", ")}). ${next ? "Potem automatycznie: " + next + "." : ""}`) : null,
      el("div", { class: "first-actions" }, btn, toSchedule));
  }
  const note = st.kind === "idle" && p.lastReviewNote
    ? el("p", { class: "review-note" }, el("b", {}, "Podsumowanie ostatniego wyszukiwania: "), p.lastReviewNote)
    : null;
  return el("div", { class: "search-bar" + (st.kind !== "idle" ? " busy" : "") },
    el("span", { class: "search-status" }, st.kind !== "idle" ? el("i", { class: "pulse", "aria-hidden": "true" }) : null, status),
    el("div", { class: "search-actions" }, toSchedule, btn),
    note);
}

function goTo(view, anchor) {
  if (state.view === "criteria" && state.dirty && view !== "criteria") {
    if (!window.confirm("Masz niezapisane zmiany w kryteriach. Wyjść bez zapisu?")) return;
    state.dirty = false; state.draft = null;
  }
  state.view = view;
  [...$tabs.children].forEach((t) => t.classList.toggle("is-active", t.dataset.view === view));
  render();
  const target = anchor && document.getElementById(anchor);
  if (target) target.scrollIntoView({ block: "start" }); else window.scrollTo({ top: 0 });
}
function statBox(v, l) { return el("div", { class: "stat" }, el("b", {}, v), el("span", {}, l)); }

/** Zmienia oferty grupy (to samo mieszkanie na kilku portalach) naraz. */
function updateGroup(group, patch) {
  touchActivity();
  return Promise.all(group.map((x) => updateOffer(spaceId, state.profileId, x.id, patch)));
}

/* ---------- aktywność profilu ---------- */
// Każda zmiana w profilu (ocena, status, kryteria, nazwa) odnawia jego aktywność. Zapis osobno i bez
// zgłaszania błędu, żeby nie blokować właściwej zmiany. Najwyżej raz na godzinę.
function touchActivity(profileId = state.profileId) {
  const p = state.profiles.find((x) => x.id === profileId);
  if (!p) return;
  const now = new Date();
  if (!needsActivityTouch(p, now)) return;
  p.lastActivityAt = now.toISOString();
  if (state.profile?.id === profileId) state.profile.lastActivityAt = p.lastActivityAt;
  saveProfile(spaceId, profileId, { lastActivityAt: p.lastActivityAt }).catch((e) => console.warn("Nie zapisano aktywności profilu", e?.code || e));
}

function dayWord(n) { return n === 1 ? "dzień" : "dni"; }

/** Wyraźny komunikat, gdy profil jest nieaktywny i wyszukiwanie jest wstrzymane. */
function inactiveBanner() {
  const act = activityState(state.profile);
  if (!act.inactive) return null;
  const btn = el("button", { class: "btn btn-primary btn-sm", onclick: async () => {
    btn.disabled = true;
    try {
      // „Wyszukaj” liczy się jako aktywność, więc profil od razu wraca do harmonogramu
      await saveProfile(spaceId, state.profileId, { searchRequestedAt: new Date().toISOString() });
      touchActivity();
      toast("Wznowiono. Wyszukiwanie ruszy przy najbliższym przeglądzie (7:00, 13:00 albo 19:00).");
    } catch (e) { console.error(e); btn.disabled = false; toast("Nie udało się wznowić"); }
  } }, "Wznów wyszukiwanie");
  return el("div", { class: "inactive-banner", role: "status" },
    el("div", {},
      el("b", {}, `Profil „${state.profile.name || ""}” jest nieaktywny`),
      el("p", {}, `Od ${act.idleDays} ${dayWord(act.idleDays)} nic tu nie zmieniono, więc automatyczne wyszukiwanie jest wstrzymane i nowe oferty nie są dopisywane. ` +
        "Wystarczy ocenić ofertę, zmienić kryteria albo kliknąć „Wznów wyszukiwanie”.")),
    el("div", { class: "inactive-actions" }, btn,
      el("button", { class: "btn btn-sm btn-ghost", onclick: () => goTo("settings", "inactivity") }, "Ustawienia")));
}

function offerCard(group, c) {
  const o = group[0];
  const status = statusOf(o);
  const isBuy = c.mode === "kupno";
  const days = daysSince(o.dataOgloszenia);
  const url = safeUrl(o.link);
  const change = priceChange(o);
  const flags = flagsOf(o);
  const others = otherListings(group);

  const facts = [];
  if (o.metraz) facts.push(el("span", { class: "fact" }, `${String(o.metraz).replace(".", ",")} m²`));
  if (o.pokoje) facts.push(el("span", { class: "fact" }, `${o.pokoje} pok.`));
  if (o.pietro != null && o.pietro !== "") facts.push(el("span", { class: "fact" }, `piętro ${o.pietro}${o.winda === true ? ", winda" : o.winda === false ? ", bez windy" : ""}`));
  const year = buildingYear(o);
  if (year) facts.push(el("span", { class: "fact" }, year));
  facts.push(o.balkon ? el("span", { class: "fact good" }, "balkon") : el("span", { class: "fact warn" }, "bez balkonu"));
  if (isBuy && pricePerM2(o)) facts.push(el("span", { class: "fact" }, `${fmt.format(pricePerM2(o))} zł/m²`));
  if (days != null) facts.push(el("span", { class: days > 21 ? "fact good" : "fact" }, days > 21 ? `${days} dni na rynku, można negocjować` : `${days} dni na rynku`));
  // nazwa strategii tylko, gdy profil ma ich kilka
  const allStrats = strategiesOf(c);
  if (allStrats.length > 1) {
    const ids = new Set(group.flatMap((x) => offerStrategies(x, c)));
    facts.push(el("span", { class: "fact strategy" }, allStrats.filter((x) => ids.has(x.id)).map((x) => x.name).join(", ")));
  }
  if (o.prywatnie === true) facts.push(el("span", { class: "fact good" }, "bez pośrednika"));
  if (o.prywatnie === false) facts.push(el("span", { class: "fact" }, "biuro"));

  // Pełny koszt w jednej liczbie; składniki drobnym drukiem.
  const cost = monthlyCost(o);
  let priceSub;
  if (isBuy) priceSub = [el("span", {}, o.czynsz ? `cena, czynsz ${money(o.czynsz)}/mies.` : "cena")];
  else if (cost.known) priceSub = [el("span", {}, cost.parts.length > 1 || cost.rentUnknown
      ? cost.parts.map((p) => `${p.label} ${p.estimate ? "ok. " : ""}${fmt.format(p.value)}`).join(" + ") + (cost.rentUnknown ? " + czynsz ?" : o.czynszWliczony ? " (czynsz w cenie)" : "")
      : "wszystko wliczone")];
  else priceSub = [ // starsze oferty: bez szacunku mediów
    el("span", {}, o.czynsz ? `${money(o.cena)} + czynsz ${money(o.czynsz)}` : "najem, czynsz do sprawdzenia"),
    o.realnie ? el("span", {}, `realnie ok. ${o.realnie}`) : null];
  const priceBox = el("div", { class: "price" },
    el("b", {}, isBuy ? money(o.cena) : money(cost.total)),
    !isBuy && cost.known ? el("span", cost.rentUnknown ? { class: "price-warn" } : {}, cost.rentUnknown ? "bez czynszu, do sprawdzenia" : "miesięcznie, z mediami") : null,
    priceSub,
    change ? el("span", { class: change.diff < 0 ? "price-down" : "price-up" },
      `${change.diff < 0 ? "taniej" : "drożej"} o ${money(Math.abs(change.diff))}${change.since ? " od " + shortDate(change.since) : ""}`) : null
  );

  const history = change
    ? el("p", {}, "Cena w kolejnych przeglądach: " + change.history.map((h) => `${money(h.cena)}${h.data ? " (" + shortDate(h.data) + ")" : ""}`).join(" → "))
    : null;
  const notes = (o.podsumowanie || o.uwagi || history)
    ? el("div", { class: "offer-notes" },
        o.podsumowanie ? el("p", {}, o.podsumowanie) : null,
        (o.uwagi || history) ? el("details", {}, el("summary", {}, "Szczegóły i pytania do właściciela"),
          o.uwagi ? el("p", {}, o.uwagi) : null, history) : null)
    : null;
  // Czerwone flagi są rzadkie i ważne, więc widać je od razu, każda z uzasadnieniem.
  const flagBox = flags.length
    ? el("div", { class: "flags" }, el("b", {}, "Do sprawdzenia przed kontaktem"), el("ul", {}, flags.map((f) => el("li", {}, f))))
    : null;

  const stars = el("span", { class: "stars", title: "Ocena" },
    [1, 2, 3, 4, 5].map((n) => el("button", {
      class: (o.ocena || 0) >= n ? "on" : "", "aria-label": `${n} z 5`,
      onclick: () => updateGroup(group, { ocena: o.ocena === n ? 0 : n })
    }, "★")));

  const likeBtn = el("button", {
    class: "btn btn-sm" + (status === "ulubiona" ? " is-on-like" : ""),
    onclick: () => updateGroup(group, { status: status === "ulubiona" ? "nowa" : "ulubiona" })
      .then(() => toast(status === "ulubiona" ? "Usunięto z ulubionych" : "Dodano do ulubionych"))
  }, status === "ulubiona" ? "♥ Ulubione" : "♡ Podoba mi się");
  const noBtn = el("button", {
    class: "btn btn-sm" + (status === "odrzucona" ? " is-on-no" : ""),
    onclick: () => { state.openOpinion = state.openOpinion === o.id ? null : o.id; render(); }
  }, status === "odrzucona" ? "Odrzucone" : "Nie pasuje");
  const restoreBtn = (status === "odrzucona" || status === "nieaktualna")
    ? el("button", { class: "btn btn-sm btn-ghost", onclick: () => updateGroup(group, { status: "nowa" }).then(() => toast("Przywrócono")) }, "Przywróć")
    : null;
  const linkBtn = url ? el("a", { class: "btn btn-sm btn-ghost", href: url, target: "_blank", rel: "noopener noreferrer" }, "Otwórz ogłoszenie ↗") : null;
  const alsoOn = others.length
    ? el("span", { class: "also-on" }, "Też na: ", others.map((x, i) => [i ? ", " : "",
        el("a", { href: x.link, target: "_blank", rel: "noopener noreferrer" }, x.serwis)]).flat())
    : null;

  const card = el("article", { class: "card offer" },
    el("div", { class: "offer-main" },
      el("div", {},
        el("div", { class: "offer-title" },
          el("h3", {}, o.dzielnica || "Warszawa"),
          status === "nowa" ? el("span", { class: "badge new" }, "nowa") : null,
          o.wyjatek ? el("span", { class: "badge ex" }, "wyjątek") : null,
          o.serwis ? el("span", { class: "badge src" }, o.serwis) : null,
          flags.length ? el("span", { class: "badge flag" }, "uwaga") : null),
        el("div", { class: "offer-addr" }, o.ulica || ""),
        o.okolica ? el("div", { class: "offer-area" }, o.okolica) : null
      ),
      priceBox,
      el("div", { class: "facts" }, facts)
    ),
    flagBox,
    notes,
    o.opinia && state.openOpinion !== o.id ? el("div", { class: "offer-notes" }, el("p", { class: "hint" }, "Twoja opinia: " + o.opinia)) : null,
    el("div", { class: "offer-actions" },
      el("div", { class: "left" }, likeBtn, noBtn, restoreBtn, stars),
      el("div", { class: "right" }, alsoOn, linkBtn))
  );

  if (state.openOpinion === o.id) card.append(opinionBox(group));
  return card;
}

function opinionBox(group) {
  const o = group[0];
  const ta = el("textarea", { class: "input", placeholder: "Co nie pasuje? Np. ciemna kuchnia, sypialnia przechodnia…" });
  ta.value = o.opinia || "";
  const picked = new Set();
  const reasons = el("div", { class: "reasons" }, REJECT_REASONS.map((r) => {
    const chip = el("span", { class: "chip", role: "button", tabindex: "0", "aria-pressed": "false", onclick: () => {
      if (picked.has(r)) picked.delete(r); else picked.add(r);
      chip.classList.toggle("want", picked.has(r));
      chip.setAttribute("aria-pressed", String(picked.has(r)));
    } }, r);
    return chip;
  }));
  const save = el("button", { class: "btn btn-primary btn-sm", onclick: async () => {
    const text = buildRejectOpinion(picked, ta.value);
    await updateGroup(group, { status: "odrzucona", opinia: text, odrzuconoDnia: new Date().toISOString().slice(0, 10) });
    state.openOpinion = null; toast("Odrzucono. Kolejne przeglądy wezmą to pod uwagę."); render();
  } }, "Odrzuć ofertę");
  const cancel = el("button", { class: "btn btn-sm btn-ghost", onclick: () => { state.openOpinion = null; render(); } }, "Anuluj");
  return el("div", { class: "opinion" },
    el("p", { class: "hint", style: "margin:4px 0 8px" }, "Wybierz powody (opcjonalnie) i dopisz, co nie pasuje:"),
    reasons, ta, el("div", { style: "display:flex;gap:8px;margin-top:8px" }, save, cancel));
}

/* ---------- kryteria ---------- */
function renderCriteria() {
  if (!state.draft) state.draft = clone(state.profile.criteria);
  const d = state.draft;
  const markDirty = () => { state.dirty = true; saveBar.hidden = false; };
  const isBuy = d.mode === "kupno";
  // strategie: główna to pola najwyższego poziomu, dodatkowe są w d.strategies; formularz edytuje wybraną (f)
  if (!Array.isArray(d.strategies)) d.strategies = [];
  const strats = strategiesOf(d);
  if (!strats.some((x) => x.id === state.strategyEdit)) state.strategyEdit = MAIN_STRATEGY;
  const f = state.strategyEdit === MAIN_STRATEGY ? d : d.strategies.find((x) => x.id === state.strategyEdit);

  const num = (obj, key, suffix, opts = {}) => {
    const inp = el("input", { class: "input", type: "number", inputmode: "numeric", min: opts.min ?? 0, step: opts.step ?? 50, value: obj[key] ?? "" });
    inp.addEventListener("input", () => { obj[key] = inp.value === "" ? 0 : Number(inp.value); markDirty(); });
    return el("div", { class: "input-suffix" }, inp, el("span", {}, suffix));
  };
  const field = (label, sub, control) => el("div", { class: "field" }, el("label", {}, label, sub ? el("span", { class: "sub" }, " " + sub) : null), control);
  const toggleRow = (title, sub, obj, key) => {
    const cb = el("input", { type: "checkbox", style: "width:20px;height:20px;accent-color:var(--sage)" });
    cb.checked = !!obj[key];
    cb.addEventListener("change", () => { obj[key] = cb.checked; markDirty(); });
    return el("label", { class: "toggle-row", style: "cursor:pointer" }, el("div", {}, el("div", { class: "t-title" }, title), sub ? el("div", { class: "t-sub" }, sub) : null), cb);
  };
  const stepper = (obj, key, min, max) => {
    const val = el("span", {}, obj[key]);
    const set = (v) => { obj[key] = Math.min(max, Math.max(min, v)); val.textContent = obj[key]; markDirty(); };
    return el("div", { class: "stepper" },
      el("button", { type: "button", "aria-label": "mniej", onclick: () => set(obj[key] - 1) }, "−"), val,
      el("button", { type: "button", "aria-label": "więcej", onclick: () => set(obj[key] + 1) }, "+"));
  };
  const rangeRow = (obj, key, min, max, step, unit) => {
    const out = el("span", { class: "range-val" }, `${obj[key]} ${unit}`);
    const r = el("input", { type: "range", min, max, step, value: obj[key] });
    r.addEventListener("input", () => { obj[key] = Number(r.value); out.textContent = `${obj[key]} ${unit}`; markDirty(); });
    return el("div", { class: "range-row" }, r, out);
  };
  const select = (obj, key, options) => {
    const s = el("select", { class: "input" }, options.map(([v, l]) => el("option", { value: v, selected: obj[key] === v }, l)));
    s.addEventListener("change", () => { obj[key] = s.value; markDirty(); });
    return s;
  };

  // tryb
  const modeCard = el("div", { class: "card" },
    el("div", { class: "section-head" }, el("h2", {}, "Czego szukasz"), el("span", { class: "hint" }, "Oferty i budżet zmieniają się razem z trybem")),
    segmented([["wynajem", "Wynajem"], ["kupno", "Kupno"]], d.mode, (m) => { d.mode = m; markDirty(); render(); })
  );

  // harmonogram
  const sc = d.schedule = normalizeSchedule(d.schedule);
  const nextInfo = el("span", { class: "hint" });
  const drawNext = () => {
    const n = describeRun(nextRun(sc));
    nextInfo.textContent = n ? `Następne wyszukiwanie: ${n}` : "Automatyczne wyszukiwanie wyłączone";
  };
  const dayChips = el("div", { class: "chips" }, WEEKDAYS.map((label, i) => {
    const day = i + 1;
    const chip = el("span", { class: "chip day" + (sc.days.includes(day) ? " want" : ""), role: "button", tabindex: "0", "aria-pressed": String(sc.days.includes(day)) }, label);
    const flip = () => {
      sc.days = sc.days.includes(day) ? sc.days.filter((x) => x !== day) : [...sc.days, day].sort();
      chip.classList.toggle("want", sc.days.includes(day));
      chip.setAttribute("aria-pressed", String(sc.days.includes(day)));
      drawNext(); markDirty();
    };
    chip.addEventListener("click", flip);
    chip.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } });
    return chip;
  }));
  const hourSel = el("select", { class: "input", "aria-label": "Godzina wyszukiwania" },
    SCHEDULE_HOURS.map((hh) => el("option", { value: hh, selected: sc.hour === hh }, `${hh}:00`)));
  hourSel.addEventListener("change", () => { sc.hour = Number(hourSel.value); drawNext(); markDirty(); });
  const scheduleBody = el("div", { class: "schedule-body", hidden: !sc.enabled },
    el("div", { class: "grid" },
      field("Dni", null, dayChips),
      field("Godzina", "czas polski", hourSel)));
  const enabledToggle = toggleRow("Automatyczne wyszukiwanie", "przegląd sam szuka nowych ofert w wybrane dni", sc, "enabled");
  enabledToggle.querySelector("input").addEventListener("change", () => { scheduleBody.hidden = !sc.enabled; drawNext(); });
  drawNext();
  const scheduleCard = el("div", { class: "card section", id: "schedule" },
    el("div", { class: "section-head" }, el("h2", {}, "Harmonogram"), nextInfo),
    enabledToggle, scheduleBody,
    el("p", { class: "hint", style: "margin:12px 0 0" }, "Niezależnie od harmonogramu możesz w każdej chwili kliknąć „Wyszukaj teraz” w zakładce Oferty."));

  // budżet
  const budget = isBuy
    ? el("div", { class: "grid grid-3" },
        field("Maksymalna cena", null, num(f.buy, "maxPrice", "zł", { step: 5000 })),
        field("Ładne wyjątki do", "(opcjonalnie)", num(f.buy, "exceptionMax", "zł", { step: 5000 })),
        field("Maks. cena za m²", "(0 = bez limitu)", num(f.buy, "maxPerM2", "zł/m²", { step: 100 })))
    : el("div", { class: "grid" },
        field("Budżet miesięczny", "łącznie z czynszem i mediami", num(f.rent, "maxTotal", "zł")),
        field("Ładne wyjątki do", "dla wyróżniających się mieszkań", num(f.rent, "exceptionMax", "zł")));

  const budgetCard = el("div", { class: "card section" },
    el("div", { class: "section-head" }, el("h2", {}, "Budżet")), budget);

  // mieszkanie
  const flatCard = el("div", { class: "card section" },
    el("div", { class: "section-head" }, el("h2", {}, "Mieszkanie")),
    el("div", { class: "grid" },
      field("Liczba pokoi", "co najmniej", stepper(f, "roomsMin", 1, 6)),
      field("Metraż", "co najmniej", rangeRow(f, "areaMin", 20, 120, 1, "m²")),
      field("Balkon", null, select(f, "balcony", [["wymagany", "Wymagany"], ["mile", "Mile widziany"], ["obojetne", "Obojętne"]])),
      isBuy
        ? field("Rynek", null, select(f.buy, "market", [["oba", "Pierwotny i wtórny"], ["pierwotny", "Tylko pierwotny"], ["wtorny", "Tylko wtórny"]]))
        : field("Wprowadzka od", null, (() => { const i = el("input", { class: "input", type: "date", value: f.rent.moveIn || "" }); i.addEventListener("input", () => { f.rent.moveIn = i.value; markDirty(); }); return i; })()),
      isBuy
        ? field("Stan", null, select(f.buy, "condition", [["do zamieszkania", "Do zamieszkania"], ["do odswiezenia", "Może być do odświeżenia"], ["do remontu", "Do remontu też"]]))
        : field("Minimalny okres najmu", "w miesiącach", stepper(f.rent, "minMonths", 1, 36)),
      field("Ofert dziennie", "maksymalnie", stepper(d, "perDay", 1, 20))
    ),
    el("div", { style: "margin-top:12px" },
      toggleRow("Winda", "pomijaj wyższe piętra bez windy", d, "elevator"),
      toggleRow("Bez parteru", null, d, "avoidGroundFloor"),
      toggleRow("Blisko metra", "do ok. 15 minut pieszo", d, "nearMetro"),
      toggleRow("Miejsce parkingowe", "mile widziane", d, "parking"),
      isBuy ? toggleRow("Kredyt hipoteczny", "tylko oferty, które da się kupić na kredyt", f.buy, "mortgage") : toggleRow("Umeblowane", "odrzucaj puste mieszkania", f.rent, "furnished"),
      isBuy ? toggleRow("Nowe w stanie deweloperskim", "mieszkania z rynku pierwotnego do wykończenia (bez podłóg, kuchni, łazienki)", f.buy, "developer") : null,
      isBuy ? null : toggleRow("Ze zwierzęciem", "tylko oferty, gdzie zwierzęta są dozwolone", f.rent, "pets")
    )
  );

  // strategie
  const stratChips = el("div", { class: "chips strategy-chips" },
    strats.map((x) => el("button", { type: "button", class: "chip" + (x.id === state.strategyEdit ? " want" : ""), "aria-pressed": String(x.id === state.strategyEdit),
      onclick: () => { state.strategyEdit = x.id; render(); } }, x.name)),
    d.strategies.length < MAX_STRATEGIES
      ? el("button", { type: "button", class: "chip chip-add", onclick: () => {
          const st = newStrategy(f, randomId().slice(0, 8), `Strategia ${d.strategies.length + 2}`);
          d.strategies.push(st); state.strategyEdit = st.id; markDirty(); render();
        } }, "+ Nowa strategia")
      : null);
  const nameInput = el("input", { class: "input", maxlength: "30", value: state.strategyEdit === MAIN_STRATEGY ? (d.strategyName || MAIN_STRATEGY_NAME) : f.name, "aria-label": "Nazwa strategii" });
  nameInput.addEventListener("input", () => {
    const v = nameInput.value;
    if (state.strategyEdit === MAIN_STRATEGY) d.strategyName = v; else f.name = v;
    const shown = v.trim() || "…";
    const chip = stratChips.querySelector(".chip.want"); if (chip) chip.textContent = shown;
    if (heading) heading.textContent = "Kryteria strategii „" + shown + "”";
    markDirty();
  });
  const removeBtn = state.strategyEdit === MAIN_STRATEGY ? null : el("button", { class: "btn btn-sm btn-ghost", onclick: () => {
    if (!window.confirm(`Usunąć strategię „${f.name}”? Oferty zostaną, tylko bez tej strategii.`)) return;
    d.strategies = d.strategies.filter((x) => x.id !== f.id); state.strategyEdit = MAIN_STRATEGY; markDirty(); render();
  } }, "Usuń strategię");
  const heading = strats.length > 1 ? el("h2", { class: "strategy-heading" }, "Kryteria strategii „" + (strats.find((x) => x.id === state.strategyEdit)?.name || "") + "”") : null;
  const strategyCard = el("div", { class: "card section", id: "strategies" },
    el("div", { class: "section-head" }, el("h2", {}, "Strategie"),
      el("span", { class: "hint" }, "Każda ma własne kryteria mieszkania poniżej")),
    stratChips,
    el("div", { class: "add-tag", style: "margin-top:12px" }, nameInput, removeBtn),
    strats.length > 1 ? el("p", { class: "hint", style: "margin:10px 0 0" }, "Przegląd dodaje ofertę, gdy pasuje do którejkolwiek strategii. Tryb, harmonogram, Czego unikać, uwagi i limit ofert dziennie są wspólne.") : null);

  // dzielnice
  const distChips = el("div", { class: "chips" }, DISTRICTS.map((name) => {
    const chip = el("span", { class: "chip " + (f.districts[name] || ""), role: "button", tabindex: "0" }, name);
    const flip = () => {
      const next = nextDistrictState(f.districts[name]);
      if (next) f.districts[name] = next; else delete f.districts[name];
      chip.className = "chip " + (next || "");
      markDirty();
    };
    chip.addEventListener("click", flip);
    chip.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } });
    return chip;
  }));
  const distCard = el("div", { class: "card section" },
    el("div", { class: "section-head" }, el("h2", {}, "Dzielnice"), el("span", { class: "hint" }, "Kliknij raz: chcę, drugi raz: odrzucam")),
    distChips,
    el("div", { class: "legend" },
      el("span", {}, el("i", { class: "dot" }), "obojętne"),
      el("span", {}, el("i", { class: "dot want" }), "preferowane"),
      el("span", {}, el("i", { class: "dot avoid" }), "odrzucone"))
  );

  // czego unikać
  const tags = el("div", { class: "chips" });
  const drawTags = () => {
    tags.replaceChildren(...(d.avoid.length ? d.avoid.map((t, i) => el("span", { class: "chip tag" + (t.auto ? " auto" : ""), title: t.auto ? "Dopisane na podstawie Twoich ocen" : "" },
      t.text, el("button", { class: "x", "aria-label": "usuń", onclick: () => { d.avoid.splice(i, 1); drawTags(); markDirty(); } }, "×")))
      : [el("span", { class: "hint" }, "Na razie pusto. Dopisz rzeczy, które Ci nie pasują.")]));
  };
  drawTags();
  const tagInput = el("input", { class: "input", placeholder: "np. sypialnia przechodnia, wnętrze w stylu PRL" });
  const addTag = () => {
    const v = tagInput.value.trim();
    if (!v) return;
    const updated = addAvoid(d.avoid, v);
    if (updated === d.avoid) { toast("Ta pozycja już jest na liście"); return; }
    d.avoid = updated; tagInput.value = ""; drawTags(); markDirty();
  };
  tagInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addTag(); } });
  const notes = el("textarea", { class: "input", placeholder: "Wszystko inne, co warto wiedzieć: praca w okolicy, ulubione miejsca, priorytety…" });
  notes.value = d.notes || "";
  notes.addEventListener("input", () => { d.notes = notes.value; markDirty(); });
  const avoidCard = el("div", { class: "card section" },
    el("div", { class: "section-head" }, el("h2", {}, "Czego unikać"), el("span", { class: "hint" }, "Beżowe pozycje dopisał przegląd na podstawie ocen")),
    tags,
    el("div", { class: "add-tag" }, tagInput, el("button", { class: "btn", onclick: addTag }, "Dodaj")),
    el("div", { class: "field", style: "margin-top:18px" }, el("label", {}, "Dodatkowe uwagi"), notes)
  );

  const saveBar = el("div", { class: "save-bar", hidden: !state.dirty },
    el("span", {}, "Masz niezapisane zmiany"),
    el("div", { style: "display:flex;gap:8px" },
      el("button", { class: "btn btn-sm btn-ghost", style: "color:#fff;border-color:rgba(255,255,255,.3)", onclick: () => { state.draft = null; state.dirty = false; render(); } }, "Cofnij"),
      el("button", { class: "btn btn-primary btn-sm", onclick: async () => {
        try {
          // przełącznik wstrzymywania jest w Ustawieniach: nie nadpisujemy go starszą kopią z formularza
          const cur = state.profile.criteria.pauseInactive;
          if (cur === undefined) delete d.pauseInactive; else d.pauseInactive = cur;
          await saveProfile(spaceId, state.profileId, { criteria: d, criteriaUpdatedAt: new Date().toISOString() });
          state.dirty = false; state.draft = null; toast("Zapisano kryteria"); render();
        } catch (e) { console.error(e); toast("Nie udało się zapisać"); }
      } }, "Zapisz")));

  return el("div", {},
    el("div", { class: "section-head" }, el("div", {}, el("h1", {}, "Kryteria: " + (state.profile.name || "")), el("p", { class: "lead" }, "Każdy profil ma własne kryteria. Codzienny przegląd szuka dla każdego profilu osobno."))),
    modeCard, scheduleCard, strategyCard,
    heading,
    budgetCard, flatCard, distCard, avoidCard, saveBar);
}

/* ---------- jak to działa ---------- */
function renderAbout() {
  const base = location.origin + location.pathname + "?s=" + spaceId;
  const link = base;
  const linkInput = el("input", { class: "input", readonly: true, value: link });
  const profileLink = base + "&p=" + state.profileId;
  const profileLinkInput = el("input", { class: "input", readonly: true, value: profileLink });
  const copy = (value, input) => async () => {
    try { await navigator.clipboard.writeText(value); toast("Skopiowano link"); }
    catch { input.select(); toast("Zaznaczono link, skopiuj go ręcznie"); }
  };
  const nameInput = el("input", { class: "input", value: state.space.name || "", maxlength: "60" });
  const profName = el("input", { class: "input", value: state.profile.name || "", maxlength: "30" });
  const others = activeProfiles(state.profiles).filter((p) => p.id !== state.profileId);
  return el("div", {},
    el("div", { class: "section-head" }, el("h1", {}, "Jak to działa")),
    el("div", { class: "card" },
      el("h2", {}, "Codzienny przegląd"),
      el("p", {}, "Przegląd rusza co 6 godzin (7:00, 13:00, 19:00). W wybrane dni o wybranej porze (zakładka Kryteria, Harmonogram) albo przy najbliższym przeglądzie po kliknięciu „Wyszukaj teraz” czyta Twoje kryteria, przechodzi przez najnowsze ogłoszenia na OLX, Otodom i Adresowo, otwiera pasujące, ocenia je (model Gemini) i dopisuje najlepsze do zakładki Oferty. Przy każdej ofercie są najważniejsze informacje i pytania, które warto zadać właścicielowi."),
      el("p", {}, "Każda osoba może mieć swój profil z własnymi kryteriami, ofertami i ocenami. Przegląd szuka dla każdego profilu osobno, a profil wybierasz na górze strony."),
      el("p", {}, "Gdy odrzucisz ofertę i napiszesz dlaczego, powtarzające się powody trafią do listy Czego unikać, a podobne oferty nie będą już dodawane. Przy pierwszym wyszukiwaniu każdego dnia przegląd sprawdza też, czy zapisane ogłoszenia są wciąż aktualne, a nieaktualne przenosi do zakładki Nieaktualne.")
    ),
    el("div", { class: "card section" },
      el("h2", {}, "Udostępnianie"),
      el("p", { class: "hint" }, "Każdy, kto ma ten link, widzi wszystkie profile, może przeglądać oferty i zmieniać kryteria. Nie publikuj go publicznie."),
      el("div", { class: "share" }, linkInput, el("button", { class: "btn btn-primary", onclick: copy(link, linkInput) }, "Kopiuj")),
      el("p", { class: "hint", style: "margin-top:14px" }, `Link, który od razu otwiera profil „${state.profile.name || ""}”:`),
      el("div", { class: "share" }, profileLinkInput, el("button", { class: "btn", onclick: copy(profileLink, profileLinkInput) }, "Kopiuj"))
    ),
    el("div", { class: "card section" },
      el("h2", {}, "Profil „" + (state.profile.name || "") + "”"),
      el("p", { class: "hint" }, "Każde urządzenie pamięta ostatnio wybrany profil."),
      el("div", { class: "share" }, profName,
        el("button", { class: "btn", onclick: async () => {
          const n = profName.value.trim();
          const err = profileNameError(n, others);
          if (err && !/najwyżej \d+ profili/.test(err)) { toast(err); return; }
          await saveProfile(spaceId, state.profileId, { name: n }); touchActivity(); toast("Zapisano nazwę profilu");
        } }, "Zmień nazwę")),
      others.length
        ? el("button", { class: "btn btn-sm btn-ghost danger", style: "margin-top:14px", onclick: async () => {
            if (!window.confirm(`Usunąć profil „${state.profile.name}”? Jego kryteria i oferty znikną z aplikacji.`)) return;
            await saveProfile(spaceId, state.profileId, { archived: true });
            switchProfile(others[0].id); toast("Usunięto profil");
          } }, "Usuń ten profil")
        : el("p", { class: "hint", style: "margin-top:14px" }, "To jedyny profil, więc nie można go usunąć.")
    ),
    el("div", { class: "card section" },
      el("h2", {}, "Nazwa wyszukiwarki"),
      el("div", { class: "share" }, nameInput,
        el("button", { class: "btn", onclick: async () => { await saveSpace(spaceId, { name: nameInput.value.trim() || "Szukam mieszkania" }); toast("Zapisano nazwę"); } }, "Zapisz"))
    )
  );
}

/* ---------- elementy wspólne ---------- */
function segmented(items, active, onPick, size = "") {
  const wrap = el("div", { class: "segmented " + size, role: "tablist" });
  items.forEach(([v, l]) => {
    const b = el("button", { type: "button", class: v === active ? "is-active" : "", onclick: () => {
      [...wrap.children].forEach((x) => x.classList.toggle("is-active", x === b));
      onPick(v);
    } }, l);
    wrap.append(b);
  });
  return wrap;
}

/* Przykładowe oferty tylko dla trybu demo (nie trafiają do Firebase). */
function demoOffers() {
  const today = new Date().toISOString().slice(0, 10);
  return [
    { id: "demo-1", mode: "wynajem", serwis: "Otodom", dzielnica: "Bemowo", ulica: "ul. Przykładowa, Górce", metraz: 50, pokoje: 2, pietro: 3, winda: true, balkon: true,
      cena: 2700, czynsz: 800, media: 200, wyjatek: true, rokBudowy: 1996, prywatnie: false, dataOgloszenia: "2026-11-20", dodano: today, status: "nowa",
      historiaCen: [{ data: "2026-11-28", cena: 2900 }, { data: "2026-12-05", cena: 2700 }],
      okolica: "Tramwaj do metra Księcia Janusza ok. 10 min, park Górczewska obok.",
      podsumowanie: "Dwa niezależne pokoje, osobna kuchnia i duża przeszklona loggia. Lekko ponad budżet.",
      uwagi: "Czynsz 800 zł, zakres niepodany. Kaucja 3500 zł. Biuro, prowizja niepodana. Umeblowane, pełne AGD. Pytania: co obejmuje czynsz, czy start od stycznia." },
    { id: "demo-4", mode: "wynajem", serwis: "OLX", dzielnica: "Bemowo", ulica: "Przykładowa", metraz: 50.5, pokoje: 2, pietro: 3, balkon: true,
      cena: 2750, czynsz: 800, media: 200, prywatnie: false, dataOgloszenia: today, dodano: today, status: "nowa", link: "https://www.olx.pl/",
      podsumowanie: "To samo mieszkanie od innego biura." },
    { id: "demo-2", mode: "wynajem", serwis: "OLX", dzielnica: "Bielany", ulica: "okolice metra Słodowiec", metraz: 39, pokoje: 2, pietro: 3, balkon: true,
      cena: 2300, czynsz: 800, media: 250, prywatnie: true, dataOgloszenia: "2026-11-15", dodano: today, status: "nowa",
      flagi: ["Najem o ok. 25% niższy niż w 14 podobnych ogłoszeniach z Bielan w tym przeglądzie (mediana 3100 zł).", "Właściciel prosi o kontakt tylko przez WhatsApp i nie podaje adresu."],
      okolica: "Metro Słodowiec ok. 5 min pieszo.",
      podsumowanie: "Tanio i z balkonem, blisko metra. Rok budowy nieznany.",
      uwagi: "Zapytaj o AGD, stan kuchni i łazienki oraz o układ pokoi." },
    { id: "demo-3", mode: "wynajem", serwis: "Otodom", dzielnica: "Śródmieście", ulica: "Muranów", metraz: 36, pokoje: 2, pietro: 10, winda: true, balkon: false,
      cena: 2900, czynsz: 650, realnie: "3700 zł", rokBudowy: 1965, prywatnie: false, dataOgloszenia: today, dodano: today, status: "nowa",
      podsumowanie: "Ścisłe centrum, ostatnie piętro. Bez balkonu, blok z lat 60.",
      uwagi: "Sprawdź na zdjęciach standard kuchni i czy pokoje są niezależne." }
  ];
}
