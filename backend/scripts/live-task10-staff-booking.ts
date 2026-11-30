// Live isolated MySQL + Express integration tests for Task 10 (SCRUM-27 Staff-Assisted Booking).
// Safety guard: refuses to run unless DB_HOST=127.0.0.1, DB_PORT=3308, DB_NAME=privatehire_test.
import "dotenv/config";
process.env.CALLER_OTP_SIMULATION = "true";
import { spawnSync } from "node:child_process";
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
  throw new Error("SAFETY STOP: Refusing to run live-task10 outside 127.0.0.1:3308/privatehire_test");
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
let alexId = 0;

describe("Task 10 Live Staff-Assisted Booking (SCRUM-27)", { concurrency: false }, () => {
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
      "TRUNCATE TABLE booking_settlements; TRUNCATE TABLE journey_reviews; TRUNCATE TABLE bookings; TRUNCATE TABLE vehicles; TRUNCATE TABLE drivers; TRUNCATE TABLE customers; TRUNCATE TABLE staff;",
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

    // Sign in as Staff
    const staffLogin = await fetch(`${baseUrl}/api/staff/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@gmail.com", password: "123456" }),
    });
    assert.equal(staffLogin.status, 200);
    staffCookie = extractCookies(staffLogin);

    // Sign in as Alex (Customer)
    const custLogin = await fetch(`${baseUrl}/api/customer/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "alex.morgan@example.com", password: "Password123" }),
    });
    assert.equal(custLogin.status, 200);
    alexCookie = extractCookies(custLogin);
    const [alexRows] = await conn.query<RowDataPacket[]>(
      "SELECT id FROM customers WHERE email = 'alex.morgan@example.com' LIMIT 1",
    );
    assert.equal(alexRows.length, 1);
    alexId = Number(alexRows[0].id);

    // Seed active fleet (1 standard, 1 seven-seater, 2 drivers)
    const addVeh = async (v: Record<string, unknown>) => {
      const r = await fetch(`${baseUrl}/api/staff/vehicles`, {
        method: "POST",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify(v),
      });
      assert.equal(r.status, 201);
      const { vehicle } = (await r.json()) as { vehicle: { id: number } };
      await fetch(`${baseUrl}/api/staff/vehicles/${vehicle.id}/status`, {
        method: "PATCH",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ACTIVE" }),
      });
      return vehicle.id;
    };
    await addVeh({
      registrationNumber: "LD24ABC",
      make: "Toyota",
      model: "Prius",
      colour: "Silver",
      passengerCapacity: 4,
      vehicleCategory: "standard",
    });
    await addVeh({
      registrationNumber: "LD24VAN",
      make: "Mercedes",
      model: "V-Class",
      colour: "Black",
      passengerCapacity: 6,
      vehicleCategory: "seven-seater",
    });

    const addDrv = async (fullName: string, phone: string, email: string, licenceNumber: string) => {
      const r = await fetch(`${baseUrl}/api/staff/drivers`, {
        method: "POST",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ fullName, phone, email, licenceNumber }),
      });
      assert.equal(r.status, 201);
      const { driver } = (await r.json()) as { driver: { id: number } };
      await fetch(`${baseUrl}/api/staff/drivers/${driver.id}/status`, {
        method: "PATCH",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ACTIVE" }),
      });
      return driver.id;
    };
    await addDrv("Oliver Grant", "+44 7700 900311", "oliver.grant@privatehire.local", "GRANT881201OG9AA");
    await addDrv("Amelia Scott", "+44 7700 900312", "amelia.scott@privatehire.local", "SCOTT900412AS9BB");
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (conn) await conn.end();
    await pool.end();
  });

  it("blocks unauthenticated and customer-session access to staff booking & customer-creation endpoints", async () => {
    const unauthBooking = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(unauthBooking.status, 401);

    const custBooking = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: alexCookie },
      body: JSON.stringify({}),
    });
    assert.equal(custBooking.status, 401);

    const unauthNewCust = await fetch(`${baseUrl}/api/staff/customers/new`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fullName: "Test User", email: "t@example.com" }),
    });
    assert.equal(unauthNewCust.status, 401);
  });

  it("blocks booking creation when caller identity has not been OTP-verified", async () => {
    await fetch(`${baseUrl}/api/staff/customers/session/clear`, {
      method: "POST",
      headers: { Cookie: staffCookie },
    });

    const res = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({
        customerId: alexId,
        channel: "TELEPHONE",
        serviceName: "Airport Transfer",
        pickupLocation: "Heathrow T5",
        destination: "221B Baker Street",
        journeyDate: futureUkDate(5),
        journeyTime: "10:00",
        passengerCount: 2,
        vehicleSize: "standard",
        vehicleId: 1,
        driverId: 1,
      }),
    });
    assert.equal(res.status, 403, await res.clone().text());

    const unverifiedNewCust = await fetch(`${baseUrl}/api/staff/customers/new`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({ fullName: "No Otp", email: "nootp@example.com" }),
    });
    assert.equal(unverifiedNewCust.status, 403, await unverifiedNewCust.clone().text());
  });

  it("verifies existing caller, creates Telephone reservation without 15% discount, and enforces idempotency", async () => {
    const otpSend = await fetch(`${baseUrl}/api/staff/customers/${alexId}/otp/send`, {
      method: "POST",
      headers: { Cookie: staffCookie },
    });
    assert.equal(otpSend.status, 200, await otpSend.clone().text());
    const { simulatedCode } = (await otpSend.json()) as { simulatedCode: string };
    assert.match(simulatedCode, /^\d{6}$/);

    const otpVerify = await fetch(`${baseUrl}/api/staff/customers/${alexId}/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({ code: simulatedCode }),
    });
    assert.equal(otpVerify.status, 200);

    const date = futureUkDate(5);
    const availRes = await fetch(
      `${baseUrl}/api/staff/availability?journeyDate=${date}&journeyTime=10:00&passengerCount=2&vehicleSize=standard`,
      { headers: { Cookie: staffCookie } },
    );
    assert.equal(availRes.status, 200);
    const avail = (await availRes.json()) as {
      vehicles: { available: Array<{ id: number }> };
      drivers: { available: Array<{ id: number }> };
    };
    assert(avail.vehicles.available.length >= 1);
    assert(avail.drivers.available.length >= 1);

    const idemKey = `task10-tel-${Date.now()}`;
    const payload = {
      customerId: alexId,
      channel: "TELEPHONE",
      serviceName: "Airport Transfer",
      pickupLocation: "Heathrow Terminal 5",
      destination: "Paddington Station",
      journeyDate: date,
      journeyTime: "10:00",
      passengerCount: 2,
      vehicleSize: "standard",
      vehicleId: avail.vehicles.available[0].id,
      driverId: avail.drivers.available[0].id,
      idempotencyKey: idemKey,
    };

    const createRes = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify(payload),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      booking: {
        id: number;
        bookingRef: string;
        bookingChannel: string;
        status: string;
        fare: { basePence: number; discountPence: number; totalPence: number };
        holdExpiresAt: string | null;
      };
    };
    assert.equal(created.booking.bookingChannel, "TELEPHONE");
    assert.equal(created.booking.status, "SAVED");
    assert.equal(created.booking.fare.basePence, 9500);
    assert.equal(created.booking.fare.discountPence, 0);
    assert.equal(created.booking.fare.totalPence, 9500);
    assert(created.booking.holdExpiresAt !== null);

    // Duplicate idempotency key returns 200 with exact same bookingRef
    const dupRes = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify(payload),
    });
    assert.equal(dupRes.status, 200);
    const dupBody = (await dupRes.json()) as { booking: { bookingRef: string } };
    assert.equal(dupBody.booking.bookingRef, created.booking.bookingRef);

    // Customer amending Telephone booking to seven-seater must NOT receive 15% online discount
    const amendRes = await fetch(`${baseUrl}/api/customer/bookings/${created.booking.bookingRef}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: alexCookie },
      body: JSON.stringify({
        serviceName: "Airport Transfer",
        pickupLocation: "Heathrow Terminal 5",
        destination: "Paddington Station",
        journeyDate: date,
        journeyTime: "10:30",
        passengerCount: 5,
        vehicleSize: "seven-seater",
      }),
    });
    assert.equal(amendRes.status, 200);
    const amended = (await amendRes.json()) as {
      booking: {
        bookingChannel: string;
        fare: { basePence: number; discountPence: number; totalPence: number };
      };
    };
    assert.equal(amended.booking.bookingChannel, "TELEPHONE");
    assert.equal(amended.booking.fare.discountPence, 0);
    assert.equal(amended.booking.fare.totalPence, 13500);
  });

  it("creates a verified new customer (unguessable password, email_verified_at NULL) and completes an In-Person PAID booking", async () => {
    await conn.query("DELETE FROM caller_verifications");
    const newPhone = "07700900888";
    const sendNew = await fetch(`${baseUrl}/api/staff/customers/new/otp/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({ phone: newPhone }),
    });
    assert.equal(sendNew.status, 200, await sendNew.clone().text());
    const { simulatedCode } = (await sendNew.json()) as { simulatedCode: string };

    const verifyNew = await fetch(`${baseUrl}/api/staff/customers/new/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({ phone: newPhone, code: simulatedCode }),
    });
    assert.equal(verifyNew.status, 200);

    // Duplicate email rejected with 409
    const dupEmail = await fetch(`${baseUrl}/api/staff/customers/new`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({
        fullName: "Duplicate",
        email: "alex.morgan@example.com",
        homeAddress: "14 High Street, London",
      }),
    });
    assert.equal(dupEmail.status, 409);

    const newEmail = `jordan.${Date.now()}@example.com`;
    const createCust = await fetch(`${baseUrl}/api/staff/customers/new`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({
        fullName: "Jordan Taylor",
        email: newEmail,
        homeAddress: "14 High Street, London",
      }),
    });
    assert.equal(createCust.status, 201);
    const { customer: newCust } = (await createCust.json()) as {
      customer: { id: number; fullName: string; email: string };
    };

    const [custRows] = await conn.query<RowDataPacket[]>(
      "SELECT password_hash, email_verified_at FROM customers WHERE id = ?",
      [newCust.id],
    );
    assert.equal(custRows.length, 1);
    assert(String(custRows[0].password_hash).startsWith("$2"));
    assert.equal(custRows[0].email_verified_at, null);

    const date = futureUkDate(6);
    const availRes = await fetch(
      `${baseUrl}/api/staff/availability?journeyDate=${date}&journeyTime=14:00&passengerCount=5&vehicleSize=seven-seater`,
      { headers: { Cookie: staffCookie } },
    );
    const avail = (await availRes.json()) as {
      vehicles: { available: Array<{ id: number }> };
      drivers: { available: Array<{ id: number }> };
    };
    assert(avail.vehicles.available.length >= 1);
    assert(avail.drivers.available.length >= 1);

    const paidRes = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({
        customerId: newCust.id,
        channel: "IN_PERSON",
        serviceName: "Local Travel",
        pickupLocation: "Victoria Coach Station",
        destination: "Gatwick North Terminal",
        journeyDate: date,
        journeyTime: "14:00",
        passengerCount: 5,
        vehicleSize: "seven-seater",
        vehicleId: avail.vehicles.available[0].id,
        driverId: avail.drivers.available[0].id,
        idempotencyKey: `task10-inperson-${Date.now()}`,
        payment: {
          paymentMethod: "paypal",
          walletEmail: newEmail,
          simulateOutcome: "approve",
        },
      }),
    });
    assert.equal(paidRes.status, 201);
    const paidBody = (await paidRes.json()) as {
      booking: {
        bookingChannel: string;
        status: string;
        fare: { discountPence: number; totalPence: number };
        paymentRef: string | null;
      };
    };
    assert.equal(paidBody.booking.bookingChannel, "IN_PERSON");
    assert.equal(paidBody.booking.status, "PAID");
    assert.equal(paidBody.booking.fare.discountPence, 0);
    assert.equal(paidBody.booking.fare.totalPence, 13500);
    assert(paidBody.booking.paymentRef !== null);
  });

  it("rolls back booking creation on simulated payment decline and prevents double-booking under concurrency", async () => {
    await conn.query("DELETE FROM caller_verifications");
    // Re-verify Alex so caller session points to Alex
    const otpSend = await fetch(`${baseUrl}/api/staff/customers/${alexId}/otp/send`, {
      method: "POST",
      headers: { Cookie: staffCookie },
    });
    const { simulatedCode } = (await otpSend.json()) as { simulatedCode: string };
    await fetch(`${baseUrl}/api/staff/customers/${alexId}/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({ code: simulatedCode }),
    });

    const date = futureUkDate(7);
    const availRes = await fetch(
      `${baseUrl}/api/staff/availability?journeyDate=${date}&journeyTime=16:00&passengerCount=2&vehicleSize=standard`,
      { headers: { Cookie: staffCookie } },
    );
    const avail = (await availRes.json()) as {
      vehicles: { available: Array<{ id: number }> };
      drivers: { available: Array<{ id: number }> };
    };
    const vehicleId = avail.vehicles.available[0].id;
    const driverId = avail.drivers.available[0].id;

    const declineKey = `task10-decline-${Date.now()}`;
    const declineRes = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({
        customerId: alexId,
        channel: "TELEPHONE",
        serviceName: "Local Travel",
        pickupLocation: "King's Cross",
        destination: "Canary Wharf",
        journeyDate: date,
        journeyTime: "16:00",
        passengerCount: 2,
        vehicleSize: "standard",
        vehicleId,
        driverId,
        idempotencyKey: declineKey,
        payment: {
          paymentMethod: "paypal",
          simulateOutcome: "decline",
        },
      }),
    });
    assert.equal(declineRes.ok, false);

    const [declinedRows] = await conn.query<RowDataPacket[]>(
      "SELECT id FROM bookings WHERE idempotency_key = ?",
      [declineKey],
    );
    assert.equal(declinedRows.length, 0);

    // Concurrent staff booking requests for the exact same vehicle + driver + slot: one succeeds, one returns 409
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/staff/bookings`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: staffCookie },
        body: JSON.stringify({
          customerId: alexId,
          channel: "TELEPHONE",
          serviceName: "Local Travel",
          pickupLocation: "King's Cross",
          destination: "Canary Wharf",
          journeyDate: date,
          journeyTime: "16:00",
          passengerCount: 2,
          vehicleSize: "standard",
          vehicleId,
          driverId,
          idempotencyKey: `task10-conc1-${Date.now()}`,
        }),
      }),
      fetch(`${baseUrl}/api/staff/bookings`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: staffCookie },
        body: JSON.stringify({
          customerId: alexId,
          channel: "IN_PERSON",
          serviceName: "Local Travel",
          pickupLocation: "King's Cross",
          destination: "Canary Wharf",
          journeyDate: date,
          journeyTime: "16:00",
          passengerCount: 2,
          vehicleSize: "standard",
          vehicleId,
          driverId,
          idempotencyKey: `task10-conc2-${Date.now()}`,
        }),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);
  });
});
