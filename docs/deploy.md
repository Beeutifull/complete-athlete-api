# Deploy: Coolify na Hetzneru (ADR 0009)

Jedan Dockerfile, dve Coolify aplikacije: **staging** prati `main`, **production** prati git tagove `v*` (COM-37).
CI (GitHub Actions) gradi isti image na svakom PR-u i proverava da `/health` vraća sha tog komita, pa Coolify
nikad ne gradi nešto što CI nije već izgradio.

## Šta radi kod, šta radi Coolify

| Korak | Ko | Gde je definisano |
| -- | -- | -- |
| lint, typecheck, test, seed:validate, docker build + smoke `/health` | GitHub Actions | `.github/workflows/ci.yml` |
| merge u `main` → webhook → `docker build` → **migracije pri startu** → zamena kontejnera | Coolify | aplikacija `api-staging`, `apps/api/src/index.ts` |
| tag `v*` → isto za production | Coolify | aplikacija `api-production` (COM-37) |
| `/health` sa `gitSha` iz build arg-a | kod | `apps/api/src/server.ts`, `Dockerfile` (`SOURCE_COMMIT` → `GIT_SHA`) |

## Staging aplikacija u Coolify-u (jednokratno)

1. **Projekat** → *Add Resource* → *Application* → *Private repository (GitHub App)*. Ako GitHub App nije povezan sa
   nalogom `Beeutifull`, prvo *Sources* → *GitHub App* → instaliraj samo na repo `complete-athlete-api`.
2. Repo `Beeutifull/complete-athlete-api`, grana **`main`**, *Build Pack* = **Dockerfile**.
3. *General*: ime `api-staging`; *Dockerfile Location* `/Dockerfile`; *Ports Exposes* `3000`.
4. *Domains*: `https://api-staging.<domen>`. Coolify sam izdaje Let's Encrypt sertifikat kad DNS pokazuje na server.
5. *Health Check*: uključi; *Path* `/health`, *Port* `3000`, *Interval* 30 s. Coolify prebacuje saobraćaj na novi
   kontejner tek kad ovo prođe (zero-downtime).
6. **Baza**: u istom projektu *Add Resource* → *Database* → **PostgreSQL 18**. Coolify da interni URL oblika
   `postgres://postgres:<lozinka>@<ime-servisa>:5432/postgres`. Napravi bazu `complete_athlete` (Coolify terminal:
   `createdb -U postgres complete_athlete`) ili koristi `postgres` bazu; bitno je da `DATABASE_URL` pokazuje na nju.
7. *Environment Variables* aplikacije: `DATABASE_URL` (runtime, **ne** build variable), `NODE_ENV=production`,
   `JWT_SECRET` (`openssl rand -base64 48`, nikad isti na stagingu i produkciji), `TRUST_PROXY=true`.
   `PORT` i `HOST` su u image-u. Bez `DATABASE_URL` u produkciji proces odbija start sa jasnom porukom.
8. Posle prvog uspešnog deploya, jednom: Coolify → aplikacija → *Terminal* → `node dist/cli/seed-load.js`.
   Upisuje biblioteku, lestvice i plan; drugi put ne menja ništa (ADR 0010: seed je komanda, ne deploy korak).
9. *Webhooks* / *Auto Deploy*: uključeno (podrazumevano za GitHub App source). Svaki push u `main` pokreće deploy.
10. Prvi deploy: *Deploy* dugme. Log mora da završi sa `Container started` i zelenim health checkom.

`SOURCE_COMMIT` Coolify prosleđuje kao build arg pri Dockerfile buildu; Dockerfile ga upisuje u `GIT_SHA`, pa
`/health` vraća sha komita koji radi. Ako vidiš `"gitSha":"dev"`, build arg nije stigao: u *Build Variables*
dodaj `SOURCE_COMMIT` ručno ili proveri verziju Coolify-a.

## Backup

Noćni backup Postgres servisa na Hetzner Object Storage i restore proba: [runbooks/backup-restore.md](runbooks/backup-restore.md).
Baza ne prima podatke iz treninga dok restore nije jednom odrađen (COM-36).

## DNS

Jedan `A` zapis: `api-staging.<domen>` → IPv4 Hetzner servera (i `AAAA` ako server ima IPv6). Ništa drugo;
Coolify-ev Traefik prima 80/443 i rutira po hostu.

## Provera posle merge-a

```sh
curl -s https://api-staging.<domen>/health | jq
# očekivano: {"status":"ok",...,"gitSha":"<sha komita u main>","database":"ok","migrations":{"applied":N,...}}
git rev-parse origin/main   # mora da se poklapa sa gitSha
open https://api-staging.<domen>/docs   # OpenAPI dokumentacija iz zod šema
```

## Lokalno isto što i server

```sh
docker build --build-arg GIT_SHA=$(git rev-parse --short HEAD) -t complete-athlete-api:local .
docker run --rm -p 3000:3000 complete-athlete-api:local
curl -s localhost:3000/health
```

## Kad nešto ne radi

| Simptom | Prvo proveri |
| -- | -- |
| Coolify build pada na `pnpm install --frozen-lockfile` | lockfile nije ažuriran u PR-u; CI bi to već uhvatio |
| Kontejner starta pa umre | `docker logs` u Coolify-u; `PORT` mora biti 3000 ili promeni *Ports Exposes*; `migration failed` u logu = baza nedostupna ili loš `DATABASE_URL` (proces namerno izlazi, stari kontejner ostaje) |
| `/health` vraća 503 i `"database":"error"` | baza pala ili mreža između servisa; Coolify health check tada ne prebacuje saobraćaj |
| Health check crven, `/health` radi ručno | *Health Check Path* / *Port* u Coolify-u ne odgovaraju |
| `gitSha: dev` na stagingu | build arg `SOURCE_COMMIT` nije prosleđen (vidi gore) |
| Start pada sa `JWT_SECRET is required` | dodaj `JWT_SECRET` u env aplikacije (runtime) |
| Rate limit blokira sve korisnike zajedno | `TRUST_PROXY=true` nedostaje, svi zahtevi dolaze sa IP-ja Traefika |
| Sertifikat ne izlazi | DNS još ne pokazuje na server ili port 80 nije otvoren ka Traefiku |
