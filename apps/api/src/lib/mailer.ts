/**
 * Outbound email (COM-62). The API sends exactly one kind of message today — the password reset
 * link — and has no provider yet: the choice (Resend, Postmark, SES) comes with staging, because
 * it needs an account and DNS records. Until then the interface is the contract and two small
 * transports cover development and tests without pretending to deliver anything.
 */
export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/**
 * Development transport: the message goes to the log, minus nothing — the reset link is the whole
 * point of looking at it. Never wire this into production; the config refuses it there.
 */
export function consoleMailer(log: (line: string) => void = console.log): Mailer {
  return {
    async send(mail) {
      log(`[mail] to=${mail.to} subject=${JSON.stringify(mail.subject)}\n${mail.text}`);
    },
  };
}

/** Test transport: keeps every message so a test can read the token it carried. */
export function memoryMailer(): Mailer & { sent: Mail[] } {
  const sent: Mail[] = [];
  return {
    sent,
    async send(mail) {
      sent.push(mail);
    },
  };
}
