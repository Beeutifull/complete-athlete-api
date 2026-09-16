# Baza podataka: dizajn šeme (COM-31)

Status: **odobreno 2026-09-13** (pitanja iz §6 odgovorena, vidi §7). Kod prati ovaj dokument; odstupanja se upisuju ovde.
Ulaz: dizajn dokument "Backend API — Dizajn i odluke" §4, dokument 15 §2, `packages/domain` (WorkoutLog, Assessment,
ProgramAssignment), ADR 0004 (Postgres + Drizzle), ADR 0007 (User ≠ Athlete), ADR 0010 (migrate-on-start).

## 1. Šta je skupo, šta je jeftino

Skupo za promenu posle prvog pravog treninga: **istorija setova** (`workouts`, `exercise_sets`, `cardio_logs`) i
**stanje engine-a** (`program_assignments.state`). Sve ostalo (biblioteka, planovi, procena) su dokumenti koje
plan menja PR-om ili korisnik unosi retko, pa promena oblika košta jedan zod `superRefine` i jednu migraciju
bez ručnog rada nad podacima.

Zato: istorija je **relaciona, kolona po kolona, sa proverama u bazi**; dokumenti su **jsonb validiran zod-om
pri upisu**, sa nekoliko izvučenih kolona za filtriranje. Stanje engine-a nosi **`state_version`**, pa engine
može da migrira stari oblik pri čitanju umesto da se podaci prepisuju.

## 2. Model

```mermaid
erDiagram
  users ||--o{ athletes : "owns"
  athletes ||--o{ assessments : ""
  athletes ||--o{ program_assignments : ""
  program_templates ||--o{ program_assignments : "id, version"
  program_assignments ||--o{ workouts : ""
  athletes ||--o{ workouts : "denormalized"
  workouts ||--o{ exercise_sets : ""
  workouts ||--o{ cardio_logs : "session aerobic slots"
  athletes ||--o{ cardio_logs : "standalone"
  workouts ||--o{ pain_reports : ""
  exercises ||--o{ exercise_sets : "exercise_id, planned_exercise_id"
  athletes ||--o{ body_logs : ""
  skill_ladders }o--|| exercises : "levels reference"
```

### 2.1 Identitet i nalozi

| Tabela | Kolone | Napomene |
| -- | -- | -- |
| `users` | `id uuid PK`, `email text`, `password_hash text`, `created_at`, `updated_at`; **unique indeks na `lower(email)`** | Samo prijava. Jedinstvenost bez razlike velikih/malih slova preko indeksa na `lower(email)` umesto `citext` ekstenzije (drizzle-kit ne upravlja ekstenzijama; indeks radi isto). Refresh tokeni dolaze sa COM-33 kao svoja tabela. |
| `athletes` | `id uuid PK`, `user_id uuid FK users`, `display_name text`, `sex`, `birth_date date`, `height_cm smallint`, `timezone text`, `training_status text`, `profile jsonb`, `state jsonb`, `state_revision integer`, `created_at`, `updated_at` | Jedan korisnik može imati više atleta (trener kasnije); V1 uvek jedan. `profile` = goals, equipment, restrictions po spec §5, validiran zod-om. `timezone` je potreban da "danas" znači isto na telefonu i serveru. `state` nosi ono što nadživi plan — oznake bola, crvene zastavice i nivoe lestvica (COM-67, ADR 0014) — sa `state_revision` kao compare-and-set brojačem; `updated_at` se pri upisu stanja namerno ne pomera, da dnevni prolaz gate-ova ne bi sam sebe okidao. |

### 2.2 Sadržaj (seed, menja se PR-om)

| Tabela | Kolone | Napomene |
| -- | -- | -- |
| `exercises` | `id text PK`, `pattern text`, `acl_classification text`, `available boolean`, `drill boolean`, `isolation boolean`, `body jsonb`, `seed_hash text`, `updated_at` | `body` = ceo `Exercise` iz domain-a. Izvučene kolone su one po kojima se filtrira (supstitucija po patternu, ACL filter, dostupnost). `seed_hash` da `seed:load` preskoči nepromenjene redove. |
| `skill_ladders` | `skill_id text PK`, `body jsonb`, `seed_hash`, `updated_at` | Ceo `SkillLadder`. Čita se uvek ceo. |
| `program_templates` | `id text`, `version text`, `format_version text`, `body jsonb`, `seed_hash`, `published_at`; **PK (`id`, `version`)** | Nova verzija plana = novi red, stari ostaje jer ga dodele referenciraju (dokument 15 §7: aktivna dodela ne prelazi automatski). |

