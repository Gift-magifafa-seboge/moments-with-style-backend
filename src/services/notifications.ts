import { randomUUID } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "../config/database";
import { HttpError } from "../http/errors";
import { pagePayload, readPage } from "../http/pagination";
import { sendEmail, sendSms } from "./mailer";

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

const DETAIL_SELECT = `
  ${SELECT.replace("n.channel", "n.channel, n.recipient_name AS recipientName, n.recipient_email AS recipientEmail, n.recipient_phone AS recipientPhone, n.subject, n.outbound_body AS outboundBody")}
`;

let schemaReady: Promise<void> | null = null;

async function columnExists(column: string): Promise<boolean> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND COLUMN_NAME = ?`,
    [column],
  );
  return Number(rows[0]?.total ?? 0) > 0;
}

export function ensureNotificationSchema(): Promise<void> {
  schemaReady ??= (async () => {
    const additions: Array<[string, string]> = [
      ["recipient_name", "VARCHAR(160) NULL"],
      ["recipient_email", "VARCHAR(160) NULL"],
      ["recipient_phone", "VARCHAR(40) NULL"],
      ["subject", "VARCHAR(200) NULL"],
      ["outbound_body", "TEXT NULL"],
    ];
    for (const [name, definition] of additions) {
      if (!(await columnExists(name))) {
        await pool.query(`ALTER TABLE notifications ADD COLUMN ${name} ${definition}`);
      }
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS notification_delivery_attempts (
        id CHAR(36) PRIMARY KEY,
        notification_id CHAR(36) NOT NULL,
        channel VARCHAR(40) NULL,
        status VARCHAR(40) NOT NULL,
        error TEXT NULL,
        attempted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT fk_attempts_notification FOREIGN KEY (notification_id) REFERENCES notifications(id)
      )
    `);
  })().catch((error: unknown) => {
    schemaReady = null;
    throw error;
  });
  return schemaReady;
}

async function historyFor(notificationId: string) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, channel, status, error, attempted_at AS attemptedAt
     FROM notification_delivery_attempts
     WHERE notification_id = ?
     ORDER BY attempted_at ASC, id ASC`,
    [notificationId],
  );
  return rows.map((row) => ({
    id: String(row.id),
    attemptedAt: row.attemptedAt ? String(row.attemptedAt) : "",
    channel: row.channel ? String(row.channel) : null,
    status: row.status ? String(row.status) : "",
    error: row.error ? String(row.error) : null,
  }));
}

async function notificationDetail(id: string) {
  await ensureNotificationSchema();
  const [rows] = await pool.query<RowDataPacket[]>(`${DETAIL_SELECT} WHERE n.id = ?`, [id]);
  const row = rows[0];
  if (!row) throw new HttpError(404, "Notification not found");
  const [clients] = row.bookingId
    ? await pool.query<RowDataPacket[]>(
        `SELECT c.full_name AS name, c.email, c.phone
         FROM bookings b JOIN clients c ON c.id = b.client_id
         WHERE b.id = ?`,
        [row.bookingId],
      )
    : [[] as RowDataPacket[]];
  const client = clients[0];
  return {
    ...toItem(row),
    recipientName: row.recipientName ? String(row.recipientName) : client?.name ? String(client.name) : null,
    recipientEmail: row.recipientEmail ? String(row.recipientEmail) : client?.email ? String(client.email) : null,
    recipientPhone: row.recipientPhone ? String(row.recipientPhone) : client?.phone ? String(client.phone) : null,
    subject: row.subject ? String(row.subject) : null,
    outboundBody: row.outboundBody ? String(row.outboundBody) : null,
    recipient: {
      name: row.recipientName
        ? String(row.recipientName)
        : client?.name
          ? String(client.name)
          : null,
      email: row.recipientEmail
        ? String(row.recipientEmail)
        : client?.email
          ? String(client.email)
          : null,
      phone: row.recipientPhone
        ? String(row.recipientPhone)
        : client?.phone
          ? String(client.phone)
          : null,
    },
    history: await historyFor(id),
  };
}

function actionResult<T>(message: string, notification: T) {
  return { ok: true as const, message, notification };
}

export async function getNotification(id: string) {
  const detail = await notificationDetail(id);
  const { recipientName: _name, recipientEmail: _email, recipientPhone: _phone, subject: _subject, outboundBody: _body, ...publicDetail } =
    detail;
  return publicDetail;
}

async function setRead(id: string, isRead: boolean) {
  await ensureNotificationSchema();
  const [result] = await pool.query<ResultSetHeader>(
    "UPDATE notifications SET is_read = ? WHERE id = ?",
    [isRead ? 1 : 0, id],
  );
  if (result.affectedRows === 0) throw new HttpError(404, "Notification not found");
  return getNotification(id);
}

export async function markNotificationRead(id: string) {
  const notification = await setRead(id, true);
  return actionResult("Notification marked as read.", notification);
}

export async function markNotificationUnread(id: string) {
  const notification = await setRead(id, false);
  return actionResult("Notification marked as unread.", notification);
}

export async function markAllNotificationsRead() {
  await ensureNotificationSchema();
  const [result] = await pool.query<ResultSetHeader>(
    "UPDATE notifications SET is_read = 1 WHERE is_read = 0",
  );
  const updated = result.affectedRows;
  return {
    ok: true as const,
    message: updated === 0 ? "Every notification was already read." : "All notifications marked as read.",
    notification: null,
    updated,
  };
}

async function insertAttempt(notificationId: string, channel: string, status: string, error: string | null) {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO notification_delivery_attempts (id, notification_id, channel, status, error)
     VALUES (?, ?, ?, ?, ?)`,
    [id, notificationId, channel, status, error],
  );
  return id;
}

