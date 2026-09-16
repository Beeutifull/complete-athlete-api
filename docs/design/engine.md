# Engine faza 1a: dizajn (COM-29)

Status: implementirano 2026-09-14 u istom PR-u; odstupanja i tumačenja su u §5 i traže tvoju potvrdu pre merge-a.
Ulaz: dokument 05 §3.4, §4.2, §5, §6; dokument 06 §2–§5, §10–§11; dizajn dokument §6 (faze engine-a).

## 1. Šta je engine i šta nije

`packages/engine` su **čiste funkcije**: ulaz → izlaz, bez baze, bez sata, bez mreže. Isti kod radi na serveru
(COM-34, `finish workout` → sledeća preporuka) i u telefonu (offline sesija). Svaka funkcija ima test iz primera u
dokumentu; kad se dokument promeni, test pada.

Faza 1a pokriva: RTS tabelu i e1RM, početne težine, kalibraciju (nedelje 1–2), Pravilo A (RPE), Pravilo B (dupla
progresija), Pravilo F (korak u retreningu), redosled odlučivanja `decide()` sa readiness slojem i tekstom razloga.
Ne pokriva: Pravilo C/D/E, pain flow, deload signale (faze 1b–4); `decide()` za te grane vraća eksplicitan "ide u drugi tok".

## 2. Moduli i API

| Modul | Funkcije | Dokument |
| -- | -- | -- |
| `rts.ts` | `pct(reps, rpe)`, `pctInfo(reps, rpe)` (sa `extrapolated`), `e1rm(kg, reps, rpe)` → broj ili `null` | 05 §3.4 |
| `rounding.ts` | `roundLoad(kg, increment)`, `incrementFor(step)` (šipka 2,5; pin 5; par 2) | 05 §4.2, 06 §2 |
| `loads.ts` | `initialLoad({ e1rm, reps, targetRpe, status, week, step, lastRampKg })` | 05 §4.2 |
| `calibration.ts` | `calibrationStep({ currentKg, plannedRpe, sets, step })`, `calibrationComplete(deltas)`, `bestE1rmFromSets(sets)` | 05 §5 |
| `rules/rule-a.ts` | `ruleA(params, session)` | 06 §4 |
| `rules/rule-b.ts` | `ruleB(params, session)` | 06 §5 |
| `rules/rule-f.ts` | `retrainingStep(input)`: nedeljni korak koji zatvara razliku do stare radne težine | 06 §9 |
| `decide.ts` | `decide(input)`: pain → kalibracija → deload → pravilo (+ Pravilo F na korak) → readiness; `reason` po §11 | 06 §3, §11 |
| `session.ts` | izvedene veličine: `avgRpe`, `maxRpe`, `allReps`, `anyFail`, `failedSets` | 06 §2 |

Izlaz svake odluke je isti tip:

```ts
interface Decision {
  action: 'INCREASE' | 'HOLD' | 'DECREASE' | 'CALIBRATE' | 'DELOAD' | 'PAIN_FLOW' | 'DEFER';
  nextKg?: number;                 // zaokruženo; nema ga za bodyweight (step none)
  targetReps?: number[];           // Pravilo B: cilj po seriji za sledeći put
  freezeProgrammedStepWeeks?: number;
  volumeFactorToday?: number;      // 0,7 kad je readiness REDUCED
  reason: string;                  // šta se desilo → šta radimo → zašto, ≤ 20 reči
  readinessOverrode?: 'INCREASE';  // kad je check-in spustio odluku (korisnik vidi obe informacije)
}
```

`DEFER` znači "pravilo ovog tipa još nije u engine-u" (C, D, E, F u fazama 1b–4); poziv nikad ne baca izuzetak
za ispravan ulaz, jer aplikacija mora da prikaže *nešto*.

## 3. RTS tabela

Standardna RTS tabela (Tuchscherer), dve prepletene sekvence:

- celi RPE (10, 9, 8, 7, 6): `100, 95,5, 92,2, 89,2, 86,3, 83,7, 81,1, 78,6, 76,2, 73,9, 70,7, 68,0, 65,3, 62,6`
- polovine (9,5, 8,5, 7,5, 6,5): `97,8, 93,9, 90,7, 87,8, 85,0, 82,4, 79,9, 77,4, 75,1, 72,3, 69,4, 66,7, 64,0`

Indeks u sekvenci: `reps + (10 − rpe) − 1` odnosno `reps + (9,5 − rpe) − 1`. Svi brojevi koje dokument 05 navodi
(6 @ 8 = 78,6; 6 @ 7,5 = 77,4; 6 @ 7 = 76,2; 6 @ 6 = 73,9; 8 @ 6 = 68,0; 10 @ 7 = 65,3; 11 @ 10 = 70,7; 12 @ 10 = 68,0;
13 @ 10 = 65,3) su tačno ove vrednosti. Iznad kraja sekvence vrednosti se ekstrapoliraju sa −2,7 procentnih poena
po koraku i označavaju `extrapolated: true`; koriste se samo za radne težine, nikad za e1RM (dokument 05 §3.4).

`e1rm()` vraća `null` kad je RPE < 7 ili ponavljanja > 8 ili je vrednost ekstrapolirana. `null`, ne izuzetak: to je
regularan ishod rampe ("kalibracija se odlaže za nedelju 1").

## 4. Odluke

| # | Odluka | Alternativa | Zašto |
| -- | -- | -- | -- |
| 1 | Zaokruživanje na **najbliži** korak, ne nadole | floor | primeri u 05 §8 (68,5 → 67,5; 72,3 → 72,5; 66,6 → 67,5) prolaze samo sa najbližim. Za DECREASE se dodatno garantuje da je rezultat manji od trenutne težine. |
| 2 | Korak pina podrazumevano **5 kg** | 2,5 | primer pulldown u 05 §8 (43,5 → 45; 48,3 → 50) radi samo sa 5; dokument 06 kaže "2,5–5". Parametar, može po vežbi. |
| 3 | Ciljni RPE za početnu težinu: `rpe[min]` kod opsega, `maxRpe` kod duple progresije; ponavljanja: `reps` ili `repRange[max]` | prosek opsega | primeri: squat pct(6, 6) iz [6, 7]; pulldown "računa se za 10 @ 7" iz 8–10 @ maxRpe 7. |
| 4 | Pravilo A: `belowBy` se računa u koracima od 0,5, povećanje = `stepKg + 2% × koraka`, cap `maxIncreasePct` od trenutne težine | linearno bez cap-a | primer 2 u 06 §4: 2,5 + 4% = 5,3 → cap 6% = 4,2 → 74,2 → **75**. |
| 5 | DECREASE 5% + zamrzavanje kad `failedSets ≥ 2` ili `maxRpe = 10`; inače 4% | jedan prag | doslovno 06 §4; primeri 4 i 5. |
| 6 | Pravilo B: INCREASE traži **sve** serije ≥ max i `avgRpe ≤ maxRpe + 0,5`; posle skoka cilj = `repRange.min` na svakoj seriji | reset na min + 1 | 06 §5 i otvoreno pitanje 2 tog dokumenta (ostavljeno na min). |
| 7 | Bodyweight vežba (`step.mode = none`) i INCREASE → `action: INCREASE` bez `nextKg`, razlog "pređi na težu varijantu ili dodaj opterećenje" | HOLD | odluka je tačna (progresija zaslužena), samo je poluga druga; ruta/UI odlučuje šta ponuditi. |
| 8 | Kalibracija: RIR ≤ 1 ⇔ RPE ≥ 9 | RIR iz posebnog polja | serije nose RPE; RIR = 10 − RPE. |
| 9 | Readiness sloj: `NO_INCREASE` pretvara INCREASE u HOLD i pamti `readinessOverrode`; `REDUCED` daje HOLD + `volumeFactorToday: 0,7` | menjati težinu | 06 §3 i §11: korisnik vidi obe informacije. |
| 10 | Tekst razloga na srpskom, ≤ 20 reči, sa brojevima; testovi proveravaju brojeve i ključne reči, ne ceo string | fiksni stringovi u testu | tekst će se doterivati sa dokumentom 19 (copy), brojevi ne smeju. |

## 5. Tumačenja koja traže tvoju potvrdu

1. **"Svaki korak od 0,5 RPE pomera jedno ponavljanje" (05 §3.4)** ne odgovara brojevima u istom pasusu ni
   standardnoj RTS tabeli, gde **ceo RPE** pomera jedno ponavljanje (5 @ 8 = 6 @ 9 = 7 @ 10, kako i dokument kaže).
   Provereno 2026-09-14 i na javnim reprodukcijama Tuchschererove tabele (5 @ 8 = 81,1%, 0,5 RPE ≈ 2% maksimuma).
   Implementirana je tabela čiji brojevi odgovaraju svim primerima; rečenicu u dokumentu treba ispraviti.