`seed:load` radi upsert u jednoj transakciji i **odbija** brisanje vežbe koju referencira `exercise_sets` ili plan.

### 2.3 Atlet u planu

| Tabela | Kolone | Napomene |
| -- | -- | -- |
| `assessments` | `id uuid PK`, `athlete_id FK`, `assessed_on date`, `body jsonb`, `derived jsonb`, `created_at` | `body` = `Assessment` (dokument 05). `derived` = `ParameterValues` koje engine izvede iz procene (05 §4); čuva se da bi se videlo *šta je procena dala* i kad se pravila izvođenja kasnije promene. |
| `program_assignments` | `id uuid PK`, `athlete_id FK`, `template_id text`, `template_version text` **FK (id, version) → program_templates**, `start_date date`, `current_week_index smallint`, `status text` (ACTIVE/PAUSED/COMPLETED), `parameter_values jsonb`, `day_mapping jsonb`, `state jsonb`, `state_version smallint`, `created_at`, `updated_at` | Ogledalo `ProgramAssignment` iz domain-a. **Najviše jedna ACTIVE dodela po atleti**: parcijalni unique indeks `(athlete_id) WHERE status = 'ACTIVE'`. `state` = faza po vežbi, deload, gate-ovi, skill nivoi; `state_version` počinje od 1. |

### 2.4 Istorija treninga (relaciona, ovde nema jsonb za brojeve)

| Tabela | Kolone | Napomene |
| -- | -- | -- |
| `workouts` | `id uuid PK`, `athlete_id FK`, `assignment_id FK`, `session_id text` (A/Z/B/…), `block_id text`, `week_index smallint`, `phase text`, `planned_on date`, `started_at timestamptz`, `finished_at timestamptz`, `status text` (PLANNED/IN_PROGRESS/COMPLETED/ABANDONED), `check_in jsonb`, `note text`, `created_at`, `updated_at` | `athlete_id` je namerno dupliran (može se izvesti iz `assignment_id`) jer je svaki upit istorije "po atleti", a autorizacija proverava vlasnika bez join-a. `check_in` je pet brojeva + bol (`CheckIn`), jedan po treningu, čita se ceo → jsonb je u redu. **Provera**: `finished_at IS NULL OR finished_at >= started_at`. |
| `exercise_sets` | `id uuid PK`, `workout_id FK`, `section_index smallint`, `slot_index smallint`, `set_index smallint`, `section_type text`, `exercise_id text FK exercises`, `planned_exercise_id text FK exercises NULL`, `variant text`, `planned_reps smallint`, `planned_kg numeric(6,2)`, `planned_seconds smallint`, `planned_meters smallint`, `planned_rpe_max numeric(3,1)`, `actual_reps smallint`, `actual_kg numeric(6,2)`, `actual_seconds smallint`, `actual_meters smallint`, `rpe numeric(3,1)`, `completed boolean`, `note text`, `logged_at timestamptz` | Jedan red = jedna serija (`SetLog` + pozicija u sesiji). `planned_exercise_id` čuva original kad je bila supstitucija (dokument 09), pa istorija ostaje vezana za pravi slot. **Provere**: `rpe` u 0,5 koracima i 1–10; `actual_kg >= 0`; `UNIQUE (workout_id, section_index, slot_index, set_index)`. `numeric`, ne `real`: 67,5 kg mora biti 67,5, ne 67,4999. |
| `cardio_logs` | `id uuid PK`, `athlete_id FK`, `workout_id FK NULL`, `slot_index smallint NULL`, `exercise_id text FK`, `performed_on date`, `minutes smallint`, `avg_hr smallint`, `max_hr smallint`, `hr_first_half smallint`, `hr_second_half smallint`, `distance_m integer`, `avg_watts smallint`, `rpe numeric(3,1)`, `note text`, `created_at` | Zone 2 blok u sesiji **nije** serija sa ponavljanjima: ima minute, puls, drift (dokument 06 §7). Zato posebna tabela, vezana za `workout_id` kad je deo sesije, samostalna (npr. hodanje sredom) kad nije. |
| `pain_reports` | `id uuid PK`, `athlete_id FK`, `workout_id FK NULL`, `exercise_set_id FK NULL`, `exercise_id text NULL`, `joint text`, `class text`, `severity smallint`, `note text`, `reported_at timestamptz` | Sirova prijava bola (dokument 09 §2). Stanje flagova (`PENDING/ACTIVE/…`, `painCount`) je izvedeno i živi u `program_assignments.state` dok engine faza 2 ne pokaže da traži svoju tabelu. Sirovi događaji se ne gube. |
| `body_logs` | `id uuid PK`, `athlete_id FK`, `measured_on date`, `weight_kg numeric(5,2)`, `waist_cm numeric(5,1)`, `note text`; `UNIQUE (athlete_id, measured_on)` | Jedan red po danu, obe mere opcione. Umesto dve tabele iz prvobitnog dizajna: uvek se gledaju zajedno (dokument 14). |

