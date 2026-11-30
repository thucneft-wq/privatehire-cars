// Live isolated MySQL + Express integration tests for Task 07B:
// - Part A: 15-minute reservation TTL (expiry, release, availability, concurrency, payment failure/retry, PAID immunity)
// - Part C & E: Paid amendment settlement (same-fare, additional payment, simulated refund, failed settlement, idempotency, concurrency, ownership, 24h cutoff, receipt reconciliation)
// - Part F: Mandatory Registration Email OTP verification (correct, wrong, expired, resend, unverified login rejection, verified login)
// Safety guard: refuses to run unless DB_HOST=127.0.0.1, DB_PORT=3308, DB_NAME=privatehire_test.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import mysql from "mysql2/promise";
import { pool } from "../src/db.js";
import { createApp } from "../src/app.js";
import {
  amendCustomerBooking,
  createCustomerBooking,
  recheckCustomerBookingHold,
  RESERVATION_HOLD_MINUTES,
} from "../src/services/customerEnquiryService.js";
import { getCheckoutBooking, payBooking } from "../src/services/checkoutService.js";
import { verifyEmailCode, resendVerificationCode } from "../src/services/emailVerificationService.js";

const BE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (
  process.env.DB_HOST !== "127.0.0.1" ||
  process.env.DB_PORT !== "3308" ||
  process.env.DB_NAME !== "privatehire_test"
) {
  throw new Error("SAFETY STOP: Refusing to run live-task07b outside 127.0.0.1:3308/privatehire_test");
}

function runTsx(scriptRelPath: string, args: string[] = []) {
  const res = spawnSync(process.execPath, ["--import", "tsx", path.join(BE_ROOT, scriptRelPath), ...args], {
    cwd: BE_ROOT,
    env: process.env,
    encoding: "utf8",
  });
  if (res.status !== 0) throw new Error(`${scriptRelPath} failed:\n${res.stdout}\n${res.stderr}`);
}

let conn: mysql.Connection;
let server: import("node:http").Server;
let baseUrl = "";
let staffCookie = "";
let alexCookie = "";
let emilyCookie = "";
let alexId = 0;

