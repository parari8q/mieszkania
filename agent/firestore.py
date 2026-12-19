#!/usr/bin/env python3
"""Pomocnik dla codziennego przeglądu: czyta i zapisuje dane wyszukiwarki w Firestore przez REST.

Konfiguracja w zmiennych środowiskowych albo w agent/config.json:
  FIREBASE_PROJECT  identyfikator projektu Firebase
  FIREBASE_API_KEY  klucz webowy (ten sam co w firebase-config.js)
  SPACE_ID          identyfikator wyszukiwarki (część ?s=... z linku)
  PROFILE_ID        (opcjonalnie) profil; zamiast tego można podać --profile ID przed poleceniem

Wyszukiwarka ma profile (każda osoba swój), a każdy profil ma własne kryteria i oferty.
Wszystkie polecenia poza "profiles" działają na jednym profilu: --profile ID albo PROFILE_ID.
Gdy jest tylko jeden profil, można go nie podawać.

Polecenia:
  due                        wypisuje profile, które trzeba teraz przeszukać (kliknięte "Wyszukaj" albo pora z harmonogramu);
                             nieaktywne profile (7 dni bez zmian) pomija, chyba że ktoś kliknął "Wyszukaj"/"Wznów"
  start                      zaznacza, że przegląd profilu właśnie ruszył (strona pokazuje "Trwa wyszukiwanie")
  profiles                   wypisuje aktywne profile: id, nazwa, tryb (wynajem/kupno)
  urls                       wypisuje gotowe adresy wyników OLX i Otodom dla kryteriów profilu (najnowsze, 2 strony)
  space                      wypisuje profil (nazwa, kryteria, ostatni przegląd) jako JSON
  offers                     wypisuje wszystkie oferty jako JSON
  add plik.json              dodaje nowe oferty z listy JSON; istniejących nie nadpisuje
  status ID nieaktualna      zmienia status oferty (nowa, ulubiona, odrzucona, nieaktualna)
  patch ID plik.json         uzupełnia pola oferty (np. dataOgloszenia), bez ruszania reszty
  price ID CENA              zapisuje cenę widzianą teraz w ogłoszeniu; przy zmianie dopisuje ją do historiaCen
  also ID SERWIS LINK        dopisuje inne ogłoszenie tego samego mieszkania (inny portal lub agent) do takzeNa
  avoid "tekst"              dopisuje pozycję do listy Czego unikać (oznaczoną jako auto)
  reviewed ["notka"]         zapisuje datę ostatniego przeglądu i krótką notkę dla użytkownika (widoczną w aplikacji)

Zgłoszenia błędów (wspólne dla całej wyszukiwarki, bez --profile):
  reports [wszystkie]        wypisuje otwarte zgłoszenia (nowe i w-trakcie) albo wszystkie, najstarsze najpierw
  report ID STATUS "odp."    ustawia status zgłoszenia (nowe, w-trakcie, naprawione, nie-blad) i odpowiedź widoczną w aplikacji
"""
import datetime
import json
import re
from zoneinfo import ZoneInfo
import os
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
WARSAW = ZoneInfo("Europe/Warsaw")
SCHEDULE_HOURS = (7, 13, 19)  # tak samo jak SCHEDULE_HOURS w logic.js: przegląd (GitHub Action) rusza co 6 godzin


def slot_hour(hour):
    """Godzina z harmonogramu → pora przeglądu, która ją obsłuży (najbliższa nie wcześniejsza, najpóźniej 19).
    Starsze profile mają zapisane dowolne godziny 7–22; godzina spoza tego zakresu → None."""
    try:
        hour = int(hour)
    except (TypeError, ValueError):
        return None
    if not 7 <= hour <= 22:
        return None
    return next((h for h in SCHEDULE_HOURS if h >= hour), SCHEDULE_HOURS[-1])


# Nieaktywne profile: tak samo jak INACTIVE_DAYS i INACTIVITY_SINCE w logic.js
INACTIVE_DAYS = 7
INACTIVITY_SINCE = datetime.datetime(2026, 12, 19, tzinfo=datetime.timezone.utc)


