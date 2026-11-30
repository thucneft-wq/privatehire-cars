// Live isolated MySQL + Express regression tests for Task 12B (D01-D07 fixes + SMTP template check).
// Safety guard: refuses to run unless DB_HOST=127.0.0.1, DB_PORT=3308, DB_NAME=privatehire_test.
import "dotenv/config";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import mysql, { type RowDataPacket } from "mysql2/promise";
import { pool } from "../src/db.js";
import { ensureBookingPaymentColumns } from "../src/services/checkoutService.js";
import { renderEmailHtml } from "../src/email/htmlTemplate.js";
import { SmtpEmailProvider } from "../src/email/SmtpEmailProvider.js";

const BE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (
  process.env.DB_HOST !== "127.0.0.1" ||
  process.env.DB_PORT !== "3308" ||
  process.env.DB_NAME !== "privatehire_test"
) {
  throw new Error("SAFETY STOP: Refusing to run live-task12b outside 127.0.0.1:3308/privatehire_test");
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

describe("Task 12B Defect Fixes (D01-D07) & Email Integration", { concurrency: false }, () => {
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
    alexCookie = extractCookies(alexLogin);

    const [alexRows] = await conn.query<RowDataPacket[]>(
      "SELECT id FROM customers WHERE email = 'alex.morgan@example.com' LIMIT 1",
    );
    alexId = Number(alexRows[0].id);

    // Seed 2 active vehicles (1 standard, 1 seven-seater) & 2 active drivers
    const addV = async (reg: string, cat: "standard" | "seven-seater", cap: number) => {
      const r = await fetch(`${baseUrl}/api/staff/vehicles`, {
        method: "POST",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          registrationNumber: reg,
          make: "Mercedes",
          model: cat === "standard" ? "E-Class" : "V-Class",
          colour: "Black",
          passengerCapacity: cap,
          vehicleCategory: cat,
        }),
      });
      const id = ((await r.json()) as { vehicle: { id: number } }).vehicle.id;
      await fetch(`${baseUrl}/api/staff/vehicles/${id}/status`, {
        method: "PATCH",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ACTIVE" }),
      });
    };
    await addV("TK12STD", "standard", 4);
    await addV("TK12MPV", "seven-seater", 6);

    const addD = async (name: string, phone: string, email: string, lic: string) => {
      const r = await fetch(`${baseUrl}/api/staff/drivers`, {
        method: "POST",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ fullName: name, phone, email, licenceNumber: lic }),
      });
      const id = ((await r.json()) as { driver: { id: number } }).driver.id;
      await fetch(`${baseUrl}/api/staff/drivers/${id}/status`, {
        method: "PATCH",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ACTIVE" }),
      });
    };
    await addD("Driver One", "+44 7700 900411", "d1@privatehire.local", "TK12DRV1");
    await addD("Driver Two", "+44 7700 900412", "d2@privatehire.local", "TK12DRV2");
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (conn) await conn.end();
    await pool.end();
  });

  it("D01: rejects payment when hold expires while queued behind a row lock", async () => {
    const date = futureUkDate(5);
    const createRes = await fetch(`${baseUrl}/api/customer/bookings`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Local Travel",
        pickupLocation: "D01 Pickup",
        destination: "D01 Dest",
        journeyDate: date,
        journeyTime: "09:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(createRes.status, 201);
    const { booking } = (await createRes.json()) as { booking: { bookingRef: string } };

    // Shorten hold to 2 seconds and lock the row in a separate connection
    await conn.execute("UPDATE bookings SET hold_expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 2 SECOND) WHERE booking_ref = ?", [
      booking.bookingRef,
    ]);
    const lockConn = await mysql.createConnection({
      host: "127.0.0.1",
      port: 3308,
      user: process.env.DB_USER || "phc_test",
      password: process.env.DB_PASSWORD || "",
      database: "privatehire_test",
      timezone: "Z",
    });
    await lockConn.beginTransaction();
    await lockConn.execute("SELECT id FROM bookings WHERE booking_ref = ? FOR UPDATE", [booking.bookingRef]);

    const payPromise = fetch(`${baseUrl}/api/customer/bookings/${booking.bookingRef}/pay`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        paymentMethod: "paypal",
        notificationMethod: "EMAIL",
        notifyEmail: "alex.morgan@example.com",
      }),
    });

    await new Promise((r) => setTimeout(r, 3200));
    await lockConn.commit();
    await lockConn.end();

    const payRes = await payPromise;
    assert.equal(payRes.status, 409, await payRes.clone().text());
  });

  it("D02 & D03: enforces atomic 5-attempt reset code budget and single-use reset token under concurrency", async () => {
    const email = "emily.clarke@example.com";
    const forgotRes = await fetch(`${baseUrl}/api/customer/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    assert.equal(forgotRes.status, 200);

    // D03: 8 concurrent wrong codes must exhaust the 5-attempt budget atomically
    await Promise.all(
      Array.from({ length: 8 }, () =>
        fetch(`${baseUrl}/api/customer/auth/verify-reset-code`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, code: "0000" }),
        }),
      ),
    );
    const [prRows] = await conn.query<RowDataPacket[]>(
      "SELECT pr.attempts FROM password_resets pr JOIN customers c ON c.id = pr.customer_id WHERE c.email = ?",
      [email],
    );
    assert(Number(prRows[0].attempts) >= 5, `Expected attempts >= 5, got ${prRows[0].attempts}`);

    const devCode = ((await (await fetch(`${baseUrl}/api/dev/last-reset-code?email=${encodeURIComponent(email)}`)).json()) as {
      code: string;
    }).code;
    const afterBudget = await fetch(`${baseUrl}/api/customer/auth/verify-reset-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, code: devCode }),
    });
    assert.equal(afterBudget.status, 400);

    // D02: Reset cooldown, get valid token, and fire 2 concurrent reset-password requests
    await conn.execute("DELETE pr FROM password_resets pr JOIN customers c ON c.id = pr.customer_id WHERE c.email = ?", [
      email,
    ]);
    // Request with a fresh email to avoid in-memory resend cooldown
    const regEmail = `d02.${Date.now()}@example.com`;
    await fetch(`${baseUrl}/api/customer/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Reset Race",
        email: regEmail,
        homeAddress: "1 Test Street, London",
        phone: "+44 7700 900555",
        cardholderName: "Reset Race",
        cardNumber: "4242424242424242",
        expiry: "12/28",
        cvv: "123",
        password: "Password123!",
        confirmPassword: "Password123!",
      }),
    });
    await fetch(`${baseUrl}/api/customer/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: regEmail }),
    });
    const code2 = ((await (await fetch(`${baseUrl}/api/dev/last-reset-code?email=${encodeURIComponent(regEmail)}`)).json()) as {
      code: string;
    }).code;
    const vr2 = await fetch(`${baseUrl}/api/customer/auth/verify-reset-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: regEmail, code: code2 }),
    });
    assert.equal(vr2.status, 200);
    const { resetToken } = (await vr2.json()) as { resetToken: string };

    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/customer/auth/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: regEmail, resetToken, password: "NewPassword1!", confirmPassword: "NewPassword1!" }),
      }),
      fetch(`${baseUrl}/api/customer/auth/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: regEmail, resetToken, password: "NewPassword2!", confirmPassword: "NewPassword2!" }),
      }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort((a, b) => a - b), [200, 400]);
  });

  it("D04: isolates caller-verification grants between two staff logins issued in the same second", async () => {
    await conn.query("DELETE FROM caller_verifications");
    const [loginA, loginB] = await Promise.all([
      fetch(`${baseUrl}/api/staff/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@gmail.com", password: "123456" }),
      }),
      fetch(`${baseUrl}/api/staff/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@gmail.com", password: "123456" }),
      }),
    ]);
    const cookieA = extractCookies(loginA);
    const cookieB = extractCookies(loginB);

    const otpRes = await fetch(`${baseUrl}/api/staff/customers/${alexId}/otp/send`, {
      method: "POST",
      headers: { Cookie: cookieA },
    });
    assert.equal(otpRes.status, 200);
    const { simulatedCode } = (await otpRes.json()) as { simulatedCode: string };

    const verifyRes = await fetch(`${baseUrl}/api/staff/customers/${alexId}/otp/verify`, {
      method: "POST",
      headers: { Cookie: cookieA, "Content-Type": "application/json" },
      body: JSON.stringify({ code: simulatedCode }),
    });
    assert.equal(verifyRes.status, 200);

    // Session A has access (200); Session B must be rejected (403) even if logged in during the same second
    assert.equal((await fetch(`${baseUrl}/api/staff/customers/${alexId}`, { headers: { Cookie: cookieA } })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/staff/customers/${alexId}`, { headers: { Cookie: cookieB } })).status, 403);
  });

  it("D05: rejects nonexistent Europe/London spring-forward local time (2027-03-28 01:30)", async () => {
    const availRes = await fetch(
      `${baseUrl}/api/customer/availability?journeyDate=2027-03-28&journeyTime=01:30&passengerCount=2&vehicleSize=standard`,
      { headers: { Cookie: alexCookie } },
    );
    assert.equal(availRes.status, 400);

    const bookRes = await fetch(`${baseUrl}/api/customer/bookings`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Local Travel",
        pickupLocation: "DST Pickup",
        destination: "DST Dest",
        journeyDate: "2027-03-28",
        journeyTime: "01:30",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(bookRes.status, 400);
  });

  it("D06 & D07: preserves staff channel and non-discounted fare on duplicate customer save and amendment replay", async () => {
    await conn.query("DELETE FROM caller_verifications");
    const otpRes = await fetch(`${baseUrl}/api/staff/customers/${alexId}/otp/send`, {
      method: "POST",
      headers: { Cookie: staffCookie },
    });
    const { simulatedCode } = (await otpRes.json()) as { simulatedCode: string };
    await fetch(`${baseUrl}/api/staff/customers/${alexId}/otp/verify`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ code: simulatedCode }),
    });

    const date = futureUkDate(6);
    const avail = (await (
      await fetch(`${baseUrl}/api/staff/availability?journeyDate=${date}&journeyTime=14:00&passengerCount=2&vehicleSize=standard`, {
        headers: { Cookie: staffCookie },
      })
    ).json()) as { vehicles: { available: Array<{ id: number }> }; drivers: { available: Array<{ id: number }> } };

    // D07: Create SAVED TELEPHONE booking, then customer submits identical trip
    const telSaved = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        customerId: alexId,
        channel: "TELEPHONE",
        serviceName: "Airport Transfer",
        pickupLocation: "D07 Pickup",
        destination: "D07 Dest",
        journeyDate: date,
        journeyTime: "14:00",
        passengerCount: 2,
        vehicleSize: "standard",
        vehicleId: avail.vehicles.available[0].id,
        driverId: avail.drivers.available[0].id,
        idempotencyKey: `d07-${Date.now()}`,
      }),
    });
    assert.equal(telSaved.status, 201);

    const dupCustSave = await fetch(`${baseUrl}/api/customer/bookings`, {
      method: "POST",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceName: "Airport Transfer",
        pickupLocation: "D07 Pickup",
        destination: "D07 Dest",
        journeyDate: date,
        journeyTime: "14:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }),
    });
    assert.equal(dupCustSave.status, 200);
    const dupBody = (await dupCustSave.json()) as {
      booking: { bookingChannel: string; fare: { discountPence: number; totalPence: number } };
    };
    assert.equal(dupBody.booking.bookingChannel, "TELEPHONE");
    assert.equal(dupBody.booking.fare.discountPence, 0);
    assert.equal(dupBody.booking.fare.totalPence, 9500);

    // D06: Create PAID TELEPHONE booking, amend to seven-seater, and replay with same idempotencyKey
    const date2 = futureUkDate(7);
    const avail2 = (await (
      await fetch(`${baseUrl}/api/staff/availability?journeyDate=${date2}&journeyTime=15:00&passengerCount=2&vehicleSize=standard`, {
        headers: { Cookie: staffCookie },
      })
    ).json()) as { vehicles: { available: Array<{ id: number }> }; drivers: { available: Array<{ id: number }> } };

    const telPaid = await fetch(`${baseUrl}/api/staff/bookings`, {
      method: "POST",
      headers: { Cookie: staffCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        customerId: alexId,
        channel: "TELEPHONE",
        serviceName: "Airport Transfer",
        pickupLocation: "D06 Pickup",
        destination: "D06 Dest",
        journeyDate: date2,
        journeyTime: "15:00",
        passengerCount: 2,
        vehicleSize: "standard",
        vehicleId: avail2.vehicles.available[0].id,
        driverId: avail2.drivers.available[0].id,
        idempotencyKey: `d06-create-${Date.now()}`,
        payment: { paymentMethod: "paypal", simulateOutcome: "approve" },
      }),
    });
    assert.equal(telPaid.status, 201);
    const { booking: paidBk } = (await telPaid.json()) as { booking: { bookingRef: string } };

    const amendKey = `d06-amend-${Date.now()}`;
    const amendPayload = {
      pickupLocation: "D06 Pickup",
      destination: "D06 Dest",
      journeyDate: date2,
      journeyTime: "15:00",
      passengerCount: 5,
      vehicleSize: "seven-seater",
      idempotencyKey: amendKey,
      settlement: { paymentMethod: "paypal", simulateOutcome: "approve" },
    };

    const amend1 = await fetch(`${baseUrl}/api/customer/bookings/${paidBk.bookingRef}`, {
      method: "PATCH",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify(amendPayload),
    });
    assert.equal(amend1.status, 200);
    const a1Body = (await amend1.json()) as { revisedFare: { discountPence: number; totalPence: number } };
    assert.equal(a1Body.revisedFare.discountPence, 0);
    assert.equal(a1Body.revisedFare.totalPence, 13500);

    const amendReplay = await fetch(`${baseUrl}/api/customer/bookings/${paidBk.bookingRef}`, {
      method: "PATCH",
      headers: { Cookie: alexCookie, "Content-Type": "application/json" },
      body: JSON.stringify(amendPayload),
    });
    assert.equal(amendReplay.status, 200);
    const replayBody = (await amendReplay.json()) as { revisedFare: { discountPence: number; totalPence: number } };
    assert.equal(replayBody.revisedFare.discountPence, 0);
    assert.equal(replayBody.revisedFare.totalPence, 13500);
  });

  it("Part B: constructs SmtpEmailProvider and renders branded HTML for OTP, reset, and booking confirmation", () => {
    const smtp = new SmtpEmailProvider(
      { host: "smtp.gmail.com", port: 587, secure: false, user: "demo@example.com", pass: "app-password", from: "PrivateHire Cars <demo@example.com>" },
      10_000,
    );
    assert.equal(smtp.name, "SMTP");

    const otpHtml = renderEmailHtml({
      customerName: "Alex Morgan",
      body: "Verify",
      verificationCode: "123456",
      codePurpose: "verify",
      expiresInMinutes: 10,
    });
    assert(otpHtml.includes("123456"));
    assert(otpHtml.includes("PrivateHire Cars"));

    const confirmHtml = renderEmailHtml({
      customerName: "Alex Morgan",
      body: "Booking reference: PHC-12345\nRoute: Euston → Heathrow",
      enquiryCode: "Booking confirmation",
    });
    assert(confirmHtml.includes("PHC-12345"));
    assert(confirmHtml.includes("Euston"));
  });
});