### 2.5 Indeksi koji nose upite prvog slice-a

| Upit | Indeks |
| -- | -- |
| aktivna dodela atlete | `program_assignments (athlete_id) WHERE status = 'ACTIVE'` (unique) |
| današnji / poslednji treninzi | `workouts (athlete_id, planned_on DESC)` |
| istorija vežbe za progresiju ("prošli put") | `exercise_sets (exercise_id, workout_id)` + `workouts (athlete_id, finished_at DESC)` |
| setovi jednog treninga po redosledu | `exercise_sets (workout_id, section_index, slot_index, set_index)` (unique) |
| Zone 2 minuti po nedelji (Pravilo D) | `cardio_logs (athlete_id, performed_on)` |
| telesna masa trend | `body_logs (athlete_id, measured_on)` (unique) |

Nema indeksa na jsonb u V1. Ako se pojavi upit "sve vežbe patterna X dostupne za opremu Y", kolone `pattern` i
`available` već postoje; `equipment` ostaje u jsonb dok upit ne postoji.

## 3. Odluke i alternative

| # | Odluka | Alternativa | Zašto ovako |
| -- | -- | -- | -- |
| 1 | `exercise_sets` sa kolonama za planirano i stvarno | `planned jsonb` (prvobitni §4) | e1RM trend, volumen po grupi i "prošli put" agregiraju i planirano i stvarno; jsonb bi tražio `->>` u svakom upitu i ne dozvoljava `CHECK` proveru na RPE. |
| 2 | `cardio_logs` odvojeno od `exercise_sets` | aerobni slot kao set sa `actual_seconds` | puls, drift i vati nemaju mesto u seriji; Pravilo D (06 §7) čita samo aerobne zapise. |
| 3 | `athlete_id` dupliran na `workouts`, `cardio_logs`, `pain_reports` | uvek join preko dodele | svaki upit i svaka autorizacija su "po atleti"; jedan FK više je jeftiniji od join-a u svakom upitu. Konzistentnost čuva aplikacija (upis ide kroz jedan servis) i test. |
| 4 | jsonb dokumenti sa izvučenim kolonama | 20 tabela za plan, ili sve u jsonb bez kolona | plan se čita ceo i validira zod-om (već postoji); kolone samo za filtere koji stvarno postoje. |
| 5 | `program_templates` PK `(id, version)`, dodela referencira oboje | samo `id`, verzija u jsonb | dokument 15 §7: aktivna dodela ostaje na svojoj verziji; FK to garantuje. |
| 6 | `state_version` na dodeli | migrirati `state` SQL-om | oblik stanja engine-a će se menjati kroz faze 1–4; engine zna da pročita v1 i upiše v2, SQL ne zna. |
| 7 | `uuid` PK, podrazumevano **`uuidv7()`** iz Postgresa 18 | serijski int; `gen_random_uuid()` (v4); v7 iz aplikacije | uuid da klijent (offline telefon) može da generiše id pre sinhronizacije; v7 je vremenski sortiran pa se novi redovi upisuju na kraj indeksa. Postgres 18 ga ima ugrađenog, bez zavisnosti. Klijent koji generiše id offline koristi v7 biblioteku, oblik je isti. |
| 8 | `timestamptz` za trenutke, `date` za planirane dane, `timezone` na atleti | sve `timestamptz` | "trening planiran za ponedeljak" je dan, ne trenutak; "set logovan" je trenutak. Mešanje ta dva je klasičan izvor grešaka oko ponoći i letnjeg vremena. |
| 9 | `numeric` za kg i RPE | `real`/`double` | tačne decimale za 2,5 kg korake i 0,5 RPE; provere u bazi (`rpe * 2 = floor(rpe * 2)`). |
| 10 | Bez soft delete, bez audit tabela | `deleted_at` svuda | jedan korisnik, backup dnevni (COM-36); soft delete komplikuje svaki upit bez potrebe u V1. |

