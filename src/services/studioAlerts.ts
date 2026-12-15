import { env } from "../config/env";
import { sendEmail } from "./mailer";
import { recordOutboundNotification } from "./notifications";

type StudioAlertInput = {
  bookingId: string;
  reference: string;
  kind: "booking_new_request" | "payment_proof_submitted";
  subject: string;
  text: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
};

/**
 * Notify the studio inbox without failing the customer-facing flow.
 * Uses STUDIO_INBOX_EMAIL (or SMTP_REPLY_TO / SMTP_FROM fallback).
 */
export async function notifyStudioInbox(input: StudioAlertInput): Promise<boolean> {
  const inbox = env.studio.inbox.trim();
  if (!inbox) {
    await recordOutboundNotification({
      bookingId: input.bookingId,
      title:
        input.kind === "booking_new_request"
          ? "Studio booking alert skipped"
          : "Studio proof alert skipped",
      message: `Studio inbox is not configured. Set STUDIO_INBOX_EMAIL. Reference ${input.reference}.`,
      type: input.kind,
      category: input.kind === "booking_new_request" ? "booking" : "payment",
      channel: "email",
      recipientName: env.brevo.senderName,
      recipientEmail: "",
      recipientPhone: "",
      subject: input.subject,
      outboundBody: input.text,
      sent: false,
      error: "STUDIO_INBOX_EMAIL is not configured",
    });
    return false;
  }

  try {
    await sendEmail({
      to: inbox,
      toName: env.brevo.senderName,
      subject: input.subject,
      text: input.text,
      replyTo: input.customerEmail,
      replyToName: input.customerName,
    });
    await recordOutboundNotification({
      bookingId: input.bookingId,
      title:
        input.kind === "booking_new_request"
          ? "Studio booking alert sent"
          : "Studio proof alert sent",
      message: `Studio alert emailed to ${inbox} for ${input.reference}.`,
      type: input.kind,
      category: input.kind === "booking_new_request" ? "booking" : "payment",
      channel: "email",
      recipientName: env.brevo.senderName,
      recipientEmail: inbox,
      recipientPhone: "",
      subject: input.subject,
      outboundBody: input.text,
      sent: true,
      error: null,
    });
    return true;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unknown email error";
    await recordOutboundNotification({
      bookingId: input.bookingId,
      title:
        input.kind === "booking_new_request"
          ? "Studio booking alert failed"
          : "Studio proof alert failed",
      message: `Studio alert could not be sent for ${input.reference}. ${reason}`,
      type: input.kind,
      category: input.kind === "booking_new_request" ? "booking" : "payment",
      channel: "email",
      recipientName: env.brevo.senderName,
      recipientEmail: inbox,
      recipientPhone: "",
      subject: input.subject,
      outboundBody: input.text,
      sent: false,
      error: reason,
    });
    return false;
  }
}

export function studioDashboardUrl(): string {
  return `${env.publicSiteUrl}/login`;
}
