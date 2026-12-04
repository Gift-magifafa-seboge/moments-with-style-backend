import type { RowDataPacket } from "mysql2";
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
    paymentMethod: row.paymentMethod ? String(row.paymentMethod) : null,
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

export async function getPayment(id: string) {
  const [rows] = await pool.query<RowDataPacket[]>(`${PAYMENT_SELECT} WHERE pay.id = ?`, [id]);
  const row = rows[0];
  if (!row) throw new HttpError(404, "Payment not found");
  return {
    ...toItem(row),
    clientPhone: row.clientPhone ? String(row.clientPhone) : null,
    notes: null,
    proof: null,
    history: null,
  };
}
