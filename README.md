# Monitor zamrażarki z próbkami biologicznymi (FREEZER_01)

Prototyp systemu IoT z LAB 10 (CDV, IoT i Cloud Computing), zespół **Zespol_KIB**: Kyrylo Sheludchenko, Ihar Sidorkin, Bohdan Vasylynchuk.

Symulator urządzenia co 60 s wysyła odczyt temperatury i stanu drzwi. Backend sprawdza każdy pakiet, zapisuje go w PostgreSQL, ocenia reguły alarmowe i na żywo odświeża panel technika w przeglądarce. Całość działa **lokalnie** (Docker Compose). Baza danych jest za adapterem, więc inną bazę (np. Azure SQL) można dodać później bez zmian w silniku reguł i API — zob. [Wymiana bazy danych](#wymiana-bazy-danych).

| Element | Technologia |
|---|---|
| Backend | Node.js 22, TypeScript, Express 5 |
| Baza danych | PostgreSQL 16 (kontener `postgres`) |
| Symulator | TypeScript (ten sam obraz co backend) |
| Panel technika | HTML + CSS + JavaScript, bez frameworka |
| Testy | Vitest + Supertest, na prawdziwym PostgreSQL |

## Wymagania

- **Docker Desktop** (lub Docker Engine z Compose v2) — do uruchomienia całości.
- **Node.js 22 lub nowszy** i npm — tylko do testów, trybu deweloperskiego i skryptów.
- **Google Chrome** — tylko do `npm run screenshots`.

## Szybki start (Docker)

1. Przejdź do folderu projektu i utwórz plik `.env` z szablonu:

   ```bash
   cd projekt
   cp .env.example .env
   ```

2. W `.env` ustaw własne wartości `PGPASSWORD` i `DEVICE_INGEST_TOKEN` (klucz urządzenia). Losową wartość wygeneruje polecenie:

   ```bash
   openssl rand -hex 16
   ```

   Plik `.env` jest w `.gitignore` — nie trafia do repozytorium.

3. Zbuduj i uruchom bazę, backend i symulator:

   ```bash
   docker compose up --build
   ```

4. Otwórz panel: <http://localhost:3000>. Pierwszy odczyt pojawia się po kilku sekundach, kolejne co 60 s. Symulator w pętli odtwarza scenariusz `normal`.

Zatrzymanie: `Ctrl+C` albo `docker compose down`. Polecenie `docker compose down -v` dodatkowo **usuwa wszystkie dane** z bazy.

## Tryb prezentacji (12× szybciej)

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml up --build
```

Odczyty co 5 s zamiast 60 s, a wszystkie czasy reguł są podzielone przez 12 (drzwi: 10 s, brak danych: 25 s), więc scenariusze przebiegają tak samo jak w czasie rzeczywistym. Symulator odtwarza po kolei wszystkie scenariusze (`all`, około 4 minut). Włącza się też **panel demo** w przeglądarce: ręczne wysłanie odczytu, natychmiastowe sprawdzenie watchdoga i czyszczenie danych.

Inny scenariusz: `SIM_SCENARIO=door-and-heat docker compose -f docker-compose.yml -f docker-compose.demo.yml up`.

## Scenariusze symulatora

| Nazwa | Co pokazuje |
|---|---|
| `normal` | 7.1 — praca normalna: stan `NORMAL`, brak alarmów |
| `door-and-heat` | 7.2 — drzwi otwarte > 2 min (`DOOR_OPEN`), dwa odczyty powyżej −15 °C (`HIGH_TEMPERATURE`), powrót poniżej −18 °C |
| `outage` | 7.3 — brak sieci: odczyty czekają w buforze urządzenia, po 5 min `NO_DATA`, potem wysyłka bufora (stare odczyty jako „z bufora”) |
| `faults` | błędy danych z LAB 08: duplikat, odczyt z pamięci, `is_valid=false`, wartość poza zakresem, zawieszony czujnik |
| `all` | wszystkie powyższe po kolei |

## Uruchomienie bez Dockera dla backendu (tryb deweloperski)

Baza nadal działa w kontenerze, a backend i symulator na komputerze:

```bash
npm ci
npm run db:up                           # sam PostgreSQL z docker-compose.yml
npm run dev                             # backend na http://localhost:3000, restart po zmianie kodu
npm run simulator -- door-and-heat      # w drugim terminalu
```

Szybszy symulator: `SIM_INTERVAL_MS=5000 npm run simulator -- all` (wtedy warto też skrócić czasy reguł w `.env`, jak w `docker-compose.demo.yml`).

## Testy i kontrole

PostgreSQL musi działać (`npm run db:up`). Testy tworzą własną bazę `<PGDATABASE>_test` i czyszczą ją przed każdym testem — dane z panelu zostają nietknięte.

```bash
npm test                 # 90 testów: silnik reguł, API, bezpieczeństwo, symulator, panel, eksport
npm run typecheck        # kontrola typów TypeScript
npm run scan:secrets     # szuka haseł i kluczy w plikach repozytorium
```

`npm run scan:secrets -- ..` sprawdza cały folder LAB10 (także pliki spoza git).

## Dane przykładowe i zrzuty ekranu

```bash
npm run export:data      # data/*.csv, data/*.json, data/summary.json
npm run screenshots      # docs/screenshots/*.png (wymaga Chrome)
```

`export:data` odtwarza wszystkie scenariusze na wirtualnym zegarze (start 2026-01-12 08:00 UTC) w osobnej bazie `<PGDATABASE>_demo`, więc wynik jest zawsze taki sam: 47 pomiarów (5 „z bufora”), 4 alarmy, 4 odrzucone pakiety. `screenshots` używa bazy `<PGDATABASE>_screenshots` i przeglądarki bez okna; ścieżkę do Chrome można podać w `CHROME_PATH`.

## API

Wszystkie ścieżki zaczynają się od `/api/v1`. Odczyty zwracają najnowsze wiersze jako pierwsze; `?limit=` od 1 do 1000 (domyślnie 100).

| Metoda i ścieżka | Opis |
|---|---|
| `POST /telemetry` | odbiór odczytu z urządzenia; nagłówek `X-Device-Key`, JSON ≤ 8 kB |
| `GET /status` | bieżący stan urządzenia i aktywne alarmy |
| `GET /measurements`, `/alerts`, `/rejected` | historia odczytów, alarmów i odrzuconych pakietów |
| `GET /export/{measurements\|alerts\|rejected}.{csv\|json}` | pobranie danych (do 10 000 wierszy) |
| `GET /stream` | zdarzenia na żywo (SSE) dla panelu |
| `GET /health` | 200, gdy baza odpowiada (healthcheck Dockera) |
| `/demo/...` | sterowanie prezentacją; tylko przy `DEMO_MODE=true` |

Odpowiedzi na `POST /telemetry` i reakcja urządzenia:

| Kod | Znaczenie | Urządzenie |
|---|---|---|
| 202 | przyjęto (także odczyt „z bufora”) | usuwa pakiet z bufora |
| 409 | duplikat `message_id` | usuwa (już zapisany) |
| 422 | dane niepoprawne — wpis w logu odrzuconych | usuwa |
| 400 / 401 / 413 / 415 | zły JSON / zły klucz / za duży / zły typ | nie ponawia |
| 429 / 5xx / brak odpowiedzi | chwilowy problem | zostawia w buforze i ponawia |

## Zmienne środowiskowe

Szablon z opisami: [`.env.example`](.env.example). Najważniejsze:

| Zmienna | Domyślnie | Opis |
|---|---|---|
| `DEVICE_INGEST_TOKEN` | — (wymagana) | klucz urządzenia; bez niego backend się nie uruchomi |
| `PGPASSWORD` | — (wymagana) | hasło do PostgreSQL |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` | `localhost`, `5432`, `freezer_iot`, `iot_app` | połączenie z bazą |
| `DB_DRIVER` | `postgres` | wybór adaptera bazy |
| `PORT`, `ALLOWED_ORIGIN` | `3000`, `http://localhost:3000` | port API i adres dozwolony przez CORS |
| `DEVICE_ID` | `FREEZER_01` | jedyne obsługiwane urządzenie |
| `DEMO_MODE` | `false` | włącza `/api/v1/demo` (tylko lokalnie!) |
| `DOOR_OPEN_MAX_SEC`, `NO_DATA_TIMEOUT_SEC`, `MAX_FRESHNESS_SEC`, `WATCHDOG_INTERVAL_MS` | 120, 300, 120, 10000 | czasy reguł (LAB 02 / LAB 08) |
| `API_URL`, `SIM_SCENARIO`, `SIM_INTERVAL_MS`, `SIM_LOOP` | `http://localhost:3000`, `normal`, 60000, `false` | symulator |

## Reguły alarmowe

| Alarm | Kiedy się otwiera | Kiedy się zamyka |
|---|---|---|
| `HIGH_TEMPERATURE` (krytyczny) | 2 kolejne odczyty > −15 °C w odstępie ≤ 90 s | 3 kolejne odczyty ≤ −18 °C |
| `DOOR_OPEN` (krytyczny) | drzwi otwarte > 2 min | zamknięcie drzwi |
| `NO_DATA` (krytyczny) | brak poprawnego odczytu > 5 min | pierwszy nowy odczyt |
| `SENSOR_STUCK` (ostrzeżenie) | 8 identycznych odczytów z rzędu | zmiana wartości |

Każdy typ ma najwyżej jeden aktywny alarm naraz (pilnuje tego indeks w bazie). Odczyt starszy niż 120 s trafia do historii jako „z bufora” i nie zmienia stanu ani alarmów.

## Struktura projektu

```text
projekt/
├── src/
│   ├── api/          Express: odbiór telemetrii, odczyty, eksport, SSE, demo, obsługa błędów
│   ├── engine/       walidacja, silnik reguł, watchdog (brak danych, drzwi)
│   ├── storage/      port TelemetryStore + adaptery (adapters/postgres)
│   ├── simulator/    symulator FREEZER_01: scenariusze, bufor 500 odczytów, ponawianie
│   ├── scripts/      export:data, screenshots, scan:secrets
│   ├── config.ts     konfiguracja i progi reguł
│   └── index.ts      start backendu
├── public/           panel technika (index.html, css/, js/)
├── sql/              schema_postgres.sql — tworzona automatycznie przy starcie
├── tests/            testy Vitest (osobna baza testowa)
├── data/             dane przykładowe CSV / JSON
├── docs/screenshots/ zrzuty ekranu panelu
├── Dockerfile, docker-compose.yml, docker-compose.demo.yml
└── .env.example      szablon konfiguracji (bez prawdziwych haseł)
```

## Wymiana bazy danych

Silnik reguł, watchdog i API korzystają tylko z interfejsu `TelemetryStore` (`src/storage/telemetryStore.ts`) i nie wiedzą, jaka baza jest pod spodem. Aby dodać nową bazę:

1. Napisz klasę adaptera w `src/storage/adapters/<nazwa>/` implementującą `TelemetryStore` (zapytania z parametrami; `withDeviceLock` jako transakcja z blokadą wiersza urządzenia).
2. Dodaj nazwę do `DB_DRIVERS` w `src/config.ts` i jeden wpis w `ADAPTERS` w `src/storage/createStore.ts`.
3. Ustaw `DB_DRIVER=<nazwa>` i uruchom te same testy.

## Bezpieczeństwo

- Klucz urządzenia w nagłówku `X-Device-Key`, porównywany w stałym czasie; bez klucza tylko 401.
- Walidacja każdego pakietu (zod), limit 8 kB, limit 600 żądań na minutę z jednego adresu.
- Nagłówki helmet ze ścisłym CSP (bez skryptów i stylów inline); panel wstawia dane tylko przez `textContent`.
- Wszystkie zapytania SQL z parametrami; eksport CSV chroniony przed formułami arkusza.
- Porty Dockera dostępne tylko z `127.0.0.1`; hasła i klucze wyłącznie w `.env`.
- Tryb demo (`DEMO_MODE`) nie wymaga klucza i może usunąć dane — włączaj go tylko lokalnie na prezentacji.

## Typowe problemy

| Objaw | Rozwiązanie |
|---|---|
| `set PGPASSWORD in .env` przy `docker compose up` | brak pliku `.env` lub pustego hasła — krok 1–2 szybkiego startu |
| backend kończy się komunikatem `Set DEVICE_INGEST_TOKEN` | ustaw klucz urządzenia w `.env` |
| `port is already allocated` | port 3000 lub 5432 jest zajęty: zmień `PORT` / `PGPORT` w `.env` |
| symulator pisze `401` | inny `DEVICE_INGEST_TOKEN` w symulatorze i backendzie |
| po zmianie hasła baza odrzuca logowanie | hasło zapisuje się przy pierwszym starcie wolumenu: `docker compose down -v` (usuwa dane) |
| testy: `ECONNREFUSED` | uruchom bazę: `npm run db:up` |
