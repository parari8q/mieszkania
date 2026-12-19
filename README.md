# Szukam mieszkania

Spokojna aplikacja do szukania mieszkania w Warszawie: kryteria (wynajem albo kupno), codziennie dopisywane oferty z OLX i Otodom, oceny i lista rzeczy do unikania. Działa na telefonie i komputerze. Każdy, kto ma link, widzi te same dane na żywo.

**Profile:** jedna wyszukiwarka (jeden link) może mieć kilka profili, np. dla dwóch osób. Każdy profil ma własne kryteria, oferty i oceny, a codzienny przegląd szuka dla każdego osobno. Profil wybiera się na górze strony; każde urządzenie pamięta ostatni wybór, a link z `&p=...` (zakładka *Jak to działa*) otwiera od razu konkretny profil. Starsze wyszukiwarki bez profili dostają automatycznie profil „Profil 1” z dotychczasowymi kryteriami.

- `index.html`, `styles.css`, `app.js`, `store.js` – strona (GitHub Pages)
- `firebase-config.js` – konfiguracja Firebase (bez niej strona działa w trybie demo)
- `firestore.rules` – reguły bazy
- `agent/` – instrukcja i pomocnik dla codziennego przeglądu oraz obsługi zgłoszeń błędów (`agent/ZGLOSZENIA.md`)

## Uruchomienie (jednorazowo, ok. 10 minut)

### 1. Repozytorium i GitHub Pages
1. Utwórz na GitHubie publiczne repozytorium, np. `mieszkania`, i wrzuć do niego wszystkie pliki z tego folderu.
2. Settings → Pages → Source: *Deploy from a branch*, gałąź `main`, folder `/ (root)` → Save.
3. Po minucie strona będzie pod adresem `https://<login>.github.io/mieszkania/`.

### 2. Firebase
1. Wejdź na https://console.firebase.google.com → *Dodaj projekt* (Google Analytics można wyłączyć).
2. *Build → Firestore Database → Utwórz bazę danych*, lokalizacja `eur3 (europe-west)`, tryb produkcyjny.
3. W zakładce *Reguły* wklej zawartość pliku `firestore.rules` i kliknij *Opublikuj*.
4. *Ustawienia projektu (zębatka) → Twoje aplikacje → ikona `</>`* → nadaj nazwę, bez Hostingu → skopiuj obiekt `firebaseConfig`.
5. Wklej jego wartości do `firebase-config.js` w repozytorium i zapisz (commit). Słowo `export` przed `const` jest opcjonalne, aplikacja zadziała z nim i bez niego.

Klucz `apiKey` z Firebase nie jest hasłem: jest widoczny w każdej stronie korzystającej z Firebase. Dane chronią reguły i długi, losowy identyfikator w linku.

### 3. Pierwsza wyszukiwarka
1. Otwórz stronę, wpisz nazwę (np. "Mieszkanie dla Ani") i imię pierwszego profilu, wybierz wynajem albo kupno i kliknij *Utwórz wyszukiwarkę*. Kolejne profile dodasz przyciskiem *+ Dodaj profil*.
2. Adres zmieni się na `...?s=xxxxxxxxxxxx`. Ten pełny link wyślij osobie, dla której szukasz.
3. Ustawcie kryteria w zakładce *Kryteria*.

### 4. Przegląd ofert (harmonogram i przycisk „Wyszukaj teraz”)
Harmonogram (dni i pora: 7, 13 albo 19) ustawia się osobno dla każdego profilu w zakładce *Kryteria*, a przycisk *Wyszukaj teraz* jest w zakładce *Oferty*. Samo wyszukiwanie robi GitHub Action *Przegląd ofert* (`.github/workflows/przeglad.yml`) co 6 godzin: 7:07, 13:07 i 19:07 czasu polskiego. Jeśli w którymś profilu kliknięto *Wyszukaj* albo wypadła jego pora z harmonogramu (`agent/firestore.py due`), przeszukuje ten profil; w przeciwnym razie kończy od razu. Kliknięcie ruszy więc przy najbliższym przeglądzie.

