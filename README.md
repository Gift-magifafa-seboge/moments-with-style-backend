# Moments With Style API

Node.js, TypeScript, Express, and MySQL. Routes are mounted at `/api` so the frontend can use:

```text
NEXT_PUBLIC_API_BASE_URL=http://localhost:3001/api
```

## Layout

- `src/server.ts` starts the process
- `src/app.ts` configures CORS and JSON
- `src/routes/index.ts` lists every path the frontend calls
- `src/services` holds the database queries
- `src/database/schema.sql` is the studio schema
- `src/studio/rules.ts` holds hours, timezone, buffer, and the 50% deposit

`POST /api/bookings` and the availability routes stay public. `/api/admin/*` and `/api/dashboard/*` require `Authorization: Bearer <token>` from `POST /api/auth/login`.

The first migrate seeds one studio admin **only when** `admins` is empty **and** a strong `ADMIN_SEED_PASSWORD` is set in `.env` (min 12 chars, letters + numbers). Login never auto-seeds credentials.

```text
ADMIN_SEED_EMAIL=admin@momentswithstylesanou.co.za
ADMIN_SEED_PASSWORD=<your-strong-password>
```

Railway MySQL uses a certificate Node does not trust by default, so TLS verification stays off unless `DB_SSL_REJECT_UNAUTHORIZED=1`. Turning verification on without a trusted cert disconnects the API and time slots return an error.

## Run

```powershell
copy .env.example .env
npm install
npm run migrate
npm run dev
```

`npm run migrate` creates `moments_with_style`, the published packages, and the studio admin when none exists (and seed password is set). It does not insert clients, bookings, or photographers.
