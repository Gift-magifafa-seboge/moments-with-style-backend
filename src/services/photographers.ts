import { randomUUID } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "../config/database";
import { HttpError } from "../http/errors";
import { pagePayload, readPage } from "../http/pagination";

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

export async function getPhotographer(id: string) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, full_name AS fullName, email, phone, is_active AS isActive, created_at AS createdAt
     FROM photographers WHERE id = ?`,
    [id],
  );
  const row = rows[0];
  if (!row) throw new HttpError(404, "Photographer not found");
  return {
    id: String(row.id),
    fullName: String(row.fullName),
    email: row.email ? String(row.email) : "",
    phone: row.phone ? String(row.phone) : "",
    isActive: Boolean(row.isActive),
    avatarUrl: null,
    assignedBookingsCount: null,
    upcomingSessionDate: null,
    upcomingSessionTime: null,
    createdAt: row.createdAt ? String(row.createdAt) : null,
    bookings: [],
    upcomingSessions: [],
    availability: null,
  };
}