2. **Pravilo A, uslov `avgRpe ≥ max + 2` bez promašenih ponavljanja** → DECREASE 4% (ne 5%), jer nije ispunjen ni
   `failedSets ≥ 2` ni `maxRpe = 10`. Dokument to ne pokazuje primerom. Praksa RPE autoregulacije (RTS, Helms)
   spušta 2–5% kad je RPE 0,5–1 iznad cilja, pa je 4% za dva RPE iznad, uz HOLD sledeći put ako je i dalje iznad,
   blaga ali samoispravljajuća korekcija; ostaje 4%.
3. **Pravilo A, `programmedStep: false` i avgRpe u opsegu** → HOLD. Znači da bez programiranog skoka težina raste samo
   kad je lakše od plana (avgRpe < min). To je doslovno §4; potvrdi da je namerno (u Bloku 1 svi rpe_based slotovi
   imaju `programmedStep: true`, pa se ne oseća).
4. **Kalibracija kad e1RM ne postoji** (rampa ispod RPE 7): nedelja 1 = poslednja težina rampe × 0,90, nedelja 2 se
   izvodi kalibracionim korakom, e1RM se računa na kraju nedelje 2 iz najbolje serije RPE ≥ 7 i ≤ 8 ponavljanja;
   ako je nema → nedelja 3 = poslednja × 1,05 (05 §5). Implementirano tako.
5. **Pravilo B i `maxRpe` u seriji koja je premašena** (npr. RPE 9 uz sve serije na max, maxRpe 8): uslov `avgRpe ≤
   maxRpe + 0,5` nije ispunjen → HOLD, ne INCREASE, sa razlogom "sve na maksimumu, ali preteško". Dokument nema
   primer; ovo je konzervativno čitanje.
6. **Početne težine, nedelje 1–2: `pct(r, cilj)`, ne `pct(r, 6)`.** Tabela u 05 §4.2 piše `pct(r, 6) × 0,90`, ali
   primer pulldowna u 05 §8 (cilj RPE 7) računa `pct(10, 7) × 0,90 = 43,5 → 45`. Sa `pct(10, 6)` bi bilo 41,7 → 40.
   Za squat, bench i RDL (cilj 6) obe formule daju iste brojeve. Implementirano `pct(r, cilj)`; tabelu u dokumentu
   treba ispraviti. Napomena: ×0,90 spušta oko 2–2,5 RPE (0,5 RPE ≈ 2%), pa je nedelja 1 za cilj 6 realno ≈ RPE
   3,5–4, malo ispod "≈ 4–5" iz dokumenta; to je namerno zaštitno (spike COM-6) i ostaje 0,90.
7. **Pravilo F je ipak implementirano sada** (`rules/rule-f.ts`, ulaz `retraining` u `decide()`), ne u fazi 4.
   Razlog: primenjuje se od nedelje 3 Bloka 1, a tvoj status je RETURNING. Za squat daje isti korak kao
   Pravilo A (3,75 → 5 kg), ali za **bench** (stara radna 90 × 5, nedelja 2 na 52,5) daje 3,75 → **5 kg** umesto
   2,5, dakle brži povratak gornjeg dela. Zaokruživanje 3,75 ide na 5 (najbliži, sa pola nagore); alternativa je
   nadole (2,5), što bi Pravilo F za bench učinilo praznim. Korak važi samo kad Pravilo A kaže INCREASE, i gasi se
   posle tri uzastopne nedelje iznad ciljnog RPE; brojač nedelja vodi pozivalac (stanje dodele).
   Literatura o retreningu (muscle memory: 70–80% stare snage za 8–12 nedelja) podržava brži korak dok RPE to dozvoljava.

## 6. Testovi

- Svaki red tabele u 06 §4 (6 primera) i §5 (6 sesija) je jedan test sa istim brojevima.
- Primer 05 §8: squat 80 @ 7,5 → e1RM 103; nedelje 1/2/3 → 67,5 / 72,5 / 75; RDL 60 / 62,5 / 67,5; bench 50 / 52,5 / 57,5;
  pulldown (pin 5) 45 / 45 / 50.
- RTS: svih 9 vrednosti iz dokumenta, ekvivalencija 5 @ 8 = 6 @ 9 = 7 @ 10, ekstrapolacija označena, e1RM `null`
  ispod RPE 7 i iznad 8 ponavljanja.
- Kalibracija: sve četiri grane pseudo-koda, cap +6%, završetak posle dve sesije u ±0,5.
- `decide()`: 100% grana (coverage prag u `vitest.config.ts`), uključujući pain, deload, readiness i DEFER.

---

# Engine faza 1b (COM-30): check-in, Zone 2, raspored, resolveSession

Status: implementirano 2026-09-14 u PR-u; tumačenja u §9 traže potvrdu.

## 7. Moduli

| Modul | Funkcije | Dokument |
| -- | -- | -- |
| `readiness.ts` | `readinessSignal(checkIn, { previousReduced })` → `NORMAL / NO_INCREASE / REDUCED`, `volumeFactor`, `rpeDelta`, `swapSuggested`, `pain` | 05 §6 |
| `zone2.ts` | `zone2Range({ age, restingHr, observedMaxHr })`, `hrDriftPct`, `driftAdjustment`, `applyDrift` | 05 §3.6, §4.3 |
| `schedule.ts` | `scheduleWeek({ order, dayMapping, strengthSessions, today, done, lastStrengthDay, carryOverMax, dropPriority })` → `planned`, `next`, `carryOver`, `dropped` | 07 §2 |
| `resolve.ts` | `resolveSession({ template, blockId, weekIndex, sessionId, date, athlete })` → `ResolvedSession` (domain tip) | 15 §5–§6 |

`resolveSession` je jedino mesto gde se šablon i atlet sreću: primenjuje `weeks[]` (faza, `setsDelta`, `skillSets`,
`zone2Minutes`, `rpeCap`, `accessoryRpeCap`, `loadFactor`), `shared` reference sa A/B varijantom po parnosti nedelje,
šest uslova iz `overrides[].when`, `addIf`, ACL napomene iz biblioteke, i težinu: poslednja odluka engine-a ako
postoji, inače `initialLoad` iz e1RM.

## 8. Odluke

| # | Odluka | Zašto |
| -- | -- | -- |
| 1 | `ResolvedSlot` dobio `perSide` | "8 / noga" i "45 s / strana" nisu mogli da se prikažu; `perHand` (carry) je već postojao. |
| 2 | `WeekOverride.accessoryRpeCap` | dokument 08 §2: pomoćne vežbe maxRpe 7 u nedeljama 1–2, 8 posle; plan to nije mogao da izrazi, a primer 15 §6 pokazuje `maxRpe: 7` za pulldown u nedelji 1. Seed: nedelje 1–2 = 7. |
| 3 | `rpeCap` ispod donje granice opsega → `{ max: cap }` bez `min` | primer 15 §6: `rpeTarget: "≤5"`. Nedelja 2 (cap 6, opseg [6, 7]) → `{ min: 6, max: 6 }`. |
| 4 | Težina: poslednja odluka engine-a (`state.loads`) ima prednost nad e1RM formulom | posle prve sesije e1RM više nije najbolja informacija; kalibracija i pravila jesu (05 §5). |
| 5 | `weeks[].loadFactor` iz plana ulazi u `initialLoad` umesto fiksnih 0,90 / 0,95 kad postoji | plan je podatak (dokument 01); validator pravilo 5 već garantuje ≤ 0,90 u nedelji 1. |
| 6 | Deljene sekcije: `seconds: [20, 30]` se prikazuje kao gornja granica (30) | `ResolvedSlot.seconds` je broj; korisniku je cilj gornja granica. |
| 7 | GATED vežba za atletu sa ACL flagom se izbacuje iz sesije i kad bi override to pokušao | odbrana u dubinu iznad validatora (dokument 10 §1). |
| 8 | Raspored: sesija se ne pomera **pre** svog dana dok je nedelja na kursu; posle propuštenog dana sledeći slobodan dan uzima sledeću u redu; snaga ≥ 2 dana razmaka; Z/R mogu na dan snage samo kad drugačije ne staju; ≤ `carryOverMax` snage prelazi u sledeću nedelju, ostalo ispada po `dropPriority` | 07 §2 doslovno; "48 h" je modelovano kao 2 kalendarska dana. |
| 9 | Zone 2 bez pulsmetra: `hr` se ne prikazuje, ostaje RPE 3–4 | 05 §3.6 (`hrSource: none`). |

