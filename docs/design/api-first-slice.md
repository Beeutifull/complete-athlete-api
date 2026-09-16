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

---

# Deo 2 (COM-35): petlja treninga

Status: implementirano 2026-09-15.

```
POST /workouts/:id/start        check-in → readiness (05 §6); status IN_PROGRESS
PUT  /workouts/:id/sets/:setId  jedan set; idempotentno (offline retry)
POST /workouts/:id/cardio       aerobni blok → cardio_logs
POST /workouts/:id/pain         sirova prijava bola → pain_reports (09 §2)
POST /workouts/:id/finish       decide() po slotu → program_assignments.state; status COMPLETED
GET  /athletes/:id/exercises/:exerciseId/history   prošli put + e1RM trend (spec §27)
```

## 4. Odluke dela 2

| # | Odluka | Zašto |
| -- | -- | -- |
| 11 | Stanje dodele ima **tipiziran oblik u engine-u** (`AssignmentState`, `readState`, `recordDecision`) sa verzijom | engine je vlasnik oblika i migrira ga pri čitanju (ADR 0012); baza ne prepisuje podatke. |
| 12 | `finish` **ponovo razrešava sesiju** (`resolveDetailed`) da bi dobio pravilo po slotu | odluka mora da radi nad istim slotom koji je atlet video; `ResolvedSlot` ne nosi pravilo, pa `resolveDetailed` vraća oba. |
| 13 | `currentKg` za pravilo je **stvarno korišćena težina** iz setova, a ne planirana | ako je atlet stavio drugu težinu, pravilo mora da računa od nje. |
| 14 | Slot bez ijednog logovanog seta se **preskače** | nedodirnut warmup nije dokaz ni za ni protiv težine. |
| 15 | `finish` je **idempotentan**: drugi poziv vraća već upisane odluke | RN aplikacija ponavlja zahtev posle gubitka mreže. |
| 16 | Bol se prijavljuje **po vežbi**; `finish` toj vežbi šalje `pain: true` → `PAIN_FLOW` | mapiranje zgloba na vežbe traži `loadedJoints` u biblioteci (dokument 09 §11), što još ne postoji. |
| 17 | Supstitucija kroz `PUT set` sa drugim `exerciseId` pamti `plannedExerciseId` | istorija ostaje vezana za slot, odluka ide vežbi koja je stvarno rađena (dokument 09 §7). |
| 18 | Zamrzavanje programiranog skoka posle tvrdog smanjenja živi u stanju (`freezeStepUntilWeek`) i gasi `programmedStep` | dokument 06 §4 traži pauzu od nedelju dana; pravilo je čista funkcija, pa pamćenje ide u stanje. |
| 19 | Pravilo F se aktivira samo kad postoje stara radna težina, `week2Kg` i status RETURNING, od nedelje 3 plana | `week2Kg` se upisuje kad se završi trening u nedelji 2 kalibracije. |
| 20 | Istorija računa e1RM samo iz kvalifikovanih serija (RPE ≥ 7, ≤ 8 ponavljanja) | dokument 05 §3.4; serije ispod toga se prikazuju, ali ne ulaze u trend. |

## 5. Šta je test otkrio

Prvi pokušaj testa očekivao je da bench posle 3 × 8 @ RPE 6 dobije +2,5 kg (primer 06 §4). Dobio je **+5 kg**,
jer je atlet RETURNING sa starom radnom težinom 90 × 5: Pravilo F veliča nedeljni korak da zatvori razliku
`(90 − 52,5) / 10 = 3,75 → 5 kg`. Ponašanje je tačno, očekivanje u testu nije bilo. Test sada to proverava
eksplicitno, uključujući rečenicu koju korisnik vidi ("Korak je veći jer si pre pauze dizao 90 kg").

---

# COM-47: živi bezbednosni parametri

Status: implementirano 2026-09-15. Povod: pitanje vlasnika — "ako korisnik kaže da nema povreda na
početku, te povrede neće ulaziti kasnije kao pitanja?" Odgovor je bio: ne, i to je bila rupa.

## 6. Granica

**Sve što štiti telo je živo, sve što određuje progresiju je zamrznuto.**

