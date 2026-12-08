import app from "./app";
import { env } from "./config/env";
import { ensureAuthSchema } from "./services/adminAuth";
import { ensureNotificationSchema } from "./services/notifications";
import { ensureStudioSettings } from "./services/studioSettings";

Promise.all([ensureAuthSchema(), ensureNotificationSchema(), ensureStudioSettings()])
  .catch((error: unknown) => {
    console.error("Could not prepare admin sign-in:", error);
  })
  .finally(() => {
    app.listen(env.port, () => {
      console.log(`Moments With Style API listening on http://localhost:${env.port}`);
    });
  });
