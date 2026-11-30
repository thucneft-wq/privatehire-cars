// Live isolated MySQL + Express integration tests for Task 03 (Payment Method & Checkout).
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
  throw new Error("SAFETY STOP: Refusing to run live-task03 outside 127.0.0.1:3308/privatehire_test");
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

describe("Task 03 Live Payment Method & Checkout Integration", { concurrency: false }, () => {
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

    // Seed 1 ACTIVE vehicle & 1 ACTIVE driver
    const vRes = await fetch(`${baseUrl}/staff/vehicles`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ registrationNumber: "TK03 AMX", make: "Mercedes", model: "V-Class", colour: "Silver", passengerCapacity: 6, vehicleCategory: "seven-seater" }),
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
      body: JSON.stringify({ fullName: "Task3 Driver", phone: "+44 7700 900888", email: "driver.t3@example.com", licenceNumber: "DRV003" }),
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

  it("handles validation, decline (preserving allocation), retry/method change, ownership, fare check, and idempotency", async () => {
    const createRes = await fetch(`${baseUrl}/customer/bookings`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Airport Transfer",
        pickupLocation: "Manchester Piccadilly",
        destination: "Manchester Airport T2",
        journeyDate: "2027-09-12",
        journeyTime: "11:00",
        passengerCount: 4,
        vehicleSize: "seven-seater",
      }),
    });
    assert.equal(createRes.status, 201);
    const { booking: created } = (await createRes.json()) as { booking: { bookingRef: string } };
    const ref = created.bookingRef;

    const [beforeRows] = await conn.query<mysql.RowDataPacket[]>(
      "SELECT status, assigned_vehicle_id, assigned_driver_id FROM bookings WHERE booking_ref = ?",
      [ref],
    );
    assert.equal(beforeRows[0].status, "SAVED");
    assert.ok(beforeRows[0].assigned_vehicle_id);
    assert.ok(beforeRows[0].assigned_driver_id);

    // Unsupported payment method -> 400
    const badMethod = await fetch(`${baseUrl}/customer/bookings/${ref}/pay`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+44 7911 123456", paymentMethod: "bitcoin" }),
    });
    assert.equal(badMethod.status, 400);

    // Expired Visa card -> 400
    const expiredVisa = await fetch(`${baseUrl}/customer/bookings/${ref}/pay`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: "+44 7911 123456",
        paymentMethod: "visa",
        cardholderName: "Alex Morgan",
        cardNumber: "4242424242424242",
        expiry: "01/25",
        cvv: "123",
      }),
    });
    assert.equal(expiredVisa.status, 400);

    // Ownership check: Emily cannot pay Alex's booking -> 404
    const wrongOwner = await fetch(`${baseUrl}/customer/bookings/${ref}/pay`, {
      method: "POST",
      headers: { Cookie: emilyCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+44 7700 900123", paymentMethod: "paypal" }),
    });
    assert.equal(wrongOwner.status, 404);

    // Tampered expectedTotalPence -> 409 CONFLICT
    const badFare = await fetch(`${baseUrl}/customer/bookings/${ref}/pay`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+44 7911 123456", paymentMethod: "paypal", expectedTotalPence: 100 }),
    });
    assert.equal(badFare.status, 409);

    // Simulated decline -> 402 PAYMENT_DECLINED; booking stays SAVED and allocation preserved
    const declined = await fetch(`${baseUrl}/customer/bookings/${ref}/pay`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: "+44 7911 123456",
        paymentMethod: "visa",
        cardholderName: "Alex Morgan",
        cardNumber: "4242424242424242",
        expiry: "08/28",
        cvv: "123",
        simulateOutcome: "decline",
      }),
    });
    assert.equal(declined.status, 402);

    const [afterDeclineRows] = await conn.query<mysql.RowDataPacket[]>(
      "SELECT status, payment_ref, assigned_vehicle_id, assigned_driver_id FROM bookings WHERE booking_ref = ?",
      [ref],
    );
    assert.equal(afterDeclineRows[0].status, "SAVED");
    assert.equal(afterDeclineRows[0].payment_ref, null);
    assert.equal(afterDeclineRows[0].assigned_vehicle_id, beforeRows[0].assigned_vehicle_id);
    assert.equal(afterDeclineRows[0].assigned_driver_id, beforeRows[0].assigned_driver_id);

    // Retry with changed method (American Express) -> 200 PAID
    const paidAmex = await fetch(`${baseUrl}/customer/bookings/${ref}/pay`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: "+44 7911 123456",
        paymentMethod: "amex",
        cardholderName: "Alex Morgan",
        cardNumber: "3782 822463 10005",
        expiry: "11/28",
        cvv: "1234",
        billingPostcode: "M1 2PB",
        expectedTotalPence: 11475,
      }),
    });
    assert.equal(paidAmex.status, 200);
    const paidJson = (await paidAmex.json()) as {
      booking: { status: string; paymentMethod: string; cardLast4: string; paymentRef: string; fare: { totalPence: number } };
    };
    assert.equal(paidJson.booking.status, "PAID");
    assert.equal(paidJson.booking.paymentMethod, "amex");
    assert.equal(paidJson.booking.cardLast4, "0005");
    assert.equal(paidJson.booking.fare.totalPence, 11475);
    assert.match(paidJson.booking.paymentRef, /^TXN-\d{5}$/);

    // Verify allocation preserved & no full card/CVV stored
    const [paidDbRows] = await conn.query<mysql.RowDataPacket[]>(
      "SELECT status, payment_method, payment_card_last4, payment_ref, assigned_vehicle_id, assigned_driver_id FROM bookings WHERE booking_ref = ?",
      [ref],
    );
    assert.equal(paidDbRows[0].status, "PAID");
    assert.equal(paidDbRows[0].payment_method, "amex");
    assert.equal(paidDbRows[0].payment_card_last4, "0005");
    assert.equal(paidDbRows[0].assigned_vehicle_id, beforeRows[0].assigned_vehicle_id);
    assert.equal(paidDbRows[0].assigned_driver_id, beforeRows[0].assigned_driver_id);

    // Idempotent duplicate pay request -> returns same paymentRef without creating another booking
    const idemp = await fetch(`${baseUrl}/customer/bookings/${ref}/pay`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+44 7911 123456", paymentMethod: "paypal" }),
    });
    assert.equal(idemp.status, 200);
    const idempJson = (await idemp.json()) as { booking: { paymentRef: string; paymentMethod: string }; emailSent: boolean };
    assert.equal(idempJson.booking.paymentRef, paidJson.booking.paymentRef);
    assert.equal(idempJson.booking.paymentMethod, "amex");
    assert.equal(idempJson.emailSent, false);

    // Receipt GET compatibility
    const receiptGet = await fetch(`${baseUrl}/customer/bookings/${ref}`, { headers: { Cookie: alexCookie } });
    assert.equal(receiptGet.status, 200);
  });
});
