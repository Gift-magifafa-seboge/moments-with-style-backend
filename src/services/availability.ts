import type { RowDataPacket } from "mysql2";
import { pool } from "../config/database";
import { HttpError } from "../http/errors";
import { overlappingCount, studioCapacity } from "./bookings";
import {
  STUDIO_CLOSE_MINUTES,
  STUDIO_OPEN_MINUTES,
  isSunday,
  minutesToTime,
  todayInJohannesburg,
} from "../studio/rules";

export async function monthAvailability(month: string, packageId: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, "month must be YYYY-MM");
  const [yearText, monthText] = month.split("-");
  const year = Number(yearText);
  const monthIndex = Number(monthText) - 1;
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const today = todayInJohannesburg();
  const days = [];
  for (let day = 1; day <= lastDay; day += 1) {
    const date = `${month}-${String(day).padStart(2, "0")}`;
    days.push({
      date,
      available: date >= today && !isSunday(date),
    });
  }
  void packageId;
  return days;
}

export async function daySlots(date: string, packageId: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "date must be YYYY-MM-DD");
  if (isSunday(date) || date < todayInJohannesburg()) return [];

  const [packages] = await pool.query<RowDataPacket[]>(
    "SELECT duration_minutes FROM packages WHERE id = ? AND is_active = 1",
    [packageId],
  );
  const duration = Number(packages[0]?.duration_minutes);
  if (!duration) throw new HttpError(400, "Unknown package");

  const capacity = await studioCapacity();
  const slots = [];
  for (
    let start = STUDIO_OPEN_MINUTES;
    start + duration <= STUDIO_CLOSE_MINUTES;
    start += 15
  ) {
    const overlaps = await overlappingCount(date, start, duration);
    if (overlaps < capacity) {
      slots.push({
        startTime: minutesToTime(start),
        endTime: minutesToTime(start + duration),
      });
    }
  }
  return slots;
}