def load_config():
    cfg = {}
    path = os.path.join(HERE, "config.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            cfg = json.load(f)
    for key in ("FIREBASE_PROJECT", "FIREBASE_API_KEY", "SPACE_ID", "PROFILE_ID"):
        if os.environ.get(key):
            cfg[key] = os.environ[key]
    missing = [k for k in ("FIREBASE_PROJECT", "FIREBASE_API_KEY", "SPACE_ID") if not cfg.get(k)]
    if missing:
        sys.exit("Brak konfiguracji: " + ", ".join(missing))
    return cfg


CFG = None
CTX = ssl.create_default_context(cafile=os.environ.get("SSL_CERT_FILE") or os.environ.get("REQUESTS_CA_BUNDLE") or None)


def space_url():
    return (f"https://firestore.googleapis.com/v1/projects/{CFG['FIREBASE_PROJECT']}"
            f"/databases/(default)/documents/spaces/{CFG['SPACE_ID']}")


def list_profiles():
    """Aktywne profile w kolejności utworzenia."""
    out, token = [], None
    while True:
        params = [("pageSize", "100")] + ([("pageToken", token)] if token else [])
        res = call("GET", space_url() + "/profiles", params=params)
        for d in res.get("documents", []):
            p = unfields(d)
            if p.get("archived"):
                continue
            p["id"] = d["name"].rsplit("/", 1)[1]
            out.append(p)
        token = res.get("nextPageToken")
        if not token:
            break
    return sorted(out, key=lambda p: (str(p.get("createdAt", "")), p["id"]))


def base():
    """Adres dokumentu bieżącego profilu."""
    pid = CFG.get("PROFILE_ID")
    if not pid:
        profiles = list_profiles()
        if len(profiles) != 1:
            names = ", ".join(f"{p['id']} ({p.get('name', '')})" for p in profiles) or "brak"
            sys.exit(f"Podaj profil: --profile ID. Profile: {names}")
        pid = CFG["PROFILE_ID"] = profiles[0]["id"]
    return space_url() + "/profiles/" + urllib.parse.quote(pid)


def call(method, url, body=None, params=None):
    q = [("key", CFG["FIREBASE_API_KEY"])] + list(params or [])
    full = url + ("&" if "?" in url else "?") + urllib.parse.urlencode(q)
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(full, data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, context=CTX, timeout=30) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        msg = e.read().decode(errors="replace")
        raise SystemExit(f"HTTP {e.code} przy {method}: {msg[:400]}")


# --- konwersja wartości Firestore <-> Python ---
def to_value(v):
    if v is None:
        return {"nullValue": None}
    if isinstance(v, bool):
        return {"booleanValue": v}
    if isinstance(v, int):
        return {"integerValue": str(v)}
    if isinstance(v, float):
        return {"doubleValue": v}
    if isinstance(v, str):
        return {"stringValue": v}
    if isinstance(v, list):
        return {"arrayValue": {"values": [to_value(x) for x in v]}}
    if isinstance(v, dict):
        return {"mapValue": {"fields": {k: to_value(x) for k, x in v.items()}}}
    raise TypeError(f"Nieobsługiwany typ: {type(v)}")


def from_value(v):
    if "nullValue" in v:
        return None
    if "booleanValue" in v:
        return v["booleanValue"]
    if "integerValue" in v:
        return int(v["integerValue"])
    if "doubleValue" in v:
        return v["doubleValue"]
    if "stringValue" in v:
        return v["stringValue"]
    if "timestampValue" in v:
        return v["timestampValue"]
    if "arrayValue" in v:
        return [from_value(x) for x in v["arrayValue"].get("values", [])]
    if "mapValue" in v:
        return {k: from_value(x) for k, x in v["mapValue"].get("fields", {}).items()}
    return None


def fields(d):
    return {k: to_value(v) for k, v in d.items()}


def unfields(doc):
    return {k: from_value(v) for k, v in doc.get("fields", {}).items()}


# --- polecenia ---
def utcnow():
    return datetime.datetime.now(datetime.timezone.utc)


def parse_ts(value):
    """ISO z "Z" albo przesunięciem; czas bez strefy (stare lastReview) traktujemy jako polski. Błąd → None."""
    if not isinstance(value, str) or not value:
        return None
    try:
        t = datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=WARSAW)


