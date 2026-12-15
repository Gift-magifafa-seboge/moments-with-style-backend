import cors from "cors";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import { pingDatabase } from "./config/database";
import { env } from "./config/env";
import { HttpError } from "./http/errors";
import routes from "./routes";

const app = express();

app.disable("x-powered-by");
/** Trust one proxy hop (Vercel) so req.ip is the platform client IP. */
app.set("trust proxy", 1);
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  next();
});
app.use(
  cors({
    origin: env.corsOrigins,
  }),
);
app.use(express.json({ limit: "4mb" }));

app.get("/health", async (_req, res) => {
  try {
    const database = (await pingDatabase()) ? "connected" : "unreachable";
    res.json({ status: "ok", database });
  } catch {
    res.status(503).json({
      status: "degraded",
      database: "disconnected",
    });
  }
});

app.use("/api", routes);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ message: err.message });
    return;
  }
  console.error(err);
  res.status(500).json({ message: "Internal server error" });
});

export default app;
