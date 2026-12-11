import cors from "cors";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import { pingDatabase } from "./config/database";
import { env } from "./config/env";
import { HttpError } from "./http/errors";
import routes from "./routes";

const app = express();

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
  } catch (error) {
    res.status(503).json({
      status: "degraded",
      database: "disconnected",
      error: error instanceof Error ? error.message : "Unknown database error",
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
