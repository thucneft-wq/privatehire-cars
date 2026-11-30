// Live isolated MySQL + Express integration tests for Task 04 (Notifications, Confirmation & Receipt).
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
  throw new Error("SAFETY STOP: Refusing to run live-task04 outside 127.0.0.1:3308/privatehire_test");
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

describe("Task 04 Live Notification Preferences, Confirmation & Receipt", { concurrency: false }, () => {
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

    const vRes = await fetch(`${baseUrl}/staff/vehicles`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ registrationNumber: "TK04 REG", make: "Mercedes-Benz", model: "E-Class", colour: "Black", passengerCapacity: 4, vehicleCategory: "standard" }),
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
      body: JSON.stringify({ fullName: "Task4 Driver", phone: "+44 7700 900999", email: "driver.t4@example.com", licenceNumber: "DRV004" }),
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

  it("persists EMAIL and SMS notification preferences, honest delivery status on reload, and vehicle reg/colour/make on PAID", async () => {
    // 1. Create booking for Alex
    const b1Res = await fetch(`${baseUrl}/customer/bookings`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Local Travel",
        pickupLocation: "Manchester Piccadilly",
        destination: "MediaCityUK",
        journeyDate: "2027-10-05",
        journeyTime: "09:30",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(b1Res.status, 201);
    const ref1 = ((await b1Res.json()) as { booking: { bookingRef: string } }).booking.bookingRef;

    // Unpaid SAVED booking must not expose assignedVehicle
    const unpaidGet = await fetch(`${baseUrl}/customer/bookings/${ref1}`, { headers: { Cookie: alexCookie } });
    assert.equal(unpaidGet.status, 200);
    const unpaidJson = (await unpaidGet.json()) as { booking: { status: string; assignedVehicle: unknown } };
    assert.equal(unpaidJson.booking.status, "SAVED");
    assert.equal(unpaidJson.booking.assignedVehicle, null);

    // Invalid email when EMAIL selected -> 400
    const badEmail = await fetch(`${baseUrl}/customer/bookings/${ref1}/pay`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ notificationMethod: "EMAIL", notifyEmail: "bad-email", paymentMethod: "paypal" }),
    });
    assert.equal(badEmail.status, 400);

    // Pay with EMAIL preference (non-reserved domain -> MOCK email SENT)
    const payEmail = await fetch(`${baseUrl}/customer/bookings/${ref1}/pay`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        notificationMethod: "EMAIL",
        notifyEmail: "alex.custom@gmail.com",
        paymentMethod: "paypal",
      }),
    });
    assert.equal(payEmail.status, 200);

    // Reload GET verifies persisted EMAIL status, SMS NOT_SELECTED, and assignedVehicle (without driver PII)
    const reload1 = await fetch(`${baseUrl}/customer/bookings/${ref1}`, { headers: { Cookie: alexCookie } });
    assert.equal(reload1.status, 200);
    const r1 = (await reload1.json()) as {
      booking: {
        status: string;
        notificationMethod: string;
        notifyEmail: string;
        notifyPhone: string | null;
        emailConfirmationStatus: string;
        smsArrivalStatus: string;
        paymentMethod: string;
        assignedVehicle: { registrationNumber: string; make: string; colour: string } | null;
      };
    };
    assert.equal(r1.booking.status, "PAID");
    assert.equal(r1.booking.notificationMethod, "EMAIL");
    assert.equal(r1.booking.notifyEmail, "alex.custom@gmail.com");
    assert.equal(r1.booking.notifyPhone, null);
    assert.equal(r1.booking.emailConfirmationStatus, "SENT");
    assert.equal(r1.booking.smsArrivalStatus, "NOT_SELECTED");
    assert.equal(r1.booking.paymentMethod, "paypal");
    assert.equal(r1.booking.assignedVehicle?.registrationNumber, "TK04 REG");
    assert.equal(r1.booking.assignedVehicle?.colour, "Black");
    assert.equal(r1.booking.assignedVehicle?.make, "Mercedes-Benz");
    assert.equal("assignedDriver" in r1.booking, false);

    // Ownership check: Emily cannot access Alex's receipt/booking -> 404
    const emilyGet = await fetch(`${baseUrl}/customer/bookings/${ref1}`, { headers: { Cookie: emilyCookie } });
    assert.equal(emilyGet.status, 404);

    // 2. Create booking for Emily on a different date and pay with SMS preference
    const b2Res = await fetch(`${baseUrl}/customer/bookings`, {
      method: "POST",
      headers: { Cookie: emilyCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Airport Transfer",
        pickupLocation: "Deansgate",
        destination: "Manchester Airport T1",
        journeyDate: "2027-10-06",
        journeyTime: "15:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(b2Res.status, 201);
    const ref2 = ((await b2Res.json()) as { booking: { bookingRef: string } }).booking.bookingRef;

    const paySms = await fetch(`${baseUrl}/customer/bookings/${ref2}/pay`, {
      method: "POST",
      headers: { Cookie: emilyCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        notificationMethod: "SMS",
        phone: "+44 7700 900123",
        paymentMethod: "apple_pay",
      }),
    });
    assert.equal(paySms.status, 200);

    const reload2 = await fetch(`${baseUrl}/customer/bookings/${ref2}`, { headers: { Cookie: emilyCookie } });
    const r2 = (await reload2.json()) as {
      booking: {
        notificationMethod: string;
        notifyPhone: string;
        emailConfirmationStatus: string;
        smsArrivalStatus: string;
        paymentMethod: string;
      };
    };
    assert.equal(r2.booking.notificationMethod, "SMS");
    assert.equal(r2.booking.notifyPhone, "+447700900123");
    // emily.clarke@example.com is a reserved test domain -> SKIPPED_TEST_DOMAIN (never fabricated SENT)
    assert.equal(r2.booking.emailConfirmationStatus, "SKIPPED_TEST_DOMAIN");
    assert.equal(r2.booking.smsArrivalStatus, "SCHEDULED_SIMULATED");
    assert.equal(r2.booking.paymentMethod, "apple_pay");
  });
});