def last_activity(profile):
    """Ostatnia zmiana w profilu zrobiona przez człowieka (oceny, kryteria, "Wyszukaj")."""
    times = [parse_ts(profile.get(k)) for k in ("lastActivityAt", "criteriaUpdatedAt", "searchRequestedAt", "createdAt")]
    return max([t for t in times if t] + [INACTIVITY_SINCE])


def is_inactive(profile, now):
    """Profil bez zmian od INACTIVE_DAYS dni, o ile wstrzymywanie nie jest wyłączone (criteria.pauseInactive)."""
    if (profile.get("criteria") or {}).get("pauseInactive") is False:
        return False
    return now - last_activity(profile) >= datetime.timedelta(days=INACTIVE_DAYS)


def due_reason(profile, now):
    """Dlaczego profil trzeba teraz przeszukać: "zlecone", "harmonogram" albo None."""
    done = parse_ts(profile.get("lastReviewAt")) or parse_ts(profile.get("lastReview"))
    started = parse_ts(profile.get("searchStartedAt"))
    requested = parse_ts(profile.get("searchRequestedAt"))
    # przegląd tego profilu właśnie trwa (inne uruchomienie)
    if started and (not done or started > done) and now - started < datetime.timedelta(minutes=50):
        return None
    if requested and (not done or requested > done):
        return "zlecone"
    # nieaktywny profil: harmonogram wstrzymany, dopóki ktoś czegoś nie zmieni albo nie kliknie "Wznów"
    if is_inactive(profile, now):
        return None
    sched = (profile.get("criteria") or {}).get("schedule") or {"enabled": True, "days": [1, 2, 3, 4, 5, 6, 7], "hour": 13}
    if sched.get("enabled") is False:
        return None
    local = now.astimezone(WARSAW)
    hour = slot_hour(sched.get("hour", 13))
    days = sched.get("days", [1, 2, 3, 4, 5, 6, 7])
    if local.isoweekday() not in days or hour is None or local.hour < hour:
        return None
    slot = local.replace(hour=hour, minute=0, second=0, microsecond=0)
    if done and done >= slot:
        return None
    return "harmonogram"


def cmd_due():
    now = utcnow()
    out = []
    for p in list_profiles():
        reason = due_reason(p, now)
        if reason:
            out.append({"id": p["id"], "name": p.get("name", ""), "mode": (p.get("criteria") or {}).get("mode", "wynajem"),
                        "reason": reason})
    print(json.dumps(out, ensure_ascii=False, indent=2))


def cmd_start():
    call("PATCH", base(), {"fields": {"searchStartedAt": to_value(utcnow().isoformat(timespec="seconds").replace("+00:00", "Z"))}},
         params=[("updateMask.fieldPaths", "searchStartedAt")])
    print("zaznaczono start przeglądu")


def num(v):
    try:
        return float(v) if v is not None and not isinstance(v, bool) else 0
    except (TypeError, ValueError):
        return 0


OTODOM_ROOMS = ["ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX"]
URL_MAX = 220  # dłuższych adresów narzędzie do pobierania stron nie otwiera


