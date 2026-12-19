"""Testy pomocnika agent/firestore.py bez sieci (zapytania HTTP są podmienione)."""
import io
import json
import os
import sys
import unittest
import urllib.parse
from contextlib import redirect_stdout
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agent"))
import firestore as fs  # noqa: E402


class FakeFirestore:
    """Minimalna atrapa REST API Firestore: przechowuje dokumenty w słowniku."""

    def __init__(self):
        self.docs = {}
        self.calls = []

    def urlopen(self, req, context=None, timeout=None):
        url = urllib.parse.urlparse(req.full_url)
        q = urllib.parse.parse_qs(url.query)
        path = urllib.parse.unquote(url.path.split("/documents/", 1)[1])
        body = json.loads(req.data) if req.data else None
        self.calls.append((req.get_method(), path, q, body))
        assert q.get("key") == ["KLUCZ"], "brak klucza API"
        if req.get_method() == "GET":
            if path in self.docs:
                return self._resp({"name": "x/" + path, "fields": self.docs[path]})
            prefix = path + "/"
            docs = [{"name": "x/" + k, "fields": v} for k, v in self.docs.items()
                    if k.startswith(prefix) and "/" not in k[len(prefix):]]
            return self._resp({"documents": docs})
        if req.get_method() == "PATCH":
            exists = path in self.docs
            if q.get("currentDocument.exists") == ["false"] and exists:
                raise fs.urllib.error.HTTPError(req.full_url, 409, "exists", {}, io.BytesIO(b"ALREADY_EXISTS"))
            if q.get("currentDocument.exists") == ["true"] and not exists:
                raise fs.urllib.error.HTTPError(req.full_url, 404, "missing", {}, io.BytesIO(b"NOT_FOUND"))
            mask = q.get("updateMask.fieldPaths")
            if mask:
                cur = self.docs.setdefault(path, {})
                for m in mask:
                    top = m.split(".")[0]
                    cur[top] = body["fields"][top]
            else:
                self.docs[path] = body["fields"]
            return self._resp({})
        raise AssertionError("nieoczekiwana metoda")

    @staticmethod
    def _resp(obj):
        r = io.BytesIO(json.dumps(obj).encode())
        r.__enter__ = lambda s=r: s
        r.__exit__ = lambda *a: False
        return r


ROOT_SPACE = "spaces/abcdefghijkmnop"
SPACE = ROOT_SPACE + "/profiles/ania12345678"  # dokument profilu, na którym działają polecenia


class Base(unittest.TestCase):
    def setUp(self):
        fs.CFG = {"FIREBASE_PROJECT": "proj", "FIREBASE_API_KEY": "KLUCZ", "SPACE_ID": "abcdefghijkmnop",
                  "PROFILE_ID": "ania12345678"}
        self.fake = FakeFirestore()
        self.fake.docs[ROOT_SPACE] = fs.fields({"name": "Wyszukiwarka", "createdAt": "2026-12-01"})
        self.fake.docs[SPACE] = fs.fields({"name": "Test", "createdAt": "2026-12-01", "criteria": {"mode": "wynajem", "avoid": [{"text": "Ciemne meble", "auto": False}], "rent": {"maxTotal": 3600}}})
        p = mock.patch.object(fs.urllib.request, "urlopen", self.fake.urlopen)
        p.start()
        self.addCleanup(p.stop)

    def run_cmd(self, fn, *args):
        out = io.StringIO()
        with redirect_stdout(out):
            fn(*args)
        return out.getvalue()


class ConversionTests(unittest.TestCase):
    def test_round_trip(self):
        data = {"a": 1, "b": 2.5, "c": "tekst ąę", "d": True, "e": None, "f": [1, "x", {"g": False}], "h": {}}
        self.assertEqual(fs.unfields({"fields": fs.fields(data)}), data)

    def test_bool_is_not_integer(self):
        self.assertEqual(fs.to_value(True), {"booleanValue": True})
        self.assertEqual(fs.to_value(3), {"integerValue": "3"})

    def test_unknown_type(self):
        with self.assertRaises(TypeError):
            fs.to_value(object())

    def test_empty_array_and_timestamp(self):
        self.assertEqual(fs.from_value({"arrayValue": {}}), [])
        self.assertEqual(fs.from_value({"timestampValue": "2026-12-12T10:00:00Z"}), "2026-12-12T10:00:00Z")


