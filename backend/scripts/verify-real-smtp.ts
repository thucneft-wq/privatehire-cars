import assert from "node:assert/strict";
import { pool } from "../src/db.js";
import { config } from "../src/config.js";
import { emailSettings } from "../src/email/index.js";
import { createCustomerBooking } from "../src/services/customerEnquiryService.js";
import { payBooking } from "../src/services/checkoutService.js";
import { createStaffBooking } from "../src/services/staffBookingService.js";
import { callerVerificationStore } from "../src/services/callerVerificationService.js";

/**
 * Live SMTP verification script.
 * Requires explicit opt-in:
 *   ALLOW_LIVE_SMTP_TEST=true
 *   LIVE_SMTP_TEST_RECIPIENT=<authorised-test-email-distinct-from-smtp-sender>
 */
async function main() {
  if (process.env.ALLOW_LIVE_SMTP_TEST !== "true") {
    console.log(JSON.stringify({ skipped: true, reason: "Set ALLOW_LIVE_SMTP_TEST=true to run live SMTP verification." }));
    await pool.end();
    return;
  }

  const testCustomerEmail = (process.env.LIVE_SMTP_TEST_RECIPIENT || "").trim().toLowerCase();
  assert(testCustomerEmail, "LIVE_SMTP_TEST_RECIPIENT is required when ALLOW_LIVE_SMTP_TEST=true");
  assert.equal(emailSettings.provider, "SMTP");
  assert.equal(emailSettings.testMode, false);

  const rawSender = config.email.smtp.user || config.email.smtp.from;
  const senderMatch = rawSender.match(/<([^>]+)>/);
  const sender = (senderMatch ? senderMatch[1] : rawSender).trim().toLowerCase();
  assert.notEqual(testCustomerEmail, sender, "LIVE_SMTP_TEST_RECIPIENT must differ from the SMTP sender address");

  const [res]: any = await pool.execute(
    "INSERT INTO customers (full_name, email, phone, password_hash) VALUES (?, ?, ?, ?)",
    ["Authorised Test Customer", testCustomerEmail, "07700900222", "hash"],
  );
  const customerId = Number(res.insertId);
  const createdRefs: string[] = [];

  try {
    const future1 = new Date(Date.now() + 48 * 3600 * 1000);
    const onlineCreated = await createCustomerBooking(customerId, {
      serviceName: "Local Travel",
      pickupLocation: "Manchester Piccadilly Station",
      destination: "Manchester Airport Terminal 1",
      journeyDate: future1.toISOString().slice(0, 10),
      journeyTime: "14:00",
      vehicleSize: "standard",
      passengerCount: 1,
    });
    createdRefs.push(onlineCreated.booking.bookingRef);

    const paid = await payBooking(
      customerId,
      onlineCreated.booking.bookingRef,
      {
        paymentMethod: "visa",
        cardholderName: "Authorised Test Customer",
        cardNumber: "4242424242424242",
        expiry: "12/28",
        cvv: "123",
        notificationMethod: "EMAIL",
        phone: "07700900222",
        notifyEmail: testCustomerEmail,
        simulateOutcome: "approve",
      },
      new Date(),
    );

    assert.equal(paid.emailSent, true);
    assert.equal(paid.booking.emailConfirmationStatus, "SENT");
    assert.equal(paid.booking.emailConfirmationProvider, "SMTP");
    assert.equal(paid.booking.notifyEmail, testCustomerEmail);

    const [staffRows]: any = await pool.query("SELECT id FROM staff ORDER BY id LIMIT 1");
    const staffId = Number(staffRows[0].id);
    const [vehRows]: any = await pool.query(
      "SELECT id FROM vehicles WHERE status = 'ACTIVE' AND vehicle_category = 'standard' ORDER BY id LIMIT 1",
    );
    const [drvRows]: any = await pool.query("SELECT id FROM drivers WHERE status = 'ACTIVE' ORDER BY id LIMIT 1");
    const staffSessionAt = new Date();
    await callerVerificationStore.grantVerification(staffId, customerId, staffSessionAt);
    const future2 = new Date(Date.now() + 72 * 3600 * 1000);
    const staffCreated = await createStaffBooking(staffId, staffSessionAt, {
      customerId,
      channel: "IN_PERSON",
      serviceName: "Local Travel",
      pickupLocation: "Manchester Victoria Station",
      destination: "Manchester Airport Terminal 1",
      journeyDate: future2.toISOString().slice(0, 10),
      journeyTime: "16:00",
      vehicleSize: "standard",
      passengerCount: 2,
      vehicleId: Number(vehRows[0].id),
      driverId: Number(drvRows[0].id),
      collectionMode: "COUNTER_CARD",
    });
    createdRefs.push(staffCreated.booking.bookingRef);

    console.log(
      JSON.stringify({
        ok: true,
        smtpProvider: emailSettings.provider,
        testMode: emailSettings.testMode,
        onlineBookingRef: paid.booking.bookingRef,
        onlineEmailSent: paid.emailSent,
        onlineEmailStatus: paid.booking.emailConfirmationStatus,
        staffBookingRef: staffCreated.booking.bookingRef,
      }),
    );
  } finally {
    for (const ref of createdRefs) {
      await pool.execute("DELETE FROM bookings WHERE booking_ref = ?", [ref]).catch(() => {});
    }
    await pool.execute("DELETE FROM caller_verifications WHERE customer_id = ?", [customerId]).catch(() => {});
    await pool.execute("DELETE FROM customers WHERE id = ?", [customerId]).catch(() => {});
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