## 9. Tumačenja za potvrdu

1. **Primer 15 §6 ne može bajt-za-bajt**: warmup je tamo skraćen prozom ("bike 5min, …"), `hr: [110, 125]` je ilustracija
   (izračunati opseg iz istog dokumenta je 110–129), a `loadKg: 20` za farmer carry nema izvor (nema e1RM). Test proverava
   svaki broj koji dokument izvodi iz pravila; za carry `loadKg` ostaje prazan dok atlet ne unese prvu težinu.
2. **`accessoryRpeCap` je novo polje formata** (minor verzija formata ostaje 0.1.0 jer je opciono). Dokument 15 §3.4
   dobija red; upisano u §10 dokumenta 15.
3. **48 h = 2 kalendarska dana** (ponedeljak → sreda). Sat u danu se ne prati; ako treniraš ponedeljak uveče i sredu
   ujutru, to je 36 h. Alternativa je vreme u satima iz istorije treninga; ostavljeno za COM-34 gde vreme postoji.
4. **REDUCED dva dana zaredom** daje `swapSuggested`; sam raspored ne menja `resolveSession` nego pozivalac (COM-34)
   koji bira Z umesto A/B/C i pomera snagu.

---

# Engine faza 3 (COM-48): lestvice veština, progresija trajanja, aerobna jedinica odlučivanja

Status: implementirano 2026-09-15. Do ovoga `decide()` je vraćao `DEFER` za `duration_progression`,
`skill_level` i `aerobic_zone2`, pa u Bloku 1 nisu progresirali zgibovi, visovi, L-sit, dip,
nošenja ni Zone 2 minuti. To je bio veći deo nedelje za povratnika.

## 10. Moduli

| Modul | Funkcije | Dokument |
| -- | -- | -- |
| `rules/rule-c.ts` | `ruleC(params, session)`: sekunde za izometrije i visove, metri za nošenja | 06 §6 |
| `rules/rule-e.ts` | `ruleE(params, session)`: test nivoa pa rad na nivou po `workRule` lestvice | 06 §8, 11 |

`Decision` je dobio `targetDuration` (sekunde ili metri za sledeći put), `nextSkillLevel`, `skillId`
i `skillTest`, a `DecisionAction` dve vrednosti: `PROGRESS_LEVEL` i `REGRESS_LEVEL`.

## 11. Odluke

| # | Odluka | Zašto |
| -- | -- | -- |
| 1 | Kalibracija se primenjuje **samo** na `rpe_based` i `double_progression` | Kalibracija je o opterećenju (05 §5). Vis od 35 s i zgib nemaju težinu koju bi kalibrisala, a ranije su u nedeljama 1–2 dobijali `CALIBRATE` umesto svoje progresije, pa lestvice nisu krenule pre nedelje 3. |
| 2 | Lestvica, a ne šablon, bira vežbu i dozu `skill_level` slota | Dokument 11 §1: nivo nosi `exerciseId` i `work`. Plan piše `pull_up` kao ime slota; na nivou 4 atleta zapravo radi `band_assisted_pull_up`, a na dip nivou 1 `dip_support_hold`. Bez ovoga bi aplikacija tražila dip od nekoga ko ga još ne može. |
| 3 | Početni cilj trajanja dolazi iz procene (`ParameterValues.skillTargets`), ne sa dna nivoa | Referentni atlet drži vis 35 s, a nivo 2 kreće od 30. Bez ovoga bi prva nedelja bila lakša nego što treba i lestvica bi kasnila nedelju dana (dokument 11 §9, §10). Cilj se odseca na izlazni uslov nivoa. |
| 4 | Plafon trajanja na skill nivou **ne** prelazi nivo sam | Plafon nivoa je isti broj kao izlazni uslov. Jedna sesija na plafonu je jedan pogodak testa; nivo se menja tek na drugi, po 06 §8. Inače bi jedan dobar dan preskočio nivo. |
| 5 | `screening: true` na nivou (dip nivo 1) | Dokument 11 §3: taj nivo je provera pozicije, ne trening, pa jedan čist test (≥ 30 s na RPE ≤ 7) diže nivo bez druge potvrde i bez čekanja dve sesije. Izraženo kao polje u lestvici, ne kao poseban slučaj za `dip` u kodu. |
| 6 | `strict` kolona na `exercise_sets` | Dokument 11 §8.4: nestroga ponavljanja se ne broje. Bez toga bi zamah na šestom zgibu prošao kao test nivoa. `null` znači "nije označeno" i broji se kao strogo. |
| 7 | `aerobic_zone2` u `decide()` vraća `HOLD` sa objašnjenjem, ne `DEFER` | Jedinica odlučivanja je nedelja (06 §7). U praksi se Zone 2 blok beleži kroz `POST /workouts/:id/cardio`, pa slot nema serije i odluka po vežbi se i ne pravi; grana postoji da poziv sa serijama ne laže da je progresirao. |
| 8 | Stanje dodele: verzija 2 | Dodati su `exercises[].targetDuration` i `skills[skillId]` (nivo, pogoci izlaza po nedeljama, niz propuštenih ulaza, brojač sesija na nivou). Čisto aditivno, pa `readState` čita v1 bez migracije podataka. |

## 12. Testovi

- Dokument 06 §6: vis 32 / 30 / 30 → 35 s; 35 / 35 / 28 → HOLD; serija ispod 70% → DECREASE; nošenje
  3 × 40 m → +4 kg po ruci uz distancu koja ostaje.
- Dokument 06 §8 i 11 §10, referentni atlet kroz pet nedelja na pravoj bazi: pull-up 3 / 3 / 2 → 4 / 3 / 3 →
  **5** / 4 / 3 (prvi izlaz) → **5** / 4 / 4 (drugi izlaz) → nivo 6 sa radom od 5 ponavljanja; vis 35 → 40 s;
  tuck L-sit 12 → 17 s; dip support hold 30 s na RPE 7 → nivo 2 već sledeće sesije.
- Prve dve sesije na nivou i slab check-in ne nose test (11 §8.6, §8.7); nestrogo ponavljanje ne prolazi test.

## 13. Šta ostaje

Pravilo D (nedeljna aerobna odluka, 06 §7) ima pripremljeno mesto: `AthleteState.zone2Minutes`
prepisuje `zone2Minutes` tabelu iz plana, a `Decision.nextZone2Minutes` prenosi rezultat. Sama
nedeljna funkcija i njeno pozivanje na otvaranju nove nedelje idu u COM-52.

---

# Engine Pravilo D (COM-52): nedeljna aerobna odluka

Status: implementirano 2026-09-15. Ovo je poslednji tip pravila koji Blok 1 koristi.

## 14. Modul

| Modul | Funkcije | Dokument |
| -- | -- | -- |
| `rules/rule-d.ts` | `aerobicWeek(params, week)` → odluka sa `nextZone2Minutes`, `completed`, `inZonePct`, `ef`; `distribute(total, planned, max)` | 06 §7 |

## 15. Odluke

| # | Odluka | Zašto |
| -- | -- | -- |
| 1 | **Plan predlaže rampu, pravilo je samo ograničava** | Šablon već nosi `zone2Minutes` po nedelji (60 → 70 → 80 → 90 …). Da pravilo vodi svoju dozu, imali bismo dve rampe koje se ne slažu. Ovako postoji jedan izvor oblika (šablon) i jedan izvor kočnice (engine). |
| 2 | Osnovica za cap i za HOLD je **planirani** zbir prethodne nedelje, ne odrađeni | Doza koja je bila na snazi je ono što je aplikacija tražila. Da računamo od odrađenog, jedna propuštena sesija bi trajno spustila plan, što nije ono što dokument 06 §7 traži: tamo propuštene sesije obara `completed`, i to je već dovoljna kočnica. |
| 3 | Vreme u zoni: `minutesInZone` sa sata ima prednost, inače sesija ulazi cela ili nikako po prosečnom pulsu | Jedan broj (prosečan puls) ne može da kaže više od toga. Sesije bez ikakvog pulsa ne ulaze u imenilac, umesto da se pogađaju; ako nijedna nema puls, odluka je HOLD sa porukom da se upiše puls. |
| 4 | Raspodela zbira po sesijama ide po najvećem ostatku | Prosto skaliranje i zaokruživanje na 5 min mašilo bi zbir za po korak po sesiji (tri sesije → do 7,5 min). Ovako parcijale saberu tačno na dozvoljeni zbir. |
| 5 | U nedelji 1 pravilo ne radi i **ništa ne upisuje** | Iza prve nedelje ne stoji nijedna. Bez ovoga bi prvi `GET /workouts/today` u životu programa imao upis viška, što obara budžet pisanja koji `first-slice.test.ts` čuva. |
| 6 | Odluka se vidi u `GET /workouts/today` kao `aerobic` | Dokument 06 §11: kad pravilo spusti dozu ispod plana, atleta mora da vidi i brojku i razlog. Inače vidi manje minuta nego prošle nedelje i misli da je nazadovao. |
| 7 | `cardio_logs.minutes_in_zone` | Nova kolona, nullable. Satovi je daju, ručni unos ne; pravilo radi i bez nje, samo grublje. |

