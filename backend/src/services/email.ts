import { config } from '../config.js';

export async function sendEmail(to: string, subject: string, html: string): Promise<void> {
  if (!config.email.resendApiKey) {
    // The body can hold a password reset link, so it's only printed locally.
    const body = process.env.NODE_ENV === 'production' ? '' : ` to ${to}\n${html}`;
    console.warn(`[email] RESEND_API_KEY not set; skipping email "${subject}"${body}`);
    return;
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.email.resendApiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: config.email.fromAddress,
      to,
      subject,
      html
    })
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`Failed to send email via Resend (${response.status}): ${body}`);
  }
}
