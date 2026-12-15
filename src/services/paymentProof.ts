import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2";
import { pool } from "../config/database";
import { HttpError } from "../http/errors";
import { sendEmail } from "./mailer";
import { recordOutboundNotification } from "./notifications";
import { notifyStudioInbox, studioDashboardUrl } from "./studioAlerts";
import { getStudioSettings } from "./studioSettings";

function formatZar(amount: number): string {
  return `R${amount.toLocaleString("en-ZA")}`;
}

const MAX_PROOF_BYTES = 2 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "application/pdf"]);

export function newUploadToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("hex");
  return { token, hash: createHash("sha256").update(token).digest("hex") };
}

export function mysqlDateTime(date: Date): string {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

async function columnExists(table: string, column: string): Promise<boolean> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT 1 AS ok FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column],
  );
  return Boolean(rows[0]);
}

export async function ensureProofSchema(): Promise<void> {
  const [statusRows] = await pool.query<RowDataPacket[]>(
    `SELECT COLUMN_TYPE AS columnType FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'status'`,
  );
  const columnType = String(statusRows[0]?.columnType ?? "");
  if (columnType && !columnType.includes("expired")) {
    await pool.query(
      `ALTER TABLE bookings MODIFY status ENUM(
        'pending_approval',
        'awaiting_deposit',
        'confirmed',
        'cancelled',
        'rejected',
        'completed',
        'expired'
      ) NOT NULL DEFAULT 'pending_approval'`,
    );
  }
  if (!(await columnExists("bookings", "wants_makeup"))) {
    await pool.query(
      "ALTER TABLE bookings ADD wants_makeup TINYINT(1) NOT NULL DEFAULT 0",
    );
  }
  if (!(await columnExists("bookings", "wants_balloons"))) {
    await pool.query(
      "ALTER TABLE bookings ADD wants_balloons TINYINT(1) NOT NULL DEFAULT 0",
    );
  }
  if (!(await columnExists("payments", "proof_due_at"))) {
    await pool.query("ALTER TABLE payments ADD proof_due_at DATETIME NULL");
  }
  if (!(await columnExists("payments", "upload_token_hash"))) {
    await pool.query("ALTER TABLE payments ADD upload_token_hash CHAR(64) NULL");
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS payment_proofs (
      id CHAR(36) PRIMARY KEY,
      payment_id CHAR(36) NOT NULL UNIQUE,
      file_name VARCHAR(200) NOT NULL,
      mime_type VARCHAR(80) NOT NULL,
      size_bytes INT NOT NULL,
      file_data MEDIUMBLOB NOT NULL,
      uploaded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_proofs_payment FOREIGN KEY (payment_id) REFERENCES payments(id)
    )
  `);
}

type ExpirableHold = RowDataPacket & {
  id: string;
  reference: string;
  depositAmount: number;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
};

async function notifyHoldExpired(row: ExpirableHold, studioName: string): Promise<void> {
  const subject = `Booking ${row.reference} did not go through`;
  const text = [
    `Hello ${row.customerName},`,
    "",
    "Your booking did not go through. The 15-minute window to upload proof of payment ended without a deposit proof, so this time has been released.",
    "",
    `Reference: ${row.reference}`,
    `Deposit that was due: ${formatZar(Number(row.depositAmount))}`,
    "",
    "You are welcome to start a new booking on our website when you are ready.",
    "",
    studioName,
  ].join("\n");

  try {
    await sendEmail({
      to: row.customerEmail,
      toName: row.customerName,
      subject,
      text,
    });
    await recordOutboundNotification({
      bookingId: row.id,
      title: "Booking expired email sent",
      message: `Expiry email sent to ${row.customerEmail} for ${row.reference}.`,
      type: "booking_expired",
      category: "booking",
      channel: "email",
      recipientName: row.customerName,
      recipientEmail: row.customerEmail,
      recipientPhone: row.customerPhone,
      subject,
      outboundBody: text,
      sent: true,
      error: null,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unknown email error";
    await recordOutboundNotification({
      bookingId: row.id,
      title: "Booking expired email failed",
      message: `Expiry email could not be sent. ${reason}`,
      type: "booking_expired",
      category: "booking",
      channel: "email",
      recipientName: row.customerName,
      recipientEmail: row.customerEmail,
      recipientPhone: row.customerPhone,
      subject,
      outboundBody: text,
      sent: false,
      error: reason,
    });
  }
}

export async function expireUnpaidHolds(): Promise<number> {
  await ensureProofSchema();
  const [rows] = await pool.query<ExpirableHold[]>(
    `SELECT b.id, b.reference, b.deposit_amount AS depositAmount,
            c.full_name AS customerName, c.email AS customerEmail, c.phone AS customerPhone
     FROM bookings b
     JOIN clients c ON c.id = b.client_id
     JOIN payments p ON p.booking_id = b.id AND p.payment_type = 'deposit'
     LEFT JOIN payment_proofs pp ON pp.payment_id = p.id
     WHERE b.status = 'pending_approval'
       AND p.proof_due_at IS NOT NULL
       AND p.proof_due_at < UTC_TIMESTAMP()
       AND pp.id IS NULL`,
  );
  if (!rows.length) return 0;

  const ids = rows.map((row) => row.id);
  await pool.query(`UPDATE bookings SET status = 'expired' WHERE id IN (?)`, [ids]);
  await pool.query(
    `UPDATE payments
     SET record_status = 'rejected'
     WHERE booking_id IN (?)
       AND payment_type = 'deposit'
       AND record_status = 'pending'`,
    [ids],
  );

  const settings = await getStudioSettings();
  for (const row of rows) {
    await pool.query(
      "INSERT INTO booking_activity (id, booking_id, label) VALUES (?, ?, ?)",
      [randomUUID(), row.id, "Booking expired — deposit proof not uploaded in time"],
    );
    await notifyHoldExpired(row, settings.studioName);
  }
  return rows.length;
}

export async function releaseExpiredHold(input: {
  reference: string;
  token: string;
}): Promise<{ ok: true; expired: boolean; message: string }> {
  await ensureProofSchema();
  const token = input.token.trim();
  if (!token) throw new HttpError(400, "Upload token is required");
  const hash = createHash("sha256").update(token).digest("hex");

  const [rows] = await pool.query<
    (ExpirableHold & {
      status: string;
      tokenHash: string | null;
      proofDueAt: string | null;
      proofId: string | null;
    })[]
  >(
    `SELECT b.id, b.reference, b.status, b.deposit_amount AS depositAmount,
            c.full_name AS customerName, c.email AS customerEmail, c.phone AS customerPhone,
            p.proof_due_at AS proofDueAt, p.upload_token_hash AS tokenHash, pp.id AS proofId
     FROM bookings b
     JOIN clients c ON c.id = b.client_id
     JOIN payments p ON p.booking_id = b.id AND p.payment_type = 'deposit'
     LEFT JOIN payment_proofs pp ON pp.payment_id = p.id
     WHERE b.reference = ?
     LIMIT 1`,
    [input.reference],
  );
  const row = rows[0];
  if (!row || row.tokenHash !== hash) {
    throw new HttpError(403, "This upload link is not valid.");
  }
  if (row.proofId) {
    return {
      ok: true,
      expired: false,
      message: "Proof of payment is already uploaded.",
    };
  }
  if (row.status === "expired" || row.status === "rejected" || row.status === "cancelled") {
    return {
      ok: true,
      expired: true,
      message: "This booking did not go through. The time has been released.",
    };
  }

  const due = row.proofDueAt
    ? new Date(`${String(row.proofDueAt).replace(" ", "T")}Z`)
    : null;
  if (!due || Number.isNaN(due.getTime()) || due.getTime() > Date.now()) {
    await expireUnpaidHolds();
    return {
      ok: true,
      expired: false,
      message: "The upload window is still open.",
    };
  }

  await pool.query("UPDATE bookings SET status = 'expired' WHERE id = ? AND status = 'pending_approval'", [
    row.id,
  ]);
  await pool.query(
    `UPDATE payments
     SET record_status = 'rejected'
     WHERE booking_id = ? AND payment_type = 'deposit' AND record_status = 'pending'`,
    [row.id],
  );
  await pool.query(
    "INSERT INTO booking_activity (id, booking_id, label) VALUES (?, ?, ?)",
    [randomUUID(), row.id, "Booking expired — deposit proof not uploaded in time"],
  );
  const settings = await getStudioSettings();
  await notifyHoldExpired(row, settings.studioName);

  return {
    ok: true,
    expired: true,
    message: "This booking did not go through. The time has been released.",
  };
}

type ProofRow = RowDataPacket & {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  uploaded_at: string;
  file_data?: Buffer;
};

export async function proofSummary(bookingId: string): Promise<{
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
} | null> {
  await ensureProofSchema();
  const [rows] = await pool.query<ProofRow[]>(
    `SELECT pp.file_name, pp.mime_type, pp.size_bytes, pp.uploaded_at
     FROM payment_proofs pp
     JOIN payments p ON p.id = pp.payment_id
     WHERE p.booking_id = ?
     LIMIT 1`,
    [bookingId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    fileName: String(row.file_name),
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes),
    uploadedAt: String(row.uploaded_at),
  };
}

export async function readProofFile(bookingId: string): Promise<{
  fileName: string;
  mimeType: string;
  data: Buffer;
}> {
  await ensureProofSchema();
  const [rows] = await pool.query<ProofRow[]>(
    `SELECT pp.file_name, pp.mime_type, pp.file_data
     FROM payment_proofs pp
     JOIN payments p ON p.id = pp.payment_id
     WHERE p.booking_id = ?
     LIMIT 1`,
    [bookingId],
  );
  const row = rows[0];
  if (!row?.file_data) throw new HttpError(404, "No proof of payment has been uploaded.");
  return {
    fileName: String(row.file_name),
    mimeType: String(row.mime_type),
    data: row.file_data,
  };
}

export async function savePaymentProof(input: {
  reference: string;
  token: string;
  fileName: string;
  mimeType: string;
  dataBase64: string;
}): Promise<{ ok: true; message: string }> {
  await ensureProofSchema();
  await expireUnpaidHolds();
  const token = input.token.trim();
  if (!token) throw new HttpError(400, "Upload token is required");
  if (!ALLOWED_MIME.has(input.mimeType)) {
    throw new HttpError(400, "Upload a JPEG, PNG, or PDF.");
  }
  const data = Buffer.from(input.dataBase64, "base64");
  if (!data.length || data.length > MAX_PROOF_BYTES) {
    throw new HttpError(400, "The proof must be a file under 2 MB.");
  }
  const hash = createHash("sha256").update(token).digest("hex");
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT p.id AS paymentId, p.proof_due_at AS proofDueAt, p.upload_token_hash AS tokenHash,
            b.id AS bookingId, b.reference, b.status, b.deposit_amount AS depositAmount,
            c.full_name AS customerName, c.email AS customerEmail, c.phone AS customerPhone,
            pp.id AS proofId
     FROM payments p
     JOIN bookings b ON b.id = p.booking_id
     JOIN clients c ON c.id = b.client_id
     LEFT JOIN payment_proofs pp ON pp.payment_id = p.id
     WHERE b.reference = ? AND p.payment_type = 'deposit'
     LIMIT 1`,
    [input.reference],
  );
  const row = rows[0];
  if (!row || row.tokenHash !== hash) {
    throw new HttpError(403, "This upload link is not valid.");
  }
  if (row.proofId) throw new HttpError(409, "Proof of payment is already uploaded.");
  if (row.status === "expired") {
    throw new HttpError(409, "The 15 minutes have ended and this time has been released.");
  }
  if (row.status !== "pending_approval") {
    throw new HttpError(409, "This booking is no longer waiting for proof of payment.");
  }
  const due = row.proofDueAt ? new Date(`${String(row.proofDueAt).replace(" ", "T")}Z`) : null;
  if (!due || Number.isNaN(due.getTime()) || due.getTime() <= Date.now()) {
    throw new HttpError(409, "The 15 minutes have ended and this time has been released.");
  }
  const safeName = input.fileName.replace(/[^\w.\- ]+/g, "").slice(0, 180) || "proof";
  await pool.query(
    `INSERT INTO payment_proofs (id, payment_id, file_name, mime_type, size_bytes, file_data)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [randomUUID(), row.paymentId, safeName, input.mimeType, data.length, data],
  );
  await pool.query("UPDATE payments SET record_status = 'proof_submitted' WHERE id = ?", [
    row.paymentId,
  ]);
  await pool.query(
    "INSERT INTO booking_activity (id, booking_id, label) VALUES (?, ?, ?)",
    [randomUUID(), row.bookingId, "Deposit proof uploaded"],
  );

  const settings = await getStudioSettings();
  const subject = `We received your deposit proof for ${String(row.reference)}`;
  const text = [
    `Hello ${String(row.customerName)},`,
    "",
    "Thank you — we have received your deposit proof of payment. Our team will review it and get back to you by email once the review is complete.",
    "",
    `Reference: ${String(row.reference)}`,
    `Deposit: ${formatZar(Number(row.depositAmount))}`,
    "",
    settings.studioName,
  ].join("\n");

  try {
    await sendEmail({
      to: String(row.customerEmail),
      toName: String(row.customerName),
      subject,
      text,
    });
    await recordOutboundNotification({
      bookingId: String(row.bookingId),
      title: "Deposit proof received email sent",
      message: `Proof confirmation email sent to ${String(row.customerEmail)} for ${String(row.reference)}.`,
      type: "payment_proof_submitted",
      category: "payment",
      channel: "email",
      recipientName: String(row.customerName),
      recipientEmail: String(row.customerEmail),
      recipientPhone: String(row.customerPhone),
      subject,
      outboundBody: text,
      sent: true,
      error: null,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unknown email error";
    await recordOutboundNotification({
      bookingId: String(row.bookingId),
      title: "Deposit proof received email failed",
      message: `Proof confirmation email could not be sent. ${reason}`,
      type: "payment_proof_submitted",
      category: "payment",
      channel: "email",
      recipientName: String(row.customerName),
      recipientEmail: String(row.customerEmail),
      recipientPhone: String(row.customerPhone),
      subject,
      outboundBody: text,
      sent: false,
      error: reason,
    });
  }

  const studioSubject = `Deposit proof uploaded for ${String(row.reference)}`;
  const studioText = [
    "A client uploaded deposit proof of payment.",
    "",
    `Reference: ${String(row.reference)}`,
    `Client: ${String(row.customerName)}`,
    `Email: ${String(row.customerEmail)}`,
    `Phone: ${String(row.customerPhone)}`,
    `Deposit: ${formatZar(Number(row.depositAmount))}`,
    `File: ${safeName} (${input.mimeType})`,
    "",
    "Open the studio dashboard to review the proof and approve or reject the booking:",
    studioDashboardUrl(),
    "",
    "Reply to this email to respond directly to the client.",
  ].join("\n");

  await notifyStudioInbox({
    bookingId: String(row.bookingId),
    reference: String(row.reference),
    kind: "payment_proof_submitted",
    subject: studioSubject,
    text: studioText,
    customerName: String(row.customerName),
    customerEmail: String(row.customerEmail),
    customerPhone: String(row.customerPhone),
  });

  return {
    ok: true,
    message:
      "Done. We received your deposit proof and will get back to you by email after we have reviewed it.",
  };
}
