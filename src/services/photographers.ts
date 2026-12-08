import { randomUUID } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "../config/database";
import { HttpError } from "../http/errors";
import { pagePayload, readPage } from "../http/pagination";
import { getStudioSettings } from "./studioSettings";
import { parseTimeToMinutes, todayInTimezone } from "../studio/rules";

export async function listPhotographers(query: Record<string, unknown>) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, full_name AS fullName, email, phone, is_active AS isActive, created_at AS createdAt
     FROM photographers
     ORDER BY full_name`,
  );
  const people = rows.map((row) => ({
    id: String(row.id),
    name: String(row.fullName),
    fullName: String(row.fullName),
    email: row.email ? String(row.email) : "",
    phone: row.phone ? String(row.phone) : "",
    isActive: Boolean(row.isActive),
    avatarUrl: null,
    assignedBookingsCount: null,
    upcomingSessionDate: null,
    upcomingSessionTime: null,
    createdAt: row.createdAt ? String(row.createdAt) : null,
  }));

  if (query.page === undefined) return people;

  const page = readPage(query);
  return pagePayload(people.slice(page.offset, page.offset + page.pageSize), people.length, page);
}

type PhotographerInput = {
  fullName?: string;
  email?: string;
  phone?: string;
  isActive?: boolean;
};

function readPhotographerInput(input: PhotographerInput) {
  const fullName = input.fullName?.trim() ?? "";
  const email = input.email?.trim() ?? "";
  const phone = input.phone?.trim() ?? "";
  if (fullName.length < 2) throw new HttpError(400, "Full name is required");
  if (!email.includes("@")) throw new HttpError(400, "A valid email is required");
  return {
    fullName,
    email,
    phone: phone || null,
    isActive: input.isActive !== false,
  };
}

export async function createPhotographer(input: PhotographerInput) {
  const values = readPhotographerInput(input);
  const id = randomUUID();
  await pool.query(
    "INSERT INTO photographers (id, full_name, email, phone, is_active) VALUES (?, ?, ?, ?, ?)",
    [id, values.fullName, values.email, values.phone, values.isActive ? 1 : 0],
  );
  return getPhotographer(id);
}

export async function updatePhotographer(id: string, input: PhotographerInput) {
  const values = readPhotographerInput(input);
  const [result] = await pool.query<ResultSetHeader>(
    "UPDATE photographers SET full_name = ?, email = ?, phone = ?, is_active = ? WHERE id = ?",
    [values.fullName, values.email, values.phone, values.isActive ? 1 : 0, id],
  );
  if (result.affectedRows === 0) throw new HttpError(404, "Photographer not found");
  return getPhotographer(id);
}

type AssignedBooking = {
  id: string;
  reference: string;
  clientName: string;
  packageName: string;
  shootDate: string;
  shootTime: string | null;
  durationMinutes: number | null;
  status: string;
};

function sessionsOverlap(
  bufferMinutes: number,
  left: { shootDate: string; shootTime: string | null; durationMinutes: number | null },
  right: { shootDate: string; shootTime: string | null; durationMinutes: number | null },
) {
  if (left.shootDate !== right.shootDate || !left.shootTime || !right.shootTime) return false;
  const leftStart = parseTimeToMinutes(left.shootTime);
  const rightStart = parseTimeToMinutes(right.shootTime);
  if (leftStart === null || rightStart === null) return false;
  const leftEnd = leftStart + (left.durationMinutes ?? 0) + bufferMinutes;
  const rightEnd = rightStart + (right.durationMinutes ?? 0) + bufferMinutes;
  return leftStart < rightEnd && rightStart < leftEnd;
}

export async function getPhotographer(id: string) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, full_name AS fullName, email, phone, is_active AS isActive, created_at AS createdAt
     FROM photographers WHERE id = ?`,
    [id],
  );
  const row = rows[0];
  if (!row) throw new HttpError(404, "Photographer not found");

  const [bookingRows] = await pool.query<RowDataPacket[]>(
    `SELECT b.id, b.reference, c.full_name AS clientName, p.name AS packageName,
            b.shoot_date AS shootDate, TIME_FORMAT(b.shoot_time, '%H:%i') AS shootTime,
            b.duration_minutes AS durationMinutes, b.status
     FROM bookings b
     JOIN clients c ON c.id = b.client_id
     JOIN packages p ON p.id = b.package_id
     WHERE b.photographer_id = ?
     ORDER BY b.shoot_date, b.shoot_time`,
    [id],
  );
  const bookings: AssignedBooking[] = bookingRows.map((item) => ({
    id: String(item.id),
    reference: String(item.reference),
    clientName: String(item.clientName),
    packageName: String(item.packageName),
    shootDate: String(item.shootDate).slice(0, 10),
    shootTime: item.shootTime ? String(item.shootTime) : null,
    durationMinutes: item.durationMinutes === null ? null : Number(item.durationMinutes),
    status: String(item.status),
  }));
  const settings = await getStudioSettings();
  const today = todayInTimezone(settings.timezone);
  const active = bookings.filter(
    (booking) => !["cancelled", "rejected"].includes(booking.status),
  );
  const upcomingSessions = active.filter((booking) => booking.shootDate >= today);
  const conflicts = active.flatMap((booking) => {
    const other = active.find(
      (candidate) =>
        candidate.id !== booking.id &&
        sessionsOverlap(settings.sessionBufferMinutes, booking, candidate),
    );
    if (!other) return [];
    return [
      {
        bookingId: booking.id,
        reference: booking.reference,
        date: booking.shootDate,
        time: booking.shootTime,
        note: `Overlaps ${other.reference}`,
      },
    ];
  });

  return {
    id: String(row.id),
    fullName: String(row.fullName),
    email: row.email ? String(row.email) : "",
    phone: row.phone ? String(row.phone) : "",
    isActive: Boolean(row.isActive),
    avatarUrl: null,
    assignedBookingsCount: bookings.length,
    upcomingSessionDate: upcomingSessions[0]?.shootDate ?? null,
    upcomingSessionTime: upcomingSessions[0]?.shootTime ?? null,
    createdAt: row.createdAt ? String(row.createdAt) : null,
    bookings,
    upcomingSessions,
    availability: {
      workingDays: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
      workingHours: {
        start: settings.openTime,
        end: settings.closeTime,
      },
      unavailableDates: null,
      conflicts,
    },
  };
}
