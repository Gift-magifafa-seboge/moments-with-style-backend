import app from "./app";
import { env } from "./config/env";

// Vercel imports the app. Local `npm run dev` must open a port.
if (!process.env.VERCEL) {
  app.listen(env.port, () => {
    console.log(`Moments With Style API listening on port ${env.port}`);
  });
}

export default app;
