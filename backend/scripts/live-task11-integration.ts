// Live isolated MySQL + Express integration tests for Task 11 (Cross-App Integration, Account Claim, Journey Lifecycle, SCRUM-28).
// Safety guard: refuses to run unless DB_HOST=127.0.0.1, DB_PORT=3308, DB_NAME=privatehire_test.
import "dotenv/config";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import mysql, { type RowDataPacket } from "mysql2/promise";
import { pool } from "../src/db.js";
import { ensureBookingPaymentColumns } from "../src/services/checkoutService.js";

const BE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (
  process.env.DB_HOST !== "127.0.0.1" ||
  process.env.DB_PORT !== "3308" ||
  process.env.DB_NAME !== "privatehire_test"
) {
  throw new Error("SAFETY STOP: Refusing to run live-task11 outside 127.0.0.1:3308/privatehire_test");
}

function runTsx(scriptRelPath: string, args: string[] = []) {
  const res = spawnSync(process.execPath, ["--import", "tsx", path.join(BE_ROOT, scriptRelPath), ...args], {
    cwd: BE_ROOT,
    env: process.env,
    encoding: "utf8",
  });
  if (res.status !== 0) throw new Error(`${scriptRelPath} failed:\n${res.stdout}\n${res.stderr}`);
}

function futureUkDate(daysAhead = 5): string {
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

function extractCookies(res: Response, existing = ""): string {
  const map = new Map<string, string>();
  for (const part of existing.split(";").map((s) => s.trim()).filter(Boolean)) {
    const eq = part.indexOf("=");
    if (eq > 0) map.set(part.slice(0, eq), part.slice(eq + 1));
  }
  const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  for (const sc of setCookies) {
    const kv = sc.split(";")[0]?.trim();
    if (!kv) continue;
    const eq = kv.indexOf("=");
    if (eq > 0) map.set(kv.slice(0, eq), kv.slice(eq + 1));
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

let conn: mysql.Connection;
let server: import("node:http").Server;
let baseUrl = "";
let staffCookie = "";
let alexCookie = "";
let emilyCookie = "";
let alexId = 0;

describe("Task 11 Cross-App Integration & Journey Lifecycle", { concurrency: false }, () => {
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
      "TRUNCATE TABLE enquiry_status_history; TRUNCATE TABLE enquiry_responses; TRUNCATE TABLE enquiries; TRUNCATE TABLE booking_settlements; TRUNCATE TABLE journey_reviews; TRUNCATE TABLE caller_verifications; TRUNCATE TABLE bookings; TRUNCATE TABLE vehicles; TRUNCATE TABLE drivers; TRUNCATE TABLE customers; TRUNCATE TABLE staff;",
    );
    await conn.query("SET FOREIGN_KEY_CHECKS = 1");
    runTsx("scripts/seed.ts", ["--demo"]);
    await ensureBookingPaymentColumns();

    const { createApp } = await import("../src/app.js");
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    assert(addr && typeof addr === "object");
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const staffLogin = await fetch(`${baseUrl}/api/staff/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@gmail.com", password: "123456" }),
    });
    assert.equal(staffLogin.status, 200);
    staffCookie = extractCookies(staffLogin);

    const alexLogin = await fetch(`${baseUrl}/api/customer/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "alex.morgan@example.com", password: "Password123" }),
    });
    assert.equal(alexLogin.status, 200);
    alexCookie = extractCookies(alexLogin);

    const emilyLogin = await fetch(`${baseUrl}/api/customer/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "emily.clarke@example.com", password: "Password123" }),
    });
    assert.equal(emilyLogin.status, 200);
    emilyCookie = extractCookies(emilyLogin);

    const [alexRows] = await conn.query<RowDataPacket[]>(
      "SELECT id FROM customers WHERE email = 'alex.morgan@example.com' LIMIT 1",
    );
    alexId = Number(alexRows[0].id);

    // Seed 1 active standard vehicle & 1 active driver
    const vRes = await fetch(`${baseUrl}/api/staff/vehicles`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationNumber: "TK11STD",
        make: "Toyota",
        model: "Camry",
        colour: "Black",
        passengerCapacity: 4,
        vehicleCategory: "standard",
      }),
    });
    const vId = ((await vRes.json()) as { vehicle: { id: number } }).vehicle.id;
    await fetch(`${baseUrl}/api/staff/vehicles/${vId}/status`, {
      method: "PATCH",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "ACTIVE" }),
    });

    const dRes = await fetch(`${baseUrl}/api/staff/drivers`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Task11 Driver",
        phone: "+44 7700 900399",
        email: "tk11.driver@privatehire.local",
        licenceNumber: "TK11DRV01",
      }),
    });
    const dId = ((await dRes.json()) as { driver: { id: number } }).driver.id;
    await fetch(`${baseUrl}/api/staff/drivers/${dId}/status`, {
      method: "PATCH",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "ACTIVE" }),
    });
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (conn) await conn.end();
    await pool.end();
  });

  it("Part A: staff-created customer claims account via password reset + email OTP and accesses staff booking", async () => {
    await conn.query("DELETE FROM caller_verifications");
    const phone = "07700900666";
    const sendOtp = await fetch(`${baseUrl}/api/staff/customers/new/otp/send`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ phone }),
    });
    assert.equal(sendOtp.status, 200);
    const { simulatedCode } = (await sendOtp.json()) as { simulatedCode: string };

    const verifyOtp = await fetch(`${baseUrl}/api/staff/customers/new/otp/verify`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, code: simulatedCode }),
    });
    assert.equal(verifyOtp.status, 200);

    const email = `claim.${Date.now()}@example.com`;
    const createCust = await fetch(`${baseUrl}/api/staff/customers/new`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Claim Tester",
        email,
        homeAddress: "10 Downing Street, London",
      }),
    });
    assert.equal(createCust.status, 201);
    const { customer } = (await createCust.json()) as { customer: { id: number } };

    // Create an IN_PERSON PAID booking for this new customer
    const date = futureUkDate(5);
    const avail = (await (
      await fetch(`${baseUrl}/api/staff/availability?journeyDate=${date}&journeyTime=12:00&passengerCount=2&vehicleSize=standard`, {
        headers: { Cookie: staffCookie },
      })
    ).json()) as { vehicles: { available: Array<{ id: number }> }; drivers: { available: Array<{ id: number }> } };

    const staffBook = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        customerId: customer.id,
        channel: "IN_PERSON",
        serviceName: "Local Travel",
        pickupLocation: "Euston Station",
        destination: "London Bridge",
        journeyDate: date,
        journeyTime: "12:00",
        passengerCount: 2,
        vehicleSize: "standard",
        vehicleId: avail.vehicles.available[0].id,
        driverId: avail.drivers.available[0].id,
        idempotencyKey: `tk11-claim-${Date.now()}`,
        payment: { paymentMethod: "paypal", simulateOutcome: "approve" },
      }),
    });
    assert.equal(staffBook.status, 201);
    const { booking } = (await staffBook.json()) as { booking: { bookingRef: string } };

    // 1. Arbitrary password fails (401) against unguessable password hash
    const unverifiedLogin = await fetch(`${baseUrl}/api/customer/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "NewPassword123!" }),
    });
    assert.equal(unverifiedLogin.status, 401);

    // 2. Customer sets own password via Forgot Password flow
    const forgot = await fetch(`${baseUrl}/api/customer/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    assert.equal(forgot.status, 200);

    const devReset = await fetch(`${baseUrl}/api/dev/last-reset-code?email=${encodeURIComponent(email)}`);
    assert.equal(devReset.status, 200);
    const { code: resetCode } = (await devReset.json()) as { code: string };

    const verifyReset = await fetch(`${baseUrl}/api/customer/auth/verify-reset-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, code: resetCode }),
    });
    assert.equal(verifyReset.status, 200);
    const { resetToken } = (await verifyReset.json()) as { resetToken: string };

    const doReset = await fetch(`${baseUrl}/api/customer/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        resetToken,
        password: "SelfChosen123!",
        confirmPassword: "SelfChosen123!",
      }),
    });
    assert.equal(doReset.status, 200);

    // 3. Still blocked from login until email OTP is verified (DEC-03 preserved)
    const stillUnverified = await fetch(`${baseUrl}/api/customer/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "SelfChosen123!" }),
    });
    assert.equal(stillUnverified.status, 403);

    // 4. Verify registered email via OTP
    const resendOtp = await fetch(`${baseUrl}/api/customer/auth/resend-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    assert.equal(resendOtp.status, 200);

    const devEmailOtp = await fetch(`${baseUrl}/api/dev/last-verification-code?email=${encodeURIComponent(email)}`);
    assert.equal(devEmailOtp.status, 200);
    const { code: emailCode } = (await devEmailOtp.json()) as { code: string };

    const verifyEmail = await fetch(`${baseUrl}/api/customer/auth/verify-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, code: emailCode }),
    });
    assert.equal(verifyEmail.status, 200);

    // 5. Authenticate and access staff-created booking
    const loginRes = await fetch(`${baseUrl}/api/customer/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "SelfChosen123!" }),
    });
    assert.equal(loginRes.status, 200);
    const claimCookie = extractCookies(loginRes);

    const histRes = await fetch(`${baseUrl}/api/customer/bookings`, {
      headers: { Cookie: claimCookie },
    });
    assert.equal(histRes.status, 200);
    const hist = (await histRes.json()) as { bookings: Array<{ bookingRef: string; bookingChannel: string; status: string }> };
    const found = hist.bookings.find((b) => b.bookingRef === booking.bookingRef);
    assert(found, "Staff-created booking must be visible after account claim");
    assert.equal(found.bookingChannel, "IN_PERSON");
    assert.equal(found.status, "PAID");
  });

  it("Part B: enforces staff journey completion rules and unlocks SCRUM-29 review only when eligible", async () => {
    // Seed 3 bookings for Alex:
    // 1) Future PAID CONFIRMED -> must NOT complete (409)
    // 2) Past SAVED CONFIRMED -> must NOT complete (409)
    // 3) Past PAID CONFIRMED -> eligible for completion -> review unlocked after completion
    await conn.execute(
      `INSERT INTO bookings (booking_ref, customer_id, service_name, pickup_location, destination, journey_datetime, passenger_count, vehicle_size, status, journey_status, fare_pence, original_fare_pence, discount_pence, payment_ref, paid_at)
       VALUES
         ('PHC-91001', ?, 'Local Travel', 'A', 'B', DATE_ADD(UTC_TIMESTAMP(), INTERVAL 3 DAY), 2, 'Standard Car', 'PAID', 'CONFIRMED', 8075, 8075, 1425, 'TXN-91001', UTC_TIMESTAMP()),
         ('PHC-91002', ?, 'Local Travel', 'A', 'B', DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 HOUR), 2, 'Standard Car', 'SAVED', 'CONFIRMED', NULL, NULL, NULL, NULL, NULL),
         ('PHC-91003', ?, 'Local Travel', 'A', 'B', DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 HOUR), 2, 'Standard Car', 'PAID', 'CONFIRMED', 8075, 8075, 1425, 'TXN-91003', DATE_SUB(UTC_TIMESTAMP(), INTERVAL 3 HOUR))`,
      [alexId, alexId, alexId],
    );

    // Unauthenticated & customer blocked
    assert.equal((await fetch(`${baseUrl}/api/staff/bookings/PHC-91003/complete`, { method: "POST" })).status, 401);
    assert.equal(
      (await fetch(`${baseUrl}/api/staff/bookings/PHC-91003/complete`, { method: "POST", headers: { Cookie: alexCookie } })).status,
      401,
    );

    // Non-existent ref -> 404
    assert.equal(
      (await fetch(`${baseUrl}/api/staff/bookings/PHC-999999/complete`, { method: "POST", headers: { Cookie: staffCookie } })).status,
      404,
    );

    // Future PAID -> 409
    assert.equal(
      (await fetch(`${baseUrl}/api/staff/bookings/PHC-91001/complete`, { method: "POST", headers: { Cookie: staffCookie } })).status,
      409,
    );

    // Unpaid SAVED -> 409
    assert.equal(
      (await fetch(`${baseUrl}/api/staff/bookings/PHC-91002/complete`, { method: "POST", headers: { Cookie: staffCookie } })).status,
      409,
    );

    // Review blocked before completion
    const preReview = await fetch(`${baseUrl}/api/customer/bookings/PHC-91003/review`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ rating: 5, comment: "Great ride from start to finish." }),
    });
    assert.equal(preReview.status, 409);

    // Complete eligible booking
    const compRes = await fetch(`${baseUrl}/api/staff/bookings/PHC-91003/complete`, {
      method: "POST",
      headers: { Cookie: staffCookie },
    });
    assert.equal(compRes.status, 200);
    const compBody = (await compRes.json()) as {
      booking: { bookingRef: string; status: string; journeyStatus: string; completedAt: string; completedByStaffId: number };
    };
    assert.equal(compBody.booking.journeyStatus, "COMPLETED");
    assert.equal(compBody.booking.status, "PAID");
    assert(compBody.booking.completedByStaffId > 0);

    // Duplicate completion -> 409
    assert.equal(
      (await fetch(`${baseUrl}/api/staff/bookings/PHC-91003/complete`, { method: "POST", headers: { Cookie: staffCookie } })).status,
      409,
    );

    // Payment status & fare preserved, Customer App sees COMPLETED & can submit review
    const postReview = await fetch(`${baseUrl}/api/customer/bookings/PHC-91003/review`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ rating: 5, comment: "Punctual driver and smooth journey." }),
    });
    assert.equal(postReview.status, 201);
  });

  it("Part D & F: SCRUM-28 enquiry workflow end-to-end, ownership isolation, and zero driver PII on customer availability", async () => {
    const submitEnq = await fetch(`${baseUrl}/api/customer/enquiries`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "GENERAL",
        subject: "Child seat availability",
        message: "Can we request a child booster seat for our upcoming journey?",
        contactName: "Alex Morgan",
        contactEmail: "alex.morgan@example.com",
        contactPhone: "+44 7911 123456",
        category: "Other",
      }),
    });
    assert.equal(submitEnq.status, 201, await submitEnq.clone().text());
    const { enquiry } = (await submitEnq.json()) as { enquiry: { id: number; code: string; status: string } };
    assert.equal(enquiry.status, "AWAITING");

    // Emily cannot see Alex's enquiry
    const emilyList = (await (
      await fetch(`${baseUrl}/api/customer/enquiries`, { headers: { Cookie: emilyCookie } })
    ).json()) as { enquiries: Array<{ id: number }> };
    assert.equal(emilyList.enquiries.some((e) => e.id === enquiry.id), false);

    // Staff views enquiry and replies
    const staffDetail = await fetch(`${baseUrl}/api/staff/enquiries/${enquiry.id}`, {
      headers: { Cookie: staffCookie },
    });
    assert.equal(staffDetail.status, 200);

    const replyRes = await fetch(`${baseUrl}/api/staff/enquiries/${enquiry.id}/responses`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        clientRequestId: randomUUID(),
        subject: `Re: ${enquiry.code}`,
        body: "Yes, booster seats can be requested in advance.",
      }),
    });
    assert.equal(replyRes.status, 201);

    const updatedDetail = (await (
      await fetch(`${baseUrl}/api/staff/enquiries/${enquiry.id}`, { headers: { Cookie: staffCookie } })
    ).json()) as { enquiry: { status: string }; responses: Array<{ body: string; sendStatus: string }> };
    assert.equal(updatedDetail.enquiry.status, "RESOLVED");
    assert.equal(updatedDetail.responses.length, 1);

    // Customer availability must not leak driver PII
    const custAvail = (await (
      await fetch(
        `${baseUrl}/api/customer/availability?journeyDate=${futureUkDate(8)}&journeyTime=15:00&passengerCount=2&vehicleSize=standard`,
        { headers: { Cookie: alexCookie } },
      )
    ).json()) as Record<string, unknown>;
    const rawJson = JSON.stringify(custAvail);
    assert.equal(rawJson.includes("TK11DRV01"), false);
    assert.equal(rawJson.includes("Task11 Driver"), false);
    assert.equal(rawJson.includes("tk11.driver@privatehire.local"), false);
  });
});