## 16. Testovi

- Primer iz dokumenta 06 §7: 3 × 30 min čisto → plan traži 3 × 40, cap 15% spušta na **3 × 35**.
- Sve četiri kočnice: manje od dve trećine sesija, RPE iznad 4, nijedan puls, manje od 60% u zoni.
- Na pravoj bazi kroz četiri nedelje: nedelja bez ijednog kardio zapisa drži dozu na 70 min iako plan traži 80,
  a sledeća čista nedelja je vraća na rampu.

---

# Engine faza 2, prvi deo (COM-50): `loadedJoints` i izbor supstituta

Status: implementirano 2026-09-15. Lestvica u sesiji, pravilo 24–48 h i povratak iz supstitucije
idu u COM-53.

## 17. Moduli

| Modul | Funkcije | Dokument |
| -- | -- | -- |
| `substitutes.ts` | `chooseSubstitute(input)`, `loadsJoint(exercise, joint)`, `jointKey(joint)`, `repRangeOf(dose)` | 09 §7, §8 |
| `state.ts` | `painfulExerciseIds(state, exercises)` sada širi flag po zglobu; `painfulJoints(state)` | 09 §3, §4 |

## 18. Odluke

| # | Odluka | Zašto |
| -- | -- | -- |
| 1 | `loadedJoints` je **eksplicitan podatak u biblioteci**, ne heuristika u kodu | Bezbednosno polje mora da bude vidljivo i proverivo u YAML-u. Heuristika po obrascu greši baš tamo gde je najskuplje: hip thrust i RDL ne opterećuju koleno, a baš su oni zamena za bolno koleno (dokument 09 §9.2). Popunjeno za svih 100 vežbi koje nisu drill, uz pravilo u šemi koje prazno polje odbija. |
| 2 | Zglobovi u biblioteci su **bez strane** (`knee`), prijave bola sa stranom (`knee_l`) | Vežba ne zna koje koleno boli. `jointKey` skida stranu kad se sretnu. |
| 3 | Drill nema zglobove | Pokretanje zgloba kroz opseg nije opterećenje, a warmup je ono što bolan zglob drži upotrebljivim. Crvena zastavica, koja je jači signal, i dalje briše i drillove po obrascu. |
| 4 | PENDING flag doseže samo prijavljenu vežbu, ACTIVE ceo zglob | Jedna prijava nije obrazac (dokument 09 §3.2). Od druge, bol na čučnju u A i na step-downu u C je jedno koleno, ne dve vežbe (§9.5). |
| 5 | Supstitut je **aktivan u sesiji**, ne samo ponuđen | Dokument 09 §4.2. Ranije je slot bio samo označen, pa je atleta sa aktivnim flagom i dalje video vežbu koja ga boli. |
| 6 | Bol sme na zamenu „u nuždi", ali tek kad ništa bolje ne izbegava zglob | §7 nudi samo PUNA → DELIMIČNA, ali §9.2 kao zamenu za bolno koleno imenuje baš RDL, koji je u tabeli §8 ocenjen U NUŽDI. Odbiti nuždu značilo bi ostaviti bolan čučanj bez zamene, što je gore od nedelju dana hinge rada. |
| 7 | Supstitut koji sesija **već sadrži** ne pravi drugi slot nego dodaje seriju postojećem | Dokument 09 §8 piše „RDL +1 serija" upravo zato što sesija A već trenira RDL. Bez ovoga bi atleta video istu vežbu dvaput, jednu na rampi a drugu u progresiji. |
| 8 | Težina se čita po **stvarno izvedenoj** vežbi, ne po onoj koju plan imenuje | Ranije je `resolveLoad` gledao `slot.exerciseId`, pa bi supstitut nasledio e1RM originala. Dokument 09 §7: „Resetuje se težina. e1RM se ne prenosi, nikad." |
| 9 | Delimična zamena kojoj težina ne skalira menja tip pravila | Goblet čučanj ne nosi +5 kg šipke, pa progresiju preuzimaju ponavljanja (dokument 09 §8). Opseg dolazi iz `defaultReps` biblioteke, ne iz konstante. |

## 19. Testovi

- Tabela iz dokumenta 09 §8 kroz `chooseSubstitute`: puna pre delimične pre nužde, filter po zglobu,
  po opremi, po ACL klasi; nedostupna oprema sale (`rings`) se ne nudi.
- Na pravoj bazi: dve prijave bola u kolenu dižu flag na ACTIVE, sledeća sesija A pokazuje RDL sa
  tri serije umesto dve i bez čučnja, a `exercise_sets.planned_exercise_id` pamti da je plan tražio čučanj.

---

# Engine faza 2, drugi deo (COM-53): lestvica bola, pitanja posle sesije, povratak

Status: implementirano 2026-09-15. Ovim je dokument 09 pokriven u celini osim procene uzroka
bola, koju aplikacija namerno ne radi.

## 20. Funkcije

| Funkcija | Šta radi | Dokument |
| -- | -- | -- |
| `painLadderStep(input)` | jedna prijava → šta se radi sa ostatkom današnje sesije | 09 §3 |
| `painQuestions(flags, today)` | pitanja na koja atleta danas duguje odgovor | 09 §3.1, §4.4 |
| `answerFollowUp(flag, answer, on)` | odgovor na pitanje posle 48 h | 09 §3.1 |
| `answerReview(flag, quiet, on)` | odgovor na reviziju posle 7 dana | 09 §4.4 |
| `startPainReturn(state, ids, plan)` | postavlja plafon i broj sesija povratka | 09 §10 |

## 21. Odluke

| # | Odluka | Zašto |
| -- | -- | -- |
| 1 | Korak lestvice se **izvodi iz broja prijava** za taj zglob u toj sesiji | Dokument 09 §3 kaže „jedan korak po seriji". Brojanje već upisanih `pain_reports` daje tačno to, bez nove kolone i bez stanja koje može da se raziđe sa zapisima. |
| 2 | Koleno otvara pet pitanja pri **svakoj** prijavi | Dokument 09 §9.6. Ranije su stizala samo uz prvu prijavu, pa bi drugi i treći korak lestvice prošli bez provere crvenih zastavica. |
| 3 | Jaka upala mišića (DOMS > 5) skida volumen, ali **ne diže flag** | Dokument 09 §3 to izričito traži. Upala je odgovor na rad, ne signal o zglobu; da postavlja flag, svaka teža nedelja bi gasila pola plana. |
| 4 | Oštar ili neobičan osećaj preskače celu lestvicu | Nema „još jedne probe". To je jedina grana gde aplikacija ne nudi alternativu za taj zglob istog dana. |
| 5 | Radna težina se pamti **u trenutku prijave**, ne tek iz odluke engine-a | `nextKg` postoji tek posle prve završene sesije, a bol može da stigne u prvoj nedelji. Bez zapamćene težine povratak iz §10 ne bi imao na šta da se vrati i vežba bi se vratila na punu težinu iz e1RM formule. |
| 6 | Plafon povratka se zaokružuje **nadole** na težinu koju oprema može da napravi | 75 × 0,85 = 63,75 kg; zaokruživanje na najbližih 0,5 daje 64, što je iznad plafona. Sada se seče na 62,5 kg, jer plafon koji se sme preći nije plafon. |
| 7 | Dva različita povratka, po tome koliko je bol trajao | Dokument 09 §3.1 (jedna prijava, brzo prošlo) vraća vežbu na 90% bez rampe; §10 (flag koji je stajao nedeljama) vraća je kroz rampu do 85%, uz pitanje o bolu posle svake serije. |
| 8 | `e1rmStale` umesto brisanja e1RM-a | Dokument 09 §10 traži da se stari e1RM obriše. Parametri se menjaju samo kroz `reparameterize` uz izričitu potvrdu (COM-47), pa se ovde upisuje oznaka da je vrednost zastarela, a ponovna procena je jedina koja je menja. |

## 22. Testovi

- Sva tri koraka lestvice na pravoj bazi, redom u istoj sesiji: −20% i kraći opseg, pa zamena
  jedan RPE lakše, pa prekid svega što opterećuje zglob.
