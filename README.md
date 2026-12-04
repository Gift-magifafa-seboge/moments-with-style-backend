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

Admin routes are open until login is connected. The frontend does not send a token yet.

## Run

```powershell
copy .env.example .env
npm install
npm run migrate
npm run dev
```

`npm run migrate` creates `moments_with_style` and the published packages. It does not insert clients, bookings, or photographers.