def build_urls(criteria, now=None):
    """Adresy wyników wyszukiwania (najnowsze najpierw) dla kryteriów profilu.

    Parametr t zmienia się co godzinę: wymusza świeżą wersję strony zamiast starej kopii z pamięci podręcznej."""
    now = now or utcnow()
    c = criteria or {}
    buy = c.get("mode") == "kupno"
    sub_key, max_key = ("buy", "maxPrice") if buy else ("rent", "maxTotal")
    # główne kryteria i dodatkowe strategie (pełne kryteria); adresy obejmują je wszystkie:
    # najmniej pokoi, najmniejszy metraż, najwyższa kwota, resztę odsiewa przegląd
    strategies = [c] + [x for x in (c.get("strategies") or []) if isinstance(x, dict)]
    for v in ((c.get(sub_key) or {}).get("variants") or []):  # stare warianty sprzed strategii
        if isinstance(v, dict) and num(v.get("max")) > 0:
            strategies.append({"roomsMin": v.get("roomsMin"), "areaMin": c.get("areaMin"), sub_key: {max_key: v["max"]}})

    def top_price(x):
        sub = x.get(sub_key) or (c.get(sub_key) or {})
        return int(num(sub.get("exceptionMax")) or num(sub.get(max_key)))

    rooms = max(1, min([int(num(x.get("roomsMin", c.get("roomsMin"))) or 1) for x in strategies] + [6]))
    if not strategies[1:] and not num(c.get("roomsMin")):
        rooms = 2
    area = min(int(num(x.get("areaMin", c.get("areaMin")))) for x in strategies)
    top = max(top_price(x) for x in strategies)
    # przy wynajmie czynsz bywa osobno, więc sam najem ok. 300 zł poniżej limitu
    price = top if buy else max(0, top - 300)
    t = now.astimezone(WARSAW).strftime("%Y%m%d%H")
    kind = "sprzedaz" if buy else "wynajem"

    # od 1 pokoju filtr pokoi niczego nie zawęża, a tylko wydłuża adres
    od_rooms = f"roomsNumber=%5B{'%2C'.join(OTODOM_ROOMS[rooms - 1:])}%5D&" if rooms > 1 else ""
    otodom = (f"https://www.otodom.pl/pl/wyniki/{kind}/mieszkanie/mazowieckie/warszawa/warszawa/warszawa"
              f"?{od_rooms}by=LATEST&direction=DESC" + (f"&priceMax={price}" if price else "")
              + (f"&areaMin={area}" if area else ""))
    # OLX: bez filtra pokoi (filtr jest dokładny i wydłuża adres ponad limit narzędzia do pobierania stron);
    # pokoje sprawdza przegląd, a metraż od areaMin i tak odsiewa kawalerki.
    olx = (f"https://www.olx.pl/nieruchomosci/mieszkania/{kind}/warszawa/?search%5Border%5D=created_at:desc"
           + (f"&search%5Bfilter_float_price:to%5D={price}" if price else "")
           + (f"&search%5Bfilter_float_m:from%5D={area}" if area else ""))
    out = []
    for serwis, base_url in (("Otodom", otodom), ("OLX", olx)):
        for page in (1, 2):
            out.append({"serwis": serwis, "strona": page,
                        "url": base_url + (f"&page={page}" if page > 1 else "") + f"&t={t}"})
    return out


def cmd_urls():
    space = unfields(call("GET", base()))
    print(json.dumps(build_urls(space.get("criteria")), ensure_ascii=False, indent=2))


def cmd_profiles():
    out = [{"id": p["id"], "name": p.get("name", ""), "mode": (p.get("criteria") or {}).get("mode", "wynajem"),
            "lastReview": p.get("lastReview")} for p in list_profiles()]
    print(json.dumps(out, ensure_ascii=False, indent=2))


def cmd_space():
    print(json.dumps(unfields(call("GET", base())), ensure_ascii=False, indent=2))


def all_offers():
    out, token = [], None
    while True:
        params = [("pageSize", "300")] + ([("pageToken", token)] if token else [])
        res = call("GET", base() + "/offers", params=params)
        for d in res.get("documents", []):
            o = unfields(d)
            o["id"] = d["name"].rsplit("/", 1)[-1]
            out.append(o)
        token = res.get("nextPageToken")
        if not token:
            return out


def cmd_offers():
    print(json.dumps(all_offers(), ensure_ascii=False, indent=2))


def clean_year(o):
    """rokBudowy jako liczba całkowita; nieczytelny albo nierealny rok jest usuwany."""
    if "rokBudowy" not in o:
        return o
    m = re.search(r"\b(1[89]\d\d|20\d\d)\b", str(o.get("rokBudowy")))
    year = int(m.group(1)) if m else 0
    if 1800 <= year <= datetime.date.today().year + 6:
        o["rokBudowy"] = year
    else:
        del o["rokBudowy"]
    return o


