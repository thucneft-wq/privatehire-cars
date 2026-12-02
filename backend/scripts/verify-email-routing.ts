import assert from "node:assert/strict";
import { pool } from "../src/db.js";
import { config } from "../src/config.js";
import { registerCustomer } from "../src/services/customerAuthService.js";
import { issueVerificationCode } from "../src/services/emailVerificationService.js";
import { requestPasswordReset } from "../src/services/passwordResetService.js";
import { createCustomerBooking, createEnquiry } from "../src/services/customerEnquiryService.js";
import { getCheckoutBooking, payBooking } from "../src/services/checkoutService.js";
import { callerVerificationStore } from "../src/services/callerVerificationService.js";
import { createStaffBooking } from "../src/services/staffBookingService.js";
import { sendResponse } from "../src/services/responseService.js";

const sentLogs: string[] = [];
const origLog = console.log;
console.log = (...args: unknown[]) => {
  const line = args.map((a) => String(a)).join(" ");
  if (line.includes("[MOCK EMAIL]")) sentLogs.push(line);
  else origLog(...args);
};

function futureUkDate(daysAhead: number) {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

const emailA = `customera.${Date.now()}@alpha-routing.org`;
const emailB = `customerb.${Date.now()}@beta-routing.org`;
let custAId: number | null = null;
let custBId: number | null = null;

async function main() {
  try {
    assert.equal(config.email.provider, "MOCK", "Run with EMAIL_PROVIDER=MOCK");
    assert.equal(config.email.testMode, false, "testMode must be false under EMAIL_TEST_MODE=false");

    // 1. Registration OTP isolation
    const regA = await registerCustomer({
      fullName: "Customer Alpha",
      email: emailA,
      phone: "07911000101",
      homeAddress: "10 Alpha St, Manchester M1 2PB",
      cardholderName: "Customer Alpha",
      cardNumber: "4242 4242 4242 4242",
      expiry: "08/28",
      cvv: "123",
      password: "Password123!",
      confirmPassword: "Password123!",
    });
    const regB = await registerCustomer({
      fullName: "Customer Beta",
      email: emailB,
      phone: "07911000102",
      homeAddress: "20 Beta Rd, Manchester M1 2PB",
      cardholderName: "Customer Beta",
      cardNumber: "5555 5555 5555 4444",
      expiry: "09/28",
      cvv: "456",
      password: "Password123!",
      confirmPassword: "Password123!",
    });
    custAId = regA.id;
    custBId = regB.id;
    await issueVerificationCode({ id: regA.id, ...regA.user }, { enforceCooldown: false });
    await issueVerificationCode({ id: regB.id, ...regB.user }, { enforceCooldown: false });

    const otpA = sentLogs.find((l) => l.includes(`to=${emailA}`));
    const otpB = sentLogs.find((l) => l.includes(`to=${emailB}`));
    assert(otpA, `Registration OTP for ${emailA} must route to ${emailA}`);
    assert(otpB, `Registration OTP for ${emailB} must route to ${emailB}`);

    await pool.query("UPDATE customers SET email_verified_at = UTC_TIMESTAMP() WHERE id IN (?, ?)", [custAId, custBId]);

    // 2. Password reset OTP isolation
    sentLogs.length = 0;
    await requestPasswordReset(emailA);
    await requestPasswordReset(emailB);
    assert(sentLogs.some((l) => l.includes(`to=${emailA}`)), `Password reset OTP must route to ${emailA}`);
    assert(sentLogs.some((l) => l.includes(`to=${emailB}`)), `Password reset OTP must route to ${emailB}`);
    assert(
      sentLogs.every((l) => l.includes(emailA) || l.includes(emailB)),
      "Password reset OTP must only target the requesting customer",
    );

    // 3. Customer booking confirmation & payment receipt isolation
    sentLogs.length = 0;
    const createdA = await createCustomerBooking(custAId, {
      serviceName: "Local Travel",
      pickupLocation: "Manchester Piccadilly Station, M1 2PB",
      destination: "Manchester Airport Terminal 2, M90 4FP",
      journeyDate: futureUkDate(181),
      journeyTime: "10:00",
      passengerCount: 2,
      vehicleSize: "standard",
    });
    await payBooking(custAId, createdA.booking.bookingRef, {
      notificationMethod: "EMAIL",
      phone: "07911000101",
      notifyEmail: emailA,
      paymentMethod: "visa",
      cardholderName: "Customer Alpha",
      cardNumber: "2345 2345 2345 2345",
      expiry: "08/28",
      cvv: "123",
      simulateOutcome: "approve",
    });

    const confirmA = sentLogs.find((l) => l.includes(createdA.booking.bookingRef));
    assert(confirmA, "Booking confirmation email must be sent");
    assert(confirmA.includes(`to=${emailA}`), `Booking confirmation must route to ${emailA}, got ${confirmA}`);

    await assert.rejects(() => getCheckoutBooking(custBId!, createdA.booking.bookingRef), /not found/i);

    // 4. Staff-assisted booking confirmation routes to Customer B
    sentLogs.length = 0;
    const [vehicles] = (await pool.query(
      "SELECT id FROM vehicles WHERE status='ACTIVE' AND vehicle_category='standard' LIMIT 1",
    )) as [Array<{ id: number }>, unknown];
    const [drivers] = (await pool.query("SELECT id FROM drivers WHERE status='ACTIVE' LIMIT 1")) as [
      Array<{ id: number }>,
      unknown,
    ];
    const [staffRows] = (await pool.query("SELECT id FROM staff ORDER BY id ASC LIMIT 1")) as [
      Array<{ id: number }>,
      unknown,
    ];
    const staffId = Number(staffRows[0].id);
    const sessionIssuedAt = new Date();
    await callerVerificationStore.grantVerification(staffId, custBId, sessionIssuedAt);
    const staffCreated = await createStaffBooking(staffId, sessionIssuedAt, {
      customerId: custBId,
      channel: "TELEPHONE",
      serviceName: "Local Travel",
      pickupLocation: "Manchester Piccadilly Station, M1 2PB",
      destination: "Manchester Airport Terminal 2, M90 4FP",
      journeyDate: futureUkDate(182),
      journeyTime: "11:00",
      passengerCount: 2,
      vehicleSize: "standard",
      vehicleId: vehicles[0].id,
      driverId: drivers[0].id,
      collectionMode: "PAY_DRIVER",
    });
    await new Promise((r) => setTimeout(r, 250));

    const staffConfirmB = sentLogs.find((l) => l.includes(staffCreated.booking.bookingRef));
    assert(staffConfirmB, "Staff booking confirmation email must be sent");
    assert(staffConfirmB.includes(`to=${emailB}`), `Staff booking confirmation must route to ${emailB}, got ${staffConfirmB}`);

    // 5. Staff enquiry response routes to Customer A
    sentLogs.length = 0;
    const enqA = await createEnquiry(custAId, {
      type: "GENERAL",
      bookingId: null,
      subject: "Routing test",
      message: "Checking recipient routing for enquiry response.",
      contactName: "Customer Alpha",
      contactEmail: emailA,
      category: "General Information / Pricing Inquiry",
    });
    const respOutcome = await sendResponse(enqA.id, staffId, {
      clientRequestId: `req-${Date.now()}`,
      subject: "Re: Routing test",
      body: "Reply intended strictly for Customer Alpha.",
    });
    assert.equal(respOutcome.response.intendedTo, emailA);
    assert.equal(respOutcome.response.deliveredTo, emailA);
    assert(sentLogs[0]?.includes(`to=${emailA}`), `Enquiry response must route to ${emailA}, got ${sentLogs[0]}`);

    origLog(
      JSON.stringify({
        ok: true,
        verifiedFlows: [
          "registrationOtpIsolation",
          "passwordResetOtpIsolation",
          "customerBookingConfirmationAndReceipt",
          "staffAssistedBookingCustomerRecipient",
          "enquiryResponseCustomerRecipient",
        ],
      }),
    );
  } finally {
    if (custAId || custBId) {
      const ids = [custAId, custBId].filter((x): x is number => x !== null);
      const ph = ids.map(() => "?").join(",");
      await pool.query(`DELETE FROM bookings WHERE customer_id IN (${ph})`, ids).catch(() => undefined);
      await pool.query(`DELETE FROM enquiries WHERE customer_id IN (${ph})`, ids).catch(() => undefined);
      await pool.query(`DELETE FROM email_verifications WHERE customer_id IN (${ph})`, ids).catch(() => undefined);
      await pool.query(`DELETE FROM password_resets WHERE customer_id IN (${ph})`, ids).catch(() => undefined);
      await pool.query(`DELETE FROM customers WHERE id IN (${ph})`, ids).catch(() => undefined);
    }
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
