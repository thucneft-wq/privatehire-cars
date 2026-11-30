// Live isolated MySQL + Express integration tests for Task 09 (SCRUM-26 Staff Availability).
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
  throw new Error("SAFETY STOP: Refusing to run live-task09 outside 127.0.0.1:3308/privatehire_test");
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

describe("Task 09 Live Staff Availability & Consistency (SCRUM-26 / SCRUM-119)", { concurrency: false }, () => {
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

    // Seed 2 ACTIVE vehicles + 1 INACTIVE vehicle, 1 ACTIVE driver + 1 INACTIVE driver
    const addVeh = async (v: Record<string, unknown>, activate: boolean) => {
      const r = await fetch(`${baseUrl}/staff/vehicles`, {
        method: "POST",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify(v),
      });
      const id = ((await r.json()) as { vehicle: { id: number } }).vehicle.id;
      if (activate) {
        await fetch(`${baseUrl}/staff/vehicles/${id}/status`, {
          method: "PATCH",
          headers: { Cookie: staffCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ status: "ACTIVE" }),
        });
      }
      return id;
    };
    await addVeh({ registrationNumber: "T9 STD1", make: "Mercedes-Benz", model: "E-Class", colour: "Black", passengerCapacity: 4, vehicleCategory: "standard" }, true);
    await addVeh({ registrationNumber: "T9 MPV1", make: "Mercedes-Benz", model: "V-Class", colour: "Silver", passengerCapacity: 6, vehicleCategory: "seven-seater" }, true);
    await addVeh({ registrationNumber: "T9 INAC", make: "Toyota", model: "Prius", colour: "White", passengerCapacity: 4, vehicleCategory: "standard" }, false);

    const addDrv = async (d: Record<string, unknown>, activate: boolean) => {
      const r = await fetch(`${baseUrl}/staff/drivers`, {
        method: "POST",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify(d),
      });
      const id = ((await r.json()) as { driver: { id: number } }).driver.id;
      if (activate) {
        await fetch(`${baseUrl}/staff/drivers/${id}/status`, {
          method: "PATCH",
          headers: { Cookie: staffCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ status: "ACTIVE" }),
        });
      }
      return id;
    };
    await addDrv({ fullName: "Active Chauffeur", phone: "+44 7700 900901", email: "act.t9@example.com", licenceNumber: "T9ACT1" }, true);
    await addDrv({ fullName: "Inactive Chauffeur", phone: "+44 7700 900902", email: "inact.t9@example.com", licenceNumber: "T9INACT" }, false);
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    await conn.end();
    await pool.end();
  });

  it("verifies auth, validation, staff quotes (no 15% discount), inactive/overlap/expired/cancelled rules, zero DB reservations, and customer consistency", async () => {
    // 1. Auth checks
    assert.equal((await fetch(`${baseUrl}/staff/availability?journeyDate=2028-05-10&journeyTime=10:00&passengerCount=2`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/staff/availability?journeyDate=2028-05-10&journeyTime=10:00&passengerCount=2`, { headers: { Cookie: alexCookie } })).status, 401);

    // 2. Validation checks
    assert.equal((await fetch(`${baseUrl}/staff/availability?journeyDate=bad&journeyTime=10:00&passengerCount=2`, { headers: { Cookie: staffCookie } })).status, 400);
    assert.equal((await fetch(`${baseUrl}/staff/availability?journeyDate=2028-05-10&journeyTime=10:00&passengerCount=5&vehicleSize=standard`, { headers: { Cookie: staffCookie } })).status, 400);

    // 3. Repeated availability checks do NOT create booking rows
    const [beforeCountRows] = await conn.query<mysql.RowDataPacket[]>("SELECT COUNT(*) AS n FROM bookings");
    const r1 = await fetch(`${baseUrl}/staff/availability?journeyDate=2028-05-10&journeyTime=10:00&passengerCount=2&vehicleSize=standard`, {
      headers: { Cookie: staffCookie },
    });
    assert.equal(r1.status, 200);
    const j1 = (await r1.json()) as {
      vehicles: { available: Array<{ registrationNumber: string }>; unavailable: Array<{ registrationNumber: string; reason: string }> };
      drivers: { available: Array<{ fullName: string }>; unavailable: Array<{ fullName: string; reason: string }> };
      staffQuotes: { standard: { totalPence: number; discountPence: number }; "seven-seater": { totalPence: number; discountPence: number } };
    };
    assert.equal(j1.vehicles.available.length, 1);
    assert.equal(j1.vehicles.available[0].registrationNumber, "T9 STD1");
    assert.ok(j1.vehicles.unavailable.some((v) => v.registrationNumber === "T9 INAC" && v.reason === "INACTIVE"));
    assert.ok(j1.vehicles.unavailable.some((v) => v.registrationNumber === "T9 MPV1" && v.reason === "CATEGORY_MISMATCH"));
    assert.equal(j1.drivers.available.length, 1);
    assert.ok(j1.drivers.unavailable.some((d) => d.fullName === "Inactive Chauffeur" && d.reason === "INACTIVE"));
    // Staff quotes: no 15% discount
    assert.equal(j1.staffQuotes.standard.totalPence, 9500);
    assert.equal(j1.staffQuotes.standard.discountPence, 0);
    assert.equal(j1.staffQuotes["seven-seater"].totalPence, 13500);
    assert.equal(j1.staffQuotes["seven-seater"].discountPence, 0);

    const [afterCountRows] = await conn.query<mysql.RowDataPacket[]>("SELECT COUNT(*) AS n FROM bookings");
    assert.equal(Number(afterCountRows[0].n), Number(beforeCountRows[0].n));

    // 4. Customer creates SAVED hold -> both staff & customer see slot unavailable (BOOKED_OVERLAP)
    const bookRes = await fetch(`${baseUrl}/customer/bookings`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Local Travel",
        pickupLocation: "Piccadilly",
        destination: "MediaCity",
        journeyDate: "2028-05-10",
        journeyTime: "10:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(bookRes.status, 201);
    const ref = ((await bookRes.json()) as { booking: { bookingRef: string } }).booking.bookingRef;

    const [staffOverlap, custOverlap] = await Promise.all([
      fetch(`${baseUrl}/staff/availability?journeyDate=2028-05-10&journeyTime=10:00&passengerCount=2&vehicleSize=standard`, { headers: { Cookie: staffCookie } }),
      fetch(`${baseUrl}/customer/availability?journeyDate=2028-05-10&journeyTime=10:00&passengerCount=2&vehicleSize=standard`, { headers: { Cookie: alexCookie } }),
    ]);
    const sOvJson = (await staffOverlap.json()) as typeof j1;
    const cOvJson = (await custOverlap.json()) as { available: boolean };
    assert.equal(sOvJson.vehicles.available.length, 0);
    assert.equal(sOvJson.drivers.available.length, 0);
    assert.equal(cOvJson.available, false);

    // 5. Expired 15-min SAVED hold -> both staff & customer see slot available again
    await conn.query("UPDATE bookings SET hold_expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE booking_ref = ?", [ref]);
    const [staffExp, custExp] = await Promise.all([
      fetch(`${baseUrl}/staff/availability?journeyDate=2028-05-10&journeyTime=10:00&passengerCount=2&vehicleSize=standard`, { headers: { Cookie: staffCookie } }),
      fetch(`${baseUrl}/customer/availability?journeyDate=2028-05-10&journeyTime=10:00&passengerCount=2&vehicleSize=standard`, { headers: { Cookie: alexCookie } }),
    ]);
    assert.equal(((await staffExp.json()) as typeof j1).vehicles.available.length, 1);
    assert.equal(((await custExp.json()) as { available: boolean }).available, true);

    // 6. PAID booking blocks slot, CANCELLED booking does not
    await conn.query("UPDATE bookings SET status = 'PAID', hold_expires_at = NULL WHERE booking_ref = ?", [ref]);
    const staffPaid = await fetch(`${baseUrl}/staff/availability?journeyDate=2028-05-10&journeyTime=10:00&passengerCount=2&vehicleSize=standard`, { headers: { Cookie: staffCookie } });
    assert.equal(((await staffPaid.json()) as typeof j1).vehicles.available.length, 0);

    await conn.query("UPDATE bookings SET journey_status = 'CANCELLED' WHERE booking_ref = ?", [ref]);
    const staffCancelled = await fetch(`${baseUrl}/staff/availability?journeyDate=2028-05-10&journeyTime=10:00&passengerCount=2&vehicleSize=standard`, { headers: { Cookie: staffCookie } });
    assert.equal(((await staffCancelled.json()) as typeof j1).vehicles.available.length, 1);
  });
});
