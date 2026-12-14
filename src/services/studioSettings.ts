import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "../config/database";
import { HttpError } from "../http/errors";
import { parseTimeToMinutes } from "../studio/rules";

export type StudioSettings = {
  studioName: string;
  whatsappDisplay: string;
  whatsappE164: string;
  addressLines: string[];
  mapsQuery: string;
  operatingDaysLabel: string;
  closedDaysLabel: string;
  openTime: string;
  closeTime: string;
  timezone: string;
  sessionBufferMinutes: number;
  maxFreeAttendees: number;
};

export type StudioSchedule = StudioSettings & {
  openMinutes: number;
  closeMinutes: number;
  closedWeekdays: string[];
};

const DAY_TO_SHORT: Record<string, string> = {
  sunday: "Sun",
  monday: "Mon",
  tuesday: "Tue",
  wednesday: "Wed",
  thursday: "Thu",
  friday: "Fri",
  saturday: "Sat",
};

const DEFAULTS = {
  studioName: "Moments With Style",
  whatsappDisplay: "082 473 8066",
  whatsappE164: "27824738066",
  addressLines: ["296 Francis Baard", "Prime Towers", "4th Floor, 403", "Pretoria CBD"],
  mapsQuery: "296 Francis Baard, Prime Towers, Pretoria CBD",
  operatingDaysLabel: "Tuesday–Sunday",
  closedDaysLabel: "Monday",
  closedWeekdays: ["Mon"],
  openTime: "08:00",
  closeTime: "17:00",
  timezone: "Africa/Johannesburg",
  sessionBufferMinutes: 15,
  maxFreeAttendees: 4,
};

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
  } catch {
    // Plain text, one line per address line.
  }
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function weekdaysFromLabel(label: string): string[] {
  const found = Object.entries(DAY_TO_SHORT)
    .filter(([name, short]) => new RegExp(`\\b${name}\\b|\\b${short}\\b`, "i").test(label))
    .map(([, short]) => short);
  return found.length ? found : ["Mon"];
}

function toSchedule(row: RowDataPacket): StudioSchedule {
  const openTime = String(row.open_time);
  const closeTime = String(row.close_time);
  return {
    studioName: String(row.studio_name),
    whatsappDisplay: String(row.whatsapp_display),
    whatsappE164: String(row.whatsapp_e164),
    addressLines: asStringArray(row.address_lines),
    mapsQuery: String(row.maps_query),
    operatingDaysLabel: String(row.operating_days_label),
    closedDaysLabel: String(row.closed_days_label),
    openTime,
    closeTime,
    timezone: String(row.timezone),
    sessionBufferMinutes: Number(row.session_buffer_minutes),
    maxFreeAttendees: Number(row.max_free_attendees),
    openMinutes: parseTimeToMinutes(openTime) ?? 8 * 60,
    closeMinutes: parseTimeToMinutes(closeTime) ?? 17 * 60,
    closedWeekdays: String(row.closed_weekdays)
      .split(",")
      .map((day) => day.trim())
      .filter(Boolean),
  };
}

export function toPublishedSettings(schedule: StudioSchedule): StudioSettings {
  return {
    studioName: schedule.studioName,
    whatsappDisplay: schedule.whatsappDisplay,
    whatsappE164: schedule.whatsappE164,
    addressLines: schedule.addressLines,
    mapsQuery: schedule.mapsQuery,
    operatingDaysLabel: schedule.operatingDaysLabel,
    closedDaysLabel: schedule.closedDaysLabel,
    openTime: schedule.openTime,
    closeTime: schedule.closeTime,
    timezone: schedule.timezone,
    sessionBufferMinutes: schedule.sessionBufferMinutes,
    maxFreeAttendees: schedule.maxFreeAttendees,
  };
}

let legacyScheduleAdjusted = false;

export async function ensureStudioSettings(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS studio_settings (
      id TINYINT UNSIGNED PRIMARY KEY,
      studio_name VARCHAR(120) NOT NULL,
      whatsapp_display VARCHAR(40) NOT NULL,
      whatsapp_e164 VARCHAR(20) NOT NULL,
      address_lines TEXT NOT NULL,
      maps_query VARCHAR(200) NOT NULL,
      operating_days_label VARCHAR(80) NOT NULL,
      closed_days_label VARCHAR(80) NOT NULL,
      closed_weekdays VARCHAR(40) NOT NULL,
      open_time CHAR(5) NOT NULL,
      close_time CHAR(5) NOT NULL,
      timezone VARCHAR(64) NOT NULL,
      session_buffer_minutes INT NOT NULL,
      max_free_attendees INT NOT NULL
    )
  `);
  const [rows] = await pool.query<RowDataPacket[]>("SELECT id FROM studio_settings WHERE id = 1");
  if (rows[0]) {
    if (!legacyScheduleAdjusted) {
      legacyScheduleAdjusted = true;
      // Align live DB with the published 15-minute studio reset.
      await pool.query(
        "UPDATE studio_settings SET session_buffer_minutes = 15 WHERE id = 1 AND session_buffer_minutes = 5",
      );
      // Studio is closed Mondays (was Sunday).
      await pool.query(
        `UPDATE studio_settings
         SET operating_days_label = ?, closed_days_label = ?, closed_weekdays = ?
         WHERE id = 1 AND closed_weekdays = 'Sun'`,
        [DEFAULTS.operatingDaysLabel, DEFAULTS.closedDaysLabel, DEFAULTS.closedWeekdays.join(",")],
      );
    }
    return;
  }
  await pool.query(
    `INSERT INTO studio_settings (
       id, studio_name, whatsapp_display, whatsapp_e164, address_lines, maps_query,
       operating_days_label, closed_days_label, closed_weekdays, open_time, close_time,
       timezone, session_buffer_minutes, max_free_attendees
     ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEFAULTS.studioName,
      DEFAULTS.whatsappDisplay,
      DEFAULTS.whatsappE164,
      JSON.stringify(DEFAULTS.addressLines),
      DEFAULTS.mapsQuery,
      DEFAULTS.operatingDaysLabel,
      DEFAULTS.closedDaysLabel,
      DEFAULTS.closedWeekdays.join(","),
      DEFAULTS.openTime,
      DEFAULTS.closeTime,
      DEFAULTS.timezone,
      DEFAULTS.sessionBufferMinutes,
      DEFAULTS.maxFreeAttendees,
    ],
  );
}

