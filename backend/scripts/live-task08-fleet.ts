// Live isolated MySQL + Express integration tests for Task 08 (SCRUM-60 Vehicles & SCRUM-61 Drivers).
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
  throw new Error("SAFETY STOP: Refusing to run live-task08 outside 127.0.0.1:3308/privatehire_test");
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

describe("Task 08 Live Staff Web Fleet & Driver Management (SCRUM-60 / SCRUM-61)", { concurrency: false }, () => {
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
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    await conn.end();
    await pool.end();
  });

  it("enforces staff access control, vehicle/driver creation (INACTIVE default), duplicate checks, availability reflection, and preserves existing bookings when resources become INACTIVE", async () => {
    // 1. Access control
    assert.equal((await fetch(`${baseUrl}/staff/vehicles`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/staff/drivers`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/staff/vehicles`, { headers: { Cookie: alexCookie } })).status, 401);
    assert.equal((await fetch(`${baseUrl}/staff/drivers`, { headers: { Cookie: alexCookie } })).status, 401);

    // 2. Vehicle validation & creation (defaults INACTIVE)
    const badVeh = await fetch(`${baseUrl}/staff/vehicles`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ registrationNumber: "", make: "Toyota", model: "Prius", colour: "Blue", passengerCapacity: 0, vehicleCategory: "standard" }),
    });
    assert.equal(badVeh.status, 400);

    const createVeh = await fetch(`${baseUrl}/staff/vehicles`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationNumber: "TK08 ELC",
        make: "Mercedes-Benz",
        model: "E-Class",
        colour: "Black",
        passengerCapacity: 4,
        vehicleCategory: "standard",
      }),
    });
    assert.equal(createVeh.status, 201);
    const vehicle = ((await createVeh.json()) as { vehicle: { id: number; status: string; registrationNumber: string } }).vehicle;
    assert.equal(vehicle.status, "INACTIVE");

    // Duplicate registration (case/space insensitive) -> 409
    const dupVeh = await fetch(`${baseUrl}/staff/vehicles`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationNumber: " tk08elc ",
        make: "BMW",
        model: "5 Series",
        colour: "White",
        passengerCapacity: 4,
        vehicleCategory: "standard",
      }),
    });
    assert.equal(dupVeh.status, 409);

    // 3. Driver validation & creation (defaults INACTIVE)
    const badDrv = await fetch(`${baseUrl}/staff/drivers`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ fullName: "Test", phone: "bad", email: "not-an-email", licenceNumber: "" }),
    });
    assert.equal(badDrv.status, 400);

    const createDrv = await fetch(`${baseUrl}/staff/drivers`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Task8 Driver",
        phone: "+44 7700 900808",
        email: "driver.t8@example.com",
        licenceNumber: "DRV 0808",
      }),
    });
    assert.equal(createDrv.status, 201);
    const driver = ((await createDrv.json()) as { driver: { id: number; status: string; licenceNumber: string } }).driver;
    assert.equal(driver.status, "INACTIVE");

    // Duplicate licence (case/space insensitive) -> 409
    const dupDrv = await fetch(`${baseUrl}/staff/drivers`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Other Driver",
        phone: "+44 7700 900809",
        email: "other.t8@example.com",
        licenceNumber: "drv0808",
      }),
    });
    assert.equal(dupDrv.status, 409);

    // 4. While INACTIVE, availability is false
    const availBefore = await fetch(
      `${baseUrl}/customer/availability?journeyDate=2028-04-10&journeyTime=10:00&passengerCount=2&vehicleSize=standard`,
      { headers: { Cookie: alexCookie } },
    );
    assert.equal(((await availBefore.json()) as { available: boolean }).available, false);

    // 5. Activate both -> availability becomes true
    assert.equal(
      (
        await fetch(`${baseUrl}/staff/vehicles/${vehicle.id}/status`, {
          method: "PATCH",
          headers: { Cookie: staffCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ status: "ACTIVE" }),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/staff/drivers/${driver.id}/status`, {
          method: "PATCH",
          headers: { Cookie: staffCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ status: "ACTIVE" }),
        })
      ).status,
      200,
    );

    const availAfter = await fetch(
      `${baseUrl}/customer/availability?journeyDate=2028-04-10&journeyTime=10:00&passengerCount=2&vehicleSize=standard`,
      { headers: { Cookie: alexCookie } },
    );
    assert.equal(((await availAfter.json()) as { available: boolean }).available, true);

    // 6. Create & pay a booking referencing these resources, then set vehicle & driver INACTIVE
    const bookRes = await fetch(`${baseUrl}/customer/bookings`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Local Travel",
        pickupLocation: "Piccadilly",
        destination: "MediaCity",
        journeyDate: "2028-04-10",
        journeyTime: "10:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(bookRes.status, 201);
    const ref = ((await bookRes.json()) as { booking: { bookingRef: string } }).booking.bookingRef;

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
    const paidJson = (await payRes.json()) as { booking: Record<string, unknown> };
    // Customer endpoint must NOT expose driver PII
    assert.equal("assignedDriver" in paidJson.booking, false);

    // Deactivate vehicle & driver -> new availability false, but existing PAID booking & allocation preserved
    await fetch(`${baseUrl}/staff/vehicles/${vehicle.id}/status`, {
      method: "PATCH",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "INACTIVE" }),
    });
    await fetch(`${baseUrl}/staff/drivers/${driver.id}/status`, {
      method: "PATCH",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "INACTIVE" }),
    });

    const [bRows] = await conn.query<mysql.RowDataPacket[]>(
      "SELECT status, journey_status, assigned_vehicle_id, assigned_driver_id FROM bookings WHERE booking_ref = ?",
      [ref],
    );
    assert.equal(bRows[0].status, "PAID");
    assert.equal(bRows[0].journey_status, "CONFIRMED");
    assert.equal(Number(bRows[0].assigned_vehicle_id), vehicle.id);
    assert.equal(Number(bRows[0].assigned_driver_id), driver.id);
  });
});