## 4. Migracije i testovi

- `apps/api/src/db/schema.ts` je izvor; `drizzle-kit generate` pravi SQL fajlove u `apps/api/drizzle/`, komitovane i
  pregledane u PR-u. drizzle-kit zna i parcijalni unique i `CHECK`, pa ručnog SQL-a nema; CI (`pnpm db:check`) pada ako
  šema i migracije nisu usklađene.
- Start kontejnera: `migrate()` pre `listen()`; neuspeh = proces izlazi sa kodom 1, Coolify ne prebacuje saobraćaj
  (ADR 0010). `/health` dobija `database: ok | error` i vreme poslednje migracije.
- Testovi: **testcontainers** diže pravi Postgres po test fajlu; test upisuje trening sa tri serije i čita "prošli
  put" za vežbu; test da `CHECK` odbija RPE 6,3; test da druga ACTIVE dodela pada na unique indeksu.
- Lokalno: `docker compose up db` (Postgres **18**, isti major kao staging na Coolify-u; Coolify podržava 14–18 nativno). Host port 5433 da ne smeta drugom Postgresu na 5432.

## 5. Šta ovaj dokument ne rešava (i gde)

- Refresh tokeni, reset lozinke: COM-33.
- Tabela za stanje pain flagova: engine faza 2, tek ako `state` jsonb postane nezgodan.
- Sinhronizacija offline izmena sa telefona (konflikti, idempotentnost upisa): Mobile App projekat; `uuid` PK
  generisan na klijentu je priprema za to.
- Particionisanje `exercise_sets`: nije potrebno ispod milion redova; jedan atlet napravi ~8.000 godišnje.

## 6. Pitanja za tebe pre koda

1. **Jedna tabela `body_logs`** (masa + obim u istom redu) umesto dve iz prvog dizajna: slažeš se?
2. **`athlete_id` dupliran** na istoriji radi jednostavnih upita: slažeš se sa tim kompromisom (dupliranje vs join)?
3. **Postgres verzija na Coolify-u**: 17 ili 18? Utiče na `uuidv7()` i na lokalni `docker compose`.

## 7. Odgovori vlasnika (2026-09-13)

1. Jedna tabela `body_logs`: **da**.
2. `athlete_id` dupliran na istoriji: **da**.
3. Verzije: **najnovije stabilne**. Postgres **18** (18.6, podržan do novembra 2030, Coolify ga nudi kao servis),
   Node **24 LTS** (aktivni LTS; 26 je "Current" bez LTS statusa i ne ide u produkciju). Node prelazak je zaseban PR.

## 8. Odstupanja pri implementaciji (2026-09-13)

- `citext` → unique indeks na `lower(email)` (§2.1).
- `seed:load` živi u `apps/api` (`src/cli/seed-load.ts`), ne u `packages/seed`, jer upis traži Drizzle i šemu; `packages/seed` ostaje čist (parsiranje + validacija).
- `program_templates`: ista `(id, version)` sa drugačijim sadržajem se **odbija** pri `seed:load` (dokument 15 §7: podigni verziju), umesto tihog prepisivanja.
