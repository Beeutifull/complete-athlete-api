# Runbook: backup i restore Postgresa (COM-36)

Pravilo: **backup koji nije restore-ovan nije backup.** Ovaj runbook se izvrši jednom dok ništa ne gori
(pre nego što baza primi prvi pravi trening), i posle svakog većeg upgrade-a Postgresa. CI izvršava istu
mehaniku (`scripts/db/restore-drill.sh`) na svakom PR-u nad svežom bazom, pa komande ne mogu tiho da zastare.

## 1. Šta se čuva i gde

| Šta | Kako | Gde | Zadržavanje |
| -- | -- | -- | -- |
| cela baza `complete_athlete` (šema `public` + `drizzle` ledger migracija) | Coolify *Scheduled Backup* na Postgres servisu, `pg_dump` custom format | Hetzner Object Storage (S3 API), privatan bucket | 30 dana |
| šema i seed sadržaj | git (migracije u `apps/api/drizzle`, YAML u `seed/`) | GitHub | zauvek |

Istorija treninga postoji **samo** u bazi. Sve ostalo se rekonstruiše iz repoa (`seed:load`).

## 2. Podešavanje u Coolify-u (jednokratno, vlasnik servera)

1. **Hetzner Cloud Console** → *Object Storage* → *Create Bucket*: ime `complete-athlete-backups`, lokacija ista kao
   server (npr. `fsn1`), **Private**. Zatim *Manage credentials* → napravi par ključeva samo za taj bucket.
   Endpoint je oblika `https://fsn1.your-objectstorage.com` (bez imena bucketa).
2. **Coolify** → *Settings* → *S3 Storages* → *Add*: ime `hetzner-backups`, endpoint iz tačke 1, bucket, region
   `fsn1` (ili lokacija), access key + secret. *Validate connection* mora proći.
3. Coolify → projekat → Postgres servis → **Backups** → *Add*: frequency `0 3 * * *` (03:00 svake noći), *Backup to S3*
   = `hetzner-backups`, *Databases to backup* = `complete_athlete`, *Number of backups to keep locally* = 3,
   *Retention (S3)* = 30 dana. Sačuvaj i pritisni **Backup now**: mora se pojaviti fajl u bucketu.
4. **Notifikacije**: Coolify → *Settings* → *Notifications* → Telegram ili email → uključi *Backup success* i
   *Backup failure*. Alarm za "backup nije napravljen 48 h" Coolify nema; rešava ga COM-46 (spoljna provera koja
   očekuje dnevni ping posle backupa ili proverava datum poslednjeg objekta u bucketu).

Enkripcija: Hetzner Object Storage enkriptuje podatke u mirovanju na svojoj strani; bucket je privatan i ključevi
važe samo za njega. Coolify dump nije dodatno enkriptovan na klijentu. Ako to zatreba (deljenje bucketa, drugi
korisnici), zamena je sopstveni cron sa `age` enkripcijom pre upload-a; za jednog korisnika nije vredno složenosti.

## 3. Restore proba (uradi jednom, zapiši vreme)

Cilj: dokazati da iz fajla u bucketu nastaje baza sa istim brojem redova i da API na njoj vraća `database: ok`.

```sh
# 1) preuzmi poslednji dump iz bucketa (Coolify → Backups → Download, ili s3 klijent)
#    fajl je pg_dump custom format (.dmp / .dump)
# 2) pokreni probu nad tim fajlom, lokalno, sa API image-om iste verzije kao na serveru
docker build -t complete-athlete-api:drill .
docker network create drill
DUMP_FILE=./complete_athlete-2026-09-14.dump NETWORK=drill API_IMAGE=complete-athlete-api:drill \
  scripts/db/restore-drill.sh
docker network rm drill
```

Šta skripta radi: podigne prazan Postgres 18 → `pg_restore` → prebroji redove po tabeli → proveri da ledger migracija
postoji → podigne API nad kopijom i traži `database: ok` → pokrene `seed:load` koji **ne sme ništa da promeni**
(dokaz da su biblioteka, lestvice i plan u kopiji identični repou).

Zapiši u komentar tiketa COM-36: datum, veličinu dumpa, trajanje, brojeve redova. To je referenca za sledeću probu.

## 4. Restore za stvarno (kad zagori)

Prepostavka: staging ili production Postgres servis je izgubljen ili oštećen.

1. **Zaustavi API** (Coolify → aplikacija → *Stop*) da ne piše u bazu koju vraćaš.
2. Napravi **novi** Postgres 18 servis u Coolify-u (ne restore preko oštećenog; stari zadrži za forenziku).
3. U terminalu novog servisa (Coolify → servis → *Terminal*):
   ```sh
   createdb -U postgres complete_athlete
   # prenesi dump u kontejner (Coolify: Backups → Restore na servisu radi isto automatski)
   pg_restore --username=postgres --dbname=complete_athlete --no-owner --no-privileges --exit-on-error /tmp/backup.dump
   psql -U postgres -d complete_athlete -c "select count(*) from drizzle.__drizzle_migrations"   # mora biti ≥ 1
   ```
   Coolify nudi i *Restore* dugme na listi backupa koje radi isti `pg_restore`; koristi ga kad servis postoji.
4. Aplikaciji promeni `DATABASE_URL` na novi servis → *Redeploy*. Start će proći kroz `migrate()`: ako je dump
   stariji od koda, nedostajuće migracije se primene tada (zato ledger mora biti u dumpu).
5. Proveri `curl https://api-staging.<domen>/health` → `database: ok`, `migrations.applied` isti kao pre.
6. Uporedi brojeve redova sa poslednjom zabeleženom probom; razlika je ono što je izgubljeno između backupa i pada
   (najviše 24 h treninga). Korisnik to unosi ručno iz beleški.
7. Tek onda: stari servis obriši, novi preimenuj, uključi backup na novom servisu (tačka 2.3).

## 5. Šta ne raditi

- Ne restore-ovati **preko** postojeće baze koja ima svežije podatke od dumpa; prvo dump te baze.
- Ne raditi `pg_dump` sa novijeg Postgresa i restore na stariji major; obrnuto je u redu.
- Ne testirati restore na production servisu. Uvek nov servis ili lokalni kontejner.
- Ne isključivati `--exit-on-error`: tih delimični restore je gori od neuspelog.
