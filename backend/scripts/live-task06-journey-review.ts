// Live isolated MySQL + Express integration tests for Task 06 (Journey Review — SCRUM-29).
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
  throw new Error("SAFETY STOP: Refusing to run live-task06 outside 127.0.0.1:3308/privatehire_test");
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
let alexCookie = "";
let emilyCookie = "";

describe("Task 06 Live Journey Review Integration (SCRUM-29)", { concurrency: false }, () => {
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

    const login = async (email: string, password: string) => {
      const r = await fetch(`${baseUrl}/customer/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(r.status, 200);
      return (r.headers.get("set-cookie") ?? "").split(";")[0];
    };

    alexCookie = await login("alex.morgan@example.com", "Password123");
    emilyCookie = await login("emily.clarke@example.com", "Password123");
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    await conn.end();
    await pool.end();
  });

  it("enforces COMPLETED-only eligibility, ownership, validation, DB uniqueness, and concurrent submission safety", async () => {
    // 1. Seed a past PAID booking that is NOT COMPLETED (must NOT be reviewable!)
    await conn.execute(
      `INSERT INTO bookings (booking_ref, customer_id, service_name, pickup_location, destination, journey_datetime, passenger_count, vehicle_size, status, journey_status, fare_pence, discount_pence, payment_ref, paid_at)
       VALUES ('PHC-29001', (SELECT id FROM customers WHERE email = 'alex.morgan@example.com'), 'Local Travel', 'A', 'B', '2025-01-10 10:00:00', 2, 'Standard Car', 'PAID', 'CONFIRMED', 8075, 1425, 'TXN-11111', UTC_TIMESTAMP())`,
    );

    const paidNotCompleted = await fetch(`${baseUrl}/customer/bookings/PHC-29001/review`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ rating: 5, comment: "Should fail because not completed." }),
    });
    assert.equal(paidNotCompleted.status, 409);

    // 2. Seed synthetic COMPLETED bookings for Alex
    await conn.execute(
      `INSERT INTO bookings (booking_ref, customer_id, service_name, pickup_location, destination, journey_datetime, passenger_count, vehicle_size, status, journey_status, fare_pence, discount_pence, payment_ref, paid_at)
       VALUES
       ('PHC-29002', (SELECT id FROM customers WHERE email = 'alex.morgan@example.com'), 'Airport Transfer', 'Piccadilly', 'Airport T2', '2026-11-20 10:00:00', 2, 'Standard Car', 'PAID', 'COMPLETED', 8075, 1425, 'TXN-22222', UTC_TIMESTAMP()),
       ('PHC-29003', (SELECT id FROM customers WHERE email = 'alex.morgan@example.com'), 'Local Travel', 'Deansgate', 'Salford', '2026-11-21 12:00:00', 2, 'Standard Car', 'PAID', 'COMPLETED', 8075, 1425, 'TXN-33333', UTC_TIMESTAMP())`,
    );

    // Ownership check: Emily cannot view or submit review for Alex's completed booking
    const emilyGet = await fetch(`${baseUrl}/customer/bookings/PHC-29002/review`, { headers: { Cookie: emilyCookie } });
    assert.equal(emilyGet.status, 404);
    const emilyPost = await fetch(`${baseUrl}/customer/bookings/PHC-29002/review`, {
      method: "POST",
      headers: { Cookie: emilyCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ rating: 5, comment: "Cross account attempt." }),
    });
    assert.equal(emilyPost.status, 404);

    // Invalid input -> 400
    const badInput = await fetch(`${baseUrl}/customer/bookings/PHC-29002/review`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ rating: 0, comment: "bad" }),
    });
    assert.equal(badInput.status, 400);

    // Valid submission -> 201
    const okPost = await fetch(`${baseUrl}/customer/bookings/PHC-29002/review`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ rating: 5, comment: "Smooth airport ride and courteous service." }),
    });
    assert.equal(okPost.status, 201);
    const postJson = (await okPost.json()) as { review: { rating: number; comment: string; bookingRef: string } };
    assert.equal(postJson.review.bookingRef, "PHC-29002");
    assert.equal(postJson.review.rating, 5);

    // Reload GET verifies persisted review & canReview=false
    const reloadGet = await fetch(`${baseUrl}/customer/bookings/PHC-29002/review`, { headers: { Cookie: alexCookie } });
    assert.equal(reloadGet.status, 200);
    const reloadJson = (await reloadGet.json()) as { review: { rating: number; comment: string } | null; canReview: boolean };
    assert.equal(reloadJson.canReview, false);
    assert.equal(reloadJson.review?.rating, 5);

    // Duplicate submission -> 409
    const dupPost = await fetch(`${baseUrl}/customer/bookings/PHC-29002/review`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ rating: 4, comment: "Trying to submit a second review." }),
    });
    assert.equal(dupPost.status, 409);

    // Concurrent submission on PHC-29003 -> exactly one 201 and one 409
    const [c1, c2] = await Promise.all([
      fetch(`${baseUrl}/customer/bookings/PHC-29003/review`, {
        method: "POST",
        headers: { Cookie: alexCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ rating: 4, comment: "Concurrent review attempt one." }),
      }),
      fetch(`${baseUrl}/customer/bookings/PHC-29003/review`, {
        method: "POST",
        headers: { Cookie: alexCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ rating: 3, comment: "Concurrent review attempt two." }),
      }),
    ]);
    assert.deepEqual([c1.status, c2.status].sort((a, b) => a - b), [201, 409]);

    // Booking history reflects hasReview=true
    const listRes = await fetch(`${baseUrl}/customer/bookings`, { headers: { Cookie: alexCookie } });
    const listJson = (await listRes.json()) as { bookings: Array<{ bookingRef: string; hasReview: boolean }> };
    assert.equal(listJson.bookings.find((b) => b.bookingRef === "PHC-29002")?.hasReview, true);
  });
});