| Živo: čita se pri svakom razrešavanju sesije | Izvor |
| -- | -- |
| `restrictions` (acl_left …) | `athletes.profile` |
| `clinicianClearance` | `athletes.profile` |
| pain flagovi po zglobu | `program_assignments.state.pain` |
| crvene zastavice | `program_assignments.state.redFlags` |

| Zamrznuto u dodeli: menja samo nova procena uz izričitu potvrdu |
| -- |
| `e1rm`, `zone2`, `trainingStatus`, `retrainingWeeks`, `skillLevels` |

Razlog za razdvajanje: progresija ne sme da skoči tiho kad se pravila izvođenja promene, ali povreda
mora da važi od sledeće sesije. Dve različite vrste rizika, dva različita pravila.

## 7. Endpointi

```
PATCH /athletes/:id                                       profil (restrikcije, povrede, saglasnosti), spaja se polje po polje
POST  /workouts/:id/pain                                  → flag po zglobu; za koleno vraća pet pitanja
POST  /workouts/:id/red-flags                             odgovori; bilo koje "da" → STOP donjeg dela
POST  /athletes/:id/assignments/active/reparameterize      bez `confirm` samo prikaže razliku
```

## 8. Odluke

| # | Odluka | Zašto |
| -- | -- | -- |
| 21 | Domet pain flaga su **vežbe na kojima je bol prijavljen**, ne svi zglobovi koje vežba opterećuje | `loadedJoints` još ne postoji u biblioteci (dokument 09 §11); kad stigne, menja se jedan izraz. |
| 22 | Crvena zastavica izbacuje SQUAT, HINGE, LUNGE, CARRY, JUMP, SPRINT i LOCOMOTION **osim bicikla**, uključujući warmup i cooldown | dokument 09 §5 govori o stanju zgloba, ne o obrascu; zato i "bezbedni" obrasci staju. |
| 23 | Crvena zastavica se **ne gasi vremenom** | dokument 09 §5: skida se samo potvrdom pregleda i odsustva simptoma. |
| 24 | `PATCH` spaja profil **polje po polje** | prvi pokušaj je koristio `AthleteProfile.partial()`, a zod default-i su prazne nizove upisali preko postojećih vrednosti: dodavanje restrikcije je brisalo saglasnost kliničara. Test je to uhvatio, otuda `AthleteProfilePatch` bez default-a. |
| 25 | `reparameterize` bez `confirm` vraća **razliku**, ne primenjuje je | vlasnik mora da vidi da mu e1RM skače sa 103 na 123 pre nego što se to desi. |
| 26 | Saglasnosti kliničara žive u **profilu**, ne samo u proceni | procena je snimak jednog dana; saglasnost za skokove može stići bilo kad. |

## 9. Šta i dalje nije tu

Pun pain flow iz dokumenta 09 §3 (lestvica u sesiji: skrati opseg → −20% → zameni → prekini) i
automatski izbor supstituta. Aplikacija sada označava vežbu i nudi alternative iz plana, a engine je
ne progresira. Ostatak je engine faza 2.

---

## §10. Telesna kompozicija i pregled planova (COM-51)

Status: implementirano 2026-09-15. Dve rupe u površini: unosa telesnih merenja nije bilo iako
tabela postoji, a mobilna aplikacija nije imala odakle da pročita listu planova.

### Rute

```
POST /athletes/:id/body-logs            masa i struk za jedan dan; drugi unos istog dana gazi prvi
GET  /athletes/:id/body-logs?from=&to=  unosi u opsegu + sedmodnevni prosek i trendovi
GET  /programs                          zaglavlja objavljenih šablona, bez sesija
GET  /programs/:id?version=&full=       jedan šablon; sesije tek uz full=true
```

### Odluke

