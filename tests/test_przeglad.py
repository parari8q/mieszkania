"""Testy przeglądu w GitHub Action (agent/przeglad.py) bez sieci: portale, Gemini i Firestore są podmienione."""
import datetime
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agent"))
sys.path.insert(0, os.path.dirname(__file__))
import firestore as fs  # noqa: E402
import przeglad as pg  # noqa: E402
from test_firestore import FakeFirestore, ROOT_SPACE  # noqa: E402

UTC = datetime.timezone.utc
NOW = datetime.datetime(2026, 12, 19, 12, 7, tzinfo=UTC)  # sobota 13:07 w Warszawie


def offer(**kw):
    if "id" in kw:  # każda oferta z innym adresem i linkiem, chyba że test poda inaczej
        n = kw["id"].rsplit("ID", 1)[-1]
        kw = {"ulica": f"ul. Inna {n}", "link": f"https://example.pl/{kw['id']}", **kw}
    base = {"id": "otodom-ID1", "serwis": "Otodom", "link": "https://www.otodom.pl/pl/oferta/x-ID1", "cena": 3000,
            "czynsz": 500, "metraz": 45.0, "pokoje": 2, "pietro": 2, "dzielnica": "Mokotów", "ulica": "ul. Puławska",
            "utworzono": "2026-12-19T08:00:00Z", "odswiezono": None, "prywatnie": None}
    base.update(kw)
    return base


class PrefilterTests(unittest.TestCase):
    rent = {"id": "main", "roomsMin": 2, "areaMin": 40, "districts": {"Wola": "avoid", "Mokotów": "want"},
            "avoidGroundFloor": True, "rent": {"maxTotal": 4000}}

    def test_rent(self):
        self.assertIsNone(pg.prefilter(offer(), "wynajem", self.rent))
        self.assertEqual(pg.prefilter(offer(pokoje=1), "wynajem", self.rent), "za mało pokoi")
        self.assertEqual(pg.prefilter(offer(metraz=35), "wynajem", self.rent), "za mały metraż")
        self.assertEqual(pg.prefilter(offer(dzielnica="Wola"), "wynajem", self.rent), "dzielnica do unikania")
        self.assertEqual(pg.prefilter(offer(pietro=0), "wynajem", self.rent), "parter")
        self.assertEqual(pg.prefilter(offer(cena=3600), "wynajem", self.rent), "ponad budżet")  # 3600 + 500 czynszu
        exc = {**self.rent, "rent": {"maxTotal": 4000, "exceptionMax": 4500}}
        self.assertIsNone(pg.prefilter(offer(cena=3600), "wynajem", exc))

    def test_unknown_values_pass_to_gemini(self):
        self.assertIsNone(pg.prefilter(offer(pokoje=0, metraz=0, cena=0, pietro=None, dzielnica=""), "wynajem", self.rent))

    def test_buy(self):
        s = {"id": "main", "roomsMin": 3, "areaMin": 50, "buy": {"maxPrice": 900000, "maxPerM2": 15000}}
        self.assertIsNone(pg.prefilter(offer(cena=850000, pokoje=3, metraz=60), "kupno", s))
        self.assertEqual(pg.prefilter(offer(cena=950000, pokoje=3, metraz=70), "kupno", s), "ponad budżet")
        self.assertEqual(pg.prefilter(offer(cena=890000, pokoje=3, metraz=51), "kupno", s), "za drogo za m²")

    def test_freshness(self):
        self.assertTrue(pg.fresh(offer(), False, NOW))
        old = offer(utworzono="2026-12-15T08:00:00Z")
        self.assertFalse(pg.fresh(old, False, NOW))
        self.assertTrue(pg.fresh(old, True, NOW), "pierwszy przegląd: do 7 dni")
        self.assertTrue(pg.fresh({**old, "odswiezono": "2026-12-19T07:00:00+01:00"}, False, NOW), "odświeżone się liczy")
        self.assertTrue(pg.fresh(offer(utworzono=None), False, NOW), "bez daty decyduje Gemini")