def cmd_add(path):
    with open(path, encoding="utf-8") as f:
        items = json.load(f)
    existing = {o["id"] for o in all_offers()}
    added = 0
    for o in items:
        oid = o.pop("id")
        if oid in existing:
            print(f"pominięto (już jest): {oid}")
            continue
        clean_year(o)
        o.setdefault("status", "nowa")
        o.setdefault("dodano", datetime.date.today().isoformat())
        call("PATCH", base() + "/offers/" + urllib.parse.quote(oid), {"fields": fields(o)},
             params=[("currentDocument.exists", "false")])
        added += 1
        print(f"dodano: {oid}")
    print(f"razem dodano: {added}")


def patch_fields(oid, data):
    params = [("updateMask.fieldPaths", k) for k in data]
    call("PATCH", base() + "/offers/" + urllib.parse.quote(oid), {"fields": fields(data)},
         params=params + [("currentDocument.exists", "true")])


def cmd_status(oid, status):
    if status not in ("nowa", "ulubiona", "odrzucona", "nieaktualna"):
        sys.exit("Nieznany status")
    data = {"status": status}
    if status == "nieaktualna":
        data["nieaktualnaOd"] = datetime.date.today().isoformat()
    patch_fields(oid, data)
    print(f"{oid}: {status}")


def cmd_patch(oid, path):
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    for k in ("status", "opinia", "ocena"):
        data.pop(k, None)  # tych pól nie zmienia przegląd
    clean_year(data)
    if not data:
        sys.exit("Brak pól do uzupełnienia")
    patch_fields(oid, data)
    print(f"{oid}: uzupełniono {', '.join(data)}")


def get_offer(oid):
    return unfields(call("GET", base() + "/offers/" + urllib.parse.quote(oid)))


def today():
    return utcnow().astimezone(WARSAW).date().isoformat()


def cmd_price(oid, price):
    """Historia ceny z własnych obserwacji: [{data, cena}] od najstarszej; pierwszy wpis to cena z chwili dodania."""
    try:
        new = int(float(str(price).replace(" ", "").replace(",", ".")))
    except ValueError:
        sys.exit("CENA musi być liczbą")
    if new <= 0:
        sys.exit("CENA musi być dodatnia")
    o = get_offer(oid)
    old = o.get("cena")
    if old == new:
        print(f"{oid}: cena bez zmian ({new})")
        return
    hist = [h for h in (o.get("historiaCen") or []) if isinstance(h, dict) and h.get("cena")]
    if not hist and isinstance(old, (int, float)) and old > 0:
        hist = [{"data": o.get("dodano") or o.get("dataOgloszenia") or "", "cena": old}]
    hist.append({"data": today(), "cena": new})
    patch_fields(oid, {"cena": new, "historiaCen": hist[-12:]})
    print(f"{oid}: cena {old} -> {new}")


def cmd_also(oid, serwis, link):
    link = link.split("?", 1)[0].split("#", 1)[0]
    if not link.startswith("https://"):
        sys.exit("LINK musi zaczynać się od https://")
    o = get_offer(oid)
    also = [t for t in (o.get("takzeNa") or []) if isinstance(t, dict)]
    if link == o.get("link") or any(t.get("link") == link for t in also):
        print(f"{oid}: ten link już jest")
        return
    also.append({"serwis": serwis, "link": link})
    patch_fields(oid, {"takzeNa": also[-6:]})
    print(f"{oid}: dopisano {serwis}")


def cmd_avoid(text):
    space = unfields(call("GET", base()))
    criteria = space.get("criteria", {})
    avoid = criteria.get("avoid", [])
    if any(a.get("text", "").strip().lower() == text.strip().lower() for a in avoid):
        print("już jest na liście")
        return
    avoid.append({"text": text.strip(), "auto": True})
    call("PATCH", base(), {"fields": {"criteria": to_value({**criteria, "avoid": avoid})}},
         params=[("updateMask.fieldPaths", "criteria.avoid")])
    print("dopisano")


