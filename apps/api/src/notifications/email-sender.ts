import nodemailer from "nodemailer";
import type { RenderedEmail } from "./email-template";

export interface EmailMessage {
  from: string;
  to: string[];
  subject: string;
  text: string;
}

export interface EmailTransport {
  sendMail(message: EmailMessage): Promise<{ messageId?: string }>;
  close?(): void;
}

export interface SmtpTransportOptions {
  host: string;
  port: number;
  secure: boolean;
  requireTLS?: boolean;
  ignoreTLS?: boolean;
  user: string;
  pass: string;
  connectionTimeoutMs?: number;
  greetingTimeoutMs?: number;
  socketTimeoutMs?: number;
}

const DEFAULT_SMTP_TIMEOUT_MS = 10_000;
const DEFAULT_SMTP_SOCKET_TIMEOUT_MS = 15_000;

/**
 * Create a nodemailer SMTP transport enforcing TLS (either implicit TLS via secure=true
 * or mandatory STARTTLS via requireTLS=true). Plaintext SMTP is strictly rejected.
 */
export function createSmtpEmailTransport(options: SmtpTransportOptions): EmailTransport {
  if (options.ignoreTLS === true) {
    throw new Error("SMTP transport forbids ignoreTLS; unencrypted SMTP is not allowed");
  }
  const hasTls = options.secure === true || options.requireTLS === true;
  if (!hasTls) {
    throw new Error("SMTP transport requires TLS (secure=true or requireTLS=true)");
  }
  if (!options.host || /\s/.test(options.host)) {
    throw new Error("SMTP_HOST is invalid");
  }
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw new Error("SMTP_PORT must be between 1 and 65535");
  }
  if (!options.user || !options.pass) {
    throw new Error("SMTP credentials are required");
  }

  const transporter = nodemailer.createTransport({
    host: options.host,
    port: options.port,
    secure: options.secure,
    requireTLS: options.secure ? undefined : true,
    ignoreTLS: false,
    auth: {
      user: options.user,
      pass: options.pass,
    },
    connectionTimeout: options.connectionTimeoutMs ?? DEFAULT_SMTP_TIMEOUT_MS,
    greetingTimeout: options.greetingTimeoutMs ?? DEFAULT_SMTP_TIMEOUT_MS,
    socketTimeout: options.socketTimeoutMs ?? DEFAULT_SMTP_SOCKET_TIMEOUT_MS,
    tls: {
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
    },
  });

  return {
    async sendMail(message: EmailMessage): Promise<{ messageId?: string }> {
      const info = await transporter.sendMail({
        from: message.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
      });
      return { messageId: info.messageId };
    },
    close(): void {
      transporter.close();
    },
  };
}

export interface NotificationEmailSenderOptions {
  from: string;
  to: string[];
  transport: EmailTransport;
}

export class NotificationEmailSender {
  private readonly from: string;
  private readonly to: string[];
  private readonly transport: EmailTransport;

  constructor(options: NotificationEmailSenderOptions) {
    if (!options.from) {
      throw new Error("NOTIFICATION_EMAIL_FROM is required");
    }
    if (options.to.length < 1 || options.to.length > 3) {
      throw new Error("NOTIFICATION_EMAIL_TO must contain 1 to 3 addresses");
    }
    this.from = options.from;
    this.to = [...options.to];
    this.transport = options.transport;
  }

  async send(email: RenderedEmail): Promise<{ messageId?: string }> {
    return this.transport.sendMail({
      from: this.from,
      to: this.to,
      subject: email.subject,
      text: email.text,
    });
  }

  close(): void {
    this.transport.close?.();
  }
}