class StrategyTests(unittest.TestCase):
    def test_main_extra_and_old_variants(self):
        c = {"mode": "wynajem", "strategyName": "Blisko pracy", "roomsMin": 2, "areaMin": 40, "rent": {"maxTotal": 4000},
             "strategies": [{"id": "k3x8p2qa", "name": "Większe", "roomsMin": 3, "rent": {"maxTotal": 5000}}]}
        st = pg.strategies(c)
        self.assertEqual([s["id"] for s in st], ["main", "k3x8p2qa"])
        self.assertEqual(st[1]["areaMin"], 40, "brakujące pola z głównej")
        self.assertEqual(st[1]["rent"], {"maxTotal": 5000})
        c2 = {"mode": "wynajem", "roomsMin": 2, "rent": {"maxTotal": 4000, "variants": [{"roomsMin": 3, "max": 4500}]}}
        self.assertEqual([s["id"] for s in pg.strategies(c2)], ["main", "wr34500"])

    def test_offer_passes_if_any_strategy_passes(self):
        c = {"mode": "wynajem", "roomsMin": 3, "rent": {"maxTotal": 4000},
             "strategies": [{"id": "dwa", "name": "Dwa", "roomsMin": 2}]}
        why = [pg.prefilter(offer(pokoje=2), "wynajem", s) for s in pg.strategies(c)]
        self.assertEqual(why, ["za mało pokoi", None])


ADRESOWO = """
<p><span class="font-bold">2&nbsp;600</span> <span class="text-xs">zł</span></p>
<p><span class="font-bold">30</span> <span class="text-xs">m²</span></p>
<p><span class="font-bold">2</span><span class="text-xs"> pok.</span></p>
<a href="/o/mieszkanie-wynajem-warszawa-mokotow-ul-limanowskiego-2-pokoje-z8w0a7" data-track="offer-link">
  <span aria-hidden="true" class="absolute inset-0"></span>
  <span class="line-clamp-1 text-base">Warszawa Mokotów</span>
  <span class="line-clamp-1 text-base text-neutral-600">ul. Bolesława Limanowskiego</span>
  <span class="flex"><span>Mieszkanie do wynajęcia</span><span class="shrink-0">bez pośredników</span></span></a>
<p><span class="font-bold">1&nbsp;137&nbsp;000</span> <span class="text-xs">zł</span></p>
<p><span class="font-bold">60</span> <span class="text-xs">m²</span></p>
<p><span class="font-bold">3</span><span class="text-xs"> pok.</span></p>
<a href="/o/mieszkanie-warszawa-bielany-3-pokoje-p4b8e3">
  <span class="line-clamp-1 text-base">Warszawa</span>
  <span class="line-clamp-1 text-base">Bielany</span></a>
"""

OTODOM = {"props": {"pageProps": {"data": {"searchAds": {"items": [{
    "slug": "2-pokoje-z-balkonem-ID4EsRP", "title": "2 pokoje", "totalPrice": {"value": 3000}, "rentPrice": {"value": 1072},
    "areaInSquareMeters": 44.74, "roomsNumber": "TWO", "floorNumber": "GROUND", "isPrivateOwner": True,
    "dateCreated": "2026-12-19T12:58:09Z", "createdAtFirst": "2026-12-19T12:58:09+00:00",
    "location": {"address": {"street": {"name": "ul. Branickiego"}}, "reverseGeocoding": {"locations": [
        {"locationLevel": "city_or_village", "name": "Warszawa"}, {"locationLevel": "district", "name": "Wilanów"}]}}}]}}}}}