NOTE_MAX = 600


def cmd_reviewed(note=None):
    now = utcnow()
    note = " ".join(str(note or "").split())[:NOTE_MAX]
    fields_ = {
        "lastReview": to_value(now.astimezone(WARSAW).strftime("%Y-%m-%dT%H:%M")),
        "lastReviewAt": to_value(now.isoformat(timespec="seconds").replace("+00:00", "Z")),
        "lastReviewNote": to_value(note),
    }
    try:
        call("PATCH", base(), {"fields": fields_}, params=[("updateMask.fieldPaths", k) for k in fields_])
    except SystemExit as e:
        if "HTTP 403" not in str(e):
            raise
        # Starsze reguły bazy bez pola lastReviewNote: zapisz przynajmniej koniec przeglądu,
        # inaczej aplikacja pokazuje "Trwa wyszukiwanie", a zlecenie wraca co godzinę.
        del fields_["lastReviewNote"]
        call("PATCH", base(), {"fields": fields_}, params=[("updateMask.fieldPaths", k) for k in fields_])
        print("uwaga: reguły bazy nie pozwalają zapisać notki (opublikuj nowe firestore.rules); zapisano tylko datę")
    print("zapisano datę przeglądu")


REPORT_STATUSES = ("nowe", "w-trakcie", "naprawione", "nie-blad")  # tak samo jak REPORT_STATUSES w logic.js
ANSWER_MAX = 1000


def reports_url():
    return space_url() + "/reports"


def all_reports():
    out, token = [], None
    while True:
        params = [("pageSize", "300")] + ([("pageToken", token)] if token else [])
        res = call("GET", reports_url(), params=params)
        for d in res.get("documents", []):
            r = unfields(d)
            r["id"] = d["name"].rsplit("/", 1)[-1]
            out.append(r)
        token = res.get("nextPageToken")
        if not token:
            return sorted(out, key=lambda r: str(r.get("createdAt", "")))


def cmd_reports(which=None):
    items = all_reports()
    if which != "wszystkie":
        items = [r for r in items if r.get("status", "nowe") in ("nowe", "w-trakcie")]
    print(json.dumps(items, ensure_ascii=False, indent=2))


def cmd_report(rid, status, answer=""):
    if status not in REPORT_STATUSES:
        sys.exit("Nieznany status zgłoszenia: " + ", ".join(REPORT_STATUSES))
    answer = " ".join(str(answer or "").split())[:ANSWER_MAX]
    data = {"status": status, "odpowiedz": answer,
            "sprawdzono": utcnow().isoformat(timespec="seconds").replace("+00:00", "Z")}
    call("PATCH", reports_url() + "/" + urllib.parse.quote(rid), {"fields": fields(data)},
         params=[("updateMask.fieldPaths", k) for k in data] + [("currentDocument.exists", "true")])
    print(f"{rid}: {status}")


def main():
    global CFG
    if len(sys.argv) < 2 or sys.argv[1] in ("-h", "--help"):
        print(__doc__)
        return
    argv = sys.argv[1:]
    profile = None
    if argv[:1] == ["--profile"]:
        if len(argv) < 3:
            sys.exit("Użycie: --profile ID polecenie ...")
        profile, argv = argv[1], argv[2:]
    CFG = load_config()
    if profile:
        CFG["PROFILE_ID"] = profile
    cmd, args = argv[0], argv[1:]
    table = {"urls": cmd_urls, "due": cmd_due, "start": cmd_start, "profiles": cmd_profiles, "space": cmd_space, "offers": cmd_offers, "add": cmd_add, "status": cmd_status,
             "patch": cmd_patch, "price": cmd_price, "also": cmd_also, "avoid": cmd_avoid, "reviewed": cmd_reviewed,
             "reports": cmd_reports, "report": cmd_report}
    if cmd not in table:
        sys.exit(__doc__)
    table[cmd](*args)


if __name__ == "__main__":
    main()