Skrypt `agent/przeglad.py` sam pobiera najnowsze ogłoszenia z Otodom, OLX i Adresowo, odsiewa je po liczbach (cena, pokoje, metraż, dzielnice, świeżość), a resztę ocenia model Gemini przez API według `agent/OCENA.md` (pasuje czy nie, podsumowanie, uwagi, czerwone flagi, okolica, media). Raz dziennie sprawdza też aktualność zapisanych ofert i dopisuje do *Czego unikać* powtarzające się powody odrzuceń. Odrzucone oferty pamięta przez 10 dni (cache Actions), żeby nie oceniać ich drugi raz.

**Nieaktywne profile.** Gdy w profilu przez 7 dni nikt niczego nie zmieni (oceny, odrzucenia, kryteria, nazwa, „Wyszukaj teraz”), aplikacja pokazuje przy nim status *nieaktywny* i wyraźny komunikat z przyciskiem *Wznów wyszukiwanie*, a `due` pomija go w harmonogramie. Każda zmiana albo kliknięcie *Wznów* przywraca profil. W *Ustawieniach* (karta *Nieaktywne profile*) można to wyłączyć dla każdego profilu (`criteria.pauseInactive = false`). Aktywność zapisuje się w polu `lastActivityAt` profilu (wymaga opublikowania aktualnych `firestore.rules`).

**Filtry ofert.** Przycisk *Filtry* w zakładce *Oferty*: koszt miesięczny/cena do, metraż od, pokoje, dzielnice, portal, balkon, bez pośrednika. Filtry pamięta każde urządzenie osobno dla każdego profilu.


Sekrety repozytorium (Settings → Secrets and variables → Actions): `GEMINI_API_KEY` (klucz z Google AI Studio, wystarcza darmowy limit) i `SPACE_ID` (identyfikator `s` z linku). Opcjonalnie zmienna `GEMINI_MODEL`; bez niej skrypt próbuje po kolei kilku modeli Flash. Ręcznie: Actions → *Przegląd ofert* → *Run workflow* (opcja „wszystkie” przeszukuje od razu każdy profil, „próba” niczego nie zapisuje). Log jest publiczny, więc skrypt nie wypisuje nazw profili.

### 5. Zgłoszenia błędów
W zakładce *Ustawienia* jest karta *Zgłoś błąd*. Zgłoszenie trafia do `spaces/{s}/reports` razem z wersją plików, widokiem, przeglądarką i ostatnimi błędami strony. Co godzinę (7–22) Claude czyta nowe zgłoszenia (`agent/firestore.py reports`), ocenia, czy to błąd, naprawia prawdziwe i odpisuje w aplikacji (`report ID STATUS "odpowiedź"`). Szczegóły w `agent/ZGLOSZENIA.md`. Po zmianie `firestore.rules` trzeba je opublikować w konsoli Firebase.

## Testy
Uruchamiają się automatycznie na GitHubie przy każdym wypchnięciu kodu (zakładka *Actions*). Lokalnie:

| polecenie | co sprawdza |
|---|---|
| `npm test` | logika aplikacji (`logic.js`), spójność strony, reguł, pomocnika i instrukcji przeglądu, pomocnik `agent/firestore.py` z atrapą Firestore, przegląd `agent/przeglad.py` z atrapami portali i Gemini |
| `npm run test:e2e` | aplikacja w prawdziwej przeglądarce w trybie demo: tworzenie, oceny, odrzucanie, kryteria, kupno, telefon, ochrona przed wstrzyknięciem HTML |
| `npm run test:rules` | reguły Firestore na emulatorze (potrzebna Java) |

## Rozwój lokalny
`python3 -m http.server` w tym folderze i wejdź na http://localhost:8000. Bez konfiguracji Firebase strona działa w trybie demo (dane w przeglądarce, trzy przykładowe oferty).

**Wersja plików.** `index.html`, `app.js` i `store.js` odwołują się do plików strony z `?v=WERSJA`. Po każdej zmianie kodu strony podbij tę wersję we wszystkich miejscach naraz (test spójności pilnuje, żeby była wszędzie taka sama). Inaczej przeglądarka może przez 10 minut łączyć nowe pliki ze starymi z pamięci podręcznej GitHub Pages.
