import { env } from "../config/env";
import { HttpError } from "../http/errors";
import { sendEmail } from "./mailer";

const emailPattern = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

export async function sendContactEnquiry(body: unknown) {
  const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const fullName = text(input.fullName, 100);
  const email = text(input.email, 120);
  const phone = text(input.phone, 30);
  const subject = text(input.subject, 120).replace(/[\r\n]+/g, " ");
  const message = text(input.message, 2000);

  if (!fullName || !email || !subject || !message) {
    throw new HttpError(400, "Name, email, subject, and message are required");
  }
  if (!emailPattern.test(email)) throw new HttpError(400, "Enter a valid email address");
  if (!env.studio.inbox) {
    throw new HttpError(503, "The studio inbox is not configured.");
  }

  const textBody = [
    `${fullName} sent a message from the Moments With Style website.`,
    "",
    `Email: ${email}`,
    phone ? `Phone: ${phone}` : "Phone: not given",
    "",
    message,
  ].join("\n");

  await sendEmail({
    to: env.studio.inbox,
    toName: env.brevo.senderName,
    subject: `Website enquiry: ${subject}`,
    text: textBody,
    replyTo: email,
    replyToName: fullName,
  });

  return {
    ok: true,
    message: "Your message was sent. The studio will get back to you.",
  };
}