- Pitanje posle 48 h stiže uz plan dana i ne pre roka; „prošao" vraća čučanj ograničen na 90%,
  „isti" ga šalje na zamenu.
- Revizija posle 7 dana: miran zglob vraća original kroz rampu do 85%, a treća pojava vodi na pregled.

---

# Engine faza 4, prvi deo (COM-49): signali umora i laka nedelja

Status: implementirano 2026-09-15. Dokument 13 je pokriven; registar metrika, gate-ovi i prelazi
faza iz dokumenta 08 idu u zaseban tiket.

## 23. Moduli

| Modul | Funkcije | Dokument |
| -- | -- | -- |
| `fatigue.ts` | `assessFatigue(input)` i po jedna funkcija za svaku grupu signala | 13 §2, §3 |
| `deload.ts` | `deloadDecision`, `deloadSets`, `deloadZone2Band`, `deloadReturnLoad`, `deloadExit` | 13 §4, §5 |

## 24. Odluke

| # | Odluka | Zašto |
| -- | -- | -- |
| 1 | Aerobni signali se porede sa trendom **pre** dve sesije koje se ocenjuju | Da su i one u proseku, pad bi vukao sopstvenu osnovicu nadole i sam sebe sakrio. Primer iz dokumenta 13 §9 prolazi tek sa ovim čitanjem. |
| 2 | Odluka se vezuje za **trening**, ne za datum | `state.exercises[id].last.at` je zidni sat, a sesija se vodi po danu za koji je planirana. Posle ponoći se to razilazi, pa se P2 poklapao slučajno. Sada se poredi `workoutId`. |
| 3 | Propušteni izostanci broje samo **sesije snage** | Preskočen dan bicikla nije umor. Lista sesija snage dolazi iz šablona, ne iz nagađanja po imenu. |
| 4 | Procena se računa **jednom dnevno** i čuva u stanju | Signali se pomere kad se završi sesija ili stigne check-in, ne na svaki zahtev. Bez toga bi svaki `GET /workouts/today` platio četiri dodatna upita; ovako ih plati prvi tog dana. U prvoj nedelji se ne računa uopšte, jer prozori od 7 do 14 dana nemaju šta da pročitaju. |
| 5 | Nivo 2 se **predlaže**, ne pokreće sam | Dokument 13 §4 traži potvrdu, uz odlaganje do tri dana. Nedelja lakšeg rada je odluka o životu, ne samo o treningu. |
| 6 | Deload menja dozu po **tipu pravila**, ne uniformno | Ranije je bilo −10% težine i −30% serija za sve. Sada glavno dizanje pada 10%, pomoćna vežba zadržava težinu i gubi seriju, nošenje gubi tačno jednu seriju, skill radi na RIR 3 i ne testira se, a Zone 2 zadržava minute i sedi na dnu pulsnog prozora. Nivo se ne gubi zbog jedne umorne nedelje. |
| 7 | Povratak nikad ne prelazi ono što je plan već imao spremno | `min(poslednja × 0,95, pending)`, zaokruženo nadole. Bez gornje granice bi nedelja odmora mogla da postane skok. |

## 25. Testovi

- Svaki signal iz dokumenta 13 §2 pojedinačno, uključujući i grane koje **ne** smeju da upale.
- Primer referentnog atlete iz §9, tri tačke u vremenu: nivo 0 u nedelji 4, nivo 1 u četvrtak
  nedelje 5, nivo 2 u subotu kad padne i efikasnost na biciklu.
- Na pravoj bazi: slabi check-ini, tri propuštene sesije snage i dve glavne vežbe koje su pale u
  istoj sesiji dižu predlog; odlaganje ga pomera; prihvatanje spušta serije sa 3 na 2, RPE na 7 i
  Zone 2 na 110–118 bpm; zatvaranje vraća fazu iz plana.

---

# Engine faza 4, drugi deo (COM-54): registar metrika, gate-ovi i prelazi faza

Status: implementirano 2026-09-15. Ovim su svi dokumenti pokriveni odlukama; ostaje primena
`unlocks` i `ifClosed` efekata na strukturu sesije.

## 26. Modul

| Modul | Funkcije | Dokument |
| -- | -- | -- |
| `gates.ts` | `readMetric`, `evaluateCriterion`, `evaluateGates`, `checkPhaseTransition`, `transitionAt` | 08 §3, §4; 15 §9.4 |

## 27. Odluke

| # | Odluka | Zašto |
| -- | -- | -- |
| 1 | **Neizmereno je treće stanje, ne „ne"** | Simetrija kvadricepsa koju niko nije merio nije simetrija nula. `readMetric` vraća `null`, gate ostaje zatvoren, a poruka kaže **šta nedostaje** umesto da atleta izgleda kao da je pao na testu. Za gate koji traži nalaz fizioterapeuta to je razlika između „idi na pregled" i „nisi dovoljno dobar". |
| 2 | `zone2MinutesLast2Weeks` uzima **slabiju** od dve nedelje | Prosek bi pustio da jedna velika nedelja provuče praznu kroz gate za intervale. Dokument 08 §4 traži „≥ 150 min u poslednje 2 nedelje", a intenzitet ulazi na osnovu baze koja stvarno postoji. |
| 3 | `deadHangSeconds` sa `sessions: 2` gleda **drugu najbolju** sesiju | „30 sekundi u dve sesije" znači da dve moraju da pređu prag, ne da je zbir dovoljan. |
| 4 | `hrDriftPct` poštuje `minMinutes` | Test od 20 minuta iz nedelje 7 ne zadovoljava uslov „45+ min" (dokument 08 §4.2). Kad dužeg testa nema, metrika je neizmerena, ne prolazna. |
| 5 | Najranija nedelja je **pod**, nikad okidač | Gate pre svoje nedelje je zatvoren ma šta istorija govorila; ispunjeni uslovi ga ne otvaraju ranije. Kalendar sme da koči, ne sme da pušta (dokument 01 §4.1). |
| 6 | Kliničke mere dobijaju mesto u profilu (`clinicalMeasures`) | Bez toga gate za skok ne bi mogao da se otvori ni u teoriji, pa bi izgledao implementirano a ne bi radio. Izmena spaja, ne zamenjuje: kliničar koji upiše jedan broj ne sme da obriše ostale. |
| 7 | Produžeci se broje **po granici** | Faza koja je zapela na 2→3 kreće od nule na 4→5. Inače bi treći neuspeh u celom planu, ma gde bio, tražio ponovnu procenu. |
| 8 | Provera granice ide **jednom po nedelji**, ma koliko puta atleta otvorio plan | Prva verzija je ponavljala proveru na svaki zahtev i stizala do „ponovne procene" za nekoliko minuta. Test je to uhvatio. |
| 9 | Flagovi „na početku faze" uključuju i ograničenja iz procene | Bez toga bi ACL zabeležen pri upisu svake nedelje izgledao kao povreda koja se upravo pojavila i trajno blokirao prelazak faze. |

## 28. Testovi

- Svaka metrika iz registra pojedinačno, uključujući granicu između „nula" i „neizmereno".
- Gate za VO2 intervale: otvara se tačno kad sva tri uslova stoje, pada na svaki od njih pojedinačno,
  i ostaje zatvoren pre svoje nedelje i kad je sve ispunjeno.
- Gate za skok: šest uslova, pet merljivih u sali i jedan koji nije; sa svim merenjima ostaje
  zatvoren dok saglasnost nije upisana.
- Prelazak faze: sva četiri uslova, jedan slab dan dozvoljen a dva nisu, crvena zastavica koja
  blokira i četrnaest dana posle dizanja, i treći neuspeh koji traži ponovnu procenu.
- Na pravoj bazi: gate-ovi stižu uz plan dana sa razlogom, izmena kliničkih mera ne briše ranije
  upisane, i ista granica se proverava jednom ma koliko puta se plan otvori.

## 29. Nalazi iz recenzije, popravljeni pre merge-a

Nezavisna recenzija je pre merge-a našla sedam načina da se gate otvori pre vremena. Svi su
zatvoreni; najvažniji su ovde, jer objašnjavaju zašto kod izgleda strože nego što dokument traži.