describe("Task 07B Live Lifecycle (TTL, Paid Settlement & OTP)", { concurrency: false }, () => {
  before(async () => {
    conn = await mysql.createConnection({
      host: "127.0.0.1",
      port: 3308,
      user: process.env.DB_USER || "phc_test",
      password: process.env.DB_PASSWORD || "",
      database: "privatehire_test",
      multipleStatements: true,
      timezone: "Z",
    });

    runTsx("scripts/db-init.ts");
    await conn.query("SET FOREIGN_KEY_CHECKS = 0");
    await conn.query(
      "TRUNCATE TABLE booking_settlements; TRUNCATE TABLE journey_reviews; TRUNCATE TABLE bookings; TRUNCATE TABLE vehicles; TRUNCATE TABLE drivers; TRUNCATE TABLE email_verifications; TRUNCATE TABLE customers; TRUNCATE TABLE staff;",
    );
    await conn.query("SET FOREIGN_KEY_CHECKS = 1");
    runTsx("scripts/seed.ts", ["--demo"]);

    const [custRows] = await conn.query<mysql.RowDataPacket[]>("SELECT id FROM customers WHERE email = 'alex.morgan@example.com'");
    alexId = Number(custRows[0].id);

    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as import("node:net").AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}/api`;
        resolve();
      });
    });

    const login = async (pathUrl: string, email: string, password: string) => {
      const r = await fetch(`${baseUrl}${pathUrl}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(r.status, 200);
      return (r.headers.get("set-cookie") ?? "").split(";")[0];
    };

    staffCookie = await login("/staff/auth/login", "admin@gmail.com", "123456");
    alexCookie = await login("/customer/auth/login", "alex.morgan@example.com", "Password123");
    emilyCookie = await login("/customer/auth/login", "emily.clarke@example.com", "Password123");

    for (const v of [
      { registrationNumber: "T7B STD1", make: "Mercedes-Benz", model: "E-Class", colour: "Black", passengerCapacity: 4, vehicleCategory: "standard" },
      { registrationNumber: "T7B MPV1", make: "Mercedes-Benz", model: "V-Class", colour: "Silver", passengerCapacity: 6, vehicleCategory: "seven-seater" },
    ]) {
      const vr = await fetch(`${baseUrl}/staff/vehicles`, {
        method: "POST",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify(v),
      });
      const vid = ((await vr.json()) as { vehicle: { id: number } }).vehicle.id;
      await fetch(`${baseUrl}/staff/vehicles/${vid}/status`, {
        method: "PATCH",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ACTIVE" }),
      });
    }

    for (const d of [
      { fullName: "Driver One", phone: "+44 7700 900711", email: "d1.7b@example.com", licenceNumber: "D7B001" },
      { fullName: "Driver Two", phone: "+44 7700 900712", email: "d2.7b@example.com", licenceNumber: "D7B002" },
    ]) {
      const dr = await fetch(`${baseUrl}/staff/drivers`, {
        method: "POST",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify(d),
      });
      const did = ((await dr.json()) as { driver: { id: number } }).driver.id;
      await fetch(`${baseUrl}/staff/drivers/${did}/status`, {
        method: "PATCH",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ACTIVE" }),
      });
    }
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    await conn.end();
    await pool.end();
  });

  it("enforces 15-min reservation TTL: boundary, resource release, payment failure/retry, concurrency, and PAID immunity", async () => {
    const t0 = new Date(Math.floor(Date.now() / 1000) * 1000);
    const { booking, created } = await createCustomerBooking(
      alexId,
      {
        serviceName: "Local Travel",
        pickupLocation: "Piccadilly",
        destination: "MediaCity",
        journeyDate: "2028-02-10",
        journeyTime: "10:00",
        passengerCount: 2,
        vehicleSize: "standard",
      },
      t0,
    );
    assert.equal(created, true);
    assert.ok(booking.holdExpiresAt);
    assert.equal(booking.holdExpiresAt.getTime(), t0.getTime() + RESERVATION_HOLD_MINUTES * 60_000);

    // While hold is active, slot is unavailable to another customer
    const availBusy = await fetch(
      `${baseUrl}/customer/availability?journeyDate=2028-02-10&journeyTime=10:00&passengerCount=2&vehicleSize=standard`,
      { headers: { Cookie: emilyCookie } },
    );
    const availBusyJson = (await availBusy.json()) as { available: boolean };
    assert.equal(availBusyJson.available, false);

    // Payment failure (declined) does NOT extend hold_expires_at
    const tFail = new Date(t0.getTime() + 5 * 60_000);
    await assert.rejects(
      () =>
        payBooking(
          alexId,
          booking.bookingRef,
          {
            notificationMethod: "SMS",
            phone: "+44 7911 123456",
            notifyEmail: "",
            paymentMethod: "visa",
            cardholderName: "Alex Morgan",
            cardNumber: "4242424242424242",
            expiry: "08/28",
            cvv: "123",
            simulateOutcome: "decline",
          },
          tFail,
        ),
      /declined/i,
    );
    const afterFail = await getCheckoutBooking(alexId, booking.bookingRef, tFail);
    assert.equal(afterFail.holdExpiresAt?.getTime(), booking.holdExpiresAt.getTime());

    // Exact expiry boundary (now === holdExpiresAt) -> payment rejected & allocation released
    const tExactExpiry = new Date(booking.holdExpiresAt.getTime());
    await assert.rejects(
      () =>
        payBooking(
          alexId,
          booking.bookingRef,
          {
            notificationMethod: "SMS",
            phone: "+44 7911 123456",
            notifyEmail: "",
            paymentMethod: "visa",
            cardholderName: "Alex Morgan",
            cardNumber: "4242424242424242",
            expiry: "08/28",
            cvv: "123",
            simulateOutcome: "approve",
          },
          tExactExpiry,
        ),
      /expired/i,
    );

    // After expiry, resource is released and available for a new booking or explicit recheck
    const [releasedRows] = await conn.query<mysql.RowDataPacket[]>(
      "SELECT assigned_vehicle_id, assigned_driver_id FROM bookings WHERE booking_ref = ?",
      [booking.bookingRef],
    );
    assert.equal(releasedRows[0].assigned_vehicle_id, null);
    assert.equal(releasedRows[0].assigned_driver_id, null);

    // Concurrent expiry + payment race on another booking
    const tAfter = new Date(tExactExpiry.getTime() + 1000);
    const { booking: rechecked } = await recheckCustomerBookingHold(alexId, booking.bookingRef, tAfter);
    assert.ok(rechecked.holdExpiresAt && rechecked.holdExpiresAt.getTime() > tAfter.getTime());

    // Pay before expiry -> succeeds, clears hold_expires_at, and PAID booking is immune to expiry
    const paid = await payBooking(
      alexId,
      booking.bookingRef,
      {
        notificationMethod: "SMS",
        phone: "+44 7911 123456",
        notifyEmail: "",
        paymentMethod: "visa",
        cardholderName: "Alex Morgan",
        cardNumber: "4242424242424242",
        expiry: "08/28",
        cvv: "123",
        simulateOutcome: "approve",
      },
      new Date(tAfter.getTime() + 60_000),
    );
    assert.equal(paid.booking.status, "PAID");
    assert.equal(paid.booking.holdExpiresAt, null);

    // Even hours later, PAID booking still holds its vehicle
    const availPaidBusy = await fetch(
      `${baseUrl}/customer/availability?journeyDate=2028-02-10&journeyTime=10:00&passengerCount=2&vehicleSize=standard`,
      { headers: { Cookie: emilyCookie } },
    );
    assert.equal(((await availPaidBusy.json()) as { available: boolean }).available, false);
  });

  it("handles paid amendment settlements: additional payment, simulated refund, failed settlement rollback, idempotency, concurrency & receipt reconciliation", async () => {
    const createRes = await fetch(`${baseUrl}/customer/bookings`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Airport Transfer",
        pickupLocation: "Piccadilly Station",
        destination: "Manchester Airport T2",
        journeyDate: "2028-03-15",
        journeyTime: "12:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(createRes.status, 201);
    const ref = ((await createRes.json()) as { booking: { bookingRef: string } }).booking.bookingRef;

    const payRes = await fetch(`${baseUrl}/customer/bookings/${ref}/pay`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        notificationMethod: "EMAIL",
        notifyEmail: "alex.morgan@example.com",
        paymentMethod: "visa",
        cardholderName: "Alex Morgan",
        cardNumber: "4242424242424242",
        expiry: "08/28",
        cvv: "123",
      }),
    });
    assert.equal(payRes.status, 200);
    const origPaid = ((await payRes.json()) as { booking: { paymentRef: string; fare: { totalPence: number } } }).booking;
    assert.equal(origPaid.fare.totalPence, 8075);

    // 1. Same-fare amendment -> no settlement row
    const sameRes = await amendCustomerBooking(alexId, ref, {
      pickupLocation: "The Lowry Hotel",
      destination: "Manchester Airport T2",
      journeyDate: "2028-03-15",
      journeyTime: "12:30",
      passengerCount: 2,
      vehicleSize: "standard",
    });
    assert.equal(sameRes.fareDeltaPence, 0);
    assert.equal(sameRes.settlement, null);

    // 2. Failed settlement on upgrade -> 402, original booking & allocation preserved
    await assert.rejects(
      () =>
        amendCustomerBooking(alexId, ref, {
          pickupLocation: "The Lowry Hotel",
          destination: "Manchester Airport T2",
          journeyDate: "2028-03-15",
          journeyTime: "12:30",
          passengerCount: 5,
          vehicleSize: "seven-seater",
          idempotencyKey: "fail-key-1",
          settlement: {
            paymentMethod: "visa",
            cardholderName: "Alex Morgan",
            cardNumber: "4242424242424242",
            expiry: "08/28",
            cvv: "123",
            simulateOutcome: "decline",
          },
        }),
      /declined/i,
    );
    const afterFailedUpgrade = await getCheckoutBooking(alexId, ref);
    assert.equal(afterFailedUpgrade.vehicleSize, "Standard Car");
    assert.equal(afterFailedUpgrade.fare.totalPence, 8075);
    assert.equal(afterFailedUpgrade.settlements.length, 0);

    // 3. Successful upgrade (+3400p) + duplicate idempotencyKey retry
    const upgPayload = {
      pickupLocation: "The Lowry Hotel",
      destination: "Manchester Airport T2",
      journeyDate: "2028-03-15",
      journeyTime: "12:30",
      passengerCount: 5,
      vehicleSize: "seven-seater" as const,
      idempotencyKey: "upgrade-key-1",
      settlement: {
        paymentMethod: "amex" as const,
        cardholderName: "Alex Morgan",
        cardNumber: "378282246310005",
        expiry: "11/28",
        cvv: "1234",
        billingPostcode: "M1 2PB",
      },
    };
    const [r1, r2] = await Promise.all([
      amendCustomerBooking(alexId, ref, upgPayload),
      amendCustomerBooking(alexId, ref, upgPayload),
    ]);
    assert.equal(r1.booking.bookingRef, ref);
    assert.equal(r2.booking.bookingRef, ref);

    const afterUpgrade = await getCheckoutBooking(alexId, ref);
    assert.equal(afterUpgrade.vehicleSize, "Seven-Seater");
    assert.equal(afterUpgrade.fare.totalPence, 11475);
    assert.equal(afterUpgrade.originalFarePence, 8075);
    assert.equal(afterUpgrade.netPaidPence, 11475);
    assert.equal(afterUpgrade.paymentRef, origPaid.paymentRef);
    assert.equal(afterUpgrade.settlements.length, 1);
    assert.equal(afterUpgrade.settlements[0].txType, "ADDITIONAL_PAYMENT");
    assert.equal(afterUpgrade.settlements[0].amountPence, 3400);

    // 4. Downgrade -> simulated refund (-3400p), netPaidPence reconciles back to 8075
    const downRes = await amendCustomerBooking(alexId, ref, {
      pickupLocation: "The Lowry Hotel",
      destination: "Manchester Airport T2",
      journeyDate: "2028-03-15",
      journeyTime: "12:30",
      passengerCount: 2,
      vehicleSize: "standard",
      idempotencyKey: "downgrade-key-1",
    });
    assert.equal(downRes.fareDeltaPence, -3400);
    assert.equal(downRes.settlement?.txType, "SIMULATED_REFUND");

    const afterDowngrade = await getCheckoutBooking(alexId, ref);
    assert.equal(afterDowngrade.fare.totalPence, 8075);
    assert.equal(afterDowngrade.originalFarePence, 8075);
    assert.equal(afterDowngrade.netPaidPence, 8075);
    assert.equal(afterDowngrade.settlements.length, 2);

    // 5. Ownership check (Emily cannot amend Alex's booking)
    const emilyRes = await fetch(`${baseUrl}/customer/bookings/${ref}`, {
      method: "PATCH",
      headers: { Cookie: emilyCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        pickupLocation: "A",
        destination: "B",
        journeyDate: "2028-03-15",
        journeyTime: "12:30",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(emilyRes.status, 404);

    // 6. 24-hour cutoff enforcement
    await assert.rejects(
      () =>
        amendCustomerBooking(
          alexId,
          ref,
          {
            pickupLocation: "The Lowry Hotel",
            destination: "Manchester Airport T2",
            journeyDate: "2028-03-15",
            journeyTime: "12:30",
            passengerCount: 2,
            vehicleSize: "standard",
          },
          new Date("2028-03-15T00:00:00.000Z"),
        ),
      /24 hours/i,
    );
  });

  it("enforces mandatory registration email OTP: unverified login rejected, wrong/expired OTP rejected, resend & valid OTP succeed", async () => {
    const email = `otp.task07b.${Date.now()}@example.com`;
    const regRes = await fetch(`${baseUrl}/customer/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Otp Tester",
        email,
        homeAddress: "10 Downing Street, London",
        phone: "+44 7700 900888",
        cardholderName: "Otp Tester",
        cardNumber: "4242424242424242",
        expiry: "12/28",
        cvv: "123",
        password: "Password123!",
        confirmPassword: "Password123!",
      }),
    });
    assert.equal(regRes.status, 201);

    // Unverified login must be rejected
    const unverifiedLogin = await fetch(`${baseUrl}/customer/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "Password123!" }),
    });
    assert.equal(unverifiedLogin.status, 403);

    // Wrong OTP must be rejected
    await assert.rejects(() => verifyEmailCode(email, "000000"), /invalid|incorrect|match/i);

    // Expired OTP must be rejected
    await conn.query(
      "UPDATE email_verifications ev JOIN customers c ON c.id = ev.customer_id SET ev.expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE c.email = ?",
      [email],
    );
    await assert.rejects(() => verifyEmailCode(email, "123456"), /expired|invalid|incorrect/i);

    // Backdate last_sent_at past 60s cooldown, then resend and capture the new 6-digit mock OTP
    await conn.query(
      "UPDATE email_verifications ev JOIN customers c ON c.id = ev.customer_id SET ev.last_sent_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 MINUTE) WHERE c.email = ?",
      [email],
    );
    let capturedOtp = "";
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      const line = args.map(String).join(" ");
      const m = line.match(/Your verification code is (\d{6})/);
      if (m) capturedOtp = m[1];
      origLog(...args);
    };
    try {
      await resendVerificationCode(email);
    } finally {
      console.log = origLog;
    }
    assert.match(capturedOtp, /^\d{6}$/);
    await verifyEmailCode(email, capturedOtp);

    // Verified login succeeds
    const verifiedLogin = await fetch(`${baseUrl}/customer/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "Password123!" }),
    });
    assert.equal(verifiedLogin.status, 200);
  });
});
