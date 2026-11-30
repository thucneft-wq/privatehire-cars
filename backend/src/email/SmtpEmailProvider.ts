import nodemailer, { type Transporter } from "nodemailer";
import type { EmailMessage, EmailProvider } from "./EmailProvider.js";

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}

export class SmtpEmailProvider implements EmailProvider {
  readonly name = "SMTP" as const;
  private readonly transporter: Transporter;

  constructor(
    private readonly cfg: SmtpConfig,
    timeoutMs: number,
  ) {
    this.transporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: {
        user: cfg.user,
        pass: cfg.pass,
      },
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
    });
  }

  async send(msg: EmailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: this.cfg.from || this.cfg.user,
      to: msg.to,
      replyTo: msg.replyTo,
      subject: msg.subject,
      text: msg.body,
      html: msg.html,
    });
  }
}