| Nalaz | Zašto je bio opasan | Kako je rešeno |
| -- | -- | -- |
| **Dva cooldown visa otvarala su kalisteniku** | `deadHangSeconds` je brojao **setove**, a warmup i cooldown takođe postaju redovi u `exercise_sets`. Plan ima vis u cooldownu sa izričitom napomenom da se ne broji kao skill rad. Dva takva, ili jedna sesija sa dve serije, zadovoljavala su „30 s u dve sesije". | Broji se najbolji vis **po sesiji**, samo iz SKILL sekcije i samo iz završenih serija. |
| **Aerobna baza je brojala i ono što nije Zone 2** | U `zone2MinutesLast2Weeks` su ulazili svi kardio minuti, uključujući hodanje na nagibu i samu intervalnu sesiju. Baza koja pušta VO2max intervale bila je naduvana upravo onim što nije baza. | Broje se minuti koji su zaista bili u pulsnom prozoru; `minutesInZone` sa sata ima prednost. |
| **Kriterijum bez vrednosti uvek je prolazio** | `value` je opciono u šemi, pa je tipfeler u planu davao kriterijum koji se poredi ni sa čim i vraća „da". | Kriterijum bez vrednosti je **neispravan**, ne ispunjen. |
| **Tekst je mogao da glumi logičku vrednost** | Poređenje je išlo preko `String()`, pa je `"true"` upisano u tekstualno polje zadovoljavalo `== true`. Test doskoka koji niko nije radio prolazio bi kao položen. | Tipovi moraju da se poklope; poredbeni operator nad tekstom je neispravan kriterijum. |
| **Saglasnost se mogla upisati kao merenje** | Merenja i saglasnosti delili su isti imenski prostor, pa je `clinicalMeasures: { jumping: true }` zadovoljavalo uslov koji traži nalaz stručnjaka. | Dve odvojene liste; saglasnost se čita samo iz `clinicianClearance`. |
| **Gate nije znao za bol** | Kriterijumi su statične vrednosti iz profila. Merenje iz marta otvaralo je gate u novembru, i držalo ga otvorenim dok koleno boli. | Nijedan gate ne stoji otvoren dok stoji aktivan bol ili crvena zastavica, ma šta kriterijumi govorili. |
| **Budući datum iz upita otvarao je gate** | `?date=` je pomerao `weekIndex`, pa je atleta u nedelji 2 mogao da traži nedelju 9 i time otvori gate, uz upis u stanje. | Sudi se i upisuje samo za stvarni današnji dan; drugi datumi su pogled. |
| **Odluka je stajala do sutra** | Gate odlučen ujutru preživljavao je bol prijavljen popodne. | Prijava bola, crvena zastavica, check-in, završena sesija i izmena profila ruše dnevni prolaz. |
| **Prelazak faze imao je jednu priliku** | Provera se radila prvog dana granične nedelje i, ako padne, više se nikad nije ponovila; gate koji traži taj prelazak bio je trajno zatvoren. | Sudi se jednom **dnevno** po granici, pa nedelja može da se zatvori i kasnije; brojač se vodi po granici. |
| **Restrikcija iz profila bila je večno „nova"** | Poredila se sa snimkom iz procene koji je nikad ne sadrži, pa je svaki sledeći prelazak faze padao. | Snimak flagova se pomera na početku svake nove faze. |

## 30. Efekti gate-ova i ponavljanje nedelje (COM-56)

Do sada je gate bio **odluka**: zna se da li stoji otvoren i zašto. Ovde postaje **posledica** — menja
sadržaj sesije i, kad prelazak faze padne, kalendar plana.

### 30.1 Modul

`applyGateEffects(session, gates, openGates, planWeek)` u `resolve.ts` prepisuje **šablon sesije pre
razrešavanja**, ne rezultat. To je jedina odluka koja ovde nosi težinu: slot koji gate doda prolazi
kroz iste ACL, crvena-zastavica i bol filtere kao svaki drugi slot. Da se dodavalo posle, skok bi
ulazio u plan zaobilazeći bezbednosne provere — tačno onaj sloj koji postoji zbog kolena.

| Grana | Kad se primenjuje | Šta radi |
| -- | -- | -- |
| `unlocks.add` | gate otvoren | dodaje slot u imenovanu sekciju; ako sekcije nema, pravi je posle `afterSection` |
| `unlocks.replace` | gate otvoren | menja recept cele sekcije (Zone 2 → VO2 intervali) |
| `ifClosed.add` | gate zatvoren | „bezbedna atletika": KB swing, medicine ball, treći carry (dokument 08 §4.3) |
| `ifClosed.remind` | gate zatvoren | podsetnik van sale; nije vežba i ne ulazi u sesiju |

Tri pravila koja nisu očigledna:

1. **Pre `notBeforeWeek` ne ulazi nijedna grana.** Zatvoren gate nije drugi plan; „bezbedna
   atletika" je alternativa skoku od nedelje 9, ne dodatak nedelji 1. Bez ovoga je nedelja 1 nosila
   tri serije više nego što u planu piše, što je i uhvatio postojeći test sa 32 planirane serije.
2. **Otvoren gate ne primenjuje i zatvorenu granu.** Bezbedna alternativa nestaje istog trenutka
   kad prava stvar sme.
3. **GATED vežba prolazi ACL filter samo kroz svoj gate.** `unlockedExercises` daje tačno one
   vežbe koje otvoreni gate uvodi; sve ostale GATED vežbe ostaju iza istog zida. Bol i crvena
   zastavica je i dalje brišu — gate otvara vrata, ne ukida ostatak zaštite.

### 30.2 Dve različite nedelje

Produžetak faze (dokument 08 §3) traži da se poslednja nedelja faze **ponovi sa istim parametrima**.
Odatle dve nedelje koje se do sada nisu razlikovale:

```
kalendarska nedelja = dana od startDate / 7 + 1        # nikad se ne pomera
planska nedelja     = kalendarska − broj produžetaka   # ono što se trenira
```

| Čita | Koju nedelju | Zašto |
| -- | -- | -- |
| `locateWeek`, razrešavanje sesije, Pravilo D, Pravilo F | plansku | ponavlja se sadržaj, sa istim dozama |
| kriterijumi gate-ova (`weekIndex ≥ 8`, `notBeforeWeek`) | kalendarsku | produžetak ne kupuje nazad nedelju aerobne baze |
| prozor postojećih treninga u nedelji | kalendarsku | treninzi se vode po datumu |

Posledice koje su tražile odluku:

* **Ponovljena nedelja nema planirani skok.** `programmedStep = false` za sve `rpe_based` vežbe te
  nedelje, uključujući i korak Pravila F. Inače bi ponavljanje bilo teže od nedelje koju ponavlja.
* **Provera se sada radi jednom nedeljno, ne jednom dnevno.** Kad provera padne, planska nedelja se
  vrati na granicu, pa `transitionAt` ćuti sve dok kalendar ne donese sledeću — tačno sedam dana,
  kako dokument i traži. Dnevni brojač iz COM-54 ostaje kao druga brava.
* **Treći pad ne ulazi u brojač.** Posle dva produžetka predlog je ponovna procena; da se i treći
  pad upisao, planska nedelja bi krenula unazad.
* **`phase.attempting` prati granicu, ne nedelju.** Nedelja 8 koja se ponavlja i dalje pokušava
  `8->9`; bez toga bi atleta video „sredina faze" u nedelji koja postoji baš zbog prelaska.

### 30.3 Podsetnici

`remind: { week: 9, message: gate_jump_physio }` je jedino mesto gde plan traži nešto **van sale**.
Tekst ne stoji u seed-u nego u `GATE_REMINDER_TEXT`: plan imenuje poruku, jezik je u engine-u, a id
koji katalog ne poznaje ne stiže do atlete kao sirov identifikator. Uz poruku idu i brojevi koje je
gate pročitao (`gateValues`), jer dokument 08 §4.3 traži baš to — „ovo su tvoji rezultati iz sale
koje možeš da poneseš". Zato `gateStatus` u stanju sada nosi i izmerene vrednosti: metrike se čitaju
jednom dnevno, a podsetnik se prikazuje svakog dana te nedelje.

Podsetnik se vidi u svojoj planskoj nedelji i ponovo na sledećoj **proceni**, nikad češće. U ovom
makrociklusu procena je nedelja 7, dakle pre nedelje 9, pa se ponavljanje prvi put dešava tek u
makrociklusu 2.

### 30.4 Testovi

Engine: produžeci se sabiraju po granicama, buduća pala nedelja ne pomera prošlu, plan ne pada ispod
nedelje 1, treći pad daje `REASSESS`; podsetnik ćuti kad je gate otvoren, ćuti u nedelji 10, nosi
izmereno i preskače neizmereno, i ne prikazuje nepoznat id. Resolve: zatvorena grana ne ulazi u
nedelju 1 ni 6 a ulazi u 9, POWER sekcija sleće odmah posle SKILL-a, crvena zastavica briše skok
koji je gate dodao.

