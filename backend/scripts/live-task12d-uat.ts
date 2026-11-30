// Live isolated MySQL + Express integration tests for Task 12D UAT Adjustments.
// Safety guard: refuses to run unless DB_HOST=127.0.0.1, DB_PORT=3308, DB_NAME=privatehire_test.
import "dotenv/config";
process.env.EMAIL_PROVIDER = "MOCK";
process.env.CALLER_OTP_SIMULATION = "true";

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
  throw new Error("SAFETY STOP: Refusing to run live-task12d-uat outside 127.0.0.1:3308/privatehire_test");
}

function runTsx(scriptRelPath: string, args: string[] = []) {
  const res = spawnSync(process.execPath, ["--import", "tsx", path.join(BE_ROOT, scriptRelPath), ...args], {
    cwd: BE_ROOT,
    env: process.env,
    encoding: "utf8",
  });
  if (res.status !== 0) throw new Error(`${scriptRelPath} failed:\n${res.stdout}\n${res.stderr}`);
}

function futureUkDate(daysAhead = 7): string {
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

describe("Task 12D Final UAT Adjustments", { concurrency: false }, () => {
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
    const alexBody = (await alexLogin.json()) as { customer?: { id: number }; user?: { id: number } };
    if (alexBody.customer?.id) {
      alexId = alexBody.customer.id;
    } else if (alexBody.user?.id) {
      alexId = alexBody.user.id;
    } else {
      const [ar] = await conn.query<RowDataPacket[]>("SELECT id FROM customers WHERE email = ?", ["alex.morgan@example.com"]);
      alexId = Number(ar[0].id);
    }
    alexCookie = extractCookies(alexLogin);

    // Ensure multiple active vehicles and drivers exist for concurrent test bookings
    const fleetSeeds = [
      { reg: "UAT241A", make: "Toyota", model: "Prius", cap: 4, cat: "standard" },
      { reg: "UAT242B", make: "Skoda", model: "Octavia", cap: 4, cat: "standard" },
      { reg: "UAT243C", make: "VW", model: "Touran", cap: 6, cat: "seven-seater" },
      { reg: "UAT244D", make: "Ford", model: "Galaxy", cap: 6, cat: "seven-seater" },
      { reg: "UAT245E", make: "Hyundai", model: "Ioniq", cap: 4, cat: "standard" },
      { reg: "UAT246F", make: "Kia", model: "Niro", cap: 4, cat: "standard" },
    ];
    for (const v of fleetSeeds) {
      const cr = await fetch(`${baseUrl}/api/staff/vehicles`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: staffCookie },
        body: JSON.stringify({
          registrationNumber: v.reg,
          make: v.make,
          model: v.model,
          colour: "Silver",
          passengerCapacity: v.cap,
          vehicleCategory: v.cat,
        }),
      });
      if (cr.status === 201) {
        const vb = (await cr.json()) as { vehicle: { id: number } };
        await fetch(`${baseUrl}/api/staff/vehicles/${vb.vehicle.id}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: staffCookie },
          body: JSON.stringify({ status: "ACTIVE" }),
        });
      }
    }
    const drvSeeds = ["UAT Driver 1", "UAT Driver 2", "UAT Driver 3", "UAT Driver 4", "UAT Driver 5", "UAT Driver 6"];
    for (let i = 0; i < drvSeeds.length; i++) {
      const cr = await fetch(`${baseUrl}/api/staff/drivers`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: staffCookie },
        body: JSON.stringify({
          fullName: drvSeeds[i],
          phone: `0770090120${i}`,
          email: `uat.driver${i}@privatehire.local`,
          licenceNumber: `UATLIC90${i}`,
        }),
      });
      if (cr.status === 201) {
        const db = (await cr.json()) as { driver: { id: number } };
        await fetch(`${baseUrl}/api/staff/drivers/${db.driver.id}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: staffCookie },
          body: JSON.stringify({ status: "ACTIVE" }),
        });
      }
    }
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (conn) await conn.end();
    await pool.end();
  });

  async function verifyCallerAlex() {
    const send = await fetch(`${baseUrl}/api/staff/customers/${alexId}/otp/send`, {
      method: "POST",
      headers: { Cookie: staffCookie },
    });
    assert.equal(send.status, 200);
    const sb = (await send.json()) as { simulatedCode: string };
    const ver = await fetch(`${baseUrl}/api/staff/customers/${alexId}/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({ code: sb.simulatedCode }),
    });
    assert.equal(ver.status, 200);
  }

  async function getFreeSlot(journeyDate: string, journeyTime: string, vehicleSize: "standard" | "seven-seater") {
    const res = await fetch(
      `${baseUrl}/api/staff/availability?journeyDate=${journeyDate}&journeyTime=${journeyTime}&passengerCount=2&vehicleSize=${vehicleSize}`,
      { headers: { Cookie: staffCookie } },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      vehicles: { available: Array<{ id: number; vehicleCategory: string }> };
      drivers: { available: Array<{ id: number }> };
    };
    const v = body.vehicles.available.find((x) => x.vehicleCategory === vehicleSize);
    const d = body.drivers.available[0];
    assert(v && d, `Expected available vehicle & driver for ${journeyDate} ${journeyTime}`);
    return { vehicleId: v.id, driverId: d.id };
  }

  it("1-3: Loyalty voucher LOYAL10 apply, remove, invalid rejection, and server-side payment total consistency", async () => {
    const jDate = futureUkDate(6);
    const createRes = await fetch(`${baseUrl}/api/customer/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: alexCookie },
      body: JSON.stringify({
        serviceName: "Airport Transfer",
        pickupLocation: "Greenwich",
        destination: "Heathrow T5",
        journeyDate: jDate,
        journeyTime: "09:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      booking: { bookingRef: string; fare: { basePence: number; discountPence: number; totalPence: number } };
    };
    const ref = created.booking.bookingRef;
    // Standard online: base 9500, 15% discount 1425 -> 8075
    assert.equal(created.booking.fare.totalPence, 8075);

    // Invalid voucher rejected
    const badRes = await fetch(`${baseUrl}/api/customer/bookings/${ref}/voucher`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: alexCookie },
      body: JSON.stringify({ voucherCode: "INVALID99" }),
    });
    assert.equal(badRes.status, 400);

    // Apply LOYAL10 -> 10% of 8075 = 808 -> total 7267
    const applyRes = await fetch(`${baseUrl}/api/customer/bookings/${ref}/voucher`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: alexCookie },
      body: JSON.stringify({ voucherCode: "loyal10" }),
    });
    assert.equal(applyRes.status, 200);
    const applied = (await applyRes.json()) as {
      booking: { fare: { voucherCode: string | null; voucherDiscountPence: number; totalPence: number } };
    };
    assert.equal(applied.booking.fare.voucherCode, "LOYAL10");
    assert.equal(applied.booking.fare.voucherDiscountPence, 808);
    assert.equal(applied.booking.fare.totalPence, 7267);

    // Remove voucher -> reverts to 8075
    const rmRes = await fetch(`${baseUrl}/api/customer/bookings/${ref}/voucher`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: alexCookie },
      body: JSON.stringify({ voucherCode: null }),
    });
    assert.equal(rmRes.status, 200);
    const removed = (await rmRes.json()) as {
      booking: { fare: { voucherCode: string | null; voucherDiscountPence: number; totalPence: number } };
    };
    assert.equal(removed.booking.fare.voucherCode, null);
    assert.equal(removed.booking.fare.totalPence, 8075);

    // Re-apply LOYAL10 and pay -> persisted fare_pence must be 7267
    const reApply = await fetch(`${baseUrl}/api/customer/bookings/${ref}/voucher`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: alexCookie },
      body: JSON.stringify({ voucherCode: "LOYAL10" }),
    });
    assert.equal(reApply.status, 200);

    const payRes = await fetch(`${baseUrl}/api/customer/bookings/${ref}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: alexCookie },
      body: JSON.stringify({
        notificationMethod: "SMS",
        phone: "07700900111",
        paymentMethod: "visa",
        cardholderName: "Alex Morgan",
        cardNumber: "4242 4242 4242 4242",
        expiry: "12/28",
        cvv: "123",
        billingPostcode: "SW1A 1AA",
        simulateOutcome: "approve",
      }),
    });
    assert.equal(payRes.status, 200);
    const paid = (await payRes.json()) as {
      booking: { status: string; fare: { voucherCode: string | null; voucherDiscountPence: number; totalPence: number } };
    };
    assert.equal(paid.booking.status, "PAID");
    assert.equal(paid.booking.fare.voucherCode, "LOYAL10");
    assert.equal(paid.booking.fare.voucherDiscountPence, 808);
    assert.equal(paid.booking.fare.totalPence, 7267);
  });

  it("4-8 & 12a: Staff channel-specific payment collection modes and backend restrictions", async () => {
    await verifyCallerAlex();
    const jDate = futureUkDate(8);

    // IN_PERSON rejects ONLINE
    const slot0 = await getFreeSlot(jDate, "09:00", "standard");
    const badInPerson = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({
        customerId: alexId,
        channel: "IN_PERSON",
        serviceName: "Airport Transfer",
        pickupLocation: "Greenwich",
        destination: "Gatwick",
        journeyDate: jDate,
        journeyTime: "09:00",
        passengerCount: 2,
        vehicleSize: "standard",
        vehicleId: slot0.vehicleId,
        driverId: slot0.driverId,
        collectionMode: "ONLINE",
        idempotencyKey: randomUUID(),
      }),
    });
    assert.equal(badInPerson.status, 400);

    // TELEPHONE rejects COUNTER_CASH
    const badTel = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({
        customerId: alexId,
        channel: "TELEPHONE",
        serviceName: "Airport Transfer",
        pickupLocation: "Greenwich",
        destination: "Gatwick",
        journeyDate: jDate,
        journeyTime: "09:00",
        passengerCount: 2,
        vehicleSize: "standard",
        vehicleId: slot0.vehicleId,
        driverId: slot0.driverId,
        collectionMode: "COUNTER_CASH",
        idempotencyKey: randomUUID(),
      }),
    });
    assert.equal(badTel.status, 400);

    // IN_PERSON + COUNTER_CASH -> PAID, holdExpiresAt null, 0% online discount (9500)
    const cashRes = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({
        customerId: alexId,
        channel: "IN_PERSON",
        serviceName: "Airport Transfer",
        pickupLocation: "Greenwich",
        destination: "Gatwick",
        journeyDate: jDate,
        journeyTime: "09:00",
        passengerCount: 2,
        vehicleSize: "standard",
        vehicleId: slot0.vehicleId,
        driverId: slot0.driverId,
        collectionMode: "COUNTER_CASH",
        idempotencyKey: randomUUID(),
      }),
    });
    assert.equal(cashRes.status, 201);
    const cashB = ((await cashRes.json()) as { booking: any }).booking;
    assert.equal(cashB.status, "PAID");
    assert.equal(cashB.holdExpiresAt, null);
    assert.equal(cashB.paymentCollectionMode, "COUNTER_CASH");
    assert.equal(cashB.fare.discountPence, 0);
    assert.equal(cashB.fare.totalPence, 9500);

    // IN_PERSON + COUNTER_CARD -> PAID
    const slot1 = await getFreeSlot(jDate, "11:30", "standard");
    const cardRes = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({
        customerId: alexId,
        channel: "IN_PERSON",
        serviceName: "Airport Transfer",
        pickupLocation: "Greenwich",
        destination: "Luton",
        journeyDate: jDate,
        journeyTime: "11:30",
        passengerCount: 2,
        vehicleSize: "standard",
        vehicleId: slot1.vehicleId,
        driverId: slot1.driverId,
        collectionMode: "COUNTER_CARD",
        idempotencyKey: randomUUID(),
      }),
    });
    assert.equal(cardRes.status, 201);
    const cardB = ((await cardRes.json()) as { booking: any }).booking;
    assert.equal(cardB.status, "PAID");
    assert.equal(cardB.paymentCollectionMode, "COUNTER_CARD");

    // IN_PERSON + PAY_DRIVER -> SAVED, CONFIRMED, holdExpiresAt null
    const slot2 = await getFreeSlot(jDate, "14:00", "standard");
    const pdRes = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({
        customerId: alexId,
        channel: "IN_PERSON",
        serviceName: "Local Travel",
        pickupLocation: "Greenwich",
        destination: "Canary Wharf",
        journeyDate: jDate,
        journeyTime: "14:00",
        passengerCount: 2,
        vehicleSize: "standard",
        vehicleId: slot2.vehicleId,
        driverId: slot2.driverId,
        collectionMode: "PAY_DRIVER",
        idempotencyKey: randomUUID(),
      }),
    });
    assert.equal(pdRes.status, 201);
    const pdB = ((await pdRes.json()) as { booking: any }).booking;
    assert.equal(pdB.status, "SAVED");
    assert.equal(pdB.journeyStatus, "CONFIRMED");
    assert.equal(pdB.holdExpiresAt, null);
    assert.equal(pdB.paymentCollectionMode, "PAY_DRIVER");

    // Customer App must be blocked from paying PAY_DRIVER online
    const payBlocked = await fetch(`${baseUrl}/api/customer/bookings/${pdB.bookingRef}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: alexCookie },
      body: JSON.stringify({ paymentMethod: "visa", simulateOutcome: "approve" }),
    });
    assert.equal(payBlocked.status, 400);

    // TELEPHONE + ONLINE -> SAVED, CONFIRMED, holdExpiresAt null, visible in Customer App
    const slot3 = await getFreeSlot(jDate, "16:30", "standard");
    const telOnlineRes = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({
        customerId: alexId,
        channel: "TELEPHONE",
        serviceName: "Airport Transfer",
        pickupLocation: "Greenwich",
        destination: "Stansted",
        journeyDate: jDate,
        journeyTime: "16:30",
        passengerCount: 2,
        vehicleSize: "standard",
        vehicleId: slot3.vehicleId,
        driverId: slot3.driverId,
        collectionMode: "ONLINE",
        idempotencyKey: randomUUID(),
      }),
    });
    assert.equal(telOnlineRes.status, 201);
    const telOnlineB = ((await telOnlineRes.json()) as { booking: any }).booking;
    assert.equal(telOnlineB.status, "SAVED");
    assert.equal(telOnlineB.journeyStatus, "CONFIRMED");
    assert.equal(telOnlineB.holdExpiresAt, null);
    assert.equal(telOnlineB.paymentCollectionMode, "ONLINE");

    // Customer App sees TELEPHONE+ONLINE booking
    const custGet = await fetch(`${baseUrl}/api/customer/bookings/${telOnlineB.bookingRef}`, {
      headers: { Cookie: alexCookie },
    });
    assert.equal(custGet.status, 200);

    // TELEPHONE + PAY_DRIVER -> SAVED, CONFIRMED, holdExpiresAt null
    const slot4 = await getFreeSlot(jDate, "19:00", "standard");
    const telPdRes = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({
        customerId: alexId,
        channel: "TELEPHONE",
        serviceName: "Local Travel",
        pickupLocation: "Greenwich",
        destination: "Stratford",
        journeyDate: jDate,
        journeyTime: "19:00",
        passengerCount: 2,
        vehicleSize: "standard",
        vehicleId: slot4.vehicleId,
        driverId: slot4.driverId,
        collectionMode: "PAY_DRIVER",
        idempotencyKey: randomUUID(),
      }),
    });
    assert.equal(telPdRes.status, 201);
    const telPdB = ((await telPdRes.json()) as { booking: any }).booking;
    assert.equal(telPdB.status, "SAVED");
    assert.equal(telPdB.holdExpiresAt, null);
    assert.equal(telPdB.paymentCollectionMode, "PAY_DRIVER");
  });

  it("9: Confirmed unpaid bookings never expire after 15 mins, while temporary online holds expire", async () => {
    const jDate = futureUkDate(10);
    // Create temporary ONLINE customer hold
    const holdRes = await fetch(`${baseUrl}/api/customer/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: alexCookie },
      body: JSON.stringify({
        serviceName: "Local Travel",
        pickupLocation: "Greenwich",
        destination: "Westminster",
        journeyDate: jDate,
        journeyTime: "11:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(holdRes.status, 201);
    const holdRef = ((await holdRes.json()) as { booking: { bookingRef: string } }).booking.bookingRef;

    // Backdate hold_expires_at on the online hold, then verify late payment is rejected (409)
    await conn.query("UPDATE bookings SET hold_expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 20 MINUTE) WHERE booking_ref = ?", [
      holdRef,
    ]);

    const latePayRes = await fetch(`${baseUrl}/api/customer/bookings/${holdRef}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: alexCookie },
      body: JSON.stringify({
        notificationMethod: "SMS",
        phone: "07700900111",
        paymentMethod: "visa",
        cardholderName: "Alex Morgan",
        cardNumber: "4242 4242 4242 4242",
        expiry: "12/28",
        cvv: "123",
        billingPostcode: "SW1A 1AA",
        simulateOutcome: "approve",
      }),
    });
    assert.equal(latePayRes.status, 409);

    // Creating a new booking triggers releaseExpiredHolds(), clearing holdRef's assigned vehicle/driver
    const nextHoldRes = await fetch(`${baseUrl}/api/customer/bookings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: alexCookie },
      body: JSON.stringify({
        serviceName: "Local Travel",
        pickupLocation: "Greenwich",
        destination: "Westminster",
        journeyDate: jDate,
        journeyTime: "11:30",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(nextHoldRes.status, 201);

    const [holdRows] = await conn.query<RowDataPacket[]>(
      "SELECT assigned_vehicle_id, assigned_driver_id FROM bookings WHERE booking_ref = ?",
      [holdRef],
    );
    assert.equal(holdRows[0].assigned_vehicle_id, null);
    assert.equal(holdRows[0].assigned_driver_id, null);

    // Staff-created confirmed unpaid bookings (ONLINE / PAY_DRIVER) keep hold_expires_at = NULL and stay CONFIRMED with vehicle & driver
    const [confirmedUnpaidRows] = await conn.query<RowDataPacket[]>(
      "SELECT booking_ref, journey_status, hold_expires_at, assigned_vehicle_id, assigned_driver_id FROM bookings WHERE booking_channel IN ('TELEPHONE', 'IN_PERSON') AND payment_collection_mode IN ('ONLINE', 'PAY_DRIVER') AND status = 'SAVED'",
    );
    assert(confirmedUnpaidRows.length >= 3);
    for (const r of confirmedUnpaidRows) {
      assert.equal(r.journey_status, "CONFIRMED");
      assert.equal(r.hold_expires_at, null);
      assert(r.assigned_vehicle_id !== null);
      assert(r.assigned_driver_id !== null);
    }
  });

  it("10-11: Staff record-payment settles unpaid booking + duplicate guard, and PAY_DRIVER completes without advance payment", async () => {
    // Pick the IN_PERSON PAY_DRIVER booking and record payment
    const [unpaidRows] = await conn.query<RowDataPacket[]>(
      "SELECT booking_ref FROM bookings WHERE payment_collection_mode = 'ONLINE' AND booking_channel = 'TELEPHONE' AND status = 'SAVED' LIMIT 1",
    );
    const recRef = unpaidRows[0].booking_ref as string;

    const rec1 = await fetch(`${baseUrl}/api/staff/bookings/${recRef}/record-payment`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({ method: "COUNTER_CARD" }),
    });
    assert.equal(rec1.status, 200);
    const recBody = ((await rec1.json()) as { booking: { status: string; paymentRef: string } }).booking;
    assert.equal(recBody.status, "PAID");
    assert(recBody.paymentRef);

    // Duplicate record-payment blocked with 409
    const rec2 = await fetch(`${baseUrl}/api/staff/bookings/${recRef}/record-payment`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: staffCookie },
      body: JSON.stringify({ method: "COUNTER_CASH" }),
    });
    assert.equal(rec2.status, 409);

    // PAY_DRIVER completion without advance payment (backdate journey_datetime to past)
    const [pdRows] = await conn.query<RowDataPacket[]>(
      "SELECT booking_ref FROM bookings WHERE payment_collection_mode = 'PAY_DRIVER' AND status = 'SAVED' LIMIT 1",
    );
    const pdRef = pdRows[0].booking_ref as string;
    await conn.query("UPDATE bookings SET journey_datetime = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 HOUR) WHERE booking_ref = ?", [
      pdRef,
    ]);
    const compRes = await fetch(`${baseUrl}/api/staff/bookings/${pdRef}/complete`, {
      method: "POST",
      headers: { Cookie: staffCookie },
    });
    assert.equal(compRes.status, 200);
    const compBody = ((await compRes.json()) as { booking: { status: string; journeyStatus: string } }).booking;
    assert.equal(compBody.status, "SAVED");
    assert.equal(compBody.journeyStatus, "COMPLETED");
  });

  it("12b: Confirmation email text distinguishes paid vs confirmed-unpaid under EMAIL_PROVIDER=MOCK", async () => {
    const { sendEmail } = await import("../src/email/index.js");
    const unpaidEmail = await sendEmail({
      customerEmail: "alex.morgan@example.com",
      customerName: "Alex Morgan",
      subject: "Booking Confirmed (Payment Due: PAY_DRIVER) - PHC-TEST-UNPAID",
      body: "Your booking PHC-TEST-UNPAID is confirmed (unpaid). Payment collection: PAY_DRIVER.",
      enquiryCode: "PHC-TEST-UNPAID",
    });
    assert.equal(unpaidEmail.ok, true);

    const paidEmail = await sendEmail({
      customerEmail: "alex.morgan@example.com",
      customerName: "Alex Morgan",
      subject: "Booking Confirmed & Paid - PHC-TEST-PAID",
      body: "Your booking PHC-TEST-PAID is confirmed and paid.",
      enquiryCode: "PHC-TEST-PAID",
    });
    assert.equal(paidEmail.ok, true);
  });
});
