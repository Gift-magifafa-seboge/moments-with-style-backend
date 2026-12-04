export const STUDIO_TIMEZONE = "Africa/Johannesburg";
export const STUDIO_OPEN_MINUTES = 8 * 60;
export const STUDIO_CLOSE_MINUTES = 17 * 60;
export const SESSION_BUFFER_MINUTES = 15;
export const MAX_FREE_ATTENDEES = 4;

export function todayInJohannesburg(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: STUDIO_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function weekdayInJohannesburg(isoDate: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: STUDIO_TIMEZONE,
    weekday: "short",
  }).format(new Date(`${isoDate}T12:00:00+02:00`));
}

export function isSunday(isoDate: string): boolean {
  return weekdayInJohannesburg(isoDate) === "Sun";
}

export function parseTimeToMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function minutesToTime(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function depositAmount(priceZar: number): number {
  return Math.round(priceZar / 2);
}
