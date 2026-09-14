# Prvi slice API-ja (COM-34): od praznog naloga do današnje sesije

Status: implementirano 2026-09-14 (PR), odluke ispod su za pregled pre merge-a. Ulaz: dizajn dokument §5, dokument 05 §4,
07 §2 i §6, 15 §5–§6, docs/design/database.md, docs/design/engine.md.

## 1. Tok

```
POST /athletes                                  → athletes (profile jsonb: AthleteProfile)
POST /athletes/:id/assessments  (Assessment)    → assessments.body + assessments.derived = deriveParameterValues()
POST /athletes/:id/assignments                  → program_assignments (parameter_values = poslednja procena.derived)
GET  /athletes/:id/workouts/today?date=         → scheduleWeek → resolveSession → workouts + exercise_sets (PLANNED)
```

Svaka ruta prolazi guard (COM-33) i `athleteService.assertAccess`.

## 2. Odluke

| # | Odluka | Zašto |
| -- | -- | -- |
| 1 | `deriveParameterValues` živi u **engine-u** (čista funkcija), ne u API servisu | ista derivacija radi na telefonu kao pregled pre slanja; testira se tabelom iz 05 §8. |
| 2 | Procena čuva **i ulaz i izvedeno** (`body`, `derived`) | kad se pravila izvođenja promene, vidi se šta je procena dala tada; dodela kopira `derived` u `parameter_values` i posle ne zavisi od procene. |
| 3 | `POST /assignments` traži poslednju procenu (409 bez nje) i podrazumevani `dayMapping` uzima iz šablona | bez procene nema parametara; plan je podatak i zna svoj raspored. |
| 4 | Nedelja plana = `startDate + 7·(n−1)`; **nije kalendarski ponedeljak** | `startDate` je dan 1; nedelja se završava 7 dana kasnije, nezavisno od toga kog dana korisnik krene. Preporuka u UI: ponedeljak. |
| 5 | `GET /workouts/today` je **idempotentan po datumu**: postojeći `workouts` red za taj datum se vraća, ne pravi nov | dva otvaranja aplikacije ne smeju da naprave dva treninga. |
| 6 | Sesija se **preračunava** iz šablona i stanja (`resolveSession`), ne čita iz baze | čista funkcija je deterministična; baza čuva samo ono što korisnik unese (setove). Ako se u međuvremenu promeni stanje (npr. nova odluka engine-a), sledeće otvaranje prikazuje ažurno. |
| 7 | `exercise_sets` se upisuju za **svaki** slot uključujući warmup/cooldown; Zone 2 slotovi ne (idu u `cardio_logs` pri logovanju) | dokument 10 §1: drilovi se prikazuju i beleže; aerobni blok ima minute i puls, ne serije. |
| 8 | Sadržaj (vežbe, šabloni) se **kešira u procesu** 5 min | menja se samo kroz `seed:load`; 131 vežba je ~300 KB; jedan upit na 5 min umesto jednog po zahtevu. |
| 9 | Budžet upita meri se u testu kroz `createDb({ onQuery })` | N+1 se ne vidi u kodu, vidi se u brojaču. Prag za `/workouts/today`: ≤ 3 upita za čitanje, ≤ 2 za upis. |
| 10 | Dan bez sesije vraća `200` sa `session: null` i rasporedom ostatka nedelje | odmor je regularan odgovor, ne greška; UI prikazuje sledeći dan. |

## 3. Tumačenja za potvrdu

1. **Trening status "povreda bez saglasnosti"** (05 §4.1 pravilo 1): implementirano kao *postoji restrikcija ili PAIN u testu ili bol u check-inu* **i** `clinicianClearance` ne sadrži `strength`. Ti imaš `acl_left` i saglasnost za snagu → prolazi na pravilo 3 (RETURNING).
2. **`sessionsPerWeekLast12 ≥ 2` bez pauze ≥ 8** ide na CONSISTENT/ADVANCED; pauza ≥ 8 ima prednost (redosled pravila).
3. **Dodela bez datuma rođenja** daje plan bez Zone 2 pulsa (radi se po RPE 3–4, 05 §3.6). Datum rođenja je opcion na atleti; UI treba da ga traži.
4. **Vreme između snage** u `scheduleWeek` ostaje u danima (dizajn engine §9.3).