| # | Odluka | Zašto |
| -- | -- | -- |
| 1 | Izvedene vrednosti se **računaju pri čitanju**, ne skladište | Dokument 14 §10 to izričito traži. Prosek i trend su funkcije sirovih unosa; da ih čuvamo, promena definicije bi značila migraciju podataka umesto izmene koda. |
| 2 | Prosek uvek čita **ceo prozor**, bez obzira na traženi opseg | `?from=` seče listu unosa, ali sedmodnevni prosek sastavljen od onoga što je pozivalac slučajno tražio nije prosek. Upit zato uvek povuče 35 dana, a filtrira tek odgovor. |
| 3 | Prosek se sabira u **desetinkama** | 99,15 u binarnom zapisu pada tik ispod polovine i zaokruži se naniže, pa bi prosek telesne mase varirao od redosleda sabiranja. Protokol ionako beleži na 0,1. |
| 4 | Lista planova nosi samo zaglavlje | Telo šablona je desetine kilobajta sesija. Birač plana prikazuje ime, trajanje, blokove i opremu; ostalo stiže na zahtev. |
| 5 | Ništa ne komentariše pojedinačan dan | Dokument 14 §9: bez skora, bez boje, bez reči „mast", bez prevođenja centimetara u kilograme. Tekst opisuje dva trenda jedan pored drugog i staje. |
| 6 | Ispod četiri merenja u prozoru nema ničega | Glavni broj je `null`, a ne približna vrednost. Prosek od dva jutra bi se čitao kao da nešto znači. |

## Dnevnik treninga (COM-60)

Istorija je do sada postojala samo po danu (`GET /workouts/today?date=`) i po vežbi. Ekran „moji
treninzi" se od toga ne pravi, a sesiju koju je atleta završio nije mogao ponovo da otvori.

| Ruta | Šta vraća |
| -- | -- |
| `GET /workouts/:id` | jedna sesija: serije, aerobni blok (sa driftom), check-in i **odluke** koje je `finish` doneo |
| `GET /athletes/:id/workouts` | dnevnik, najnovija sesija prva, sa sažetkom po sesiji |

Odluke ne stoje u tabeli nego u stanju dodele, pod id-jem treninga — `finish` ih tamo upisuje, pa
ih detalj sesije odatle i čita.

| Odluka | Zašto |
| -- | -- |
| Paginacija po **kursoru**, ne po offsetu | Istorija raste dok je klijent lista; offset bi preskakao ili ponavljao redove. Kursor je pozicija `(plannedOn, id)`, base64url, i klijentu je neproziran jer nije broj strane. |
| Sažetak se računa nad **id-jevima jedne strane** | Dva agregata za tačno onoliko sesija koliko je strana duga. Lista koja bi za svaku sesiju povukla njene serije je N+1 koji je COM-51 već jednom platio. |
| `tonnageKg` je `null`, ne nula, kad nijedna serija nije nosila težinu | Nula bi značila „dizao je nula kilograma", a ne „ovo nije bio trening sa tegovima". |
| `loggedSets` broji **upisane** serije | Ne one koje je plan napravio: dnevnik pokazuje šta je odrađeno, ne šta je bilo planirano. |
| Tuđi trening je 403 | Ista konvencija kao svuda u API-ju; skrivanje iza 404 bi tražilo da se promeni svaka ruta, ne samo ova. |

## Kraj plana (COM-61)

Posle poslednje nedelje šablona `locateWeek` vraća `COMPLETED`, i odgovor je bio prazan: bez sesije,
bez poruke, bez ijednog sledećeg koraka. Odrađen plan je **rezultat**, pa `GET /workouts/today` sada
nosi `notice`:

```json
{ "code": "PLAN_FINISHED", "weeksDone": 12, "startedOn": "2026-09-14",
  "message": "Plan je odrađen: 12 nedelja od 2026-09-14. Sledeći korak je ponovna procena …" }
```

Uz to, plan kome je poslednja nedelja prošla **ne blokira sledeći**: `POST /assignments` ga zatvori
(`status = COMPLETED`) i dodeli novi, umesto da vrati 409 kao za plan koji još traje. Zatvaranje se
ne dešava samo od sebe pri čitanju — dok god nema novog plana, stari ostaje aktivan, jer bi inače
`GET /workouts/today` odmah počeo da vraća 404 umesto poruke da je plan gotov.