export async function getStudioSettings(): Promise<StudioSchedule> {
  await ensureStudioSettings();
  const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM studio_settings WHERE id = 1");
  const row = rows[0];
  if (!row) throw new HttpError(500, "Studio settings are missing");
  return toSchedule(row);
}

function readSettingsBody(body: unknown): StudioSettings & { closedWeekdays: string[] } {
  if (!body || typeof body !== "object") throw new HttpError(400, "Settings body is required");
  const input = body as Record<string, unknown>;
  const openTime = typeof input.openTime === "string" ? input.openTime : "";
  const closeTime = typeof input.closeTime === "string" ? input.closeTime : "";
  const openMinutes = parseTimeToMinutes(openTime);
  const closeMinutes = parseTimeToMinutes(closeTime);
  if (openMinutes === null || closeMinutes === null || openMinutes >= closeMinutes) {
    throw new HttpError(400, "Open and close times must be HH:mm, with open before close");
  }

  const studioName = typeof input.studioName === "string" ? input.studioName.trim() : "";
  const whatsappDisplay = typeof input.whatsappDisplay === "string" ? input.whatsappDisplay.trim() : "";
  const whatsappE164 = typeof input.whatsappE164 === "string" ? input.whatsappE164.trim() : "";
  const mapsQuery = typeof input.mapsQuery === "string" ? input.mapsQuery.trim() : "";
  const operatingDaysLabel =
    typeof input.operatingDaysLabel === "string" ? input.operatingDaysLabel.trim() : "";
  const closedDaysLabel = typeof input.closedDaysLabel === "string" ? input.closedDaysLabel.trim() : "";
  const timezone = typeof input.timezone === "string" ? input.timezone.trim() : "";
  const addressLines = asStringArray(input.addressLines);
  const sessionBufferMinutes = Number(input.sessionBufferMinutes);
  const maxFreeAttendees = Number(input.maxFreeAttendees);

  if (!studioName || !whatsappDisplay || !whatsappE164 || !mapsQuery || !operatingDaysLabel || !closedDaysLabel) {
    throw new HttpError(400, "Studio name, WhatsApp, address search, and day labels are required");
  }
  if (!addressLines.length) throw new HttpError(400, "At least one address line is required");
  try {
    Intl.DateTimeFormat("en-CA", { timeZone: timezone });
  } catch {
    throw new HttpError(400, "Timezone is not recognized");
  }
  if (!Number.isInteger(sessionBufferMinutes) || sessionBufferMinutes < 0 || sessionBufferMinutes > 180) {
    throw new HttpError(400, "Session buffer must be a whole number of minutes from 0 to 180");
  }
  if (!Number.isInteger(maxFreeAttendees) || maxFreeAttendees < 0 || maxFreeAttendees > 20) {
    throw new HttpError(400, "Free attendees must be a whole number from 0 to 20");
  }

  return {
    studioName,
    whatsappDisplay,
    whatsappE164,
    addressLines,
    mapsQuery,
    operatingDaysLabel,
    closedDaysLabel,
    openTime,
    closeTime,
    timezone,
    sessionBufferMinutes,
    maxFreeAttendees,
    closedWeekdays: weekdaysFromLabel(closedDaysLabel),
  };
}

export async function saveStudioSettings(body: unknown): Promise<StudioSettings> {
  const settings = readSettingsBody(body);
  await ensureStudioSettings();
  const [result] = await pool.query<ResultSetHeader>(
    `UPDATE studio_settings SET
       studio_name = ?, whatsapp_display = ?, whatsapp_e164 = ?, address_lines = ?, maps_query = ?,
       operating_days_label = ?, closed_days_label = ?, closed_weekdays = ?, open_time = ?, close_time = ?,
       timezone = ?, session_buffer_minutes = ?, max_free_attendees = ?
     WHERE id = 1`,
    [
      settings.studioName,
      settings.whatsappDisplay,
      settings.whatsappE164,
      JSON.stringify(settings.addressLines),
      settings.mapsQuery,
      settings.operatingDaysLabel,
      settings.closedDaysLabel,
      settings.closedWeekdays.join(","),
      settings.openTime,
      settings.closeTime,
      settings.timezone,
      settings.sessionBufferMinutes,
      settings.maxFreeAttendees,
    ],
  );
  void result;
  return toPublishedSettings(await getStudioSettings());
}
