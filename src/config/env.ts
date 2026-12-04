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
  corsOrigin: process.env.CORS_ORIGIN?.trim() || "http://localhost:3000",
  db: {
    host: required("DB_HOST", "localhost"),
    port: Number(process.env.DB_PORT ?? 3306),
    user: required("DB_USER", "root"),
    password: process.env.DB_PASSWORD ?? "",
    database: required("DB_NAME", "moments_with_style"),
  },
  brevo: {
    apiKey: process.env.BREVO_API_KEY?.trim() || "",
    from: process.env.SMTP_FROM?.trim() || "",
    replyTo: process.env.SMTP_REPLY_TO?.trim() || "",
    senderName: process.env.SMTP_FROM_NAME?.trim() || "Moments With Style",
  },
  bank: {
    name: process.env.BANK_NAME?.trim() || "",
    accountName: process.env.BANK_ACCOUNT_NAME?.trim() || "",
    accountNumber: process.env.BANK_ACCOUNT_NUMBER?.trim() || "",
    branchCode: process.env.BANK_BRANCH_CODE?.trim() || "",
    accountType: process.env.BANK_ACCOUNT_TYPE?.trim() || "",
  },
};