Ponovna procena na koju poruka upućuje je nedelja procene iz COM-59: isti protokol, iste rampe,
novi e1RM. Šta se dešava sa oznakama bola i nivoima skillova pri prelasku na novi plan ostaje
otvoreno (COM-58: stanje živi u dodeli, pa ga nova dodela ne nasleđuje).

## Prekid sesije i ispravka posle kraja (COM-63)

Mapa tokova (tok 08) je pokazala dva koraka bez rute: „morao sam da odem" i „pogrešno sam upisao".

| Ruta | Šta radi |
| -- | -- |
| `POST /workouts/:id/abandon` | status `ABANDONED`; upisane serije ostaju; engine ne odlučuje; završen trening je 409 |
| `PUT /workouts/:id/sets/:setId` na završenom treningu | zapis se ispravi, a odluka za tu vežbu se **donese ponovo** ako ovaj trening drži poslednju reč o njoj |

| Odluka | Zašto |
| -- | -- |
| Prekinuta sesija sa bar jednom odrađenom serijom **nije propuštena** | Dokument 13 §2: propuštena = nije odrađena ni pomerena. Sesija koju je atleta napustio posle rada je trenirana, ako i manje nego što je planirano; da se broji kao propust, dva prekida bi digla signal umora zbog života, ne zbog treninga. Prazan prekid se broji. |
| Prekinuta sesija se ne može završiti | Pola sesije nije dokaz ni za ni protiv težine; da se kasnije „završi", pola sesije bi postavilo težine sledeće nedelje. |
| Ispravka ide **istim putem kao `finish`** | Odlučivanje po slotu je izdvojeno u jednu funkciju koju zovu i kraj sesije i ispravka. Da postoje dve kopije, razišle bi se pri prvoj izmeni pravila. |
| Ispravka odlučuje ponovo samo dok ova sesija drži poslednju reč | Ako je kasnija sesija već odlučila o toj vežbi, stanje je otišlo dalje i ispravljen broj ga ne vraća — istorija se ispravi, plan ne. |
| Kalibracioni delta te sesije se prvo skine, pa doda ponovo | Inače bi jedna sesija ostavila dva unosa, a kalibracija bi izgledala završena jednu sesiju ranije. |

## Napredak iz jednog poziva (COM-64)

Sve za ekran napretka je postojalo u engine-u, ali nijedna ruta to nije vraćala sabrano: aplikacija
bi morala da povuče celu istoriju i sama računa. `GET /athletes/:id/progress` vraća četiri niza.

| Deo | Odakle | Pravilo |
| -- | -- | -- |
| `strength` | završene serije glavnih vežbi | po sesiji najbolja serija koju `e1rm()` prihvata (RPE ≥ 7, ≤ 8 ponavljanja, dokument 05 §3.4); sesije u DELOAD fazi se ne računaju (dokument 13 §5) |
| `strength[].points[].relative` | merenja tela | `e1RM / sedmodnevni prosek mase **na dan sesije**` (dokument 14 §7), `null` ispod četiri unosa; prosek tog dana, ne današnji, da istorija stoji |
| `skills` | stanje dodele | trenutni nivo lestvice i koliko je sesija na njemu |
| `zone2` | kardio zapisi | minuti unutar prozora po **planskoj** nedelji (ponovljena nedelja pada u nedelju koju je ponovila), pored onoga što je plan tražio |

| Odluka | Zašto |
| -- | -- |
| Ruta vraća nizove, ne poređenje sa procenom | Dokument 14 §9: bez skora i ocene. „± 2,5% e1RM" je posao ekrana koji zna sa čim poredi. |
| Glavne vežbe su one sa e1RM u proceni, plus ponovno izmerene | To je skup koji plan i sam prati; pomoćne vežbe imaju istoriju po vežbi (`…/exercises/:id/history`). |
| Jedan upit po dimenziji nad celim opsegom | Tri upita za ceo plan, ne po sesiji. |
| Vežba bez ijedne kvalifikovane serije ima **prazan** niz, ne nedostaje | Ekran zna šta prati i šta još nije mereno; odsutan ključ bi izgledao kao greška. |
| Opseg seče na današnji dan | Sesija iz budućnosti ne postoji ni u stvarnosti; test koji ju je tražio bio je pogrešan, ne ruta. |