class CommandTests(Base):
    def write_json(self, data):
        path = os.path.join(self.tmp, "o.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
        return path

    def setUp(self):
        super().setUp()
        import tempfile
        self.tmp = tempfile.mkdtemp()

    def test_space_prints_criteria(self):
        out = json.loads(self.run_cmd(fs.cmd_space))
        self.assertEqual(out["criteria"]["rent"]["maxTotal"], 3600)

    def test_add_new_offers_with_defaults_and_skip_existing(self):
        path = self.write_json([{"id": "otodom-ID1", "mode": "wynajem", "cena": 2700, "balkon": True},
                                {"id": "olx-ID2", "cena": 3000}])
        self.run_cmd(fs.cmd_add, path)
        doc = fs.unfields({"fields": self.fake.docs[SPACE + "/offers/otodom-ID1"]})
        self.assertEqual(doc["status"], "nowa")
        self.assertRegex(doc["dodano"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertNotIn("id", doc)
        # drugi raz: obie pominięte, ocena użytkownika nie znika
        self.fake.docs[SPACE + "/offers/otodom-ID1"]["ocena"] = fs.to_value(5)
        path = self.write_json([{"id": "otodom-ID1", "cena": 1}])
        out = self.run_cmd(fs.cmd_add, path)
        self.assertIn("pominięto", out)
        doc = fs.unfields({"fields": self.fake.docs[SPACE + "/offers/otodom-ID1"]})
        self.assertEqual(doc["ocena"], 5)
        self.assertEqual(doc["cena"], 2700)

    def test_add_and_patch_clean_building_year(self):
        path = self.write_json([{"id": "olx-Y1", "rokBudowy": "2012 r."}, {"id": "olx-Y2", "rokBudowy": "lata 70."},
                                {"id": "olx-Y3", "rokBudowy": 1975}, {"id": "olx-Y4", "rokBudowy": 2199}])
        self.run_cmd(fs.cmd_add, path)
        doc = lambda i: fs.unfields({"fields": self.fake.docs[SPACE + "/offers/" + i]})
        self.assertEqual(doc("olx-Y1")["rokBudowy"], 2012)
        self.assertNotIn("rokBudowy", doc("olx-Y2"))
        self.assertEqual(doc("olx-Y3")["rokBudowy"], 1975)
        self.assertNotIn("rokBudowy", doc("olx-Y4"))
        self.run_cmd(fs.cmd_patch, "olx-Y2", self.write_json({"rokBudowy": "1936"}))
        self.assertEqual(doc("olx-Y2")["rokBudowy"], 1936)

    def test_add_uses_create_only_precondition(self):
        self.run_cmd(fs.cmd_add, self.write_json([{"id": "olx-ID9", "cena": 1}]))
        patch = [c for c in self.fake.calls if c[0] == "PATCH"][0]
        self.assertEqual(patch[2]["currentDocument.exists"], ["false"])

    def test_offers_lists_with_ids(self):
        self.run_cmd(fs.cmd_add, self.write_json([{"id": "olx-A", "cena": 1}, {"id": "olx-B", "cena": 2}]))
        out = json.loads(self.run_cmd(fs.cmd_offers))
        self.assertEqual(sorted(o["id"] for o in out), ["olx-A", "olx-B"])

    def test_status_change_and_validation(self):
        self.run_cmd(fs.cmd_add, self.write_json([{"id": "olx-A", "cena": 1}]))
        self.run_cmd(fs.cmd_status, "olx-A", "nieaktualna")
        doc = fs.unfields({"fields": self.fake.docs[SPACE + "/offers/olx-A"]})
        self.assertEqual(doc["status"], "nieaktualna")
        self.assertIn("nieaktualnaOd", doc)
        self.assertEqual(doc["cena"], 1, "zmiana statusu nie rusza innych pól")
        with self.assertRaises(SystemExit):
            fs.cmd_status("olx-A", "skasowana")

    def test_status_of_missing_offer_fails(self):
        with self.assertRaises(SystemExit):
            fs.cmd_status("olx-NIE-MA", "nieaktualna")

    def test_patch_never_touches_user_fields(self):
        self.run_cmd(fs.cmd_add, self.write_json([{"id": "olx-A", "cena": 1, "opinia": "", "status": "nowa"}]))
        self.fake.docs[SPACE + "/offers/olx-A"]["opinia"] = fs.to_value("NIE. brzydkie")
        path = self.write_json({"dataOgloszenia": "2026-12-01", "opinia": "nadpisane", "status": "nowa", "ocena": 1})
        self.run_cmd(fs.cmd_patch, "olx-A", path)
        doc = fs.unfields({"fields": self.fake.docs[SPACE + "/offers/olx-A"]})
        self.assertEqual(doc["dataOgloszenia"], "2026-12-01")
        self.assertEqual(doc["opinia"], "NIE. brzydkie")
        self.assertNotIn("ocena", doc)

    def test_price_change_builds_history_from_own_observations(self):
        self.run_cmd(fs.cmd_add, self.write_json([{"id": "olx-A", "cena": 3000, "dodano": "2026-12-01", "opinia": "x"}]))
        out = self.run_cmd(fs.cmd_price, "olx-A", "3000")
        self.assertIn("bez zmian", out)
        doc = fs.unfields({"fields": self.fake.docs[SPACE + "/offers/olx-A"]})
        self.assertNotIn("historiaCen", doc, "bez zmiany ceny nie ma historii")
        with mock.patch.object(fs, "today", return_value="2026-12-08"):
            self.run_cmd(fs.cmd_price, "olx-A", "2 800")
        with mock.patch.object(fs, "today", return_value="2026-12-10"):
            self.run_cmd(fs.cmd_price, "olx-A", "2700")
        doc = fs.unfields({"fields": self.fake.docs[SPACE + "/offers/olx-A"]})
        self.assertEqual(doc["cena"], 2700)
        self.assertEqual(doc["historiaCen"], [{"data": "2026-12-01", "cena": 3000}, {"data": "2026-12-08", "cena": 2800},
                                              {"data": "2026-12-10", "cena": 2700}])
        self.assertEqual(doc["opinia"], "x", "inne pola bez zmian")

    def test_price_validation_and_missing_offer(self):
        self.run_cmd(fs.cmd_add, self.write_json([{"id": "olx-A", "cena": 3000}]))
        for bad in ("abc", "0", "-5"):
            with self.assertRaises(SystemExit):
                fs.cmd_price("olx-A", bad)
        with self.assertRaises(SystemExit):
            fs.cmd_price("olx-NIE-MA", "2000")

    def test_also_adds_other_listing_once(self):
        self.run_cmd(fs.cmd_add, self.write_json([{"id": "otodom-A", "cena": 3000, "link": "https://www.otodom.pl/pl/oferta/a"}]))
        self.run_cmd(fs.cmd_also, "otodom-A", "OLX", "https://www.olx.pl/d/oferta/b.html?reason=x#y")
        out = self.run_cmd(fs.cmd_also, "otodom-A", "OLX", "https://www.olx.pl/d/oferta/b.html")
        self.assertIn("już jest", out)
        out = self.run_cmd(fs.cmd_also, "otodom-A", "Otodom", "https://www.otodom.pl/pl/oferta/a")
        self.assertIn("już jest", out, "własny link nie jest duplikatem")
        doc = fs.unfields({"fields": self.fake.docs[SPACE + "/offers/otodom-A"]})
        self.assertEqual(doc["takzeNa"], [{"serwis": "OLX", "link": "https://www.olx.pl/d/oferta/b.html"}])
        with self.assertRaises(SystemExit):
            fs.cmd_also("otodom-A", "X", "http://zly.pl/a")

    def test_avoid_appends_auto_and_dedupes(self):
        self.run_cmd(fs.cmd_avoid, "Sypialnia przechodnia")
        out = self.run_cmd(fs.cmd_avoid, "  ciemne MEBLE ")
        self.assertIn("już jest", out)
        crit = fs.unfields({"fields": self.fake.docs[SPACE]})["criteria"]
        self.assertEqual(crit["avoid"], [{"text": "Ciemne meble", "auto": False},
                                         {"text": "Sypialnia przechodnia", "auto": True}])
        self.assertEqual(crit["rent"]["maxTotal"], 3600, "reszta kryteriów zostaje")

    def test_reviewed_sets_only_last_review(self):
        self.run_cmd(fs.cmd_reviewed)
        space = fs.unfields({"fields": self.fake.docs[SPACE]})
        self.assertIn("lastReview", space)
        self.assertEqual(space["name"], "Test")


class ReportTests(Base):
    def setUp(self):
        super().setUp()
        self.fake.docs[ROOT_SPACE + "/reports/r1aaaaaaaa"] = fs.fields({"opis": "Nie działa", "createdAt": "2026-12-15T10:00:00Z", "status": "nowe"})
        self.fake.docs[ROOT_SPACE + "/reports/r2aaaaaaaa"] = fs.fields({"opis": "Stare", "createdAt": "2026-12-14T10:00:00Z", "status": "naprawione"})
        self.fake.docs[ROOT_SPACE + "/reports/r3aaaaaaaa"] = fs.fields({"opis": "W toku", "createdAt": "2026-12-13T10:00:00Z", "status": "w-trakcie"})

    def test_reports_lists_open_oldest_first(self):
        out = json.loads(self.run_cmd(fs.cmd_reports))
        self.assertEqual([r["id"] for r in out], ["r3aaaaaaaa", "r1aaaaaaaa"])
        everything = json.loads(self.run_cmd(fs.cmd_reports, "wszystkie"))
        self.assertEqual(len(everything), 3)

    def test_report_sets_status_and_answer_only(self):
        self.run_cmd(fs.cmd_report, "r1aaaaaaaa", "nie-blad", "  To  działa tak:\n zapis jest po kliknięciu. ")
        r = fs.unfields({"fields": self.fake.docs[ROOT_SPACE + "/reports/r1aaaaaaaa"]})
        self.assertEqual(r["status"], "nie-blad")
        self.assertEqual(r["odpowiedz"], "To działa tak: zapis jest po kliknięciu.")
        self.assertEqual(r["opis"], "Nie działa")
        self.assertTrue(r["sprawdzono"].endswith("Z"))

    def test_report_validation_and_missing(self):
        with self.assertRaises(SystemExit):
            self.run_cmd(fs.cmd_report, "r1aaaaaaaa", "zamkniete")
        with self.assertRaises(SystemExit):
            self.run_cmd(fs.cmd_report, "brakaaaaaa", "naprawione", "x")


class ProfileTests(Base):
    def add_profile(self, pid, name, created, **extra):
        self.fake.docs[ROOT_SPACE + "/profiles/" + pid] = fs.fields({"name": name, "createdAt": created,
                                                                     "criteria": {"mode": extra.pop("mode", "wynajem")}, **extra})

    def test_profiles_lists_active_in_creation_order(self):
        self.add_profile("kuba12345678", "Kuba", "2026-12-05", mode="kupno")
        self.add_profile("stary1234567", "Stary", "2026-11-01", archived=True)
        out = json.loads(self.run_cmd(fs.cmd_profiles))
        self.assertEqual([(p["id"], p["name"], p["mode"]) for p in out],
                         [("ania12345678", "Test", "wynajem"), ("kuba12345678", "Kuba", "kupno")])

    def test_single_profile_is_picked_automatically(self):
        del fs.CFG["PROFILE_ID"]
        out = json.loads(self.run_cmd(fs.cmd_space))
        self.assertEqual(out["name"], "Test")

    def test_many_profiles_require_choice(self):
        del fs.CFG["PROFILE_ID"]
        self.add_profile("kuba12345678", "Kuba", "2026-12-05")
        with self.assertRaises(SystemExit) as e:
            fs.cmd_space()
        self.assertIn("kuba12345678 (Kuba)", str(e.exception))

    def test_profiles_are_separate(self):
        self.add_profile("kuba12345678", "Kuba", "2026-12-05")
        path = os.path.join(__import__("tempfile").mkdtemp(), "o.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump([{"id": "olx-A", "cena": 1}], f)
        self.run_cmd(fs.cmd_add, path)
        fs.CFG["PROFILE_ID"] = "kuba12345678"
        self.assertEqual(json.loads(self.run_cmd(fs.cmd_offers)), [])
        self.run_cmd(fs.cmd_avoid, "Parter")
        kuba = fs.unfields({"fields": self.fake.docs[ROOT_SPACE + "/profiles/kuba12345678"]})
        ania = fs.unfields({"fields": self.fake.docs[SPACE]})
        self.assertEqual(kuba["criteria"]["avoid"], [{"text": "Parter", "auto": True}])
        self.assertEqual(len(ania["criteria"]["avoid"]), 1)
        self.assertIn(SPACE + "/offers/olx-A", self.fake.docs)
        self.assertNotIn(ROOT_SPACE + "/profiles/kuba12345678/offers/olx-A", self.fake.docs)

    def test_main_parses_profile_flag(self):
        env = {"FIREBASE_PROJECT": "proj", "FIREBASE_API_KEY": "KLUCZ", "SPACE_ID": "abcdefghijkmnop"}
        out = io.StringIO()
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(fs.os.path, "exists", return_value=False), \
                mock.patch.object(sys, "argv", ["firestore.py", "--profile", "ania12345678", "space"]), redirect_stdout(out):
            fs.main()
        self.assertEqual(json.loads(out.getvalue())["name"], "Test")
        self.assertEqual(fs.CFG["PROFILE_ID"], "ania12345678")


def utc(s):
    return fs.datetime.datetime.fromisoformat(s.replace("Z", "+00:00"))


class DueTests(unittest.TestCase):
    """Kiedy przegląd ma przeszukać profil. Sobota 12.12.2026, w Warszawie UTC+1."""
    ALL = [1, 2, 3, 4, 5, 6, 7]

    def p(self, **kw):
        crit = {"schedule": kw.pop("schedule", {"enabled": True, "days": self.ALL, "hour": 13})}
        return {"criteria": crit, **kw}

    def test_schedule_before_and_after_hour(self):
        self.assertIsNone(fs.due_reason(self.p(), utc("2026-12-12T11:07:00Z")))          # 12:07
        self.assertEqual(fs.due_reason(self.p(), utc("2026-12-12T12:07:00Z")), "harmonogram")  # 13:07
        self.assertEqual(fs.due_reason(self.p(), utc("2026-12-12T20:07:00Z")), "harmonogram")  # spóźnione: nadal dziś

    def test_schedule_done_today_is_not_repeated(self):
        prof = self.p(lastReviewAt="2026-12-12T12:20:00Z")
        self.assertIsNone(fs.due_reason(prof, utc("2026-12-12T16:07:00Z")))
        # przegląd przed dzisiejszą porą (rano, po kliknięciu) nie zastępuje harmonogramu
        prof = self.p(lastReviewAt="2026-12-12T08:20:00Z")
        self.assertEqual(fs.due_reason(prof, utc("2026-12-12T12:07:00Z")), "harmonogram")

    def test_schedule_days_and_disabled(self):
        self.assertIsNone(fs.due_reason(self.p(schedule={"days": [1, 4], "hour": 15}), utc("2026-12-12T14:07:00Z")))
        self.assertEqual(fs.due_reason(self.p(schedule={"days": [6], "hour": 9}), utc("2026-12-12T14:07:00Z")), "harmonogram")
        self.assertIsNone(fs.due_reason(self.p(schedule={"enabled": False, "days": self.ALL, "hour": 9}), utc("2026-12-12T14:07:00Z")))
        self.assertIsNone(fs.due_reason(self.p(schedule={"days": self.ALL, "hour": 3}), utc("2026-12-12T14:07:00Z")))

    def test_old_hours_snap_to_next_run(self):
        # zapisana 15 (sprzed przeglądu co 6 godzin) → obsłuży ją przegląd o 19
        prof = self.p(schedule={"days": self.ALL, "hour": 15})
        self.assertIsNone(fs.due_reason(prof, utc("2026-12-12T14:07:00Z")))   # 15:07
        self.assertEqual(fs.due_reason(prof, utc("2026-12-12T18:07:00Z")), "harmonogram")  # 19:07
        self.assertEqual([fs.slot_hour(h) for h in (6, 7, 8, 13, 14, 19, 22, 23)], [None, 7, 13, 13, 19, 19, 19, None])

    def test_summer_time(self):
        # lipiec: UTC+2, godzina 13 w Warszawie to 11 UTC
        prof = self.p(schedule={"days": self.ALL, "hour": 13}, lastActivityAt="2027-07-01T10:00:00Z")
        self.assertIsNone(fs.due_reason(prof, utc("2027-07-05T10:07:00Z")))
        self.assertEqual(fs.due_reason(prof, utc("2027-07-05T11:07:00Z")), "harmonogram")

    def test_inactive_profile_is_skipped(self):
        # 7 dni bez zmian: harmonogram wstrzymany
        prof = self.p(lastActivityAt="2027-01-01T15:00:00Z")
        self.assertEqual(fs.due_reason(prof, utc("2027-01-08T14:07:00Z")), "harmonogram")  # 6 dni 23 h
        self.assertIsNone(fs.due_reason(prof, utc("2027-01-09T14:07:00Z")))
        prof = self.p(lastActivityAt="2027-01-01T10:00:00Z")
        self.assertTrue(fs.is_inactive(prof, utc("2027-01-08T14:07:00Z")))
        # każda zmiana człowieka liczy się jako aktywność
        self.assertEqual(fs.due_reason(self.p(lastActivityAt="2027-01-01T10:00:00Z", criteriaUpdatedAt="2027-01-06T10:00:00Z"),
                                       utc("2027-01-08T14:07:00Z")), "harmonogram")
        # "Wznów"/"Wyszukaj" działa od razu
        self.assertEqual(fs.due_reason(self.p(lastActivityAt="2027-01-01T10:00:00Z", searchRequestedAt="2027-01-20T10:00:00Z"),
                                       utc("2027-01-20T10:07:00Z")), "zlecone")
        # wyłączone wstrzymywanie
        off = self.p(lastActivityAt="2027-01-01T10:00:00Z")
        off["criteria"]["pauseInactive"] = False
        self.assertEqual(fs.due_reason(off, utc("2027-02-08T14:07:00Z")), "harmonogram")

    def test_inactivity_counts_from_feature_start(self):
        # stare profile bez lastActivityAt: liczymy od wprowadzenia funkcji, nie od createdAt
        old = self.p(createdAt="2026-10-01T10:00:00Z")
        self.assertFalse(fs.is_inactive(old, utc("2026-12-25T14:07:00Z")))
        self.assertTrue(fs.is_inactive(old, utc("2026-12-26T00:00:00Z")))

    def test_request_wins_and_is_cleared_by_review(self):
        now = utc("2026-12-12T09:07:00Z")  # 10:07, przed porą harmonogramu
        self.assertEqual(fs.due_reason(self.p(searchRequestedAt="2026-12-12T08:50:00Z"), now), "zlecone")
        done = self.p(searchRequestedAt="2026-12-12T08:50:00Z", lastReviewAt="2026-12-12T09:05:00Z")
        self.assertIsNone(fs.due_reason(done, now))

    def test_running_review_is_not_started_twice(self):
        prof = self.p(searchRequestedAt="2026-12-12T08:50:00Z", searchStartedAt="2026-12-12T09:00:00Z")
        self.assertIsNone(fs.due_reason(prof, utc("2026-12-12T09:30:00Z")))
        # zawieszony przegląd (ponad 50 minut) nie blokuje na zawsze
        self.assertEqual(fs.due_reason(prof, utc("2026-12-12T10:07:00Z")), "zlecone")

    def test_old_local_last_review_format(self):
        # stare lastReview bez strefy = czas polski; 15:20 w Warszawie = 14:20 UTC
        prof = self.p(lastReview="2026-12-12T15:20")
        self.assertIsNone(fs.due_reason(prof, utc("2026-12-12T15:07:00Z")))
        self.assertIsNone(fs.parse_ts("zła data"))

    def test_missing_schedule_uses_default(self):
        self.assertEqual(fs.due_reason({"criteria": {}}, utc("2026-12-12T14:07:00Z")), "harmonogram")


class DueCommandTests(Base):
    def test_due_start_reviewed_cycle(self):
        now = utc("2026-12-12T09:07:00Z")
        self.fake.docs[ROOT_SPACE + "/profiles/kuba12345678"] = fs.fields({"name": "Kuba", "createdAt": "2026-12-05",
            "criteria": {"mode": "kupno", "schedule": {"enabled": True, "days": [1, 2, 3, 4, 5, 6, 7], "hour": 15}},
            "searchRequestedAt": "2026-12-12T08:55:00Z"})
        with mock.patch.object(fs, "utcnow", return_value=now):
            due = json.loads(self.run_cmd(fs.cmd_due))
            self.assertEqual(due, [{"id": "kuba12345678", "name": "Kuba", "mode": "kupno", "reason": "zlecone"}])
            fs.CFG["PROFILE_ID"] = "kuba12345678"
            self.run_cmd(fs.cmd_start)
            kuba = fs.unfields({"fields": self.fake.docs[ROOT_SPACE + "/profiles/kuba12345678"]})
            self.assertEqual(kuba["searchStartedAt"], "2026-12-12T09:07:00Z")
            self.assertEqual(json.loads(self.run_cmd(fs.cmd_due)), [], "trwający przegląd nie jest zlecany drugi raz")
        with mock.patch.object(fs, "utcnow", return_value=utc("2026-12-12T09:15:00Z")):
            self.run_cmd(fs.cmd_reviewed)
            kuba = fs.unfields({"fields": self.fake.docs[ROOT_SPACE + "/profiles/kuba12345678"]})
            self.assertEqual(kuba["lastReviewAt"], "2026-12-12T09:15:00Z")
            self.assertEqual(kuba["lastReview"], "2026-12-12T10:15", "czas polski do wyświetlania")
            self.assertEqual(kuba["name"], "Kuba")
            self.assertEqual(json.loads(self.run_cmd(fs.cmd_due)), [])


class NoteTests(Base):
    def test_reviewed_saves_trimmed_note(self):
        self.run_cmd(fs.cmd_reviewed, "  Przejrzano 46 ofert,\n dodano 2.  " + "x" * 1000)
        doc = fs.unfields({"fields": self.fake.docs[SPACE]})
        self.assertTrue(doc["lastReviewNote"].startswith("Przejrzano 46 ofert, dodano 2. x"))
        self.assertEqual(len(doc["lastReviewNote"]), fs.NOTE_MAX)
        self.run_cmd(fs.cmd_reviewed)
        self.assertEqual(fs.unfields({"fields": self.fake.docs[SPACE]})["lastReviewNote"], "", "stara notka znika")

    def test_reviewed_falls_back_when_rules_reject_note(self):
        real = self.fake.urlopen

        def strict(req, context=None, timeout=None):
            if "lastReviewNote" in req.full_url:
                raise fs.urllib.error.HTTPError(req.full_url, 403, "denied", {}, io.BytesIO(b"PERMISSION_DENIED"))
            return real(req, context, timeout)
        with mock.patch.object(fs.urllib.request, "urlopen", strict):
            out = self.run_cmd(fs.cmd_reviewed, "notka")
        doc = fs.unfields({"fields": self.fake.docs[SPACE]})
        self.assertIn("lastReviewAt", doc)
        self.assertNotIn("lastReviewNote", doc)
        self.assertIn("opublikuj nowe firestore.rules", out)


class UrlTests(unittest.TestCase):
    NOW = utc("2026-12-12T13:00:00Z")

    def test_rent_urls(self):
        c = {"mode": "wynajem", "roomsMin": 2, "areaMin": 40, "rent": {"maxTotal": 3600, "exceptionMax": 3900}}
        urls = fs.build_urls(c, self.NOW)
        self.assertEqual([(u["serwis"], u["strona"]) for u in urls], [("Otodom", 1), ("Otodom", 2), ("OLX", 1), ("OLX", 2)])
        od, olx = urls[0]["url"], urls[2]["url"]
        self.assertIn("/wynajem/", od)
        self.assertIn("roomsNumber=%5BTWO%2CTHREE%2CFOUR%2CFIVE%2CSIX%5D", od)
        self.assertIn("priceMax=3600", od)
        self.assertIn("areaMin=40", od)
        self.assertIn("by=LATEST&direction=DESC", od)
        self.assertIn("created_at:desc", olx)
        self.assertIn("filter_float_price:to%5D=3600", olx)
        self.assertIn("filter_float_m:from%5D=40", olx)
        self.assertTrue(urls[1]["url"].endswith("&page=2&t=2026121214"), "t w czasie polskim, zmienia się co godzinę")
        self.assertNotIn("page=", urls[0]["url"])

    def test_urls_cover_all_strategies(self):
        c = {"mode": "wynajem", "roomsMin": 3, "areaMin": 45, "rent": {"maxTotal": 3600, "exceptionMax": 3900},
             "strategies": [{"id": "male1234", "roomsMin": 2, "areaMin": 35, "rent": {"maxTotal": 3000}},
                            {"id": "duze1234", "roomsMin": 4, "rent": {"maxTotal": 5000, "exceptionMax": 0}}, "zepsute"]}
        oto = fs.build_urls(c, self.NOW)[0]["url"]
        self.assertIn("roomsNumber=%5BTWO%2C", oto, "najmniej pokoi ze strategii")
        self.assertIn("priceMax=4700", oto, "najwyższa kwota ze strategii minus czynsz")
        self.assertIn("areaMin=35", oto, "najmniejszy metraż ze strategii")
        old = {"mode": "kupno", "roomsMin": 2, "buy": {"maxPrice": 700000, "exceptionMax": 750000, "variants": [{"roomsMin": 3, "max": 900000}]}}
        self.assertIn("priceMax=900000", fs.build_urls(old, self.NOW)[0]["url"], "stare warianty też")
        for u in fs.build_urls(c, self.NOW):
            self.assertLessEqual(len(u["url"]), fs.URL_MAX)

    def test_buy_urls(self):
        c = {"mode": "kupno", "roomsMin": 3, "areaMin": 50, "buy": {"maxPrice": 900000, "exceptionMax": 950000}}
        od, _, olx, _ = [u["url"] for u in fs.build_urls(c, self.NOW)]
        self.assertIn("/sprzedaz/", od)
        self.assertIn("roomsNumber=%5BTHREE%2CFOUR%2CFIVE%2CSIX%5D", od)
        self.assertIn("priceMax=950000", od)
        self.assertIn("/mieszkania/sprzedaz/", olx)

    def test_urls_fit_fetch_limit_for_extreme_criteria(self):
        for c in [{"mode": "kupno", "roomsMin": 1, "areaMin": 120, "buy": {"maxPrice": 9999999, "exceptionMax": 99999999}},
                  {"mode": "wynajem", "roomsMin": 1, "areaMin": 100, "rent": {"maxTotal": 99999, "exceptionMax": 99999}},
                  {}]:
            for u in fs.build_urls(c, self.NOW):
                self.assertLessEqual(len(u["url"]) + len("&r=1234"), fs.URL_MAX, u["url"])

    def test_bad_values_are_clamped(self):
        urls = fs.build_urls({"mode": "wynajem", "roomsMin": 99, "areaMin": 0, "rent": {}}, self.NOW)
        self.assertIn("roomsNumber=%5BSIX%5D", urls[0]["url"])
        self.assertNotIn("roomsNumber", fs.build_urls({"roomsMin": 1}, self.NOW)[0]["url"])
        self.assertNotIn("priceMax", urls[0]["url"])
        self.assertNotIn("areaMin", urls[0]["url"])


class ConfigTests(unittest.TestCase):
    def test_missing_config_exits(self):
        with mock.patch.dict(os.environ, {}, clear=True), mock.patch.object(fs.os.path, "exists", return_value=False):
            with self.assertRaises(SystemExit):
                fs.load_config()

    def test_env_config(self):
        env = {"FIREBASE_PROJECT": "p", "FIREBASE_API_KEY": "k", "SPACE_ID": "abcdefghijkmnop"}
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(fs.os.path, "exists", return_value=False):
            self.assertEqual(fs.load_config()["SPACE_ID"], "abcdefghijkmnop")


if __name__ == "__main__":
    unittest.main()