OLX_AD = {"url": "https://www.olx.pl/d/oferta/mieszkanie-CID3-ID1dLldx.html?reason=x", "title": "Mieszkanie 37 m²",
          "description": "Czynsz 750 zł<br />Bez pośredników", "isBusiness": False, "createdTime": "2026-12-17T11:01:34+01:00",
          "lastRefreshTime": "2026-12-19T11:16:38+01:00", "isActive": True, "status": "active",
          "location": {"districtName": "Mokotów"}, "price": {"regularPrice": {"value": 3450}},
          "params": [{"key": "rent", "name": "Czynsz", "value": "750 zł", "normalizedValue": "750"},
                     {"key": "m", "name": "Powierzchnia", "value": "37 m²", "normalizedValue": "37"},
                     {"key": "rooms", "name": "Liczba pokoi", "value": "2 pokoje", "normalizedValue": "two"},
                     {"key": "floor_select", "name": "Poziom", "value": "1", "normalizedValue": "floor_1"}]}


class ParserTests(unittest.TestCase):
    def test_adresowo(self):
        with mock.patch.object(pg, "fetch", return_value=(200, "u", ADRESOWO)):
            items = pg.adresowo_list("u")
        self.assertEqual(len(items), 2)
        a, b = items
        self.assertEqual((a["id"], a["cena"], a["metraz"], a["pokoje"]), ("adresowo-z8w0a7", 2600, 30.0, 2))
        self.assertEqual((a["dzielnica"], a["ulica"], a["bezPosrednikow"]), ("Mokotów", "ul. Bolesława Limanowskiego", True))
        self.assertEqual((b["cena"], b["dzielnica"], b["ulica"]), (1137000, "Bielany", ""))

    def test_otodom(self):
        page = '<script id="__NEXT_DATA__" type="application/json">' + json.dumps(OTODOM) + "</script>"
        with mock.patch.object(pg, "fetch", return_value=(200, "u", page)):
            (o,) = pg.otodom_list("u")
        self.assertEqual(o["id"], "otodom-ID4EsRP")
        self.assertEqual((o["cena"], o["czynsz"], o["pokoje"], o["pietro"]), (3000, 1072, 2, 0))
        self.assertEqual((o["dzielnica"], o["ulica"], o["prywatnie"]), ("Wilanów", "ul. Branickiego", True))

    def test_otodom_without_data_fails(self):
        with mock.patch.object(pg, "fetch", return_value=(403, "u", "")):
            with self.assertRaises(RuntimeError):
                pg.otodom_list("u")

    def test_olx(self):
        o = pg.olx_ad(OLX_AD)
        self.assertEqual(o["id"], "olx-ID1dLldx")
        self.assertNotIn("?", o["link"])
        self.assertEqual((o["cena"], o["czynsz"], o["metraz"], o["pokoje"], o["pietro"]), (3450, 750, 37.0, 2, 1))
        self.assertIsNone(o["prywatnie"], "konto prywatne na OLX nie wystarcza")
        self.assertIn("Bez pośredników", o["opis"])
        self.assertFalse(pg.olx_ad({**OLX_AD, "isBusiness": True})["prywatnie"])

    def test_gone(self):
        o = {"serwis": "Otodom"}
        self.assertTrue(pg.is_gone(o, {"_status": 404}))
        self.assertTrue(pg.is_gone(o, {"_status": 200, "_final": "https://www.otodom.pl/pl/wyniki/wynajem"}))
        self.assertTrue(pg.is_gone(o, {"_status": 200, "_final": "https://www.otodom.pl/pl/oferta/x", "aktywne": False}))
        self.assertFalse(pg.is_gone(o, {"_status": 200, "_final": "https://www.otodom.pl/pl/oferta/x", "aktywne": True}))
        self.assertIsNone(pg.is_gone(o, {"_status": None}))


