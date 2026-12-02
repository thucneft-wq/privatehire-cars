import assert from "node:assert/strict";
import { pool } from "../src/db.js";
import { createCustomerBooking } from "../src/services/customerEnquiryService.js";
import { payBooking } from "../src/services/checkoutService.js";

async function main() {
  const tag = Date.now();
  const email = `redirectcheck.${tag}@redirect-test.org`;
  const [res]: any = await pool.execute(
    "INSERT INTO customers (full_name, email, phone, password_hash) VALUES (?, ?, ?, ?)",
    ["Redirect Check", email, "07700900111", "hash"],
  );
  const customerId = Number(res.insertId);
  let bookingRef: string | null = null;

  try {
    const future = new Date(Date.now() + 48 * 3600 * 1000);
    const created = await createCustomerBooking(customerId, {
      serviceName: "Local Travel",
      pickupLocation: "Manchester Piccadilly Station",
      destination: "Manchester Airport Terminal 1",
      journeyDate: future.toISOString().slice(0, 10),
      journeyTime: "14:00",
      vehicleSize: "standard",
      passengerCount: 1,
    });
    bookingRef = created.booking.bookingRef;

    const paid = await payBooking(
      customerId,
      bookingRef,
      {
        paymentMethod: "visa",
        cardholderName: "Redirect Check",
        cardNumber: "4242424242424242",
        expiry: "12/28",
        cvv: "123",
        notificationMethod: "EMAIL",
        phone: "07700900111",
        notifyEmail: email,
        simulateOutcome: "approve",
      },
      new Date(),
    );

    assert.equal(paid.emailSent, false, "emailSent must be false when redirected in test mode");
    assert.equal(
      paid.booking.emailConfirmationStatus,
      "REDIRECTED_TEST_MODE",
      "emailConfirmationStatus must be REDIRECTED_TEST_MODE, never SENT, when redirected",
    );

    console.log(
      JSON.stringify({
        ok: true,
        bookingRef,
        emailSent: paid.emailSent,
        emailConfirmationStatus: paid.booking.emailConfirmationStatus,
        emailConfirmationProvider: paid.booking.emailConfirmationProvider,
      }),
    );
  } finally {
    if (bookingRef) {
      await pool.execute("DELETE FROM bookings WHERE booking_ref = ?", [bookingRef]).catch(() => {});
    }
    await pool.execute("DELETE FROM customers WHERE id = ?", [customerId]).catch(() => {});
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
