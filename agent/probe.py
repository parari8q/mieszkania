import json, re, urllib.request
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "Accept-Language": "pl-PL,pl;q=0.9"}
def get(u):
    try:
        r = urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=30)
        return r.status, r.read().decode("utf-8", "replace")
    except Exception as e:
        return getattr(e, "code", None), str(e)
def state(t):
    m = re.search(r'window\.__PRERENDERED_STATE__\s*=\s*("(?:[^"\\]|\\.)*")', t)
    return json.loads(json.loads(m.group(1))) if m else None
s, t = get("https://www.olx.pl/nieruchomosci/mieszkania/wynajem/warszawa/?search%5Border%5D=created_at:desc")
print("LIST", s, len(t))
d = state(t)
if d:
    print(list(d.keys()))
    ads = d.get("listing", {}).get("listing", {}).get("ads", [])
    print("ads", len(ads))
    if ads:
        print(json.dumps(ads[0], ensure_ascii=False)[:5000])
        url = ads[0].get("url")
        s2, t2 = get(url)
        print("AD", s2, url, len(t2))
        d2 = state(t2)
        if d2:
            print(list(d2.keys()))
            ad = d2.get("ad", {}).get("ad", {})
            print(json.dumps({k: v for k, v in ad.items() if k != "photos"}, ensure_ascii=False)[:4000])
else:
    print(re.findall(r'window\.__[A-Za-z_]+', t)[:10])
s, t = get("https://adresowo.pl/mieszkania-wynajem/warszawa/")
i = t.find('href="/o/'); print("adresowo", s, t[i-1500:i+1500] if i > 0 else t[:1000])
