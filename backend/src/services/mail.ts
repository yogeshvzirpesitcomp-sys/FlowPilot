import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';

interface Mail {
  to: string;
  subject: string;
  text: string;
}
interface MailProvider {
  send(mail: Mail): Promise<void>;
}

const consoleMail: MailProvider = {
  async send({ to, subject, text }) {
    if (env.NODE_ENV === 'test') return;
    console.log(`\n--- mock email ---\nTo: ${to}\nSubject: ${subject}\n\n${text}\n------------------\n`);
  },
};

function smtpMail(url: string): MailProvider {
  const transport = nodemailer.createTransport(url);
  return {
    async send(mail) {
      await transport.sendMail({ from: env.MAIL_FROM, ...mail });
    },
  };
}

export const mailer: MailProvider = env.SMTP_URL ? smtpMail(env.SMTP_URL) : consoleMail;

/** Email is never allowed to break the action that triggered it. */
export async function sendMail(mail: Mail) {
  try {
    await mailer.send(mail);
  } catch (err) {
    logger.error({ err, subject: mail.subject }, 'Email could not be sent');
  }
}