API (pravo vreme, bez putovanja kroz `?date=`): pala provera u kalendarskoj nedelji 9 vraća plan na
nedelju 8 sa `repeated: true` i `attempting: "8->9"`; sesija te nedelje završena u ciljnom RPE daje
`HOLD` sa razlogom „bez programiranog skoka"; podsetnik se vidi u planskoj nedelji 9 zajedno sa
izmerenim `lsiQuad`.

## 31. VO2max intervali (COM-57)

COM-56 je pustio `unlocks.replace` u pogon, pa subotnji Zone 2 blok od nedelje 9 zaista može da
postane intervalna sesija. Ovde stiže i sam **recept**: koji protokol, koliko od nedelje sme da
uzme, i kada popušta pred Zone 2.

### 31.1 Modul

`intervals.ts` je čista aritmetika nad planom i atletinim brojevima; da li su intervali uopšte
dozvoljeni odlučuje gate (dokument 08 §4), pre svega ovoga.

| Faza | Protokol | Rad + oporavak |
| -- | -- | -- |
| SHORT (ned 9–10) | 6 × 1 min @ ≥ 90% HRmax / 2 min lagano | 18 min |
| LONG (ned 11–12) | 4 × 4 min @ 90–95% / 3 min @ ~70% | 28 min |

Puls rada se računa iz **HRmax**, ne iz Zone 2 prozora: za referentnog atletu (HRmax 184) to je
166–184 bpm, dok Zone 2 stoji na 110–129. Kratki oporavak nema ciljani puls, jer bi broj napisan uz
„lagano" pozvao atletu da ga juri.

### 31.2 Tri pravila koja menjaju dozu

1. **Udeo od 20%** (dokument 08 §4.2). Intervalno vreme, oporavak uključen, ne sme da pređe petinu
   nedeljnog aerobnog vremena. Varijabla je **broj serija**, ne dužina rada — dužina je ono što
   sesiju čini VO2max sesijom. Laka nedelja od 100 min tako daje 2 × 4 min umesto 4 × 4, a nedelja
   u kojoj ni dve serije ne staju ostaje čist Zone 2.
2. **Dan mora da izdrži.** Check-in ispod 18, bol u donjem delu ili crvena zastavica na kolenu
   vraćaju subotu na „Zone 2 iste dužine". Ovo se ne pravi kao nova doza nego tako što se zamena
   gate-a **ne primeni**: tada ostaje slot koji plan ionako ima, sa svojim pulsnim prozorom i
   svojim RPE. Fallback koji bi engine sam sastavljao bio bi treći opis istog Zone 2 bloka.
3. **SHORT → LONG na kraju nedelje 10.** Obe sesije završene, nijedna iznad RPE 8, nema flaga na
   kolenu. Sesija bez upisanog RPE nije dokaz da je bila laka, pa ne unapređuje. Odluka se donosi
   kad se otvori planska nedelja i ponavlja se nedeljno dok stoji SHORT, jer gate koji intervale
   uopšte pušta može da se otvori kasno — jedna prilika u nedelji 11 bi tada zaključala plan.

Samo sesija koja je **stvarno** vozila intervale ulazi u tu odluku: ista subota može biti Zone 2
zbog niskog check-ina, i to ne govori ništa o tome kako atleta podnosi tešku verziju. Zato `finish`
beleži sesiju u stanje tek kad razrešena sesija ima intervalni blok.

### 31.3 Ista sesija na oba kraja

Najskuplji nalaz ovog tiketa nije u intervalima nego u onome što je COM-56 uveo: serije se čuvaju
po **indeksu sekcije i slota**, a `finish` je sesiju razrešavao bez `openGates`. Gate koji doda
sekciju (POWER sa skokom u sesiji B) pomera sve iza sebe za jedno mesto, pa bi pravilo jedne vežbe
sudilo serijama druge — tiho, bez greške u odgovoru, vidljivo tek u težini koju plan ponudi sledeće
nedelje. `finish` sada razrešava istim ulazima kao `today`: gate-ovi, faza intervala, deload,
aerobni minuti i check-in te sesije. Integracioni test to hvata: bez ispravke isti potisak dobija
`DECREASE` umesto `INCREASE`.

Uz to je ujednačeno koju nedelju gate efekti čitaju. Odluka o gate-u ide po **kalendarskoj** nedelji
(dokument 08 §3), pa i efekti moraju: gate koji stoji otvoren ne sme da bude nem samo zato što plan
ponavlja nedelju. `ResolveInput.calendarWeek` nosi taj broj, a bez njega se koristi planska nedelja,
za pozivaoce koji produžetke ne vode.

### 31.4 Nedelja plana mora da počne danom prve sesije

Uz testove je ispao i treći nalaz. Nedelja plana se broji od `startDate`, a re-planiranje unutar
nedelje (dokument 07 §2) kreće od **ponedeljka**. Ako se plan dodeli u sredu, nedelja ima pet dana
za šest sesija, pa poslednja u redosledu — subotnja C, ona sa aerobnim blokom — ispada svake nedelje,
tiho. `POST /athletes/:id/assignments` zato odbija datum koji nije dan na koji pada prva sesija iz
`dayMapping`, uz poruku koja taj dan imenuje. Jeftinije je odbiti datum nego izgubiti subotu.

### 31.5 Testovi

Engine: protokoli i puls iz HRmax, ostatak sesije kao Zone 2, udeo od 20% skraćuje serije pa otkazuje
sesiju, zamena pri niskom check-inu / bolu / crvenoj zastavici (rame ne dira bicikl), i pet uslova
prelaska SHORT → LONG. Resolve: faza iz stanja bira protokol, laka nedelja skraćuje blok, zatvoren
gate ne donosi ništa.

API (pravo vreme): izgrađena aerobna baza od dve nedelje plus drift test otvaraju gate i subota
dobija 6 × 1 min na 166+ bpm; check-in upisan na startu iste sesije vraća blok na Zone 2 iste
dužine, sa pulsom i RPE iz plana.

## 32. Nalazi iz recenzije, prvi deo (COM-55)

* **Klinička saglasnost je samopotvrda i to sada piše.** Odluka je u ADR 0013: uz svaku saglasnost stoji
  ko ju je upisao, kada, i da li je `SELF` ili `CLINICIAN`. Otvoren gate koji traži saglasnost tu
  rečenicu nosi u svom razlogu, pa „svi uslovi ispunjeni" više ne izgleda kao tuđi nalaz.
* **Nula kilograma nije recept.** Grane sa plafonom povratka i lakom nedeljom stoje pre provere da
  pravilo uopšte nosi težinu, pa je vežba sopstvenom težinom sa nulom u stanju dobijala „0 kg" i
  izvor te nule. `resolveLoad` sada nulu vraća kao odsustvo težine.
* **Poruka nivoa 0 umora broji.** Signali nose delove poena po kategoriji, pa nivo 0 može da drži
  tri check-in signala odjednom; poruka je i dalje govorila „Jedan signal umora" i nabrajala ih tri.
* **Jedan nalaz je odbačen.** Recenzija je tražila da prag šuma struka bude `<=` umesto `<`, ali
  dokument 14 §3.2 kaže „promena od **≥ 1 cm** održana dve uzastopne nedelje", što je tačno ono što
  kod radi. Ostaje kako jeste.
* **Zaokruživanje po sali još ne postoji nigde.** Nalaz je bio da servis ne prosleđuje `rounding`
  u `painLadderStep`; istina je šira — `RoundingOptions` niko ne popunjava, ni u `resolveSession` ni
  u `decide`, pa se svuda dosledno koriste podrazumevani koraci (šipka 2,5, sprava 5, bučice 2).
  Pravo rešenje je opis sale u profilu, što je zaseban tiket.

## 33. Nalazi iz recenzije, drugi deo: stanje i tok bola (COM-55)

### 33.1 Dva zahteva više ne pišu jedan preko drugog

`saveState` je bio slep `UPDATE ... SET state = $1`. Prijava bola i `finish` koji se preklope oba
su čitala isto stanje i oba ga pisala; ko je stigao drugi, brisao je ono što je prvi upisao — a to
je moglo da bude baš oznaka bola. Sada `program_assignments` nosi `state_revision`, a upis prolazi
samo ako je revizija ona koju je zahtev pročitao.

Broj, ne `updated_at`: vremenska oznaka u bazi ima mikrosekunde koje JS `Date` ne vidi, pa se
poređenje nikad ne bi poklopilo (prvi pokušaj je to i pokazao — svaki `finish` je vraćao 409).

Šta se dešava kad provera padne, zavisi od toga šta se pisalo:

