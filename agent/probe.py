import json, re, urllib.request, sys
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "Accept-Language": "pl-PL,pl;q=0.9"}
def get(u):
    try:
        r = urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=30)
        return r.status, r.geturl(), r.read().decode("utf-8", "replace")
    except Exception as e:
        return getattr(e, "code", None), u, str(e)
def show(o, depth=0, maxd=3):
    if depth > maxd: return
    if isinstance(o, dict):
        for k, v in list(o.items())[:60]:
            print("  " * depth + k, type(v).__name__, (repr(v)[:120] if not isinstance(v, (dict, list)) else ""))
            show(v, depth + 1, maxd)
    elif isinstance(o, list) and o:
        print("  " * depth + f"[{len(o)}]"); show(o[0], depth + 1, maxd)
s, u, t = get("https://www.olx.pl/api/v1/offers/?offset=0&limit=5&category_id=15&city_id=17871&sort_by=created_at:desc")
print("OLX", s, len(t))
try:
    d = json.loads(t); print(json.dumps(d["data"][0], ensure_ascii=False)[:5000])
except Exception as e: print(t[:500])
s, u, t = get("https://www.otodom.pl/pl/wyniki/wynajem/mieszkanie/mazowieckie/warszawa/warszawa/warszawa?by=LATEST&direction=DESC&priceMax=4500")
print("OTODOM", s, u, len(t))
m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', t, re.S)
if m:
    d = json.loads(m.group(1)); pp = d["props"]["pageProps"]
    print(list(pp.keys()))
    items = pp.get("data", {}).get("searchAds", {}).get("items", [])
    print("items", len(items)); 
    if items: print(json.dumps(items[0], ensure_ascii=False)[:4000])
    if items:
        slug = items[0].get("slug")
        s2, u2, t2 = get("https://www.otodom.pl/pl/oferta/" + slug)
        print("AD", s2, u2, len(t2))
        m2 = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', t2, re.S)
        if m2:
            ad = json.loads(m2.group(1))["props"]["pageProps"].get("ad", {})
            show(ad, 0, 1)
            print(json.dumps(ad.get("characteristics"), ensure_ascii=False)[:3000])
            print(json.dumps(ad.get("target"), ensure_ascii=False)[:2000])
            print(json.dumps(ad.get("location"), ensure_ascii=False)[:1500])
else: print(t[:800])
s, u, t = get("https://www.olx.pl/d/oferta/nonexistent-offer-CID3-ID00000.html")
print("OLX404", s, u)
for name, url in [("adresowo","https://adresowo.pl/mieszkania-wynajem/warszawa/"),("sprzedajemy","https://sprzedajemy.pl/warszawa/nieruchomosci/mieszkania/wynajem"),("tabelaofert","https://tabelaofert.pl/sprzedaz/mieszkania/2-pokojowe/warszawa")]:
    s, u, t = get(url); print(name, s, len(t))