## Izvoz podataka (COM-65)

`GET /athletes/:id/export` vraća jedan JSON: profil atlete, procene, planove, treninge sa serijama,
kardio zapise, prijave bola i merenja tela — redove **kakvi su u bazi**, ne kako ih API inače
oblikuje. Smisao je da podaci izađu celi, ne da se lepo čitaju. Bez tokena i lozinki: oni žive na
korisniku, a korisnik nije deo atlete. Zaglavlje `format`/`version` postoji da bi kasniji uvoz znao
šta čita.

Za jednog atletu istorija od godinu dana je nekoliko megabajta, pa dokument stiže odjednom;
strimovanje ostaje za trenutak kad to prestane da važi.

## Ponovna procena bez dvostrukog unosa (COM-66)

Nedelja procene (COM-59) meri rampe i aerobni test kroz sesije i upisuje ih u `state.measured`.
Formular procene je tražio to isto ponovo, pa bi isti broj ulazio na dva mesta i mogao da se
razlikuje. Sada:

| Slučaj | Ponašanje |
| -- | -- |
| formular bez `strength`, plan ima `measured.e1rm` | e1RM dolazi iz stanja plana, razlog to kaže („iz rampe u nedelji procene") |
| formular sa rampom za neku vežbu | ta rampa **pobeđuje** izmereno — urađena je namerno, u proceni; ostale vežbe ostaju iz stanja |
| formular bez `aerobic`, plan ima `measured.zone2` | ispravljen plafon iz drift testa je novi prozor; HRmax i dalje iz formule |
| formular bez `strength`, a nijedan plan ništa nije izmerio | 409 — prva procena nema odakle drugde |

Upitnik, telo i testovi pokreta ostaju u formularu: to sesije ne mere. `reparameterize` posle
takve procene poredi novo sa starim i traži potvrdu kao i do sada.

## Bol i nivoi lestvica žive na atleti (COM-67)

Oznake bola, crvene zastavice i nivoi lestvica stajali su u stanju **dodele plana**. Nova dodela
počinje praznim stanjem, pa bi početak novog programa obrisao koleno koje i dalje boli, a zgibove
vratio na nivo iz prve procene. Isti rascep se video i kao manji bag: odgovor na pitanje o bolu je
čitao **aktivnu** dodelu, a prijava bola pisala u dodelu kojoj **trening** pripada — posle promene
plana to su dva različita reda.

Sada `athletes.state` (jsonb, uz `athletes.state_revision`) nosi `pain`, `redFlags` i `skills`.
Odluka i razlozi su u ADR 0014. Engine i dalje radi nad **jednim** objektom, jer odluci trebaju
težina i oznaka bola na istom mestu:

| Funkcija | Šta radi |
| -- | -- |
| `withCarry(stanjePlana, stanjeAtlete)` | spaja pri čitanju; tri ključa postavlja **bezuslovno**, pa zastarela kopija zaostala u dodeli ne može da pobedi |
| `carryOf(stanje)` | ono što ide u `athletes.state` |
| `planOf(stanje)` | ono što ide u `program_assignments.state` — sve ostalo, i ništa od ta tri |
| `sameCarry(a, b)` | upis koji ništa ne menja se preskače, da dnevni prolaz ne bi trkao prijavu bola |

**Redosled dva compare-and-set-a.** Zahtev koji menja oba upisuje **prvo** polovinu atlete. Ako
upis plana onda izgubi trku, ponavljanje zahteva ponovo primeni istu prijavu bola — `reportId` je
čini idempotentnom (COM-55) — i ponovo izračuna isti rezultat lestvice iz istih serija. Obrnut
redosled bi mogao da izgubi oznaku bola i to niko ne bi primetio. Dnevni prolaz piše obe polovine
„najbolje što može": on je preračun, ne odluka, pa izgubljena trka ne košta ništa.

**Oblik API-ja se ne menja.** Aplikacija vidi isto što je videla i pre: `painQuestions` u
`GET /workouts/today`, `skills` u `GET /athletes/:id/progress`, isti odgovori na prijavu bola.
Migracija prenosi tri polja iz najnovije dodele svakog atlete.
