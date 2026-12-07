import { randomUUID } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type { Pool, PoolConnection } from "mysql2/promise";
import { pool } from "../config/database";
import { HttpError } from "../http/errors";
import { pagePayload, readPage } from "../http/pagination";

const PAYMENT_SELECT = `
  SELECT
    pay.id,
    pay.reference,
    pay.booking_id AS bookingId,
    b.reference AS bookingReference,
    c.full_name AS clientName,
    c.email AS clientEmail,
    c.phone AS clientPhone,
    b.package_id AS packageId,
    p.name AS packageName,
    b.total_amount AS bookingTotal,
    b.deposit_amount AS depositRequired,
    pay.amount AS amountPaid,
    b.remaining_balance AS remainingBalance,
    pay.record_status AS status,
    pay.method AS paymentMethod,
    pay.payment_type AS paymentType,
    pay.created_at AS paymentDate
  FROM payments pay
  JOIN bookings b ON b.id = pay.booking_id
  JOIN clients c ON c.id = b.client_id
  JOIN packages p ON p.id = b.package_id
`;

function toItem(row: RowDataPacket) {
  return {
    id: String(row.id),
    reference: String(row.reference),
    bookingId: row.bookingId ? String(row.bookingId) : null,
    bookingReference: row.bookingReference ? String(row.bookingReference) : null,
    clientName: String(row.clientName),
    clientEmail: String(row.clientEmail),
    packageId: row.packageId ? String(row.packageId) : null,
    packageName: row.packageName ? String(row.packageName) : null,
    bookingTotal: row.bookingTotal === null ? null : Number(row.bookingTotal),
    depositRequired: row.depositRequired === null ? null : Number(row.depositRequired),
    amountPaid: row.amountPaid === null ? null : Number(row.amountPaid),
    remainingBalance: row.remainingBalance === null ? null : Number(row.remainingBalance),
    status: row.status ? String(row.status) : null,
    rawStatus: null,
    paymentMethod: row.paymentMethod ? String(row.paymentMethod).toLowerCase() : null,
    paymentType: row.paymentType ? String(row.paymentType) : null,
    paymentDate: row.paymentDate ? String(row.paymentDate) : null,
  };
}

export async function listPayments(query: Record<string, unknown>) {
  const page = readPage(query);
  const [rows] = await pool.query<RowDataPacket[]>(`${PAYMENT_SELECT} ORDER BY pay.created_at DESC`);
  const items = rows.map(toItem);
  return pagePayload(items.slice(page.offset, page.offset + page.pageSize), items.length, page);
}

export async function paymentSummary() {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT
       COALESCE(SUM(CASE WHEN record_status = 'verified' THEN amount END), 0) AS totalReceivedAmount,
       SUM(record_status = 'proof_submitted') AS awaitingVerificationCount
     FROM payments`,
  );
  const [deposits] = await pool.query<RowDataPacket[]>(
    "SELECT COUNT(*) AS depositsOutstandingCount FROM bookings WHERE payment_status IN ('unpaid', 'deposit_pending')",
  );
  const [balances] = await pool.query<RowDataPacket[]>(
    "SELECT COALESCE(SUM(remaining_balance), 0) AS outstandingBalanceAmount FROM bookings WHERE payment_status <> 'paid_in_full'",
  );
  return {
    totalReceivedAmount: Number(rows[0]?.totalReceivedAmount ?? 0),
    awaitingVerificationCount: Number(rows[0]?.awaitingVerificationCount ?? 0),
    depositsOutstandingCount: Number(deposits[0]?.depositsOutstandingCount ?? 0),
    outstandingBalanceAmount: Number(balances[0]?.outstandingBalanceAmount ?? 0),
  };
}

export async function markDepositReceived(bookingId: string) {
  const [payments] = await pool.query<RowDataPacket[]>(
    `SELECT id, record_status AS status
     FROM payments
     WHERE booking_id = ? AND payment_type = 'deposit'
     ORDER BY created_at DESC
     LIMIT 1`,
    [bookingId],
  );
  const payment = payments[0];
  if (!payment) throw new HttpError(404, "No deposit payment was found for this booking.");

  if (String(payment.status) === "verified") {
    const status = await confirmPaidDeposit(bookingId);
    if (!status) throw new HttpError(404, "Booking not found");
    return {
      ok: true,
      status,
      paymentStatus: "deposit_received" as const,
      message: "Deposit was already marked received.",
    };
  }
  if (String(payment.status) === "rejected") {
    throw new HttpError(409, "A rejected deposit cannot be marked received.");
  }

  const connection = await pool.getConnection();
  let status: string | null = null;
  try {
    await connection.beginTransaction();
    status = await confirmPaidDeposit(bookingId, connection);
    if (!status) throw new HttpError(404, "Booking not found");
    await connection.query("UPDATE payments SET record_status = 'verified' WHERE id = ?", [
      payment.id,
    ]);
    await connection.query(
      "INSERT INTO booking_activity (id, booking_id, label) VALUES (?, ?, 'Deposit received')",
      [randomUUID(), bookingId],
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  return {
    ok: true,
    status,
    paymentStatus: "deposit_received" as const,
    message: "Deposit marked received.",
  };
}

async function confirmPaidDeposit(bookingId: string, connection: Pool | PoolConnection = pool) {
  await connection.query(
    `UPDATE bookings
     SET payment_status = 'deposit_received',
         status = IF(status = 'awaiting_deposit', 'confirmed', status)
     WHERE id = ?`,
    [bookingId],
  );
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT status FROM bookings WHERE id = ?",
    [bookingId],
  );
  return rows[0] ? String(rows[0].status) : null;
}

export async function rejectPayment(id: string) {
  const [rows] = await pool.query<RowDataPacket[]>(
    "SELECT id FROM payments WHERE id = ? LIMIT 1",
    [id],
  );
  if (!rows[0]) throw new HttpError(404, "Payment not found");

  await pool.query<ResultSetHeader>(
    "UPDATE payments SET record_status = 'rejected' WHERE id = ?",
    [id],
  );
  return { message: "Payment rejected." };
}

export async function getPayment(id: string) {
  const [rows] = await pool.query<RowDataPacket[]>(`${PAYMENT_SELECT} WHERE pay.id = ?`, [id]);
  const row = rows[0];
  if (!row) throw new HttpError(404, "Payment not found");
  const [activity] = await pool.query<RowDataPacket[]>(
    `SELECT id, label, created_at AS createdAt
     FROM booking_activity
     WHERE booking_id = ?
     ORDER BY created_at`,
    [row.bookingId],
  );
  const verified = String(row.status) === "verified";
  return {
    ...toItem(row),
    clientPhone: row.clientPhone ? String(row.clientPhone) : null,
    notes: verified
      ? "The client sends proof by email. No proof file is stored."
      : null,
    proof: verified
      ? {
          status: "verified",
          submittedAt: row.paymentDate ? String(row.paymentDate) : null,
          amountSubmitted: row.amountPaid === null ? null : Number(row.amountPaid),
          fileUrl: null,
          fileName: null,
          contentType: null,
        }
      : null,
    history: activity.map((item) => ({
      id: String(item.id),
      label: String(item.label),
      createdAt: String(item.createdAt),
      actor: null,
      amount: null,
    })),
  };
}
