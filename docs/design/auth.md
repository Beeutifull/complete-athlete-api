# Auth V1: dizajn (COM-33)

Status: implementirano 2026-09-13, PR #11. Produžetak ADR 0007 (User ≠ Athlete, sopstveni auth).

## 1. Model

| Tabela | Uloga |
| -- | -- |
| `users` | nalog: `email` (jedinstven bez razlike velikih/malih slova), `password_hash` **opcion** (nalog samo sa Google/Apple prijavom nema lozinku) |
| `auth_identities` | jedan red po načinu prijave: `provider` (`password`, `google`, `apple`), `provider_user_id` (Google/Apple `sub`; za lozinku id korisnika), `email`, `email_verified`, `last_login_at`; `UNIQUE (provider, provider_user_id)` |
| `refresh_tokens` | jedan red po izdatom refresh tokenu: **samo sha256 hash**, `family_id`, `expires_at`, `used_at`, `replaced_by`, `revoked_at` |

Atleti se vezuju na `users.id`; nijedna tabela istorije ne zna kako se korisnik prijavio.

## 2. Tokeni

- **Access token**: JWT, HS256 sa jednim tajnim ključem (`JWT_SECRET`, ≥ 32 znaka), 15 min, `iss=complete-athlete-api`, `aud=complete-athlete-app`, `sub=userId`. Ne čuva se u bazi; istek je jedini način poništavanja, zato je kratak.
- **Refresh token**: 32 nasumična bajta, base64url, 30 dana. Baza čuva samo hash, pa krađa dumpa ne krade sesije.
- **Rotacija**: `/auth/refresh` izdaje novi par, stari red dobija `used_at` i `replaced_by`, sve u istoj `family_id`.
- **Detekcija ponovne upotrebe**: ako klijent pošalje token koji je već iskorišćen ili poništen, **cela porodica** se poništava. To hvata ukradeni refresh token: napadač i pravi klijent ne mogu obojica da nastave, jedan od njih pukne i korisnik se ponovo prijavljuje.
- `/auth/logout` poništava jedan token (idempotentno), `/auth/logout-all` sve tokene korisnika.

Zašto HS256 a ne asimetrični ključ: jedan servis izdaje i proverava tokene. Kad se pojavi drugi servis koji mora da proverava (npr. web za trenere), prelazak na EdDSA je promena u `tokens.ts` i jedna rotacija ključa.

## 3. Lozinke

argon2id (`@node-rs/argon2`, prebuild za Alpine), parametri OWASP minimum: 19 MiB memorije, 2 iteracije, 1 traka. Pravila: dužina 10–128 znakova, bez zahteva za vrstom znakova (NIST 800-63B). Prijava sa nepostojećim emailom proverava lozinku protiv fiksnog lažnog hash-a, pa traje isto kao prava, i vraća **istu** poruku kao pogrešna lozinka. Registracija sa zauzetim emailom vraća 409 i time otkriva da nalog postoji; za jednog korisnika prihvatljivo, zabeleženo.

## 4. Guard i autorizacija

- Zabranjeno podrazumevano: svaka ruta traži `Authorization: Bearer <access>` osim onih sa `config: { public: true }` (`/health`, `/auth/register|login|refresh|logout`) i `/docs*`.
- `request.user = { id }` posle provere; servisi dobijaju `userId`, nikad token.
- Vlasništvo: `athleteService.assertAccess(userId, athleteId)` baca 403 kad atlet pripada drugom korisniku, 404 kad ne postoji. Buduća tabela `coach_athletes` proširuje samo tu funkciju.
- Rate limit: 10/min po IP za `register` i `login`, 30/min za `refresh`, 300/min globalno. Iza Traefika je potrebno `TRUST_PROXY=true` da IP bude klijentov, ne proxy-jev.

## 5. Google i Apple (spremno, ruta dolazi sa mobilnom aplikacijom)

`authService.signInWithIdentity(provider, sub, email, emailVerified)`:
1. identitet postoji → taj korisnik;
2. ne postoji, email **verifikovan** kod providera i nalog sa tim emailom postoji → identitet se dodaje tom nalogu;
3. email neverifikovan a nalog sa tim emailom postoji → **409**, bez preuzimanja naloga;
4. inače nov nalog bez lozinke.

Ruta `POST /auth/oauth/{provider}` prima ID token, proverava ga protiv javnih ključeva providera (`jose` `createRemoteJWKSet`) i zove ovu funkciju. Apple prijava je obavezna na iOS-u ako postoji Google (smernica 4.8).

## 6. Šta nije u V1

Reset lozinke, verifikacija emaila, promena lozinke, 2FA, admin uloge. Nijedno ne traži promenu šeme.

## 7. Konfiguracija

| Env | Podrazumevano | Napomena |
| -- | -- | -- |
| `JWT_SECRET` | dev tajna (samo development/test) | obavezan u produkciji; `openssl rand -base64 48` |
| `JWT_ISSUER` | `complete-athlete-api` | |
| `ACCESS_TOKEN_TTL_SEC` | 900 | 60–3600 |
| `REFRESH_TOKEN_TTL_DAYS` | 30 | 1–365 |
| `TRUST_PROXY` | false | `true` iza Coolify/Traefika |
