import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "../config/database";
import { env } from "../config/env";
import { HttpError } from "../http/errors";
import { hashPassword, verifyPassword } from "./password";

export type AdminUser = {
  id: string;
  email: string;
  name: string;
};

type AdminRow = RowDataPacket & AdminUser & { passwordHash?: string };

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function readBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/** Create auth tables only — never seeds credentials. */
export async function ensureAuthSchema(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS admins (
      id CHAR(36) PRIMARY KEY,
      email VARCHAR(160) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      name VARCHAR(120) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS admin_sessions (
      id CHAR(36) PRIMARY KEY,
      admin_id CHAR(36) NOT NULL,
      token_hash CHAR(64) NOT NULL UNIQUE,
      expires_at DATETIME NOT NULL,
      revoked_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_admin_sessions_admin FOREIGN KEY (admin_id) REFERENCES admins(id)
    )
  `);
}

function assertStrongSeedPassword(password: string): void {
  if (password.length < 12) {
    throw new Error(
      "ADMIN_SEED_PASSWORD must be at least 12 characters when seeding an admin.",
    );
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    throw new Error(
      "ADMIN_SEED_PASSWORD must include letters and numbers when seeding an admin.",
    );
  }
  const blocked = new Set([
    "studioadmin123",
    "admin123",
    "password",
    "password123",
    "changeme",
  ]);
  if (blocked.has(password.toLowerCase())) {
    throw new Error(
      "ADMIN_SEED_PASSWORD is too weak. Set a unique strong password in the environment.",
    );
  }
}

/**
 * Seed the first admin only when the table is empty.
 * Requires an explicit strong ADMIN_SEED_PASSWORD — never called from login.
 */
export async function seedAdminIfEmpty(): Promise<boolean> {
  await ensureAuthSchema();
  const [rows] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) AS total FROM admins");
  if (Number(rows[0]?.total ?? 0) > 0) return false;

  const password = env.auth.seedPassword;
  if (!password) {
    throw new Error(
      "No studio admin exists and ADMIN_SEED_PASSWORD is not set. Set a strong ADMIN_SEED_PASSWORD, then run migrate/seed.",
    );
  }
  assertStrongSeedPassword(password);

  await pool.query(
    "INSERT INTO admins (id, email, password_hash, name) VALUES (?, ?, ?, ?)",
    [randomUUID(), env.auth.seedEmail, await hashPassword(password), env.auth.seedName],
  );
  console.log(`Seeded studio admin ${env.auth.seedEmail}`);
  return true;
}

export async function loginAdmin(email: string, password: string): Promise<{
  token: string;
  expiresIn: number;
  user: AdminUser;
}> {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !password) {
    throw new HttpError(400, "Email and password are required");
  }

  await ensureAuthSchema();

  const [rows] = await pool.query<AdminRow[]>(
    "SELECT id, email, name, password_hash AS passwordHash FROM admins WHERE email = ? LIMIT 1",
    [normalized],
  );
  const admin = rows[0];
  const passwordOk = admin
    ? await verifyPassword(password, String(admin.passwordHash ?? ""))
    : false;
  if (!admin || !passwordOk) {
    throw new HttpError(401, "Invalid email or password");
  }

  const token = randomBytes(32).toString("hex");
  const expiresIn = env.auth.tokenTtlSeconds;
  await pool.query(
    `INSERT INTO admin_sessions (id, admin_id, token_hash, expires_at)
     VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND))`,
    [randomUUID(), admin.id, tokenHash(token), expiresIn],
  );

  return {
    token,
    expiresIn,
    user: { id: admin.id, email: admin.email, name: admin.name },
  };
}

export async function adminFromToken(token: string | null): Promise<AdminUser | null> {
  if (!token) return null;
  const [rows] = await pool.query<AdminRow[]>(
    `SELECT a.id, a.email, a.name
     FROM admin_sessions s
     JOIN admins a ON a.id = s.admin_id
     WHERE s.token_hash = ?
       AND s.revoked_at IS NULL
       AND s.expires_at > UTC_TIMESTAMP()
     LIMIT 1`,
    [tokenHash(token)],
  );
  const admin = rows[0];
  if (!admin) return null;
  return { id: admin.id, email: admin.email, name: admin.name };
}

export async function logoutAdmin(token: string | null): Promise<void> {
  if (!token) throw new HttpError(401, "Sign in required");
  const [result] = await pool.query<ResultSetHeader>(
    `UPDATE admin_sessions
     SET revoked_at = UTC_TIMESTAMP()
     WHERE token_hash = ? AND revoked_at IS NULL`,
    [tokenHash(token)],
  );
  if (result.affectedRows === 0) throw new HttpError(401, "Sign in required");
}
