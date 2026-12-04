import type { RowDataPacket } from "mysql2";
import { pool } from "../config/database";
import { HttpError } from "../http/errors";
import { pagePayload, readPage } from "../http/pagination";

function toItem(row: RowDataPacket) {
  return {
    id: String(row.id),
    title: String(row.title),
    message: String(row.message),
    type: row.type ? String(row.type) : null,
    category: row.category ? String(row.category) : null,
    bookingId: row.bookingId ? String(row.bookingId) : null,
    bookingReference: row.bookingReference ? String(row.bookingReference) : null,
    clientName: row.clientName ? String(row.clientName) : null,
    createdAt: row.createdAt ? String(row.createdAt) : null,
    isRead: row.isRead === null ? null : Boolean(row.isRead),
    deliveryStatus: row.deliveryStatus ? String(row.deliveryStatus) : null,
    rawDeliveryStatus: null,
    channel: row.channel ? String(row.channel) : null,
  };
}

const SELECT = `
  SELECT n.id, n.title, n.message, n.type, n.category, n.booking_id AS bookingId,
         b.reference AS bookingReference, c.full_name AS clientName, n.created_at AS createdAt,
         n.is_read AS isRead, n.delivery_status AS deliveryStatus, n.channel
  FROM notifications n
  LEFT JOIN bookings b ON b.id = n.booking_id
  LEFT JOIN clients c ON c.id = b.client_id
`;

export async function listNotifications(query: Record<string, unknown>) {
  const page = readPage(query);
  const [rows] = await pool.query<RowDataPacket[]>(`${SELECT} ORDER BY n.created_at DESC`);
  const items = rows.map(toItem);
  return pagePayload(items.slice(page.offset, page.offset + page.pageSize), items.length, page);
}

export async function notificationSummary() {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT
       COUNT(*) AS total,
       SUM(delivery_status = 'pending') AS pending,
       SUM(delivery_status = 'sent') AS sent,
       SUM(delivery_status = 'failed') AS failed
     FROM notifications`,
  );
  return {
    total: Number(rows[0]?.total ?? 0),
    pending: Number(rows[0]?.pending ?? 0),
    sent: Number(rows[0]?.sent ?? 0),
    failed: Number(rows[0]?.failed ?? 0),
  };
}

export async function getNotification(id: string) {
  const [rows] = await pool.query<RowDataPacket[]>(`${SELECT} WHERE n.id = ?`, [id]);
  const row = rows[0];
  if (!row) throw new HttpError(404, "Notification not found");
  return { ...toItem(row), recipient: null, history: null };
}
