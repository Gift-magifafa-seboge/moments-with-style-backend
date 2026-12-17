import dotenv from "dotenv";

dotenv.config();

function required(name: string, fallback?: string): string {
  const value = process.env[name]?.trim() || fallback;
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

export const env = {
  port: Number(process.env.PORT ?? 3001),
  corsOrigins: Array.from(
    new Set(
      [
        ...(process.env.CORS_ORIGIN || "http://localhost:3000")
          .split(",")
          .map((origin) => origin.trim())
          .filter(Boolean),
        "https://moments-with-style-frontend.vercel.app",
        "https://momentswithstylesanou.co.za",
        "https://www.momentswithstylesanou.co.za",
      ],
    ),
  ),
  /** Public website origin used in customer emails (proof upload links). */
  publicSiteUrl: (
    process.env.PUBLIC_SITE_URL?.trim() ||
    "https://momentswithstylesanou.co.za"
  ).replace(/\/$/, ""),
  db: {
    host: required("DB_HOST", "localhost"),
    port: Number(process.env.DB_PORT ?? 3306),
    user: required("DB_USER", "root"),
    password: process.env.DB_PASSWORD ?? "",
    database: required("DB_NAME", "moments_with_style"),
  },
  studio: {
    inbox: process.env.STUDIO_INBOX_EMAIL?.trim() || process.env.SMTP_REPLY_TO?.trim() || process.env.SMTP_FROM?.trim() || "",
  },
  brevo: {
    apiKey: process.env.BREVO_API_KEY?.trim() || "",
    from: process.env.SMTP_FROM?.trim() || "",
    replyTo: process.env.SMTP_REPLY_TO?.trim() || "",
    senderName: process.env.SMTP_FROM_NAME?.trim() || "Moments With Style",
  },
  auth: {
    tokenTtlSeconds: Math.max(60, Number(process.env.AUTH_TOKEN_TTL_HOURS ?? 12) * 60 * 60),
    seedEmail: (process.env.ADMIN_SEED_EMAIL?.trim() || "admin@momentswithstylesanou.co.za").toLowerCase(),
    seedName: process.env.ADMIN_SEED_NAME?.trim() || "Studio Admin",
    /** Empty by default — seeding requires an explicit strong ADMIN_SEED_PASSWORD. */
    seedPassword: process.env.ADMIN_SEED_PASSWORD?.trim() || "",
  },
  dbSsl: {
    enabled: process.env.DB_SSL !== "0",
    /**
     * Railway’s MySQL cert chain is not trusted by Node by default.
     * Strict verification is opt-in: DB_SSL_REJECT_UNAUTHORIZED=1
     */
    rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === "1",
  },
  bank: {
    name: process.env.BANK_NAME?.trim() || "Capitec Bank",
    accountName: process.env.BANK_ACCOUNT_NAME?.trim() || "Ms Makweng",
    accountNumber: process.env.BANK_ACCOUNT_NUMBER?.trim() || "1515227330",
    branchCode: process.env.BANK_BRANCH_CODE?.trim() || "470010",
    accountType: process.env.BANK_ACCOUNT_TYPE?.trim() || "Savings",
  },
};
