// Live isolated MySQL + Express integration tests for Task 05 (Booking History & Amendment — SCRUM-24).
// Safety guard: refuses to run unless DB_HOST=127.0.0.1, DB_PORT=3308, DB_NAME=privatehire_test.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import mysql from "mysql2/promise";
import { pool } from "../src/db.js";
import { createApp } from "../src/app.js";

const BE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (
  process.env.DB_HOST !== "127.0.0.1" ||
  process.env.DB_PORT !== "3308" ||
  process.env.DB_NAME !== "privatehire_test"
) {
  throw new Error("SAFETY STOP: Refusing to run live-task05 outside 127.0.0.1:3308/privatehire_test");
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

describe("Task 05 Live Booking History & Amendment (SCRUM-24)", { concurrency: false }, () => {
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
    await conn.query("TRUNCATE TABLE bookings; TRUNCATE TABLE vehicles; TRUNCATE TABLE drivers; TRUNCATE TABLE customers; TRUNCATE TABLE staff;");
    await conn.query("SET FOREIGN_KEY_CHECKS = 1");
    runTsx("scripts/seed.ts", ["--demo"]);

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

    // Seed 1 ACTIVE standard vehicle & 1 ACTIVE driver (no seven-seater active yet)
    const vRes = await fetch(`${baseUrl}/staff/vehicles`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ registrationNumber: "TK05 STD", make: "Toyota", model: "Camry", colour: "Black", passengerCapacity: 4, vehicleCategory: "standard" }),
    });
    const vId = ((await vRes.json()) as { vehicle: { id: number } }).vehicle.id;
    await fetch(`${baseUrl}/staff/vehicles/${vId}/status`, {
      method: "PATCH",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "ACTIVE" }),
    });

    const dRes = await fetch(`${baseUrl}/staff/drivers`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ fullName: "Task5 Driver", phone: "+44 7700 900555", email: "driver.t5@example.com", licenceNumber: "DRV005" }),
    });
    const dId = ((await dRes.json()) as { driver: { id: number } }).driver.id;
    await fetch(`${baseUrl}/staff/drivers/${dId}/status`, {
      method: "PATCH",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "ACTIVE" }),
    });
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    await conn.end();
    await pool.end();
  });

  it("retrieves own booking history, rejects <24h & cross-account & unavailable amendments, and amends in place atomically", async () => {
    // 1. Alex's booking history returns only Alex's bookings
    const listAlex = await fetch(`${baseUrl}/customer/bookings`, { headers: { Cookie: alexCookie } });
    assert.equal(listAlex.status, 200);
    const listJson = (await listAlex.json()) as { bookings: Array<{ bookingRef: string }> };
    assert.ok(listJson.bookings.some((b) => b.bookingRef === "PHC-24051"));
    assert.equal(listJson.bookings.some((b) => b.bookingRef === "PHC-24053"), false);

    // 2. Create an eligible PAID booking for Alex (> 24h in future)
    const createRes = await fetch(`${baseUrl}/customer/bookings`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Airport Transfer",
        pickupLocation: "Manchester Piccadilly",
        destination: "Manchester Airport T2",
        journeyDate: "2027-12-10",
        journeyTime: "14:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(createRes.status, 201);
    const ref = ((await createRes.json()) as { booking: { bookingRef: string } }).booking.bookingRef;

    const payRes = await fetch(`${baseUrl}/customer/bookings/${ref}/pay`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ notificationMethod: "SMS", phone: "+44 7911 123456", paymentMethod: "visa", cardholderName: "Alex Morgan", cardNumber: "4242424242424242", expiry: "08/28", cvv: "123" }),
    });
    assert.equal(payRes.status, 200);
    const paidRef = ((await payRes.json()) as { booking: { paymentRef: string } }).booking.paymentRef;

    // 3. Cross-account amendment rejected -> 404
    const emilyAmend = await fetch(`${baseUrl}/customer/bookings/${ref}`, {
      method: "PATCH",
      headers: { Cookie: emilyCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        pickupLocation: "A",
        destination: "B",
        journeyDate: "2027-12-11",
        journeyTime: "15:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(emilyAmend.status, 404);

    // 4. Failed amendment (no active seven-seater) -> 409, original booking preserved
    const unavailAmend = await fetch(`${baseUrl}/customer/bookings/${ref}`, {
      method: "PATCH",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        pickupLocation: "Deansgate",
        destination: "Airport T1",
        journeyDate: "2027-12-10",
        journeyTime: "14:00",
        passengerCount: 5,
        vehicleSize: "seven-seater",
      }),
    });
    assert.equal(unavailAmend.status, 409);

    const afterFail = await fetch(`${baseUrl}/customer/bookings/${ref}`, { headers: { Cookie: alexCookie } });
    const afterFailJson = (await afterFail.json()) as { booking: { pickupLocation: string; vehicleSize: string } };
    assert.equal(afterFailJson.booking.pickupLocation, "Manchester Piccadilly");
    assert.equal(afterFailJson.booking.vehicleSize, "Standard Car");

    // 5. Eligible amendment shifting time by 30 mins (overlaps own previous slot -> must exclude own id!)
    const okAmend = await fetch(`${baseUrl}/customer/bookings/${ref}`, {
      method: "PATCH",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        pickupLocation: "The Lowry Hotel, M3 5LH",
        destination: "Manchester Airport Terminal 1, M90 3PY",
        journeyDate: "2027-12-10",
        journeyTime: "14:30",
        passengerCount: 3,
        vehicleSize: "standard",
      }),
    });
    assert.equal(okAmend.status, 200);
    const okJson = (await okAmend.json()) as {
      booking: { bookingRef: string; pickupLocation: string; status: string; paymentRef: string };
      revisedFare: { totalPence: number };
      fareDeltaPence: number;
    };
    assert.equal(okJson.booking.bookingRef, ref);
    assert.equal(okJson.booking.pickupLocation, "The Lowry Hotel, M3 5LH");
    assert.equal(okJson.booking.status, "PAID");
    assert.equal(okJson.booking.paymentRef, paidRef);
    assert.equal(okJson.fareDeltaPence, 0);

    // 6. Concurrent amendment vs competing new booking on the shifted slot -> no double allocation
    const [competingNew, concurrentAmend] = await Promise.all([
      fetch(`${baseUrl}/customer/bookings`, {
        method: "POST",
        headers: { Cookie: emilyCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceName: "Local Travel",
          pickupLocation: "Spinningfields",
          destination: "Etihad Stadium",
          journeyDate: "2027-12-10",
          journeyTime: "14:30",
          passengerCount: 2,
          vehicleSize: "standard",
        }),
      }),
      fetch(`${baseUrl}/customer/bookings/${ref}`, {
        method: "PATCH",
        headers: { Cookie: alexCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          pickupLocation: "The Lowry Hotel, M3 5LH",
          destination: "Manchester Airport Terminal 3, M90 3NZ",
          journeyDate: "2027-12-10",
          journeyTime: "14:30",
          passengerCount: 3,
          vehicleSize: "standard",
        }),
      }),
    ]);
    assert.equal(competingNew.status, 409);
    assert.equal(concurrentAmend.status, 200);

    // 7. Booking < 24h away rejected -> 409
    const nearFuture = new Date(Date.now() + 2 * 60 * 60_000);
    await conn.execute(
      `INSERT INTO bookings (booking_ref, customer_id, service_name, pickup_location, destination, journey_datetime, passenger_count, vehicle_size, status, journey_status)
       VALUES ('PHC-24999', (SELECT id FROM customers WHERE email = 'alex.morgan@example.com'), 'Local Travel', 'A', 'B', ?, 2, 'Standard Car', 'SAVED', 'CONFIRMED')`,
      [nearFuture],
    );
    const lateAmend = await fetch(`${baseUrl}/customer/bookings/PHC-24999`, {
      method: "PATCH",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        pickupLocation: "C",
        destination: "D",
        journeyDate: "2027-12-20",
        journeyTime: "12:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(lateAmend.status, 409);
  });
});
