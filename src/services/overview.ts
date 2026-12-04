import type { RowDataPacket } from "mysql2";
import { pool } from "../config/database";
import { listBookings } from "./bookings";
import { todayInJohannesburg } from "../studio/rules";

export async function overviewMetrics() {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT
       COUNT(*) AS totalBookings,
       SUM(status = 'pending_approval') AS pendingReview,
       SUM(status = 'awaiting_deposit') AS awaitingDeposit,
       SUM(status = 'confirmed') AS confirmedBookings
     FROM bookings`,
  );
  const row = rows[0];
  return {
    totalBookings: Number(row?.totalBookings ?? 0),
    pendingReview: Number(row?.pendingReview ?? 0),
    awaitingDeposit: Number(row?.awaitingDeposit ?? 0),
    confirmedBookings: Number(row?.confirmedBookings ?? 0),
  };
}

export async function recentBookings() {
  const bookings = await listBookings({});
  return bookings.slice(0, 8);
}

export async function upcomingSessions() {
  const today = todayInJohannesburg();
  const bookings = await listBookings({ dateFrom: today });
  return bookings
    .filter((booking) =>
      ["pending_approval", "awaiting_deposit", "confirmed"].includes(booking.status),
    )
    .slice(0, 8);
}
