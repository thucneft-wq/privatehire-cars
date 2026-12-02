import assert from "node:assert/strict";
import nodemailer from "nodemailer";
import { config } from "../src/config.js";
import { SmtpEmailProvider } from "../src/email/SmtpEmailProvider.js";

/**
 * Verifies the RFC 5322 From header branding ("PrivateHire Cars <sender>").
 * Sends a live SMTP email only when ALLOW_LIVE_SMTP_TEST=true and
 * LIVE_SMTP_TEST_RECIPIENT are explicitly configured.
 */
async function main() {
  assert.equal(config.email.smtp.fromName, "PrivateHire Cars");

  const rawFrom = config.email.smtp.from || config.email.smtp.user || "noreply@privatehire.test";
  const angleMatch = rawFrom.match(/<([^>]+)>/);
  const fromAddress = (angleMatch ? angleMatch[1] : rawFrom).trim();
  const sampleRecipient = (process.env.LIVE_SMTP_TEST_RECIPIENT || "customer@example.com").trim();

  const streamTransporter = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const compiled = await streamTransporter.sendMail({
    from: { name: config.email.smtp.fromName, address: fromAddress },
    to: sampleRecipient,
    replyTo: config.email.replyTo,
    subject: "PrivateHire Cars — Sender Branding Verification",
    text: "Sender branding verification email.",
  });
  const rawMessage = compiled.message.toString("utf8");
  const headerBlock = rawMessage.split(/\r?\n\r?\n/)[0];
  const fromHeader = headerBlock.split(/\r?\n/).find((l) => /^From:/i.test(l)) ?? "";
  const toHeader = headerBlock.split(/\r?\n/).find((l) => /^To:/i.test(l)) ?? "";

  assert.equal(fromHeader, `From: PrivateHire Cars <${fromAddress}>`);
  assert.equal(toHeader, `To: ${sampleRecipient}`);

  let liveSent = false;
  if (process.env.ALLOW_LIVE_SMTP_TEST === "true") {
    assert.equal(config.email.provider, "SMTP");
    assert.equal(config.email.testMode, false);
    assert(process.env.LIVE_SMTP_TEST_RECIPIENT, "LIVE_SMTP_TEST_RECIPIENT is required when ALLOW_LIVE_SMTP_TEST=true");

    const provider = new SmtpEmailProvider(config.email.smtp, 10_000);
    await provider.send({
      to: sampleRecipient,
      toName: "Authorised Test Customer",
      subject: "PrivateHire Cars — Sender Branding Verification",
      body: "This is a live SMTP test email confirming the PrivateHire Cars sender display name.",
      html: "<p>This is a live SMTP test email confirming the <strong>PrivateHire Cars</strong> sender display name.</p>",
      enquiryCode: "Sender branding test",
      replyTo: config.email.replyTo,
    });
    liveSent = true;
  }

  console.log(
    JSON.stringify({
      ok: true,
      fromNameConfig: config.email.fromName,
      fromHeaderStartsWith: "From: PrivateHire Cars <",
      liveSent,
    }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
