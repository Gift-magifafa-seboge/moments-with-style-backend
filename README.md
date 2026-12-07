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

The first migrate seeds one studio admin when the `admins` table is empty. Defaults, unless overridden in `.env`:

```text
email: admin@momentswithstyle.local
password: StudioAdmin123
```

## Run

```powershell
copy .env.example .env
npm install
npm run migrate
npm run dev
```

`npm run migrate` creates `moments_with_style`, the published packages, and the studio admin when none exists. It does not insert clients, bookings, or photographers.