class OfferTests(unittest.TestCase):
    def test_build_offer(self):
        v = {"pasuje": True, "czynszWliczony": True, "media": 200, "prywatnie": False, "flagi": ["a", " ", "b", "c", "d"],
             "okolica": "Metro Wilanowska ok. 10 min.", "podsumowanie": "Dobre.", "uwagi": "Kaucja 3000.", "punkty": 8}
        rec = pg.build_offer(offer(prywatnie=True), v, ["main"], "wynajem")
        self.assertEqual((rec["czynsz"], rec["czynszWliczony"], rec["media"]), (0, True, 200))
        self.assertFalse(rec["prywatnie"], "agencja w treści wygrywa")
        self.assertEqual(rec["flagi"], ["a", "b", "c"])
        self.assertEqual(rec["dataOgloszenia"], "2026-12-19")
        self.assertNotIn("winda", rec)
        buy = pg.build_offer(offer(), {"czynsz": 700, "media": 100}, ["main"], "kupno")
        self.assertNotIn("media", buy)
        self.assertNotIn("czynsz", buy)

    def test_same_flat(self):
        a = {"ulica": "ul. Puławska 10", "metraz": 45, "pokoje": 2, "pietro": 2, "cena": 3000}
        self.assertTrue(pg.same_flat(a, {**a, "metraz": 45.8, "cena": 3100}))
        self.assertFalse(pg.same_flat(a, {**a, "cena": 3500}))
        self.assertFalse(pg.same_flat(a, {**a, "pietro": 3}))
        self.assertFalse(pg.same_flat({**a, "ulica": ""}, {**a, "ulica": ""}))

    def test_note(self):
        from collections import Counter
        note = pg.make_note(46, Counter({"Otodom": 30, "OLX": 16}), [], Counter({"ponad budżet": 9, "parter": 2}),
                            ["Adresowo"], None, 1, [{"id": "main"}], Counter())
        self.assertEqual(note, "Przejrzano 46 nowych ofert (Otodom 30, OLX 16), dodano 0. Najczęściej odrzucane: "
                               "ponad budżet (9), parter (2). Pominięto 1 podejrzanych. Najwięcej dałoby podniesienie budżetu. "
                               "Nie udało się otworzyć: Adresowo.")

    def test_season(self):
        winter, summer = NOW, datetime.datetime(2027, 7, 5, 11, 7, tzinfo=UTC)
        self.assertFalse(pg.wrong_season("7 6,12,18 * * *", winter))
        self.assertTrue(pg.wrong_season("7 5,11,17 * * *", winter))
        self.assertTrue(pg.wrong_season("7 6,12,18 * * *", summer))
        self.assertFalse(pg.wrong_season("7 5,11,17 * * *", summer))
        self.assertFalse(pg.wrong_season("", winter), "ręczne uruchomienie")


class GeminiTests(unittest.TestCase):
    def test_falls_back_to_next_model(self):
        calls = []

        def urlopen(req, context=None, timeout=None):
            calls.append(req.full_url.split("/models/")[1].split(":")[0])
            if len(calls) == 1:
                raise pg.urllib.error.HTTPError(req.full_url, 404, "x", {}, io.BytesIO(b"model not found"))
            body = {"candidates": [{"content": {"parts": [{"text": '{"nowe": ["parter"]}'}]}}]}
            return FakeFirestore._resp(body)

        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": "k"}), mock.patch.object(pg.urllib.request, "urlopen", urlopen), \
                mock.patch.object(pg.time, "sleep"), mock.patch.object(pg, "_MODEL_IDX", [0]):
            res = pg.gemini("s", "u", pg.AVOID_SCHEMA)
        self.assertEqual(res, {"nowe": ["parter"]})
        self.assertEqual(calls[:1], [pg.MODELS[0]])
        self.assertEqual(calls[1], pg.MODELS[1])

    def test_bad_key_stops(self):
        def urlopen(req, context=None, timeout=None):
            raise pg.urllib.error.HTTPError(req.full_url, 403, "x", {}, io.BytesIO(b"API key not valid"))

        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": "k"}), mock.patch.object(pg.urllib.request, "urlopen", urlopen), \
                mock.patch.object(pg.time, "sleep"), mock.patch.object(pg, "_MODEL_IDX", [0]):
            with self.assertRaises(pg.GeminiError):
                pg.gemini("s", "u", pg.AVOID_SCHEMA)


