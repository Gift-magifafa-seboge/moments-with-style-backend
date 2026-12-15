import mysql from "mysql2/promise";
import { env } from "./env";

export const pool = mysql.createPool({
  host: env.db.host,
  port: env.db.port,
  user: env.db.user,
  password: env.db.password,
  database: env.db.database,
  waitForConnections: true,
  connectionLimit: 10,
  dateStrings: true,
  allowPublicKeyRetrieval: true,
  ...(env.dbSsl.enabled
    ? {
        ssl: {
          rejectUnauthorized: env.dbSsl.rejectUnauthorized,
        },
      }
    : {}),
});

export async function pingDatabase(): Promise<boolean> {
  const connection = await pool.getConnection();
  try {
    await connection.ping();
    return true;
  } finally {
    connection.release();
  }
}
