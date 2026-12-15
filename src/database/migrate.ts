import fs from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";
import { pool } from "../config/database";
import { env } from "../config/env";
import { seedAdminIfEmpty } from "../services/adminAuth";
import { ensureNotificationSchema } from "../services/notifications";
import { ensureProofSchema } from "../services/paymentProof";
import { ensureStudioSettings } from "../services/studioSettings";

function mysqlSslOption() {
  if (!env.dbSsl.enabled) return undefined;
  return { rejectUnauthorized: env.dbSsl.rejectUnauthorized };
}

async function migrate(): Promise<void> {
  const connection = await mysql.createConnection({
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    multipleStatements: true,
    ssl: mysqlSslOption(),
  });

  await connection.query(
    `CREATE DATABASE IF NOT EXISTS \`${env.db.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  );
  await connection.query(`USE \`${env.db.database}\``);

  const schemaPath = path.join(__dirname, "schema.sql");
  const schema = fs.readFileSync(schemaPath, "utf8");
  await connection.query(schema);
  await connection.end();
  await seedAdminIfEmpty();
  await ensureNotificationSchema();
  await ensureStudioSettings();
  await ensureProofSchema();
  await pool.end();
  console.log(`Migrated ${env.db.database}`);
}

migrate().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
