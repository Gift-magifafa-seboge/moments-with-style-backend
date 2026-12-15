import { randomUUID } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import { pool } from "../config/database";
import { env } from "../config/env";
import { HttpError } from "../http/errors";
import { sendEmail } from "./mailer";
import { recordOutboundNotification } from "./notifications";
import {
  ensureProofSchema,
  expireUnpaidHolds,
  mysqlDateTime,
  newUploadToken,
  proofSummary,
} from "./paymentProof";
import { markDepositReceived } from "./payments";
import { notifyStudioInbox, studioDashboardUrl } from "./studioAlerts";
import { getStudioSettings } from "./studioSettings";
import {
  depositAmount,
  parseTimeToMinutes,
  todayInTimezone,
  weekdayInTimezone,
} from "../studio/rules";

const BOOKING_SELECT = `
  SELECT
    b.id,
    b.reference,
    c.full_name AS customerName,
    c.email AS customerEmail,
    c.phone AS customerPhone,
    b.package_id AS packageId,
    p.name AS packageName,
    b.shoot_date AS shootDate,
    TIME_FORMAT(b.shoot_time, '%H:%i') AS shootTime,
    b.duration_minutes AS durationMinutes,
    b.buffer_minutes AS bufferMinutes,
    b.status,
    b.payment_status AS paymentStatus,
    ph.full_name AS photographerName,
    b.photographer_id AS photographerId,
    b.total_amount AS totalAmount,
    b.deposit_amount AS depositAmount,
    b.remaining_balance AS remainingBalance,
    b.customer_notes AS customerNotes,
    b.created_at AS createdAt,
    b.updated_at AS updatedAt
  FROM bookings b
  JOIN clients c ON c.id = b.client_id
  JOIN packages p ON p.id = b.package_id
  LEFT JOIN photographers ph ON ph.id = b.photographer_id
`;

export type BookingRow = RowDataPacket & {
  id: string;
  reference: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  packageId: string;
  packageName: string;
  shootDate: string;
  shootTime: string | null;
  durationMinutes: number;
  bufferMinutes: number;
  status: string;
  paymentStatus: string;
  photographerName: string | null;
  photographerId: string | null;
  totalAmount: number;
  depositAmount: number;
  remainingBalance: number;
  customerNotes: string | null;
  createdAt: string;
  updatedAt: string;
};