export async function recordOutboundNotification(input: {
  bookingId: string;
  title: string;
  message: string;
  type: string;
  category: string;
  channel: string;
  recipientName: string;
  recipientEmail: string;
  recipientPhone: string;
  subject: string;
  outboundBody: string;
  sent: boolean;
  error: string | null;
}) {
  await ensureNotificationSchema();
  const id = randomUUID();
  await pool.query(
    `INSERT INTO notifications (
       id, title, message, type, category, booking_id, delivery_status, channel,
       recipient_name, recipient_email, recipient_phone, subject, outbound_body
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.title,
      input.message,
      input.type,
      input.category,
      input.bookingId,
      input.sent ? "sent" : "failed",
      input.channel,
      input.recipientName,
      input.recipientEmail,
      input.recipientPhone,
      input.subject,
      input.outboundBody,
    ],
  );
  await insertAttempt(id, input.channel, input.sent ? "sent" : "failed", input.error);
}

export async function retryNotification(id: string) {
  const current = await notificationDetail(id);
  if (current.deliveryStatus !== "failed") {
    throw new HttpError(409, "Only a failed notification can be retried.");
  }

  const channel = (current.channel ?? "email").toLowerCase() === "sms" ? "sms" : "email";
  await pool.query("UPDATE notifications SET delivery_status = 'pending' WHERE id = ?", [id]);
  const attemptId = await insertAttempt(id, channel, "pending", null);

  let errorMessage: string | null = null;
  try {
    const body = current.outboundBody || current.message;
    if (channel === "sms") {
      if (!current.recipientPhone) throw new Error("This notification has no phone number.");
      await sendSms(current.recipientPhone, body);
    } else {
      if (!current.recipientEmail) throw new Error("This notification has no email address.");
      await sendEmail({
        to: current.recipientEmail,
        toName: current.recipientName ?? undefined,
        subject: current.subject || current.title,
        text: body,
      });
    }
    await pool.query(
      "UPDATE notification_delivery_attempts SET status = 'sent', error = NULL WHERE id = ?",
      [attemptId],
    );
    await pool.query("UPDATE notifications SET delivery_status = 'sent' WHERE id = ?", [id]);
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : "Delivery failed";
    await pool.query(
      "UPDATE notification_delivery_attempts SET status = 'failed', error = ? WHERE id = ?",
      [errorMessage, attemptId],
    );
    await pool.query("UPDATE notifications SET delivery_status = 'failed' WHERE id = ?", [id]);
  }

  const notification = await getNotification(id);
  return actionResult(
    errorMessage ? `Delivery failed again. ${errorMessage}` : "Notification sent again.",
    notification,
  );
}
