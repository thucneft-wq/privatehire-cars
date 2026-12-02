import assert from "node:assert/strict";
import { pool } from "../src/db.js";
import { createStaffBooking, CreateStaffBookingBody } from "../src/services/staffBookingService.js";
import { callerVerificationStore } from "../src/services/callerVerificationService.js";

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

async function main() {
  const tag = Date.now();
  const customerEmail = `staffpay.${tag}@staff-collection-test.org`;
  const [res]: any = await pool.execute(
    "INSERT INTO customers (full_name, email, phone, password_hash) VALUES (?, ?, ?, ?)",
    ["Staff Pay Customer", customerEmail, "07700900333", "hash"],
  );
  const customerId = Number(res.insertId);
  const createdRefs: string[] = [];

  try {
    const [staffRows]: any = await pool.query("SELECT id FROM staff ORDER BY id LIMIT 1");
    const staffId = Number(staffRows[0].id);
    const [vehRows]: any = await pool.query(
      "SELECT id FROM vehicles WHERE status = 'ACTIVE' AND vehicle_category = 'standard' ORDER BY id LIMIT 1",
    );
    const [drvRows]: any = await pool.query("SELECT id FROM drivers WHERE status = 'ACTIVE' ORDER BY id LIMIT 1");
    const vehicleId = Number(vehRows[0].id);
    const driverId = Number(drvRows[0].id);
    const sessionAt = new Date();
    await callerVerificationStore.grantVerification(staffId, customerId, sessionAt);

    // 1. Unconfirmed cash payment -> schema validation rejects
    const unconfirmedCash = CreateStaffBookingBody.safeParse({
      customerId,
      channel: "IN_PERSON",
      serviceName: "Local Travel",
      pickupLocation: "Manchester Piccadilly Station",
      destination: "Manchester Airport Terminal 1",
      journeyDate: futureUkDate(10),
      journeyTime: "10:00",
      passengerCount: 1,
      vehicleSize: "standard",
      vehicleId,
      driverId,
      collectionMode: "PAY_NOW",
      payment: {
        paymentMethod: "counter_cash",
        confirmed: false,
      },
    });
    assert.equal(unconfirmedCash.success, false, "Unconfirmed cash payment must be rejected");

    // 2. Successful cash payment -> PAID, receipt ref generated, 0% discount
    const paidCash = await createStaffBooking(staffId, sessionAt, {
      customerId,
      channel: "IN_PERSON",
      serviceName: "Local Travel",
      pickupLocation: "Manchester Piccadilly Station",
      destination: "Manchester Airport Terminal 1",
      journeyDate: futureUkDate(11),
      journeyTime: "11:00",
      passengerCount: 1,
      vehicleSize: "standard",
      vehicleId,
      driverId,
      collectionMode: "PAY_NOW",
      payment: {
        paymentMethod: "counter_cash",
        confirmed: true,
        simulateOutcome: "approve",
      },
    });
    createdRefs.push(paidCash.booking.bookingRef);
    assert.equal(paidCash.booking.status, "PAID");
    assert.equal(paidCash.booking.paymentCollectionMode, "COUNTER_CASH");
    assert(paidCash.booking.paymentRef, "Cash PAID booking must generate paymentRef");
    assert.equal(paidCash.booking.fare.discountPence, 0, "Staff booking must have 0% online discount");

    // 3. Failed or cancelled simulated QR payment -> throws PAYMENT_DECLINED, no booking committed
    await assert.rejects(
      () =>
        createStaffBooking(staffId, sessionAt, {
          customerId,
          channel: "TELEPHONE",
          serviceName: "Local Travel",
          pickupLocation: "Manchester Piccadilly Station",
          destination: "Manchester Airport Terminal 1",
          journeyDate: futureUkDate(12),
          journeyTime: "12:00",
          passengerCount: 1,
          vehicleSize: "standard",
          vehicleId,
          driverId,
          collectionMode: "PAY_NOW",
          payment: {
            paymentMethod: "qr_simulated",
            confirmed: false,
            simulateOutcome: "decline",
          },
        }),
      /cancelled or declined/i,
    );

    // 4. Successful simulated QR payment -> PAID, receipt ref generated, 0% discount
    const paidQr = await createStaffBooking(staffId, sessionAt, {
      customerId,
      channel: "TELEPHONE",
      serviceName: "Local Travel",
      pickupLocation: "Manchester Piccadilly Station",
      destination: "Manchester Airport Terminal 1",
      journeyDate: futureUkDate(13),
      journeyTime: "13:00",
      passengerCount: 1,
      vehicleSize: "standard",
      vehicleId,
      driverId,
      collectionMode: "PAY_NOW",
      payment: {
        paymentMethod: "qr_simulated",
        confirmed: true,
        simulateOutcome: "approve",
      },
    });
    createdRefs.push(paidQr.booking.bookingRef);
    assert.equal(paidQr.booking.status, "PAID");
    assert(paidQr.booking.paymentRef, "QR PAID booking must generate paymentRef");
    assert.equal(paidQr.booking.fare.discountPence, 0);

    // 5. Pay Driver After Journey -> SAVED (UNPAID), paymentRef=null, 0% discount
    const payDriver = await createStaffBooking(staffId, sessionAt, {
      customerId,
      channel: "TELEPHONE",
      serviceName: "Local Travel",
      pickupLocation: "Manchester Piccadilly Station",
      destination: "Manchester Airport Terminal 1",
      journeyDate: futureUkDate(14),
      journeyTime: "14:00",
      passengerCount: 1,
      vehicleSize: "standard",
      vehicleId,
      driverId,
      collectionMode: "PAY_DRIVER",
    });
    createdRefs.push(payDriver.booking.bookingRef);
    assert.equal(payDriver.booking.status, "SAVED");
    assert.equal(payDriver.booking.paymentCollectionMode, "PAY_DRIVER");
    assert.equal(payDriver.booking.paymentRef, null, "PAY_DRIVER must not generate a paid receipt prematurely");
    assert.equal(payDriver.booking.fare.discountPence, 0);

    // 6. Verify customer email notifications (PAID vs UNPAID wording + customer recipient)
    await new Promise((r) => setTimeout(r, 250));
    const cashEmail = sentLogs.find((l) => l.includes(paidCash.booking.bookingRef));
    const qrEmail = sentLogs.find((l) => l.includes(paidQr.booking.bookingRef));
    const driverEmail = sentLogs.find((l) => l.includes(payDriver.booking.bookingRef));
    assert(cashEmail?.includes(`to=${customerEmail}`) && cashEmail.includes("(Paid)"));
    assert(qrEmail?.includes(`to=${customerEmail}`) && qrEmail.includes("(Paid)"));
    assert(
      driverEmail?.includes(`to=${customerEmail}`) &&
        driverEmail.includes("(Payment due)") &&
        driverEmail.includes("CONFIRMED — UNPAID"),
    );

    origLog(
      JSON.stringify({
        ok: true,
        paidCashRef: paidCash.booking.bookingRef,
        paidQrRef: paidQr.booking.bookingRef,
        payDriverRef: payDriver.booking.bookingRef,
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
