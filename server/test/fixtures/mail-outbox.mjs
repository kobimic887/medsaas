// Preloaded into the real server so no test mail ever reaches a mail host: messages are
// appended to MAIL_OUTBOX, and sending fails while the file `${MAIL_OUTBOX}.down` exists.
import { appendFileSync, existsSync } from 'node:fs';
import nodemailer from 'nodemailer';

const outbox = process.env.MAIL_OUTBOX;
nodemailer.createTransport = () => ({
  verify: async () => { if (existsSync(`${outbox}.down`)) throw new Error('mail host is down (fixture)'); },
  sendMail: async (message) => {
    // Slow, like a real mail host: a caller that waits for the send is visible in its response time.
    await new Promise((resolve) => { setTimeout(resolve, 700); });
    appendFileSync(outbox, `${JSON.stringify(message)}\n`);
  },
});
