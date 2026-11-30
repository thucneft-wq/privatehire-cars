// Live isolated MySQL + Express integration tests for Task 07 (Paid Amendment Guard & No Orphaned Allocations).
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
  throw new Error("SAFETY STOP: Refusing to run live-task07 outside 127.0.0.1:3308/privatehire_test");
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

describe("Task 07 Live Stabilisation (Paid Amendment Guard & In-Place Edit)", { concurrency: false }, () => {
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
    await conn.query("TRUNCATE TABLE journey_reviews; TRUNCATE TABLE bookings; TRUNCATE TABLE vehicles; TRUNCATE TABLE drivers; TRUNCATE TABLE customers; TRUNCATE TABLE staff;");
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

    for (const v of [
      { registrationNumber: "TK07 STD", make: "Toyota", model: "Camry", colour: "Black", passengerCapacity: 4, vehicleCategory: "standard" },
      { registrationNumber: "TK07 MPV", make: "Mercedes", model: "V-Class", colour: "Silver", passengerCapacity: 6, vehicleCategory: "seven-seater" },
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

    const dr = await fetch(`${baseUrl}/staff/drivers`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ fullName: "Task7 Driver", phone: "+44 7700 900700", email: "driver.t7@example.com", licenceNumber: "DRV007" }),
    });
    const did = ((await dr.json()) as { driver: { id: number } }).driver.id;
    await fetch(`${baseUrl}/staff/drivers/${did}/status`, {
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

  it("blocks vehicle-class change on PAID booking while allowing same-class edits and preserving single allocation on SAVED edit", async () => {
    // 1. Create SAVED booking and perform repeated in-place edits (no orphaned bookings created)
    const createRes = await fetch(`${baseUrl}/customer/bookings`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Local Travel",
        pickupLocation: "Piccadilly Station",
        destination: "MediaCityUK",
        journeyDate: "2027-12-20",
        journeyTime: "10:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(createRes.status, 201);
    const ref = ((await createRes.json()) as { booking: { bookingRef: string } }).booking.bookingRef;

    const edit1 = await fetch(`${baseUrl}/customer/bookings/${ref}`, {
      method: "PATCH",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        pickupLocation: "The Lowry Hotel",
        destination: "Airport T2",
        journeyDate: "2027-12-20",
        journeyTime: "10:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(edit1.status, 200);
    assert.equal(((await edit1.json()) as { booking: { bookingRef: string } }).booking.bookingRef, ref);

    const [savedRows] = await conn.query<mysql.RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM bookings WHERE journey_datetime = '2027-12-20 10:00:00' AND journey_status <> 'CANCELLED'",
    );
    assert.equal(Number(savedRows[0].n), 1);

    // 2. Pay booking (Standard Car £80.75)
    const payRes = await fetch(`${baseUrl}/customer/bookings/${ref}/pay`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        notificationMethod: "SMS",
        phone: "+44 7911 123456",
        paymentMethod: "visa",
        cardholderName: "Alex Morgan",
        cardNumber: "4242424242424242",
        expiry: "08/28",
        cvv: "123",
      }),
    });
    assert.equal(payRes.status, 200);

    // 3. Attempting to upgrade vehicleSize on PAID booking without settlement -> 400 VALIDATION_ERROR, original vehicle & fare preserved
    const upgradeAttempt = await fetch(`${baseUrl}/customer/bookings/${ref}`, {
      method: "PATCH",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        pickupLocation: "The Lowry Hotel",
        destination: "Airport T2",
        journeyDate: "2027-12-20",
        journeyTime: "10:00",
        passengerCount: 5,
        vehicleSize: "seven-seater",
      }),
    });
    assert.equal(upgradeAttempt.status, 400);

    const afterReject = await fetch(`${baseUrl}/customer/bookings/${ref}`, { headers: { Cookie: alexCookie } });
    const afterRejectJson = (await afterReject.json()) as { booking: { vehicleSize: string; fare: { totalPence: number } } };
    assert.equal(afterRejectJson.booking.vehicleSize, "Standard Car");
    assert.equal(afterRejectJson.booking.fare.totalPence, 8075);

    // 4. Same-class amendment on PAID booking -> 200 OK
    const sameClass = await fetch(`${baseUrl}/customer/bookings/${ref}`, {
      method: "PATCH",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        pickupLocation: "Deansgate",
        destination: "Airport T1",
        journeyDate: "2027-12-20",
        journeyTime: "10:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(sameClass.status, 200);
  });
});
