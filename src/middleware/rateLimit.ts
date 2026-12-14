import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../http/errors";

type Bucket = {
  count: number;
  resetAt: number;
};

const buckets = new Map<string, Bucket>();

function clientKey(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0]?.trim() || req.ip || "unknown";
  }
  if (Array.isArray(forwarded) && forwarded[0]) {
    return forwarded[0].split(",")[0]?.trim() || req.ip || "unknown";
  }
  return req.ip || req.socket.remoteAddress || "unknown";
}

function prune(now: number) {
  if (buckets.size < 2_000) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

/**
 * Simple in-memory sliding window limiter.
 * Good enough on a warm instance; serverless cold instances reset the map.
 */
export function rateLimit(options: {
  name: string;
  windowMs: number;
  max: number;
  message?: string;
}) {
  const message =
    options.message ?? "Too many requests. Please wait a moment and try again.";

  return (req: Request, _res: Response, next: NextFunction) => {
    const now = Date.now();
    prune(now);
    const key = `${options.name}:${clientKey(req)}`;
    const current = buckets.get(key);

    if (!current || current.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (current.count >= options.max) {
      const retrySec = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
      _res.setHeader("Retry-After", String(retrySec));
      next(new HttpError(429, message));
      return;
    }

    current.count += 1;
    next();
  };
}
