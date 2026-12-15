import type { NextFunction, Request, Response } from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "../config/database";
import { HttpError } from "../http/errors";

type MemoryBucket = {
  count: number;
  resetAt: number;
};

const memoryBuckets = new Map<string, MemoryBucket>();
let schemaReady: Promise<void> | null = null;

/**
 * Prefer Express `req.ip` with `trust proxy` set (platform-provided client IP).
 * Do not trust the leftmost raw X-Forwarded-For value — clients can spoof it.
 */
function clientKey(req: Request): string {
  const ip = typeof req.ip === "string" ? req.ip.trim() : "";
  if (ip) return ip;
  return req.socket.remoteAddress || "unknown";
}

async function ensureRateLimitSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = pool
      .query(
        `CREATE TABLE IF NOT EXISTS rate_limit_buckets (
          bucket_key VARCHAR(191) PRIMARY KEY,
          hit_count INT NOT NULL,
          reset_at DATETIME NOT NULL
        )`,
      )
      .then(() => undefined)
      .catch((error) => {
        schemaReady = null;
        throw error;
      });
  }
  await schemaReady;
}

function mysqlDateTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

async function consumeSharedBucket(
  key: string,
  windowMs: number,
  max: number,
): Promise<{ limited: boolean; retrySec: number }> {
  await ensureRateLimitSchema();
  const now = Date.now();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query<RowDataPacket[]>(
      `SELECT hit_count AS hitCount, reset_at AS resetAt
       FROM rate_limit_buckets
       WHERE bucket_key = ?
       LIMIT 1
       FOR UPDATE`,
      [key],
    );
    const row = rows[0];
    const resetAtMs = row?.resetAt
      ? new Date(`${String(row.resetAt).replace(" ", "T")}Z`).getTime()
      : 0;

    if (!row || !resetAtMs || resetAtMs <= now) {
      await connection.query(
        `INSERT INTO rate_limit_buckets (bucket_key, hit_count, reset_at)
         VALUES (?, 1, ?)
         ON DUPLICATE KEY UPDATE hit_count = 1, reset_at = VALUES(reset_at)`,
        [key, mysqlDateTime(now + windowMs)],
      );
      await connection.commit();
      return { limited: false, retrySec: 0 };
    }

    const hitCount = Number(row.hitCount ?? 0);
    if (hitCount >= max) {
      await connection.commit();
      return {
        limited: true,
        retrySec: Math.max(1, Math.ceil((resetAtMs - now) / 1000)),
      };
    }

    await connection.query(
      `UPDATE rate_limit_buckets SET hit_count = hit_count + 1 WHERE bucket_key = ?`,
      [key],
    );
    await connection.commit();
    return { limited: false, retrySec: 0 };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function consumeMemoryBucket(
  key: string,
  windowMs: number,
  max: number,
): { limited: boolean; retrySec: number } {
  const now = Date.now();
  const current = memoryBuckets.get(key);
  if (!current || current.resetAt <= now) {
    memoryBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { limited: false, retrySec: 0 };
  }
  if (current.count >= max) {
    return {
      limited: true,
      retrySec: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
  }
  current.count += 1;
  return { limited: false, retrySec: 0 };
}

/**
 * Shared MySQL rate limiter with in-memory fallback if DB is unavailable.
 */
export function rateLimit(options: {
  name: string;
  windowMs: number;
  max: number;
  message?: string;
}) {
  const message =
    options.message ?? "Too many requests. Please wait a moment and try again.";

  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${options.name}:${clientKey(req)}`;

    void (async () => {
      try {
        let result: { limited: boolean; retrySec: number };
        try {
          result = await consumeSharedBucket(key, options.windowMs, options.max);
        } catch {
          result = consumeMemoryBucket(key, options.windowMs, options.max);
        }

        if (result.limited) {
          res.setHeader("Retry-After", String(result.retrySec));
          next(new HttpError(429, message));
          return;
        }
        next();
      } catch (error) {
        next(error);
      }
    })();
  };
}
