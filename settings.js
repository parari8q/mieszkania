// Ustawienia tego urządzenia (motyw, wielkość tekstu) i instalacja jako aplikacja.
// Ładowane w <head> jako zwykły skrypt, żeby motyw był ustawiony przed pierwszym rysowaniem strony.
(function () {
  const KEY = "mieszkania-ustawienia";
  const DEFAULTS = { theme: "system", text: "normal" };
  const root = document.documentElement;
  const dark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function load() {
    try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY)) || {}) }; } catch { return { ...DEFAULTS }; }
  }
  function apply(s) {
    const isDark = s.theme === "dark" || (s.theme === "system" && !!dark && dark.matches);
    root.dataset.theme = isDark ? "dark" : "light";
    root.dataset.text = s.text === "large" ? "large" : "normal";
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", isDark ? "#1E2320" : "#F3F1EC");
  }
  function save(patch) {
    const s = { ...load(), ...patch };
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* blokada */ }
    apply(s);
    return s;
  }
  apply(load());

  // Ostatnie błędy strony: dołączane do zgłoszenia błędu, żeby łatwiej było znaleźć przyczynę.
  const errors = [];
  const keep = (msg) => { msg = String(msg || "").slice(0, 300); if (msg) { errors.push(new Date().toISOString().slice(11, 19) + " " + msg); errors.splice(0, errors.length - 5); } };
  window.addEventListener("error", (e) => keep((e.message || "błąd") + (e.filename ? " @ " + e.filename.split("/").pop() + ":" + e.lineno : "")));
  window.addEventListener("unhandledrejection", (e) => keep("promise: " + (e.reason?.message || e.reason)));
  const origError = console.error.bind(console);
  console.error = (...a) => { keep(a.map((x) => x?.message || x?.code || String(x)).join(" ")); origError(...a); };
  window.mieszkaniaErrors = () => errors.slice();
  if (dark && dark.addEventListener) dark.addEventListener("change", () => apply(load()));

  // instalacja: Chrome/Android daje zdarzenie, które można wywołać przyciskiem w Ustawieniach
  let deferred = null;
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferred = e; window.dispatchEvent(new Event("mieszkania-install")); });
  window.addEventListener("appinstalled", () => { deferred = null; window.dispatchEvent(new Event("mieszkania-install")); });
  const standalone = () => (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone === true;

  window.mieszkaniaSettings = {
    load, save,
    canInstall: () => !!deferred,
    installed: standalone,
    install: async () => {
      if (!deferred) return false;
      deferred.prompt();
      const choice = await deferred.userChoice.catch(() => null);
      deferred = null;
      return choice?.outcome === "accepted";
    }
  };

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
  }
})();
