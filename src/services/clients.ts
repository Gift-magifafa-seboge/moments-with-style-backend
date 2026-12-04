import type { RowDataPacket } from "mysql2";
import { pool } from "../config/database";
import { HttpError } from "../http/errors";
import { pagePayload, readPage } from "../http/pagination";
import { todayInJohannesburg } from "../studio/rules";

export async function listClients(query: Record<string, unknown>) {
  const page = readPage(query);
  const today = todayInJohannesburg();
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT
       c.id,
       c.full_name AS fullName,
       c.email,
       c.phone,
       c.created_at AS createdAt,
       COUNT(b.id) AS totalBookings,
       MIN(CASE WHEN b.shoot_date >= ? AND b.status IN ('pending_approval','awaiting_deposit','confirmed') THEN b.shoot_date END) AS upcomingShootDate,
       MAX(b.shoot_date) AS lastShootDate
     FROM clients c
     LEFT JOIN bookings b ON b.client_id = c.id
     GROUP BY c.id
     ORDER BY c.created_at DESC`,
    [today],
  );

  const q = typeof query.q === "string" ? query.q.trim().toLowerCase() : "";
  const bucket = typeof query.bucket === "string" ? query.bucket : "all";
  const filtered = rows.filter((row) => {
    if (q) {
      const haystack = `${row.fullName} ${row.email} ${row.phone}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    const total = Number(row.totalBookings);
    if (bucket === "with_bookings") return total > 0;
    if (bucket === "with_upcoming") return Boolean(row.upcomingShootDate);
    if (bucket === "with_completed") return total > 0 && Boolean(row.lastShootDate);
    return true;
  });

  const items = filtered.slice(page.offset, page.offset + page.pageSize).map((row) => ({
    id: String(row.id),
    fullName: String(row.fullName),
    email: String(row.email),
    phone: String(row.phone),
    totalBookings: Number(row.totalBookings),
    upcomingShootDate: row.upcomingShootDate ? String(row.upcomingShootDate).slice(0, 10) : null,
    lastShootDate: row.lastShootDate ? String(row.lastShootDate).slice(0, 10) : null,
    createdAt: row.createdAt ? String(row.createdAt) : null,
  }));

  return pagePayload(items, filtered.length, page);
}

export async function getClient(id: string) {
  const [clients] = await pool.query<RowDataPacket[]>(
    "SELECT id, full_name AS fullName, email, phone, notes, created_at AS createdAt FROM clients WHERE id = ?",
    [id],
  );
  const client = clients[0];
  if (!client) throw new HttpError(404, "Client not found");

  const [bookings] = await pool.query<RowDataPacket[]>(
    `SELECT b.id, b.reference, p.name AS packageName, b.shoot_date AS shootDate,
            TIME_FORMAT(b.shoot_time, '%H:%i') AS shootTime, b.status, b.payment_status AS paymentStatus
     FROM bookings b
     JOIN packages p ON p.id = b.package_id
     WHERE b.client_id = ?
     ORDER BY b.shoot_date DESC`,
    [id],
  );
  const today = todayInJohannesburg();
  const mapped = bookings.map((row) => ({
    id: String(row.id),
    reference: String(row.reference),
    packageName: String(row.packageName),
    shootDate: String(row.shootDate).slice(0, 10),
    shootTime: row.shootTime ? String(row.shootTime) : null,
    status: String(row.status),
    paymentStatus: String(row.paymentStatus),
  }));
  const upcoming = mapped.filter(
    (booking) =>
      booking.shootDate >= today &&
      ["pending_approval", "awaiting_deposit", "confirmed"].includes(booking.status),
  );

  return {
    id: String(client.id),
    fullName: String(client.fullName),
    email: String(client.email),
    phone: String(client.phone),
    notes: client.notes ? String(client.notes) : null,
    createdAt: client.createdAt ? String(client.createdAt) : null,
    totalBookings: mapped.length,
    upcomingShootDate: upcoming[0]?.shootDate ?? null,
    lastShootDate: mapped[0]?.shootDate ?? null,
    bookings: mapped,
    upcomingBookings: upcoming,
  };
}
