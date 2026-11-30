// Live isolated MySQL + Express integration tests for Task 02 (Shared Customer Availability & Transactional Booking).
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
  throw new Error("SAFETY STOP: Refusing to run live-task02 outside 127.0.0.1:3308/privatehire_test");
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

describe("Task 02 Live Customer Availability & Transactional Booking", { concurrency: false }, () => {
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
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    await conn.end();
    await pool.end();
  });

  it("enforces auth and structured validation errors on customer availability & booking", async () => {
    assert.equal((await fetch(`${baseUrl}/customer/availability?journeyDate=2027-07-15&journeyTime=14:30&passengerCount=2&vehicleSize=standard`)).status, 401);

    const pastAvail = await fetch(`${baseUrl}/customer/availability?journeyDate=2024-01-10&journeyTime=10:00&passengerCount=2&vehicleSize=standard`, {
      headers: { Cookie: alexCookie },
    });
    assert.equal(pastAvail.status, 400);
    const pastBody = (await pastAvail.json()) as { error: { code: string; fields?: Record<string, string> } };
    assert.equal(pastBody.error.code, "VALIDATION_ERROR");
    assert.ok(pastBody.error.fields?.journeyTime);

    const sameLoc = await fetch(`${baseUrl}/customer/bookings`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Local Travel",
        pickupLocation: "Piccadilly Station",
        destination: "piccadilly station",
        journeyDate: "2027-07-15",
        journeyTime: "14:30",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(sameLoc.status, 400);
    const sameBody = (await sameLoc.json()) as { error: { code: string; fields?: Record<string, string> } };
    assert.equal(sameBody.error.code, "VALIDATION_ERROR");
    assert.ok(sameBody.error.fields?.destination);
  });

  it("checks shared availability without driver PII, persists booking, protects duplicates, and handles concurrent allocation", async () => {
    // Initially no active fleet -> unavailable
    const emptyAvail = await fetch(`${baseUrl}/customer/availability?journeyDate=2027-08-10&journeyTime=14:00&passengerCount=2&vehicleSize=standard`, {
      headers: { Cookie: alexCookie },
    });
    assert.equal(emptyAvail.status, 200);
    const emptyJson = (await emptyAvail.json()) as Record<string, unknown>;
    assert.equal(emptyJson.available, false);
    assert.equal(emptyJson.reserved, false);
    assert.equal("drivers" in emptyJson, false);

    // Booking while unavailable -> 409 CONFLICT
    const conflictBooking = await fetch(`${baseUrl}/customer/bookings`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Airport Transfer",
        pickupLocation: "Manchester Piccadilly",
        destination: "Manchester Airport T2",
        journeyDate: "2027-08-10",
        journeyTime: "14:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(conflictBooking.status, 409);

    // Seed 1 ACTIVE standard vehicle + 1 ACTIVE driver via staff endpoints
    const vRes = await fetch(`${baseUrl}/staff/vehicles`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ registrationNumber: "TK02 CAR", make: "Toyota", model: "Camry", colour: "Black", passengerCapacity: 4, vehicleCategory: "standard" }),
    });
    assert.equal(vRes.status, 201);
    const vId = ((await vRes.json()) as { vehicle: { id: number } }).vehicle.id;
    await fetch(`${baseUrl}/staff/vehicles/${vId}/status`, {
      method: "PATCH",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "ACTIVE" }),
    });

    const dRes = await fetch(`${baseUrl}/staff/drivers`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ fullName: "Test Driver", phone: "+44 7700 900777", email: "driver.t2@example.com", licenceNumber: "DRV002" }),
    });
    assert.equal(dRes.status, 201);
    const dId = ((await dRes.json()) as { driver: { id: number } }).driver.id;
    await fetch(`${baseUrl}/staff/drivers/${dId}/status`, {
      method: "PATCH",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "ACTIVE" }),
    });

    // Customer availability now available, still reserved: false, no driver PII
    const okAvail = await fetch(`${baseUrl}/customer/availability?journeyDate=2027-08-10&journeyTime=14:00&passengerCount=2&vehicleSize=standard`, {
      headers: { Cookie: alexCookie },
    });
    assert.equal(okAvail.status, 200);
    const okJson = (await okAvail.json()) as { available: boolean; reserved: boolean; availableVehicleCount: number; fare: { totalPence: number } };
    assert.equal(okJson.available, true);
    assert.equal(okJson.reserved, false);
    assert.equal(okJson.availableVehicleCount, 1);
    assert.equal(okJson.fare.totalPence, 8075);

    // Concurrent booking attempts by Alex & Emily for overlapping slot -> exactly 1 succeeds (201), 1 gets 409
    const [rAlex, rEmily] = await Promise.all([
      fetch(`${baseUrl}/customer/bookings`, {
        method: "POST",
        headers: { Cookie: alexCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceName: "Airport Transfer",
          pickupLocation: "Manchester Piccadilly",
          destination: "Manchester Airport T2",
          journeyDate: "2027-08-10",
          journeyTime: "14:00",
          passengerCount: 2,
          vehicleSize: "standard",
        }),
      }),
      fetch(`${baseUrl}/customer/bookings`, {
        method: "POST",
        headers: { Cookie: emilyCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceName: "Local Travel",
          pickupLocation: "Deansgate",
          destination: "Salford Quays",
          journeyDate: "2027-08-10",
          journeyTime: "14:30",
          passengerCount: 2,
          vehicleSize: "standard",
        }),
      }),
    ]);

    const statuses = [rAlex.status, rEmily.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const winnerRes = rAlex.status === 201 ? rAlex : rEmily;
    const winnerCookie = rAlex.status === 201 ? alexCookie : emilyCookie;
    const { booking: createdBooking } = (await winnerRes.json()) as { booking: { bookingRef: string } };

    // Duplicate booking protection for winner -> 200 same ref
    if (rAlex.status === 201) {
      const dupRes = await fetch(`${baseUrl}/customer/bookings`, {
        method: "POST",
        headers: { Cookie: alexCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceName: "Airport Transfer",
          pickupLocation: "Manchester Piccadilly",
          destination: "Manchester Airport T2",
          journeyDate: "2027-08-10",
          journeyTime: "14:00",
          passengerCount: 2,
          vehicleSize: "standard",
        }),
      });
      assert.equal(dupRes.status, 200);
      const { booking: dupBooking } = (await dupRes.json()) as { booking: { bookingRef: string } };
      assert.equal(dupBooking.bookingRef, createdBooking.bookingRef);
    }

    // Consistency: both customer and staff availability now show vehicle unavailable (BOOKED_OVERLAP)
    const custAfter = await fetch(`${baseUrl}/customer/availability?journeyDate=2027-08-10&journeyTime=14:00&passengerCount=2&vehicleSize=standard`, {
      headers: { Cookie: alexCookie },
    });
    assert.equal(((await custAfter.json()) as { available: boolean }).available, false);

    const staffAfter = await fetch(`${baseUrl}/staff/availability?journeyDate=2027-08-10&journeyTime=14:00&passengerCount=2&vehicleSize=standard`, {
      headers: { Cookie: staffCookie },
    });
    const staffJson = (await staffAfter.json()) as { vehicles: { available: unknown[]; unavailable: Array<{ reason: string }> } };
    assert.equal(staffJson.vehicles.available.length, 0);
    assert.equal(staffJson.vehicles.unavailable[0].reason, "BOOKED_OVERLAP");

    // Checkout regression: get booking & pay
    const getCheckout = await fetch(`${baseUrl}/customer/bookings/${createdBooking.bookingRef}`, {
      headers: { Cookie: winnerCookie },
    });
    assert.equal(getCheckout.status, 200);

    const payRes = await fetch(`${baseUrl}/customer/bookings/${createdBooking.bookingRef}/pay`, {
      method: "POST",
      headers: { Cookie: winnerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+44 7911 123456", paymentMethod: "paypal" }),
    });
    assert.equal(payRes.status, 200);
    const payJson = (await payRes.json()) as { booking: { status: string; paymentRef: string | null } };
    assert.equal(payJson.booking.status, "PAID");
    assert.ok(payJson.booking.paymentRef);
  });
});
