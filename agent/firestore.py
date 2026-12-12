#!/usr/bin/env python3
"""Pomocnik dla codziennego przeglądu: czyta i zapisuje dane wyszukiwarki w Firestore przez REST.

Konfiguracja w zmiennych środowiskowych albo w agent/config.json:
  FIREBASE_PROJECT  identyfikator projektu Firebase
  FIREBASE_API_KEY  klucz webowy (ten sam co w firebase-config.js)
  SPACE_ID          identyfikator wyszukiwarki (część ?s=... z linku)

Polecenia:
  space                      wypisuje dokument wyszukiwarki (nazwa, kryteria) jako JSON
  offers                     wypisuje wszystkie oferty jako JSON
  add plik.json              dodaje nowe oferty z listy JSON; istniejących nie nadpisuje
  status ID nieaktualna      zmienia status oferty (nowa, ulubiona, odrzucona, nieaktualna)
  patch ID plik.json         uzupełnia pola oferty (np. dataOgloszenia), bez ruszania reszty
  avoid "tekst"              dopisuje pozycję do listy Czego unikać (oznaczoną jako auto)
  reviewed                   zapisuje datę ostatniego przeglądu
"""
import datetime
import json
import os
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))


def load_config():
    cfg = {}
    path = os.path.join(HERE, "config.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            cfg = json.load(f)
    for key in ("FIREBASE_PROJECT", "FIREBASE_API_KEY", "SPACE_ID"):
        if os.environ.get(key):
            cfg[key] = os.environ[key]
    missing = [k for k in ("FIREBASE_PROJECT", "FIREBASE_API_KEY", "SPACE_ID") if not cfg.get(k)]
    if missing:
        sys.exit("Brak konfiguracji: " + ", ".join(missing))
    return cfg


CFG = None
CTX = ssl.create_default_context(cafile=os.environ.get("SSL_CERT_FILE") or os.environ.get("REQUESTS_CA_BUNDLE") or None)


def base():
    return (f"https://firestore.googleapis.com/v1/projects/{CFG['FIREBASE_PROJECT']}"
            f"/databases/(default)/documents/spaces/{CFG['SPACE_ID']}")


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
    patch_fields(oid, data)
    print(f"{oid}: uzupełniono {', '.join(data)}")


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


def cmd_reviewed():
    call("PATCH", base(), {"fields": {"lastReview": to_value(datetime.datetime.now().isoformat(timespec="minutes"))}},
         params=[("updateMask.fieldPaths", "lastReview")])
    print("zapisano datę przeglądu")


def main():
    global CFG
    if len(sys.argv) < 2 or sys.argv[1] in ("-h", "--help"):
        print(__doc__)
        return
    CFG = load_config()
    cmd, args = sys.argv[1], sys.argv[2:]
    table = {"space": cmd_space, "offers": cmd_offers, "add": cmd_add, "status": cmd_status,
             "patch": cmd_patch, "avoid": cmd_avoid, "reviewed": cmd_reviewed}
    if cmd not in table:
        sys.exit(__doc__)
    table[cmd](*args)


if __name__ == "__main__":
    main()