PROFILE = ROOT_SPACE + "/profiles/ania12345678"


class ReviewTests(unittest.TestCase):
    """Cały przegląd jednego profilu: listy → odsiew → Gemini → zapis do bazy."""

    def setUp(self):
        fs.CFG = {"FIREBASE_PROJECT": "proj", "FIREBASE_API_KEY": "KLUCZ", "SPACE_ID": "abcdefghijkmnop"}
        self.fake = FakeFirestore()
        self.fake.docs[ROOT_SPACE] = fs.fields({"name": "W"})
        self.fake.docs[PROFILE] = fs.fields({
            "name": "Ania", "createdAt": "2026-12-01", "lastReviewAt": "2026-12-19T06:20:00Z",
            "searchRequestedAt": "2026-12-19T10:00:00Z",
            "criteria": {"mode": "wynajem", "roomsMin": 2, "areaMin": 40, "perDay": 2, "rent": {"maxTotal": 4000},
                         "avoid": [], "schedule": {"enabled": True, "days": [1], "hour": 7}}})
        self.fake.docs[PROFILE + "/offers/otodom-ID0"] = fs.fields({
            "status": "nowa", "cena": 3000, "ulica": "ul. Puławska 10", "metraz": 45, "pokoje": 2, "pietro": 2,
            "link": "https://www.otodom.pl/pl/oferta/a-ID0", "dodano": "2026-12-18"})
        for p in (mock.patch.object(fs.urllib.request, "urlopen", self.fake.urlopen), mock.patch.object(pg.time, "sleep")):
            p.start()
            self.addCleanup(p.stop)
        self.lists = {
            "Otodom": [offer(id="otodom-ID0", cena=2900),  # znana oferta, nowa cena
                       offer(id="otodom-ID1"), offer(id="otodom-ID2", pokoje=1),
                       offer(id="otodom-ID3", ulica="ul. Puławska 10", cena=3050, metraz=45.5),
                       offer(id="otodom-ID4", utworzono="2026-12-01T08:00:00Z")],
            "OLX": [offer(id="olx-ID5", serwis="OLX", opis="Ładne"), offer(id="olx-ID6", serwis="OLX", opis="Do remontu"),
                    offer(id="olx-ID7", serwis="OLX", opis="Ładne", ulica="ul. Inna 5")],  # to samo co olx-ID5
            "Adresowo": None,
        }
        self.tmp = tempfile.mkdtemp()

    def verdict(self, o, **kw):
        base = {"id": o["id"], "pasuje": True, "strategie": ["main"], "powod": "", "punkty": 7, "podsumowanie": "OK"}
        base.update(kw)
        return base

    def fake_eval(self, batch, *a):
        out = {}
        for o in batch:
            if "remontu" in (o.get("opis") or ""):
                out[o["id"]] = self.verdict(o, pasuje=False, strategie=[], powod="Do remontu")
            else:
                out[o["id"]] = self.verdict(o, punkty=9 if o["id"] == "olx-ID5" else 6)
        return out

    def run_review(self):
        now = NOW
        p = fs.list_profiles()[0]
        p["_label"] = "1"
        seen = {}
        out = io.StringIO()
        with mock.patch.object(pg, "get_list", lambda s, u: self.lists.get(s)), \
                mock.patch.object(pg, "details", lambda o: {"_status": 200}), \
                mock.patch.object(pg, "evaluate", self.fake_eval), \
                mock.patch.object(pg, "learn_avoid", lambda c, o: []), \
                mock.patch.object(pg, "availability", lambda o, r: (0, 0, 0)), \
                redirect_stdout(out):
            pg.review_profile(p, now, seen)
        return seen, out.getvalue()

    def offers(self):
        pre = PROFILE + "/offers/"
        return {k[len(pre):]: fs.unfields({"fields": v}) for k, v in self.fake.docs.items() if k.startswith(pre)}

    def test_full_review(self):
        seen, out = self.run_review()
        offers = self.offers()
        # dzienny limit 2: najlepsza olx-ID5 i otodom-ID1; ID3 to ten sam lokal co ID0 (takzeNa), ID2 za mało pokoi,
        # ID4 za stare, ID6 odrzucone przez Gemini
        self.assertIn("olx-ID5", offers)
        self.assertIn("otodom-ID1", offers)
        self.assertNotIn("otodom-ID2", offers)
        self.assertNotIn("otodom-ID4", offers)
        self.assertNotIn("olx-ID6", offers)
        self.assertEqual(offers["olx-ID5"]["strategie"], ["main"])
        self.assertEqual(offers["otodom-ID0"]["takzeNa"], [{"serwis": "Otodom", "link": "https://example.pl/otodom-ID3"}])
        self.assertNotIn("otodom-ID3", offers, "duplikat nie zajmuje miejsca w limicie")
        self.assertNotIn("olx-ID7", offers, "to samo mieszkanie dwa razy w jednym przeglądzie")
        self.assertEqual(offers["otodom-ID0"]["cena"], 2900, "zmiana ceny znanej oferty")
        self.assertEqual(offers["otodom-ID0"]["historiaCen"][-1]["cena"], 2900)
        self.assertEqual(seen["ania12345678"]["olx-ID6"]["r"], "do remontu")
        prof = fs.unfields({"fields": self.fake.docs[PROFILE]})
        self.assertTrue(prof["searchStartedAt"])
        self.assertIn("dodano 2", prof["lastReviewNote"])
        self.assertIn("Najczęściej odrzucane", prof["lastReviewNote"])
        self.assertNotIn("Ania", out, "nazw profili nie ma w publicznym logu")

    def test_seen_offers_are_not_sent_again(self):
        sent = []
        orig = self.fake_eval
        self.fake_eval = lambda batch, *a: (sent.extend(o["id"] for o in batch), orig(batch))[1]
        seen = {"ania12345678": {"olx-ID6": {"r": "do remontu", "d": "2026-12-18"}}}
        p = fs.list_profiles()[0]
        p["_label"] = "1"
        with mock.patch.object(pg, "get_list", lambda s, u: self.lists.get(s)), \
                mock.patch.object(pg, "details", lambda o: {"_status": 200}), \
                mock.patch.object(pg, "evaluate", self.fake_eval), \
                mock.patch.object(pg, "learn_avoid", lambda c, o: []), \
                mock.patch.object(pg, "availability", lambda o, r: (0, 0, 0)), redirect_stdout(io.StringIO()):
            pg.review_profile(p, NOW, seen)
        self.assertNotIn("olx-ID6", sent)

    def test_incomplete_verdict_is_not_saved(self):
        orig = self.fake_eval
        self.fake_eval = lambda batch, *a: {k: ({**v, "podsumowanie": ""} if k == "olx-ID5" else v)
                                            for k, v in orig(batch).items()}
        seen, _ = self.run_review()
        offers = self.offers()
        self.assertNotIn("olx-ID5", offers)
        self.assertNotIn("olx-ID5", seen["ania12345678"], "oceni się jeszcze raz przy następnym przeglądzie")

    def test_gemini_down_still_finishes_review(self):
        def boom(*a):
            raise pg.GeminiError("limit")
        self.fake_eval = boom
        self.run_review()
        prof = fs.unfields({"fields": self.fake.docs[PROFILE]})
        self.assertIn("dodano 0", prof["lastReviewNote"])
        self.assertIn("Ocena AI chwilowo niedostępna", prof["lastReviewNote"])
        self.assertTrue(prof["lastReviewAt"])


if __name__ == "__main__":
    unittest.main()
