import assert from "node:assert/strict";
import { sendEmail } from "../src/email/index.js";

async function main() {
  const testRecipient = process.env.EMAIL_TEST_RECIPIENT || "sandbox@test.local";

  const nonOtp = await sendEmail({
    customerEmail: "customer-a@example.com",
    customerName: "Customer A",
    subject: "Booking Confirmation Test",
    body: "Booking confirmation body",
    enquiryCode: "Booking confirmation",
  });

  assert.equal(nonOtp.ok, true);
  if (nonOtp.ok) {
    assert.equal(nonOtp.deliveredTo, testRecipient);
    assert.equal(nonOtp.redirected, true);
  }

  const otp = await sendEmail({
    customerEmail: "real-otp@example.com",
    customerName: "OTP User",
    subject: "OTP Test",
    body: "Your OTP is 123456",
    enquiryCode: "Verification code",
    bypassTestMode: true,
  });

  assert.equal(otp.ok, true);
  if (otp.ok) {
    assert.equal(otp.deliveredTo, "real-otp@example.com");
    assert.equal(otp.redirected, false);
  }

  console.log(JSON.stringify({ ok: true, nonOtp, otp }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
