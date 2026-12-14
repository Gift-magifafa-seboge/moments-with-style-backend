import type { RowDataPacket } from "mysql2";
import { pool } from "../config/database";
import { HttpError } from "../http/errors";
import { overlappingCount, studioCapacity } from "./bookings";
import { expireUnpaidHolds } from "./paymentProof";
import { getStudioSettings } from "./studioSettings";
import { minutesToTime, todayInTimezone, weekdayInTimezone } from "../studio/rules";

function isClosed(date: string, timezone: string, closedWeekdays: string[]): boolean {
  return closedWeekdays.includes(weekdayInTimezone(date, timezone));
}

export async function monthAvailability(month: string, packageId: string) {
  await expireUnpaidHolds();
  if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, "month must be YYYY-MM");
  const settings = await getStudioSettings();
  const [yearText, monthText] = month.split("-");
  const year = Number(yearText);
  const monthIndex = Number(monthText) - 1;
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const today = todayInTimezone(settings.timezone);
  const days = [];
  for (let day = 1; day <= lastDay; day += 1) {
    const date = `${month}-${String(day).padStart(2, "0")}`;
    days.push({
      date,
      available: date >= today && !isClosed(date, settings.timezone, settings.closedWeekdays),
    });
  }
  void packageId;
  return days;
}

export async function daySlots(date: string, packageId: string) {
  await expireUnpaidHolds();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "date must be YYYY-MM-DD");
  const settings = await getStudioSettings();
  if (isClosed(date, settings.timezone, settings.closedWeekdays) || date < todayInTimezone(settings.timezone)) {
    return [];
  }

  const [packages] = await pool.query<RowDataPacket[]>(
    "SELECT duration_minutes FROM packages WHERE id = ? AND is_active = 1",
    [packageId],
  );
  const duration = Number(packages[0]?.duration_minutes);
  if (!duration) throw new HttpError(400, "Unknown package");

  const capacity = await studioCapacity();
  const buffer = settings.sessionBufferMinutes;
  const span = duration + buffer;

  // Candidate starts every 15 minutes that do not collide with existing bookings.
  const candidates: number[] = [];
  for (
    let start = settings.openMinutes;
    start + duration <= settings.closeMinutes;
    start += 15
  ) {
    const overlaps = await overlappingCount(date, start, duration, buffer);
    if (overlaps < capacity) candidates.push(start);
  }

  // Pack so offered slots do not mutually overlap when capacity is limited.
  // With capacity 1 this yields non-overlapping starts (session + buffer).
  const packed: number[] = [];
  for (const start of candidates) {
    const end = start + span;
    const conflicts = packed.filter((taken) => start < taken + span && taken < end).length;
    if (conflicts < capacity) packed.push(start);
  }

  return packed.map((start) => ({
    startTime: minutesToTime(start),
    endTime: minutesToTime(start + duration),
  }));
}
