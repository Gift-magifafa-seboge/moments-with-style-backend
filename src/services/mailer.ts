import { env } from "../config/env";

const BREVO_URL = "https://api.brevo.com/v3/smtp/email";

export type MailMessage = {
  to: string;
  toName?: string;
  subject: string;
  text: string;
  replyTo?: string;
  replyToName?: string;
};

export async function sendEmail(message: MailMessage): Promise<void> {
  if (!env.brevo.apiKey || !env.brevo.from) {
    throw new Error("Brevo is not configured. Set BREVO_API_KEY and SMTP_FROM.");
  }

  const response = await fetch(BREVO_URL, {
    method: "POST",
    headers: {
      "api-key": env.brevo.apiKey,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      sender: { name: env.brevo.senderName, email: env.brevo.from },
      to: [{ email: message.to, name: message.toName }],
      replyTo: message.replyTo
        ? { email: message.replyTo, name: message.replyToName }
        : env.brevo.replyTo
          ? { email: env.brevo.replyTo }
          : undefined,
      subject: message.subject,
      textContent: message.text,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`Brevo could not send the email (${response.status}): ${detail}`);
  }
}

export async function sendSms(to: string, content: string): Promise<void> {
  const sender = process.env.BREVO_SMS_SENDER?.trim() || "";
  if (!env.brevo.apiKey || !sender) {
    throw new Error("SMS is not configured. Set BREVO_API_KEY and BREVO_SMS_SENDER.");
  }
  const recipient = to.replace(/[^\d]/g, "");
  if (!recipient) throw new Error("This notification has no phone number.");

  const response = await fetch("https://api.brevo.com/v3/transactionalSMS/sms", {
    method: "POST",
    headers: {
      "api-key": env.brevo.apiKey,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      sender,
      recipient,
      content: content.slice(0, 160),
      type: "transactional",
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`Brevo could not send the SMS (${response.status}): ${detail}`);
  }
}
