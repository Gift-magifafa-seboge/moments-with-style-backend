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
  const slots = [];
  for (
    let start = settings.openMinutes;
    start + duration <= settings.closeMinutes;
    start += 15
  ) {
    const overlaps = await overlappingCount(date, start, duration, settings.sessionBufferMinutes);
    if (overlaps < capacity) {
      slots.push({
        startTime: minutesToTime(start),
        endTime: minutesToTime(start + duration),
      });
    }
  }
  return slots;
}