| Upis | Na sudaru |
| -- | -- |
| dnevni prolaz (umor, gate-ovi, faza) i Pravilo D | tiho odustaje — to je preračun, sledeći zahtev ga radi ponovo |
| poništavanje procene umora na startu sesije | tiho odustaje — drugi je već pomerio stanje |
| prijava bola, odgovor na pitanje, crvena zastavica, odgovor o lakoj nedelji, `finish` | 409 — nose odluku, i tiho gubljenje je gore od ponavljanja zahteva |

### 33.2 Ponovljena prijava bola je ista prijava

Prijava bola nije u transakciji: red u `pain_reports` se upiše pre stanja, pa je klijent koji
ponovi zahtev posle prekida veze dobijao **drugi korak lestvice** za isti bol, i brojač oznake za
jedan viši — a brojač je ono što posle tri puta šalje atletu na pregled.

Umesto transakcije (koja bi tražila da repo-i dele konekciju), prijava sada nosi `reportId` koji
klijent sam dodeljuje: upis je `ON CONFLICT DO NOTHING`, brojač koraka ne računa prijavu koja se
upravo obrađuje, a oznaka pamti `lastReportId` i odbija da dvaput upije isti izveštaj. Bez id-ja
se ponaša kao i pre.

### 33.3 Drugi korak imenuje zamenu

Poruka je govorila „menjamo vežbu za onu koja taj zglob ne opterećuje", a odgovor nije nosio koju.
Sada nosi, i to tako što se pita razrešavač — ista vežba koju će plan prikazati, ne drugi izbor po
istim pravilima.

### 33.4 Test koji je udarao u zid

Auth ograničenje od deset pokušaja u minutu je globalna konstanta, pa je fajl sa jedanaest atleta
dobijao 429 koji se dalje čitao kao 401. Kad aplikacija dobije `rateLimitMax` (samo testovi), isti
broj sada važi i za prijavu i registraciju.

## 34. Nalazi iz recenzije, treći deo: oznaka koja se sama gasi i nivo 3 (COM-55)

### 34.1 Oznaka bola koja niko nije zatvorio

Dokument 09 §3.2 kaže da sesija koja optereti zglob i prođe bez bola resetuje brojač. To pravilo
nije bilo implementirano: oznaku je mogao da skine samo odgovor na pitanje posle 24–48 h. Ko ne
odgovori, ostajao je sa PENDING oznakom **zauvek** — a dok bilo koja oznaka stoji, nijedan gate se
ne otvara (dokument 08 §4). Jedna prijava nelagodnosti iz prve nedelje tako je mogla da zaključa
ceo makrociklus.

Dnevni prolaz sada gasi PENDING oznaku kad postoji **završena** sesija posle prijave koja je
opteretila taj zglob i u kojoj nije bilo nove prijave. ACTIVE oznake se ne diraju: one imaju svoju
reviziju posle sedam dana (dokument 09 §4.4) i njih atleta aktivno zaobilazi.

### 34.2 Nivo 3 je odmor, ne lakša nedelja

Dokument 13 §4 traži „2–3 dana bez tegova (hodanje, mobilnost, opciono Zone 2), pa **obavezno nivo
2** kao ulaz nazad". Do sada je nivo 3 vodio u istu DELOAD fazu kao nivo 2 — dakle u lakši trening
snage, tamo gde dokument traži da tegova nema.

| Šta | Kako sada |
| -- | -- |
| Dok odmor traje (< 3 dana) | plan servira sesiju mobilnosti umesto snage; sesija snage isplanirana za taj dan se odbacuje |
| Sesija koju je atleta već započeo | ostaje njegova — odmor kreće od sledećeg dana |
| Izostale sesije snage u tom prozoru | ne ulaze u compliance signale (`excusedCompliance`), jer ih je aplikacija sama sklonila |
| Izlaz | dva check-ina zaredom ≥ 18 i bez nove oznake bola → **nivo 2**, nikad pravo na pun plan |

Uz to, predlog koji je „prerastao" svoj nivo više ne stoji na starom broju: predlog na nivou 2 se
podiže na 3 dok čeka odgovor, a laka nedelja koja već traje prelazi u odmor od tog dana — to je
baš slučaj iz dokumenta 13 §8: „laka nedelja nije vratila spremnost i koleno se javilo dva puta".

## 35. Nedelja procene (COM-59)

Planska nedelja 7 je do sada bila prazna: blok `assessment_1` je imao samo `meta`, a `today()` je za
svaku nedelju koja nije `TRAINING` vraćao `session: null`. Nije se dešavalo ništa — ni trening, ni
novi e1RM, ni novi Zone 2 prozor — a Blok 2 se oslanja na oba.

### 35.1 Nedelja postoji

Blok procene dobija sesije sa **istim id-jevima** kao Blok 1 (A, Z, B, R, C), pa raspored i
`dayMapping` rade nepromenjeni. Sadržaj je iz dokumenta 08 §6 i protokola iz dokumenta 05:

| Dan | Sadržaj |
| -- | -- |
| A | rampe squat i hinge (4 × 6, stop na RPE 7,5–8), telo i testovi pokreta idu kroz `POST /assessments` |
| Z | Zone 2 40 min + mobilnost |
| B | testovi relativne snage (pull-up, vis, L-sit, sklek), rampe bench i pull, aerobni test 20 min |
| R | mobilnost kao u Bloku 1 |
| C | Zone 2 30 min + lagan skill rad na RIR 3 |

Testovi relativne snage u sesiji B stoje u **SKILL** sekciji sa `skill_level` pravilom: Pravilo E
već tretira prvu seriju SKILL sekcije kao test (dokument 11 §8), pa ponovna procena kroz njega
ažurira nivoe lestvica bez ijedne nove grane. Lagan rad u subotu je zato u `CALISTHENICS` sekciji
sa pravilom `none` — da se nivo ne bi „testirao" drugi put u istoj nedelji.

### 35.2 Šta procena radi planu

Rampe nose `progression: none`, pa `decide` vraća DEFER i procena sama po sebi ne pomera nijednu
težinu. Posle sesije se, za fazu ASSESSMENT, iz upisanih serija izvlači ono što procena meri:

* **novi e1RM** iz najbolje serije na RPE ≥ 7 i ≤ 8 ponavljanja (dokument 05 §3.4) → `state.measured.e1rm`
* **nova težina na čekanju se briše** za tu vežbu: DEFER bi inače ostavio poslednju težinu rampe kao radnu težinu sledećeg bloka
* rampa koja nikad nije stigla do RPE 7 daje `poslednja težina × 0,90` (dokument 05 §4.2)
* **novi Zone 2 prozor** iz drifta aerobnog testa (dokument 05 §4.3: < 3,5% → +5, 3,5–5% → isto, > 5% → −5)

`parameterValues` ostaju zamrznuti namerno (COM-47); `state.measured` je noviji broj i razrešavač
mu daje prednost. **Zaštitna nedelja se ne ponavlja** (dokument 08 §6): kad težina dolazi iz ponovne
procene, koristi se pun `pct(r, cilj)` od prve nedelje bloka, jer targeti Bloka 2 već nose rampu
nazad ([6,5, 7,5] pa [7, 8]). Za referentnog atletu koji odradi rampu 90 kg × 6 na RPE 7,5 to je
e1RM 116 kg i prva nedelja Bloka 2 na `116 × pct(5; 6,5)` umesto na starih `103 × pct × 0,90`.

## 36. Stanje atlete naspram stanja plana (COM-67)

`AssignmentState` je opisivao i plan i telo. Tri polja — `pain`, `redFlags`, `skills` — nisu činjenice
plana: koleno je koleno koji god program radio, crvenu zastavicu skida samo lekar (dokument 09 §5), a
lestvica meri atletu. Sada žive u `athletes.state`, a modul `carry.ts` je šav:

* `withCarry(plan, atleta)` — spajanje pri čitanju, tri ključa postavljena bezuslovno
* `carryOf` / `planOf` — podela pri upisu
* `sameCarry` — preskakanje upisa koji ništa ne menja

Engine i dalje dobija jedan objekat, jer `decide()` i `resolveSession` traže težinu i oznaku bola na
istom mestu. Ništa u pravilima se nije promenilo; promenilo se odakle ta tri polja dolaze. Razlozi i
redosled dva compare-and-set-a: ADR 0014.

## 37. Šta ostaje

Makrociklus 2 (nedelje 13+) nije u seed-u, pa se ponavljanje podsetnika na proceni još ne vidi u
praksi. `ifClosed.remind` je jedina grana koja ne dira strukturu sesije; kad stigne ekran za zadatke
van sale, podsetnik ide tamo.