function toListItem(row: BookingRow) {
  return {
    id: row.id,
    reference: row.reference,
    customerName: row.customerName,
    customerEmail: row.customerEmail,
    customerPhone: row.customerPhone,
    packageId: row.packageId,
    packageName: row.packageName,
    shootDate: String(row.shootDate).slice(0, 10),
    shootTime: row.shootTime,
    status: row.status,
    paymentStatus: row.paymentStatus,
    photographerName: row.photographerName,
    photographerId: row.photographerId,
    totalAmount: Number(row.totalAmount),
    depositAmount: Number(row.depositAmount),
    remainingBalance: Number(row.remainingBalance),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listBookings(query: Record<string, unknown>) {
  const where: string[] = [];
  const params: unknown[] = [];
  const q = typeof query.q === "string" ? query.q.trim() : "";
  if (q) {
    where.push(
      "(c.full_name LIKE ? OR c.email LIKE ? OR c.phone LIKE ? OR b.reference LIKE ?)",
    );
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  if (typeof query.status === "string" && query.status && query.status !== "all") {
    where.push("b.status = ?");
    params.push(query.status);
  }
  if (typeof query.packageId === "string" && query.packageId && query.packageId !== "all") {
    where.push("b.package_id = ?");
    params.push(query.packageId);
  }
  if (
    typeof query.photographerId === "string" &&
    query.photographerId &&
    query.photographerId !== "all"
  ) {
    where.push("b.photographer_id = ?");
    params.push(query.photographerId);
  }
  if (typeof query.dateFrom === "string" && query.dateFrom) {
    where.push("b.shoot_date >= ?");
    params.push(query.dateFrom);
  }
  if (typeof query.dateTo === "string" && query.dateTo) {
    where.push("b.shoot_date <= ?");
    params.push(query.dateTo);
  }

  const sql = `${BOOKING_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY b.shoot_date, b.shoot_time`;
  const [rows] = await pool.query<BookingRow[]>(sql, params);
  return rows.map(toListItem);
}

export async function getBooking(id: string) {
  const [rows] = await pool.query<BookingRow[]>(`${BOOKING_SELECT} WHERE b.id = ?`, [id]);
  const row = rows[0];
  if (!row) throw new HttpError(404, "Booking not found");

  const [attendees] = await pool.query<RowDataPacket[]>(
    "SELECT name FROM booking_attendees WHERE booking_id = ? ORDER BY name",
    [id],
  );
  const [activity] = await pool.query<RowDataPacket[]>(
    "SELECT id, label, created_at AS createdAt FROM booking_activity WHERE booking_id = ? ORDER BY created_at",
    [id],
  );

  return {
    ...toListItem(row),
    customerNotes: row.customerNotes ?? undefined,
    attendees: attendees.map((item) => ({ name: String(item.name) })),
    activity: activity.map((item) => ({
      id: String(item.id),
      label: String(item.label),
      createdAt: String(item.createdAt),
    })),
    proof: await proofSummary(id),
  };
}

type PublicBookingBody = {
  packageId?: string;
  date?: string;
  time?: string | null;
  customer?: { fullName?: string; email?: string; phone?: string; notes?: string };
  attendees?: { name?: string }[];
  acceptedPolicies?: boolean;
  timezone?: string;
  wantsMakeup?: boolean;
  wantsBalloons?: boolean;
};

export async function createPublicBooking(body: PublicBookingBody) {
  await ensureProofSchema();
  await expireUnpaidHolds();
  if (!body.packageId || !/^\d{4}-\d{2}-\d{2}$/.test(body.date ?? "")) {
    throw new HttpError(400, "Package and a valid shoot date are required");
  }
  if (!body.acceptedPolicies) {
    throw new HttpError(400, "Studio policies must be accepted");
  }
  const customer = body.customer;
  if (!customer?.fullName?.trim() || !customer.email?.trim() || !customer.phone?.trim()) {
    throw new HttpError(400, "Customer name, email, and phone are required");
  }
  const settings = await getStudioSettings();
  const weekday = weekdayInTimezone(body.date!, settings.timezone);
  if (settings.closedWeekdays.includes(weekday)) {
    throw new HttpError(400, `The studio is closed on ${settings.closedDaysLabel}`);
  }
  const today = todayInTimezone(settings.timezone);
  if (body.date! < today) {
    throw new HttpError(400, "The shoot date is in the past");
  }
  const wantsMakeup = Boolean(body.wantsMakeup);
  const wantsBalloons = Boolean(body.wantsBalloons);
  if (wantsBalloons && body.date === today) {
    throw new HttpError(400, "Balloons must be requested by the day before the shoot.");
  }

  const [packages] = await pool.query<RowDataPacket[]>(
    "SELECT id, name, price_zar, duration_minutes FROM packages WHERE id = ? AND is_active = 1",
    [body.packageId],
  );
  const pkg = packages[0];
  if (!pkg) throw new HttpError(400, "Unknown package");

  const duration = Number(pkg.duration_minutes);
  if (!body.time) throw new HttpError(400, "A shoot time is required");
  const start = parseTimeToMinutes(body.time);
  if (start === null) throw new HttpError(400, "Time must be HH:mm");
  if (start < settings.openMinutes || start + duration > settings.closeMinutes) {
    throw new HttpError(400, `That time is outside studio hours (${settings.openTime}–${settings.closeTime})`);
  }

  const names = (body.attendees ?? [])
    .map((person) => person.name?.trim())
    .filter((name): name is string => Boolean(name));
  if (names.length > settings.maxFreeAttendees) {
    throw new HttpError(400, `A booking can include up to ${settings.maxFreeAttendees} guests`);
  }

  const total = Number(pkg.price_zar);
  const deposit = depositAmount(total);
  const bookingId = randomUUID();
  const clientId = randomUUID();
  const paymentId = randomUUID();
  const reference = `MWS-${randomUUID().slice(0, 8).toUpperCase()}`;
  const upload = newUploadToken();
  const proofDue = new Date(Date.now() + 15 * 60 * 1000);

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    // Serialize capacity checks: empty-day SELECT FOR UPDATE locks no booking rows.
    await connection.query("SELECT id FROM studio_settings WHERE id = 1 FOR UPDATE");
    const free = await slotIsFree(
      body.date!,
      start,
      duration,
      settings.sessionBufferMinutes,
      connection,
    );
    if (!free) throw new HttpError(409, "That time is no longer available");

    await connection.query(
      "INSERT INTO clients (id, full_name, email, phone, notes) VALUES (?, ?, ?, ?, ?)",
      [clientId, customer.fullName.trim(), customer.email.trim(), customer.phone.trim(), customer.notes?.trim() || null],
    );
    await connection.query(
      `INSERT INTO bookings (
        id, reference, client_id, package_id, shoot_date, shoot_time, duration_minutes,
        buffer_minutes, status, payment_status, total_amount, deposit_amount, remaining_balance,
        customer_notes, wants_makeup, wants_balloons, timezone
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', 'deposit_pending', ?, ?, ?, ?, ?, ?, ?)`,
      [
        bookingId,
        reference,
        clientId,
        body.packageId,
        body.date,
        body.time ?? null,
        duration,
        settings.sessionBufferMinutes,
        total,
        deposit,
        total - deposit,
        customer.notes?.trim() || null,
        wantsMakeup ? 1 : 0,
        wantsBalloons ? 1 : 0,
        body.timezone || settings.timezone,
      ],
    );
    await connection.query(
      `INSERT INTO payments (
        id, reference, booking_id, amount, currency, record_status, method, payment_type,
        proof_due_at, upload_token_hash
      ) VALUES (?, ?, ?, ?, 'ZAR', 'pending', 'EFT', 'deposit', ?, ?)`,
      [
        paymentId,
        `${reference}-DEP`,
        bookingId,
        deposit,
        mysqlDateTime(proofDue),
        upload.hash,
      ],
    );
    for (const name of names) {
      await connection.query(
        "INSERT INTO booking_attendees (id, booking_id, name) VALUES (?, ?, ?)",
        [randomUUID(), bookingId, name],
      );
    }
    await connection.query(
      "INSERT INTO booking_activity (id, booking_id, label) VALUES (?, ?, ?)",
      [randomUUID(), bookingId, "Booking request submitted"],
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  const when = body.time
    ? `${formatShootDate(body.date!, settings.timezone)} at ${body.time}`
    : formatShootDate(body.date!, settings.timezone);
  const bank = bankDetails();
  const proofParams = new URLSearchParams({
    ref: reference,
    due: proofDue.toISOString(),
    deposit: String(deposit),
  });
  if (body.date) proofParams.set("date", body.date);
  if (body.time) proofParams.set("time", body.time);
  if (body.packageId) proofParams.set("package", body.packageId);
  proofParams.set("email", "1");
  // Token stays in the URL hash so it is not leaked via Referer query strings.
  const proofUploadUrl = `${env.publicSiteUrl}/booking/success?${proofParams.toString()}#token=${encodeURIComponent(upload.token)}`;
  const subject = `We received your booking ${reference} — please pay the deposit`;
  const text = [
    `Hello ${customer.fullName.trim()},`,
    "",
    "We have received your booking request. Please proceed with paying the 50% deposit by EFT and upload your proof of payment within 15 minutes.",
    "",
    "If the proof is not uploaded in time, the booking will not go through and this time will be released.",
    "",
    `Upload proof here: ${proofUploadUrl}`,
    "",
    `Reference: ${reference}`,
    `Package: ${String(pkg.name)}`,
    `Session: ${when}`,
    `Deposit: ${formatZar(deposit)}`,
    "",
    "Pay by EFT. Use the booking reference as the payment reference.",
    bank.text,
    "",
    settings.studioName,
  ].join("\n");

  let emailSent = false;
  try {
    await sendEmail({
      to: customer.email.trim(),
      toName: customer.fullName.trim(),
      subject,
      text,
    });
    emailSent = true;
    await recordOutboundNotification({
      bookingId,
      title: "Booking received email sent",
      message: `Receipt email sent to ${customer.email.trim()} for ${reference}.`,
      type: "booking_new_request",
      category: "booking",
      channel: "email",
      recipientName: customer.fullName.trim(),
      recipientEmail: customer.email.trim(),
      recipientPhone: customer.phone.trim(),
      subject,
      outboundBody: text,
      sent: true,
      error: null,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unknown email error";
    await recordOutboundNotification({
      bookingId,
      title: "Booking received email failed",
      message: `Receipt email could not be sent. ${reason}`,
      type: "booking_new_request",
      category: "booking",
      channel: "email",
      recipientName: customer.fullName.trim(),
      recipientEmail: customer.email.trim(),
      recipientPhone: customer.phone.trim(),
      subject,
      outboundBody: text,
      sent: false,
      error: reason,
    });
  }

  const studioSubject = `New booking request ${reference}`;
  const studioText = [
    "A new booking request was submitted on the website.",
    "",
    `Reference: ${reference}`,
    `Client: ${customer.fullName.trim()}`,
    `Email: ${customer.email.trim()}`,
    `Phone: ${customer.phone.trim()}`,
    `Package: ${String(pkg.name)}`,
    `Session: ${when}`,
    `Deposit due: ${formatZar(deposit)}`,
    customer.notes?.trim() ? `Notes: ${customer.notes.trim()}` : null,
    "",
    "Review and manage this booking in the studio dashboard:",
    studioDashboardUrl(),
    "",
    "Reply to this email to respond directly to the client.",
  ]
    .filter(Boolean)
    .join("\n");

  await notifyStudioInbox({
    bookingId,
    reference,
    kind: "booking_new_request",
    subject: studioSubject,
    text: studioText,
    customerName: customer.fullName.trim(),
    customerEmail: customer.email.trim(),
    customerPhone: customer.phone.trim(),
  });

  return {
    ok: true,
    status: "pending_approval" as const,
    message:
      "We have received your booking. Please proceed with paying the deposit and upload proof within 15 minutes.",
    emailSent,
    reference,
    packageId: body.packageId,
    date: body.date,
    time: body.time ?? null,
    depositAmount: deposit,
    paymentInstructions: bank.text,
    bank: bank.fields,
    proofToken: upload.token,
    proofDueAt: proofDue.toISOString(),
    nextSteps: [
      "Pay the deposit by EFT within 15 minutes",
      "Upload the proof of payment on this page",
    ],
  };
}

async function slotIsFree(
  date: string,
  start: number,
  duration: number,
  bufferMinutes: number,
  connection?: PoolConnection,
): Promise<boolean> {
  const capacity = await studioCapacity();
  const overlaps = await overlappingCount(date, start, duration, bufferMinutes, connection);
  return overlaps < capacity;
}

async function studioCapacity(): Promise<number> {
  return 1;
}

async function overlappingCount(
  date: string,
  start: number,
  duration: number,
  bufferMinutes?: number,
  connection?: PoolConnection,
): Promise<number> {
  const executor = connection ?? pool;
  const [rows] = await executor.query<RowDataPacket[]>(
    `SELECT TIME_FORMAT(shoot_time, '%H:%i') AS shootTime, duration_minutes AS durationMinutes, buffer_minutes AS bufferMinutes
     FROM bookings
     WHERE shoot_date = ? AND shoot_time IS NOT NULL AND status NOT IN ('cancelled', 'rejected', 'expired')`,
    [date],
  );
  const buffer = bufferMinutes ?? (await getStudioSettings()).sessionBufferMinutes;
  const end = start + duration + buffer;
  return rows.filter((row) => {
    const otherStart = parseTimeToMinutes(String(row.shootTime));
    if (otherStart === null) return false;
    const otherEnd = otherStart + Number(row.durationMinutes) + Number(row.bufferMinutes);
    return start < otherEnd && otherStart < end;
  }).length;
}

const STATUS_LABELS: Record<string, string> = {
  awaiting_deposit: "Booking approved",
  rejected: "Booking rejected",
  cancelled: "Booking cancelled",
};

function formatShootDate(isoDate: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-ZA", {
    timeZone: timezone,
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(`${isoDate}T12:00:00+02:00`));
}

function formatZar(amount: number): string {
  return `R${amount.toLocaleString("en-ZA")}`;
}

function bankDetails(): {
  text: string;
  fields: {
    name: string;
    accountName: string;
    accountNumber: string;
    branchCode: string;
    accountType: string;
  };
} {
  const bank = env.bank;
  const fields = {
    name: bank.name,
    accountName: bank.accountName,
    accountNumber: bank.accountNumber,
    branchCode: bank.branchCode,
    accountType: bank.accountType,
  };
  const text = [
    `Bank: ${fields.name || "Not configured"}`,
    `Account name: ${fields.accountName || "Not configured"}`,
    `Account number: ${fields.accountNumber || "Not configured"}`,
    `Branch code: ${fields.branchCode || "Not configured"}`,
    `Account type: ${fields.accountType || "Not configured"}`,
  ].join("\n");
  return { text, fields };
}

async function ensureDepositPayment(bookingId: string, reference: string, amount: number) {
  const [existing] = await pool.query<RowDataPacket[]>(
    "SELECT id FROM payments WHERE booking_id = ? AND payment_type = 'deposit' LIMIT 1",
    [bookingId],
  );
  if (existing[0]) return;
  await pool.query(
    `INSERT INTO payments (id, reference, booking_id, amount, currency, record_status, method, payment_type)
     VALUES (?, ?, ?, ?, 'ZAR', 'pending', 'EFT', 'deposit')`,
    [randomUUID(), `${reference}-DEP`, bookingId, amount],
  );
}

async function recordEmailNotification(
  booking: { id: string; customerName: string; customerEmail: string; customerPhone: string; reference: string },
  sent: boolean,
  subject: string,
  text: string,
  error: string | null,
) {
  await recordOutboundNotification({
    bookingId: booking.id,
    title: sent ? "Approval email sent" : "Approval email failed",
    message: sent
      ? `Approval email sent to ${booking.customerEmail} for ${booking.reference}.`
      : `Approval email could not be sent. ${error ?? "Unknown email error"}`,
    type: "booking_approved",
    category: "booking",
    channel: "email",
    recipientName: booking.customerName,
    recipientEmail: booking.customerEmail,
    recipientPhone: booking.customerPhone,
    subject,
    outboundBody: text,
    sent,
    error,
  });
}

export async function approveBooking(id: string) {
  const booking = await getBooking(id);
  if (booking.status !== "pending_approval") {
    throw new HttpError(409, "Only a booking waiting for review can be approved.");
  }
  const proof = await proofSummary(id);
  if (!proof) {
    throw new HttpError(409, "Proof of payment must be uploaded before this booking can be approved.");
  }

  const [moved] = await pool.query<ResultSetHeader>(
    "UPDATE bookings SET status = 'awaiting_deposit' WHERE id = ? AND status = 'pending_approval'",
    [id],
  );
  if (moved.affectedRows === 0) {
    throw new HttpError(409, "Only a booking waiting for review can be approved.");
  }
  await ensureDepositPayment(id, booking.reference, Number(booking.depositAmount));
  const received = await markDepositReceived(id);

  const settings = await getStudioSettings();
  const when = booking.shootTime
    ? `${formatShootDate(booking.shootDate, settings.timezone)} at ${booking.shootTime}`
    : formatShootDate(booking.shootDate, settings.timezone);
  const subject = `Booking ${booking.reference} is confirmed`;
  const text = [
    `Hello ${booking.customerName},`,
    "",
    "Your Moments With Style booking is confirmed. We have reviewed your proof of payment and recorded the deposit as received.",
    "",
    `Reference: ${booking.reference}`,
    `Package: ${booking.packageName}`,
    `Session: ${when}`,
    `Deposit received: ${formatZar(Number(booking.depositAmount))}`,
    `Remaining balance: ${formatZar(Number(booking.remainingBalance))}`,
    "",
    settings.studioName,
  ].join("\n");

  try {
    await sendEmail({
      to: booking.customerEmail,
      toName: booking.customerName,
      subject,
      text,
    });
    await recordEmailNotification(booking, true, subject, text, null);
    return {
      ok: true,
      status: received.status,
      emailSent: true,
      message: "Booking approved. The deposit is marked received.",
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unknown email error";
    await recordEmailNotification(booking, false, subject, text, reason);
    return {
      ok: true,
      status: received.status,
      emailSent: false,
      message: `Booking approved and the deposit is marked received. The confirmation email could not be sent. ${reason}`,
    };
  }
}

export async function setBookingStatus(id: string, status: "awaiting_deposit" | "rejected" | "cancelled") {
  const [result] = await pool.query<ResultSetHeader>(
    "UPDATE bookings SET status = ? WHERE id = ?",
    [status, id],
  );
  if (result.affectedRows === 0) throw new HttpError(404, "Booking not found");
  await pool.query("INSERT INTO booking_activity (id, booking_id, label) VALUES (?, ?, ?)", [
    randomUUID(),
    id,
    STATUS_LABELS[status],
  ]);
  return { ok: true, status };
}

export async function assignPhotographer(id: string, photographerId: string) {
  if (!photographerId) throw new HttpError(400, "photographerId is required");
  const [photographers] = await pool.query<RowDataPacket[]>(
    "SELECT id FROM photographers WHERE id = ?",
    [photographerId],
  );
  if (!photographers[0]) throw new HttpError(400, "Unknown photographer");
  const [result] = await pool.query<ResultSetHeader>(
    "UPDATE bookings SET photographer_id = ? WHERE id = ?",
    [photographerId, id],
  );
  if (result.affectedRows === 0) throw new HttpError(404, "Booking not found");
  await pool.query("INSERT INTO booking_activity (id, booking_id, label) VALUES (?, ?, ?)", [
    randomUUID(),
    id,
    "Photographer assigned",
  ]);
  return { ok: true };
}

export async function listCalendarEvents(query: Record<string, unknown>) {
  const where = ["b.shoot_date >= ?", "b.shoot_date <= ?"];
  const params: unknown[] = [query.from, query.to];
  if (typeof query.photographerId === "string" && query.photographerId && query.photographerId !== "all") {
    where.push("b.photographer_id = ?");
    params.push(query.photographerId);
  }
  if (typeof query.status === "string" && query.status && query.status !== "all") {
    where.push("b.status = ?");
    params.push(query.status);
  }
  const [rows] = await pool.query<BookingRow[]>(
    `${BOOKING_SELECT} WHERE ${where.join(" AND ")} ORDER BY b.shoot_date, b.shoot_time`,
    params,
  );
  return rows.flatMap((row) => {
    if (!row.shootTime) return [];
    return [
      {
        id: row.id,
        reference: row.reference,
        customerName: row.customerName,
        packageName: row.packageName,
        shootDate: String(row.shootDate).slice(0, 10),
        startTime: row.shootTime,
        durationMinutes: Number(row.durationMinutes),
        bufferMinutes: Number(row.bufferMinutes),
        status: row.status,
        photographerId: row.photographerId,
        photographerName: row.photographerName,
      },
    ];
  });
}

export { overlappingCount, studioCapacity };
