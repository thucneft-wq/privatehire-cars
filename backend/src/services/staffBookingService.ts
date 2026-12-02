// Staff-assisted Booking creation & atomic allocation (SCRUM-27).
// Enforces staff auth, verified-caller boundary, TELEPHONE/IN_PERSON channels (no 15% online discount),
// transactional vehicle/driver locking, idempotency, and optional simulated payment.
import { randomInt } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { quoteFare, formatGbp, type FareQuote } from "../../../app/src/data/pricing";
import { sendEmail } from "../email/index.js";
import { isReservedTestEmail } from "./emailVerificationService.js";
import { pool } from "../db.js";
import { AppError, validationError } from "../errors.js";
import { isValidCalendarDate, isValidLondonLocalDateTime, londonToUtc, resolveJourneyRoute, SERVICE_NAMES, VEHICLES } from "../validation/bookings.js";
import { callerVerificationStore } from "./callerVerificationService.js";
import { ensureBookingPaymentColumns } from "./checkoutService.js";
import { releaseExpiredHolds, RESERVATION_HOLD_MINUTES } from "./customerEnquiryService.js";

const ALLOCATION_WINDOW_MINUTES = 60;

export const CreateStaffBookingBody = z
  .object({
    customerId: z.coerce.number().int().positive("Verified customer is required."),
    channel: z.enum(["TELEPHONE", "IN_PERSON"]),
    serviceName: z.enum(SERVICE_NAMES),
    pickupLocation: z.string().trim().min(1, "Pickup location is required.").max(255, "Pickup location is too long."),
    destination: z.string().trim().min(1, "Destination is required.").max(255, "Destination is too long."),
    pickupLat: z.number().finite().min(-90).max(90).nullable().optional(),
    pickupLng: z.number().finite().min(-180).max(180).nullable().optional(),
    destinationLat: z.number().finite().min(-90).max(90).nullable().optional(),
    destinationLng: z.number().finite().min(-180).max(180).nullable().optional(),
    journeyDate: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "Journey date must be YYYY-MM-DD."),
    journeyTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Journey time must be HH:mm (24-hour UK time)."),
    passengerCount: z.coerce.number().int("Passenger count must be a whole number.").min(1, "Passenger count must be at least 1."),
    vehicleSize: z.enum(["standard", "seven-seater"]),
    vehicleId: z.coerce.number().int().positive("Select an available vehicle."),
    driverId: z.coerce.number().int().positive("Select an available driver."),
    idempotencyKey: z.string().trim().min(8).max(64).optional(),
    collectionMode: z.enum(["PAY_NOW", "ONLINE", "COUNTER_CASH", "COUNTER_CARD", "PAY_DRIVER"]).optional(),
    payment: z
      .object({
        paymentMethod: z.enum(["counter_cash", "qr_simulated"]),
        confirmed: z.boolean().optional(),
        simulateOutcome: z.enum(["approve", "decline"]).optional(),
      })
      .optional(),
  })
  .superRefine((b, ctx) => {
    // Field regex failures still run this refinement; do not convert malformed times.
    const hasValidTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(b.journeyTime);
    if (b.destination.toLowerCase() === b.pickupLocation.toLowerCase()) {
      ctx.addIssue({
        code: "custom",
        path: ["destination"],
        message: "Destination must be different from pickup location.",
      });
    }
    if (!isValidCalendarDate(b.journeyDate)) {
      ctx.addIssue({ code: "custom", path: ["journeyDate"], message: "Invalid calendar date." });
    } else if (hasValidTime && !isValidLondonLocalDateTime(b.journeyDate, b.journeyTime)) {
      ctx.addIssue({
        code: "custom",
        path: ["journeyTime"],
        message: "That time does not exist in UK time (clocks spring forward).",
      });
    } else if (hasValidTime && londonToUtc(b.journeyDate, b.journeyTime).getTime() <= Date.now()) {
      ctx.addIssue({
        code: "custom",
        path: ["journeyTime"],
        message: "Journey date and time must be in the future (UK time).",
      });
    }
    if (b.passengerCount > VEHICLES[b.vehicleSize].maxPassengers) {
      ctx.addIssue({
        code: "custom",
        path: ["passengerCount"],
        message: `${VEHICLES[b.vehicleSize].label} allows up to ${VEHICLES[b.vehicleSize].maxPassengers} passengers.`,
      });
    }
    if (b.collectionMode === "PAY_NOW" && !b.payment) {
      ctx.addIssue({
        code: "custom",
        path: ["payment"],
        message: "Select Cash or QR Payment and confirm payment for Pay Now.",
      });
    }
    if (b.payment?.paymentMethod === "counter_cash" && b.payment.confirmed !== true) {
      ctx.addIssue({
        code: "custom",
        path: ["payment", "confirmed"],
        message: "Confirm that cash has been received before completing Pay Now.",
      });
    }
    if (b.collectionMode) {
      if (b.channel === "IN_PERSON" && b.collectionMode === "ONLINE") {
        ctx.addIssue({
          code: "custom",
          path: ["collectionMode"],
          message: "In-person bookings cannot use online payment.",
        });
      }
      if (b.channel === "TELEPHONE" && (b.collectionMode === "COUNTER_CASH" || b.collectionMode === "COUNTER_CARD")) {
        ctx.addIssue({
          code: "custom",
          path: ["collectionMode"],
          message: "Telephone bookings cannot use counter payment options.",
        });
      }
    }
  });
export type CreateStaffBookingBody = z.infer<typeof CreateStaffBookingBody>;

export interface StaffCreatedBooking {
  id: number;
  bookingRef: string;
  customerId: number;
  customerName: string;
  bookingChannel: "TELEPHONE" | "IN_PERSON";
  paymentCollectionMode: "ONLINE" | "COUNTER_CASH" | "COUNTER_CARD" | "PAY_DRIVER";
  serviceName: string;
  pickupLocation: string;
  destination: string;
  journeyDateTime: Date;
  passengerCount: number;
  vehicleSize: string;
  status: "SAVED" | "PAID";
  journeyStatus: "CONFIRMED" | "CANCELLED" | "COMPLETED";
  fare: FareQuote;
  paymentRef: string | null;
  vehicleRegistration: string;
  driverName: string;
  holdExpiresAt: Date | null;
}

interface StaffBookingSelectRow extends RowDataPacket {
  id: number;
  booking_ref: string;
  customer_id: number;
  customer_name: string;
  booking_channel: "TELEPHONE" | "IN_PERSON";
  payment_collection_mode: "ONLINE" | "COUNTER_CASH" | "COUNTER_CARD" | "PAY_DRIVER";
  service_name: string;
  pickup_location: string;
  destination: string;
  journey_datetime: Date;
  passenger_count: number;
  vehicle_size: string;
  status: "SAVED" | "PAID";
  journey_status: "CONFIRMED" | "CANCELLED" | "COMPLETED";
  fare_pence: number;
  discount_pence: number;
  estimated_distance_miles?: number | string | null;
  estimated_duration_minutes?: number | null;
  pricing_model?: "FLAT_V1" | "DISTANCE_V2" | null;
  pricing_snapshot_json?: string | null;
  payment_ref: string | null;
  hold_expires_at: Date | null;
  vehicle_reg: string;
  driver_name: string;
}

function toStaffBooking(r: StaffBookingSelectRow): StaffCreatedBooking {
  return {
    id: r.id,
    bookingRef: r.booking_ref,
    customerId: r.customer_id,
    customerName: r.customer_name,
    bookingChannel: r.booking_channel,
    paymentCollectionMode: r.payment_collection_mode ?? "ONLINE",
    serviceName: r.service_name,
    pickupLocation: r.pickup_location,
    destination: r.destination,
    journeyDateTime: r.journey_datetime,
    passengerCount: r.passenger_count,
    vehicleSize: r.vehicle_size,
    status: r.status,
    journeyStatus: r.journey_status,
    fare: (() => {
      let snap: Partial<FareQuote> | null = null;
      if (r.pricing_snapshot_json) {
        try {
          snap = JSON.parse(r.pricing_snapshot_json) as Partial<FareQuote>;
        } catch {
          snap = null;
        }
      }
      return {
        pricingModel: r.pricing_model ?? "FLAT_V1",
        distanceMiles: r.estimated_distance_miles != null ? Number(r.estimated_distance_miles) : null,
        baseFarePence: snap?.baseFarePence ?? r.fare_pence + (r.discount_pence ?? 0),
        distanceChargePence: snap?.distanceChargePence ?? 0,
        minimumFareAdjustmentPence: snap?.minimumFareAdjustmentPence ?? 0,
        basePence: r.fare_pence + (r.discount_pence ?? 0),
        discountPence: r.discount_pence ?? 0,
        totalPence: r.fare_pence,
      };
    })(),
    paymentRef: r.payment_ref,
    vehicleRegistration: r.vehicle_reg,
    driverName: r.driver_name,
    holdExpiresAt: r.hold_expires_at,
  };
}

const SELECT_STAFF_BOOKING = `SELECT b.id, b.booking_ref, b.customer_id, c.full_name AS customer_name,
       b.booking_channel, b.payment_collection_mode, b.service_name, b.pickup_location, b.destination, b.journey_datetime,
       b.estimated_distance_miles, b.estimated_duration_minutes, b.pricing_model, b.pricing_snapshot_json,
       b.passenger_count, b.vehicle_size, b.status, b.journey_status, b.fare_pence, b.discount_pence,
       b.payment_ref, b.hold_expires_at,
       COALESCE(v.registration_number, '') AS vehicle_reg,
       COALESCE(d.full_name, '') AS driver_name
  FROM bookings b
  JOIN customers c ON c.id = b.customer_id
  LEFT JOIN vehicles v ON v.id = b.assigned_vehicle_id
  LEFT JOIN drivers d ON d.id = b.assigned_driver_id`;

export async function createStaffBooking(
  staffId: number,
  sessionIssuedAt: Date,
  b: CreateStaffBookingBody,
  now: Date = new Date(),
): Promise<{ booking: StaffCreatedBooking; created: boolean }> {
  const verified = await callerVerificationStore.hasVerifiedCaller(staffId, b.customerId, sessionIssuedAt);
  if (!verified) {
    throw new AppError(
      "CALLER_NOT_VERIFIED",
      "Caller verification is required before creating a booking for this customer.",
    );
  }

  await ensureBookingPaymentColumns();
  const route = resolveJourneyRoute({
    pickupLocation: b.pickupLocation,
    destination: b.destination,
    pickupLat: b.pickupLat,
    pickupLng: b.pickupLng,
    destinationLat: b.destinationLat,
    destinationLng: b.destinationLng,
  });
  const at = londonToUtc(b.journeyDate, b.journeyTime);
  if (Number.isNaN(at.getTime())) {
    throw validationError({ journeyDate: "Invalid calendar date." });
  }
  const endAt = new Date(at.getTime() + ALLOCATION_WINDOW_MINUTES * 60_000);
  const vehicleLabel = VEHICLES[b.vehicleSize].label;
  // BD-04: Staff-assisted channels (TELEPHONE / IN_PERSON) NEVER receive the 15% online-only discount.
  const staffFare = quoteFare(vehicleLabel, {
    applyOnlineDiscount: false,
    pricingModel: "DISTANCE_V2",
    distanceMiles: route.estimatedDistanceMiles,
  })!;
  const snapshotJson = JSON.stringify(staffFare);

  const conn = await pool.getConnection();
  try {
    for (let txAttempt = 0; txAttempt < 3; txAttempt++) {
      try {
        await conn.beginTransaction();

        if (b.idempotencyKey) {
          const [idemRows] = await conn.execute<StaffBookingSelectRow[]>(
            `${SELECT_STAFF_BOOKING} WHERE b.customer_id = ? AND b.idempotency_key = ? LIMIT 1 FOR UPDATE`,
            [b.customerId, b.idempotencyKey],
          );
          if (idemRows.length > 0) {
            await conn.commit();
            return { booking: toStaffBooking(idemRows[0]), created: false };
          }
        }

        const [candidateVehicles] = await conn.execute<RowDataPacket[]>(
          `SELECT id, vehicle_category, passenger_capacity, status FROM vehicles ORDER BY id ASC FOR UPDATE`,
        );
        const [candidateDrivers] = await conn.execute<RowDataPacket[]>(
          `SELECT id, status FROM drivers ORDER BY id ASC FOR UPDATE`,
        );

        await releaseExpiredHolds(conn, now);

        const chosenVehicle = candidateVehicles.find((v) => Number(v.id) === b.vehicleId);
        if (!chosenVehicle || chosenVehicle.status !== "ACTIVE") {
          await conn.rollback();
          throw new AppError("CONFLICT", "Selected vehicle is inactive or not found.");
        }
        if (chosenVehicle.vehicle_category !== b.vehicleSize || Number(chosenVehicle.passenger_capacity) < b.passengerCount) {
          await conn.rollback();
          throw new AppError("CONFLICT", "Selected vehicle does not match the required category or passenger capacity.");
        }

        const chosenDriver = candidateDrivers.find((d) => Number(d.id) === b.driverId);
        if (!chosenDriver || chosenDriver.status !== "ACTIVE") {
          await conn.rollback();
          throw new AppError("CONFLICT", "Selected driver is inactive or not found.");
        }

        const [overlapRows] = await conn.execute<RowDataPacket[]>(
          `SELECT assigned_vehicle_id, assigned_driver_id
           FROM bookings
           WHERE journey_status <> 'CANCELLED'
             AND (assigned_vehicle_id IS NOT NULL OR assigned_driver_id IS NOT NULL)
             AND (status = 'PAID' OR hold_expires_at IS NULL OR hold_expires_at > ?)
             AND journey_datetime < ?
             AND DATE_ADD(journey_datetime, INTERVAL ? MINUTE) > ?
           FOR UPDATE`,
          [now, endAt, ALLOCATION_WINDOW_MINUTES, at],
        );

        for (const row of overlapRows) {
          if (Number(row.assigned_vehicle_id) === b.vehicleId || Number(row.assigned_driver_id) === b.driverId) {
            await conn.rollback();
            throw new AppError("CONFLICT", "Selected vehicle or driver is already booked in this 60-minute window.");
          }
        }

        let status: "SAVED" | "PAID" = "SAVED";
        const effectiveCollectionMode: "ONLINE" | "COUNTER_CASH" | "COUNTER_CARD" | "PAY_DRIVER" =
          b.collectionMode === "PAY_NOW"
            ? b.payment?.paymentMethod === "counter_cash"
              ? "COUNTER_CASH"
              : b.channel === "IN_PERSON"
                ? "COUNTER_CARD"
                : "ONLINE"
            : (b.collectionMode ??
              (b.payment
                ? b.channel === "IN_PERSON"
                  ? "COUNTER_CARD"
                  : "ONLINE"
                : "ONLINE"));
        // Confirmed unpaid bookings created via explicit UAT collectionMode (ONLINE / PAY_DRIVER) do NOT expire after 15 mins.
        // Legacy staff calls omitting collectionMode keep the 15-min hold unless paid.
        let holdExpiresAt: Date | null = b.collectionMode
          ? null
          : new Date(now.getTime() + RESERVATION_HOLD_MINUTES * 60_000);
        let paymentMethod: string | null = null;
        let paymentCardLast4: string | null = null;
        let paymentRef: string | null = null;
        let paidAt: Date | null = null;
        let originalFarePence: number | null = null;

        if (b.payment) {
          if (b.payment.paymentMethod === "counter_cash") {
            if (b.payment.simulateOutcome === "decline") {
              await conn.rollback();
              throw new AppError(
                "PAYMENT_DECLINED",
                "Cash payment was not confirmed. No booking or allocation was committed.",
              );
            }
            status = "PAID";
            holdExpiresAt = null;
            paymentMethod = "counter_cash";
            paymentRef = `TXN-${randomInt(10000, 100000)}`;
            paidAt = now;
            originalFarePence = staffFare.totalPence;
          } else {
            if (b.payment.simulateOutcome === "decline") {
              await conn.rollback();
              throw new AppError(
                "PAYMENT_DECLINED",
                "Simulated QR payment was cancelled or declined. No booking or allocation was committed.",
              );
            }
            status = "PAID";
            holdExpiresAt = null;
            paymentMethod = "qr_simulated";
            paymentRef = `TXN-${randomInt(10000, 100000)}`;
            paidAt = now;
            originalFarePence = staffFare.totalPence;
          }
        } else if (effectiveCollectionMode === "COUNTER_CASH" || effectiveCollectionMode === "COUNTER_CARD") {
          status = "PAID";
          holdExpiresAt = null;
          paymentMethod = effectiveCollectionMode === "COUNTER_CASH" ? "counter_cash" : "counter_card";
          paymentRef = `TXN-${randomInt(10000, 100000)}`;
          paidAt = now;
          originalFarePence = staffFare.totalPence;
        }

        for (let attempt = 0; attempt < 5; attempt++) {
          const ref = `PHC-${randomInt(10000, 100000)}`;
          try {
            const [ins] = await conn.execute<ResultSetHeader>(
              `INSERT INTO bookings
                 (booking_ref, customer_id, service_name, pickup_location, destination,
                  pickup_lat, pickup_lng, destination_lat, destination_lng,
                  estimated_distance_miles, estimated_duration_minutes,
                  journey_datetime, passenger_count, vehicle_size, status, journey_status, booking_channel, payment_collection_mode, staff_id, idempotency_key,
                  assigned_vehicle_id, assigned_driver_id, hold_expires_at,
                  fare_pence, original_fare_pence, discount_pence, pricing_model, pricing_snapshot_json,
                  payment_method, payment_card_last4, payment_ref, paid_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DISTANCE_V2', ?, ?, ?, ?, ?)`,
              [
                ref,
                b.customerId,
                b.serviceName,
                b.pickupLocation,
                b.destination,
                route.pickupLat,
                route.pickupLng,
                route.destinationLat,
                route.destinationLng,
                route.estimatedDistanceMiles,
                route.estimatedDurationMinutes,
                at,
                b.passengerCount,
                vehicleLabel,
                status,
                b.channel,
                effectiveCollectionMode,
                staffId,
                b.idempotencyKey ?? null,
                b.vehicleId,
                b.driverId,
                holdExpiresAt,
                staffFare.totalPence,
                originalFarePence,
                staffFare.discountPence,
                snapshotJson,
                paymentMethod,
                paymentCardLast4,
                paymentRef,
                paidAt,
              ],
            );
            const [createdRows] = await conn.execute<StaffBookingSelectRow[]>(
              `${SELECT_STAFF_BOOKING} WHERE b.id = ?`,
              [ins.insertId],
            );
            await conn.commit();
            const createdBooking = toStaffBooking(createdRows[0]);
            // Part F: Send confirmation email distinguishing paid vs confirmed-unpaid bookings (non-blocking)
            void notifyStaffCreatedBooking(b.customerId, createdBooking).catch(() => undefined);
            return { booking: createdBooking, created: true };
          } catch (err) {
            if ((err as { code?: string }).code !== "ER_DUP_ENTRY") throw err;
          }
        }
        throw new Error("Could not generate a unique booking reference.");
      } catch (err) {
        await conn.rollback().catch(() => undefined);
        if ((err as { code?: string }).code === "ER_LOCK_DEADLOCK" && txAttempt < 2) continue;
        throw err;
      }
    }
    throw new Error("Could not complete staff booking transaction.");
  } finally {
    conn.release();
  }
}

export interface CompletedJourneyResult {
  bookingRef: string;
  status: "SAVED" | "PAID";
  journeyStatus: "COMPLETED";
  completedAt: Date;
  completedByStaffId: number;
}

interface CompletionLockRow extends RowDataPacket {
  id: number;
  booking_ref: string;
  status: "SAVED" | "PAID";
  journey_status: "CONFIRMED" | "CANCELLED" | "COMPLETED";
  payment_collection_mode: "ONLINE" | "COUNTER_CASH" | "COUNTER_CARD" | "PAY_DRIVER";
  journey_datetime: Date;
  is_future: number;
}

/**
 * Marks an eligible CONFIRMED, non-future booking as COMPLETED (SCRUM-29 lifecycle).
 * Allows PAID bookings as well as confirmed PAY_DRIVER bookings without advance payment.
 * Preserves payment status and financial history; records completion timestamp and staff ID.
 */
export async function completeStaffBooking(
  staffId: number,
  rawRef: string,
): Promise<CompletedJourneyResult> {
  const bookingRef = rawRef.trim().toUpperCase();
  if (!/^PHC-\d{4,10}$/.test(bookingRef)) {
    throw new AppError("NOT_FOUND", "Booking not found.");
  }

  await ensureBookingPaymentColumns();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute<CompletionLockRow[]>(
      `SELECT id, booking_ref, status, journey_status, payment_collection_mode, journey_datetime,
              IF(journey_datetime > UTC_TIMESTAMP(), 1, 0) AS is_future
       FROM bookings
       WHERE booking_ref = ?
       LIMIT 1
       FOR UPDATE`,
      [bookingRef],
    );
    const row = rows[0];
    if (!row) {
      throw new AppError("NOT_FOUND", "Booking not found.");
    }
    if (row.status !== "PAID" && row.payment_collection_mode !== "PAY_DRIVER") {
      throw new AppError("CONFLICT", "Only paid or pay-driver bookings can be marked completed.");
    }
    if (row.journey_status === "COMPLETED") {
      throw new AppError("CONFLICT", "This journey has already been marked completed.");
    }
    if (row.journey_status !== "CONFIRMED") {
      throw new AppError("CONFLICT", "Only confirmed journeys can be marked completed.");
    }
    if (Number(row.is_future) === 1) {
      throw new AppError("CONFLICT", "Future journeys cannot be marked completed before their scheduled departure.");
    }

    await conn.execute(
      `UPDATE bookings
       SET journey_status = 'COMPLETED',
           completed_at = UTC_TIMESTAMP(),
           completed_by_staff_id = ?
       WHERE id = ?`,
      [staffId, row.id],
    );
    const [updated] = await conn.execute<RowDataPacket[]>(
      `SELECT completed_at FROM bookings WHERE id = ? LIMIT 1`,
      [row.id],
    );
    await conn.commit();
    return {
      bookingRef: row.booking_ref,
      status: row.status,
      journeyStatus: "COMPLETED",
      completedAt: updated[0].completed_at as Date,
      completedByStaffId: staffId,
    };
  } catch (err) {
    await conn.rollback().catch(() => undefined);
    throw err;
  } finally {
    conn.release();
  }
}



/**
 * Sends confirmation email for a staff-assisted booking, clearly distinguishing
 * PAID vs CONFIRMED-UNPAID status (Task 12D Part F).
 */
async function notifyStaffCreatedBooking(customerId: number, booking: StaffCreatedBooking): Promise<void> {
  const [rows] = await pool.execute<RowDataPacket[]>("SELECT full_name, email FROM customers WHERE id = ?", [customerId]);
  const customer = rows[0] as { full_name: string; email: string } | undefined;
  if (!customer || isReservedTestEmail(customer.email)) return;

  const when = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(booking.journeyDateTime);

  const paymentLine =
    booking.status === "PAID"
      ? `Payment status: PAID (${formatGbp(booking.fare.totalPence)}, Ref: ${booking.paymentRef ?? "Counter"})`
      : booking.paymentCollectionMode === "PAY_DRIVER"
        ? `Payment status: CONFIRMED — UNPAID (Pay Driver After Journey: ${formatGbp(booking.fare.totalPence)})`
        : `Payment status: CONFIRMED — UNPAID (Pay Online via Customer App: ${formatGbp(booking.fare.totalPence)})`;

  await sendEmail({
    customerEmail: customer.email,
    customerName: customer.full_name,
    subject:
      booking.status === "PAID"
        ? `Your PrivateHire Cars booking ${booking.bookingRef} is confirmed (Paid)`
        : `Your PrivateHire Cars booking ${booking.bookingRef} is confirmed (Payment due)`,
    body:
      `Your ${booking.bookingChannel === "TELEPHONE" ? "telephone" : "in-person"} booking is confirmed.\n\n` +
      `Booking reference: ${booking.bookingRef}\n` +
      `${paymentLine}\n` +
      `Route: ${booking.pickupLocation} → ${booking.destination}\n` +
      `Date and time: ${when} (UK time)\n` +
      `Vehicle: ${booking.vehicleSize} (Reg: ${booking.vehicleRegistration})\n`,
    enquiryCode: "Booking confirmation",
  });
}

/**
 * Records simulated payment received by driver/counter for a confirmed unpaid booking (Task 12D Part E).
 * Prevents duplicate payment records via FOR UPDATE status check.
 */
export async function recordStaffBookingPayment(
  _staffId: number,
  rawRef: string,
  method: string = "driver_collected",
): Promise<StaffCreatedBooking> {
  const bookingRef = rawRef.trim().toUpperCase();
  if (!/^PHC-\d{4,10}$/.test(bookingRef)) {
    throw new AppError("NOT_FOUND", "Booking not found.");
  }

  await ensureBookingPaymentColumns();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute<RowDataPacket[]>(
      `SELECT id, customer_id, status, journey_status, vehicle_size, booking_channel, fare_pence, discount_pence,
              pricing_model, estimated_distance_miles
       FROM bookings
       WHERE booking_ref = ?
       LIMIT 1
       FOR UPDATE`,
      [bookingRef],
    );
    const row = rows[0];
    if (!row) {
      await conn.rollback();
      throw new AppError("NOT_FOUND", "Booking not found.");
    }
    if (row.status === "PAID") {
      await conn.rollback();
      throw new AppError("CONFLICT", "Payment has already been recorded for this booking.");
    }
    if (row.journey_status === "CANCELLED") {
      await conn.rollback();
      throw new AppError("CONFLICT", "Cancelled bookings cannot accept payment.");
    }

    const channel = (row.booking_channel as "ONLINE" | "TELEPHONE" | "IN_PERSON" | null) ?? "ONLINE";
    const fare =
      row.fare_pence != null
        ? { totalPence: Number(row.fare_pence), discountPence: Number(row.discount_pence ?? 0) }
        : quoteFare(String(row.vehicle_size), {
            applyOnlineDiscount: channel === "ONLINE",
            pricingModel: (row.pricing_model as "FLAT_V1" | "DISTANCE_V2") ?? "FLAT_V1",
            distanceMiles: row.estimated_distance_miles != null ? Number(row.estimated_distance_miles) : null,
          })!;
    const paymentRef = `TXN-${randomInt(10000, 100000)}`;
    const safeMethod = method.slice(0, 30);

    await conn.execute(
      `UPDATE bookings
       SET status = 'PAID',
           hold_expires_at = NULL,
           fare_pence = ?,
           original_fare_pence = COALESCE(original_fare_pence, ?),
           discount_pence = ?,
           payment_method = ?,
           payment_ref = ?,
           paid_at = UTC_TIMESTAMP()
       WHERE id = ? AND status = 'SAVED'`,
      [fare.totalPence, fare.totalPence, fare.discountPence, safeMethod, paymentRef, row.id],
    );

    const [updatedRows] = await conn.execute<StaffBookingSelectRow[]>(
      `${SELECT_STAFF_BOOKING} WHERE b.id = ?`,
      [row.id],
    );
    await conn.commit();
    const updated = toStaffBooking(updatedRows[0]);
    void notifyStaffCreatedBooking(Number(row.customer_id), updated).catch(() => undefined);
    return updated;
  } catch (err) {
    await conn.rollback().catch(() => undefined);
    throw err;
  } finally {
    conn.release();
  }
}



export interface DriverArrivalNotificationResult {
  bookingRef: string;
  driverArrivalNotifiedAt: string;
  smsEnabled: boolean;
  smsTargetPhone: string | null;
  estimatedArrival: string;
  channelLabel: string;
  vehicle: {
    make: string;
    model: string;
    colour: string;
    registrationNumber: string;
  };
  message: string;
}

/**
 * Simulates the driver sending an arrival SMS 10–15 minutes before pickup (SCRUM-23 / Task 12E).
 * Persists in MySQL so Staff Web and Customer App Alerts share the same state and duplicates are prevented.
 */
export async function sendDriverArrivalNotification(
  staffId: number,
  bookingRefRaw: string,
): Promise<DriverArrivalNotificationResult> {
  const bookingRef = bookingRefRaw.trim().toUpperCase();
  if (!bookingRef) throw validationError({ bookingRef: "Booking reference is required." });

  await ensureBookingPaymentColumns();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute<RowDataPacket[]>(
      `SELECT b.id, b.booking_ref, b.customer_id, b.status, b.journey_status, b.payment_collection_mode,
              b.notification_method, b.sms_arrival_status, b.notify_phone, b.assigned_vehicle_id,
              b.assigned_driver_id, b.driver_arrival_notified_at,
              c.phone AS customer_phone,
              v.make AS vehicle_make, v.model AS vehicle_model, v.colour AS vehicle_colour,
              v.registration_number AS vehicle_reg,
              d.full_name AS driver_name
       FROM bookings b
       JOIN customers c ON c.id = b.customer_id
       LEFT JOIN vehicles v ON v.id = b.assigned_vehicle_id
       LEFT JOIN drivers d ON d.id = b.assigned_driver_id
       WHERE b.booking_ref = ?
       FOR UPDATE`,
      [bookingRef],
    );
    if (rows.length === 0) {
      await conn.rollback();
      throw new AppError("NOT_FOUND", "Booking not found.");
    }
    const row = rows[0];
    if ((row.journey_status ?? "CONFIRMED") !== "CONFIRMED") {
      await conn.rollback();
      throw new AppError("CONFLICT", "Only confirmed active bookings can send a driver arrival notification.");
    }
    const collectionMode = String(row.payment_collection_mode ?? "ONLINE");
    if (row.status !== "PAID" && collectionMode !== "PAY_DRIVER") {
      await conn.rollback();
      throw new AppError(
        "CONFLICT",
        "Driver arrival notification is only available for paid or Pay Driver confirmed bookings.",
      );
    }
    if (!row.assigned_vehicle_id || !row.vehicle_reg) {
      await conn.rollback();
      throw new AppError("CONFLICT", "No vehicle is assigned to this booking.");
    }
    if (!row.assigned_driver_id || !row.driver_name) {
      await conn.rollback();
      throw new AppError("CONFLICT", "No driver is assigned to this booking.");
    }
    if (row.driver_arrival_notified_at) {
      await conn.rollback();
      throw new AppError("CONFLICT", "Driver arrival notification has already been sent for this booking.");
    }

    const rawPhone = String(row.notify_phone || row.customer_phone || "").trim();
    const smsEnabled =
      row.notification_method !== "EMAIL" &&
      row.sms_arrival_status !== "NOT_SELECTED" &&
      Boolean(rawPhone);
    const smsTargetPhone = smsEnabled ? rawPhone : null;

    if (smsEnabled) {
      await conn.execute(
        `UPDATE bookings
         SET driver_arrival_notified_at = UTC_TIMESTAMP(),
             driver_arrival_sent_by_staff_id = ?,
             driver_arrival_read_at = NULL,
             sms_arrival_status = COALESCE(sms_arrival_status, 'SCHEDULED_SIMULATED'),
             notify_phone = COALESCE(notify_phone, ?)
         WHERE id = ? AND driver_arrival_notified_at IS NULL`,
        [staffId, smsTargetPhone, row.id],
      );
    } else {
      await conn.execute(
        `UPDATE bookings
         SET driver_arrival_notified_at = UTC_TIMESTAMP(),
             driver_arrival_sent_by_staff_id = ?,
             driver_arrival_read_at = NULL
         WHERE id = ? AND driver_arrival_notified_at IS NULL`,
        [staffId, row.id],
      );
    }

    const [updatedRows] = await conn.execute<RowDataPacket[]>(
      "SELECT driver_arrival_notified_at FROM bookings WHERE id = ?",
      [row.id],
    );
    await conn.commit();

    const notifiedAt = (updatedRows[0].driver_arrival_notified_at as Date).toISOString();
    const vehicle = {
      make: String(row.vehicle_make),
      model: String(row.vehicle_model),
      colour: String(row.vehicle_colour),
      registrationNumber: String(row.vehicle_reg),
    };
    const channelLabel = smsEnabled ? "Simulated SMS" : "In-App Notification";
    if (smsEnabled) {
      console.info(
        `[SIMULATED SMS + IN-APP] Driver arrival (10-15 min) for ${bookingRef} -> ${smsTargetPhone} (${vehicle.colour} ${vehicle.make} ${vehicle.model}, ${vehicle.registrationNumber})`,
      );
    } else {
      console.info(
        `[IN-APP ONLY] Driver arrival (10-15 min) for ${bookingRef} (${vehicle.colour} ${vehicle.make} ${vehicle.model}, ${vehicle.registrationNumber})`,
      );
    }

    return {
      bookingRef,
      driverArrivalNotifiedAt: notifiedAt,
      smsEnabled,
      smsTargetPhone,
      estimatedArrival: "10–15 minutes (simulated)",
      channelLabel,
      vehicle,
      message: smsEnabled
        ? `In-app notification and simulated SMS sent to ${smsTargetPhone} (${vehicle.colour} ${vehicle.make} ${vehicle.model}, ${vehicle.registrationNumber}).`
        : `In-app driver arrival notification sent (${vehicle.colour} ${vehicle.make} ${vehicle.model}, ${vehicle.registrationNumber}; SMS not selected).`,
    };
  } catch (err) {
    await conn.rollback().catch(() => undefined);
    throw err;
  } finally {
    conn.release();
  }
}




export interface StaffManagedBooking {
  id: number;
  bookingRef: string;
  customerId: number;
  customerName: string;
  customerEmail: string;
  customerPhone: string | null;
  bookingChannel: "ONLINE" | "TELEPHONE" | "IN_PERSON";
  paymentCollectionMode: "ONLINE" | "COUNTER_CASH" | "COUNTER_CARD" | "PAY_DRIVER";
  serviceName: string;
  pickupLocation: string;
  destination: string;
  journeyDateTime: string;
  passengerCount: number;
  vehicleSize: string;
  status: "SAVED" | "PAID";
  journeyStatus: "CONFIRMED" | "CANCELLED" | "COMPLETED";
  farePence: number;
  paymentRef: string | null;
  paidAt: string | null;
  holdExpiresAt: string | null;
  completedAt: string | null;
  vehicleRegistration: string | null;
  vehicleMake: string | null;
  vehicleModel: string | null;
  vehicleColour: string | null;
  driverName: string | null;
  notificationMethod: "EMAIL" | "SMS" | null;
  smsArrivalStatus: "SCHEDULED_SIMULATED" | "NOT_SELECTED" | null;
  driverArrivalNotifiedAt: string | null;
}

const SELECT_MANAGED_BOOKING = `
  SELECT b.id, b.booking_ref, b.customer_id, b.booking_channel, b.payment_collection_mode,
         b.service_name, b.pickup_location, b.destination, b.journey_datetime,
         b.passenger_count, b.vehicle_size, b.status, b.journey_status,
         b.fare_pence, b.payment_ref, b.paid_at, b.hold_expires_at, b.completed_at,
         b.notification_method, b.sms_arrival_status, b.driver_arrival_notified_at,
         c.full_name AS customer_name, c.email AS customer_email, c.phone AS customer_phone,
         v.registration_number AS vehicle_reg, v.make AS vehicle_make,
         v.model AS vehicle_model, v.colour AS vehicle_colour,
         d.full_name AS driver_name
  FROM bookings b
  JOIN customers c ON c.id = b.customer_id
  LEFT JOIN vehicles v ON v.id = b.assigned_vehicle_id
  LEFT JOIN drivers d ON d.id = b.assigned_driver_id
`;

function toManagedBooking(r: RowDataPacket): StaffManagedBooking {
  const channel = (r.booking_channel as "ONLINE" | "TELEPHONE" | "IN_PERSON" | null) ?? "ONLINE";
  const computedFare = quoteFare(String(r.vehicle_size), { applyOnlineDiscount: channel === "ONLINE" });
  const farePence = r.fare_pence != null ? Number(r.fare_pence) : (computedFare?.totalPence ?? 0);
  return {
    id: Number(r.id),
    bookingRef: String(r.booking_ref),
    customerId: Number(r.customer_id),
    customerName: String(r.customer_name),
    customerEmail: String(r.customer_email),
    customerPhone: r.customer_phone ? String(r.customer_phone) : null,
    bookingChannel: channel,
    paymentCollectionMode:
      (r.payment_collection_mode as "ONLINE" | "COUNTER_CASH" | "COUNTER_CARD" | "PAY_DRIVER" | null) ?? "ONLINE",
    serviceName: String(r.service_name),
    pickupLocation: String(r.pickup_location),
    destination: String(r.destination),
    journeyDateTime: (r.journey_datetime as Date).toISOString(),
    passengerCount: Number(r.passenger_count),
    vehicleSize: String(r.vehicle_size),
    status: r.status as "SAVED" | "PAID",
    journeyStatus: (r.journey_status as "CONFIRMED" | "CANCELLED" | "COMPLETED" | null) ?? "CONFIRMED",
    farePence,
    paymentRef: r.payment_ref ? String(r.payment_ref) : null,
    paidAt: r.paid_at ? (r.paid_at as Date).toISOString() : null,
    holdExpiresAt: r.hold_expires_at ? (r.hold_expires_at as Date).toISOString() : null,
    completedAt: r.completed_at ? (r.completed_at as Date).toISOString() : null,
    vehicleRegistration: r.vehicle_reg ? String(r.vehicle_reg) : null,
    vehicleMake: r.vehicle_make ? String(r.vehicle_make) : null,
    vehicleModel: r.vehicle_model ? String(r.vehicle_model) : null,
    vehicleColour: r.vehicle_colour ? String(r.vehicle_colour) : null,
    driverName: r.driver_name ? String(r.driver_name) : null,
    notificationMethod: (r.notification_method as "EMAIL" | "SMS" | null) ?? null,
    smsArrivalStatus: (r.sms_arrival_status as "SCHEDULED_SIMULATED" | "NOT_SELECTED" | null) ?? null,
    driverArrivalNotifiedAt: r.driver_arrival_notified_at ? (r.driver_arrival_notified_at as Date).toISOString() : null,
  };
}

export async function listStaffBookings(filters?: {
  q?: string;
  channel?: string;
  status?: string;
  journeyStatus?: string;
}): Promise<StaffManagedBooking[]> {
  await ensureBookingPaymentColumns();
  const where: string[] = [];
  const params: Array<string> = [];

  const q = filters?.q?.trim();
  if (q) {
    const like = `%${q}%`;
    where.push("(b.booking_ref LIKE ? OR c.full_name LIKE ? OR b.pickup_location LIKE ? OR b.destination LIKE ?)");
    params.push(like, like, like, like);
  }
  const channel = filters?.channel?.trim().toUpperCase();
  if (channel === "ONLINE" || channel === "TELEPHONE" || channel === "IN_PERSON") {
    where.push("b.booking_channel = ?");
    params.push(channel);
  }
  const status = filters?.status?.trim().toUpperCase();
  if (status === "SAVED" || status === "PAID") {
    where.push("b.status = ?");
    params.push(status);
  }
  const journeyStatus = filters?.journeyStatus?.trim().toUpperCase();
  if (journeyStatus === "CONFIRMED" || journeyStatus === "CANCELLED" || journeyStatus === "COMPLETED") {
    where.push("b.journey_status = ?");
    params.push(journeyStatus);
  }

  const sql = `${SELECT_MANAGED_BOOKING} ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY b.journey_datetime DESC, b.id DESC`;
  const [rows] = await pool.execute<RowDataPacket[]>(sql, params);
  return rows.map(toManagedBooking);
}

export async function getStaffBookingByRef(bookingRefRaw: string): Promise<StaffManagedBooking> {
  const bookingRef = bookingRefRaw.trim().toUpperCase();
  if (!bookingRef) throw validationError({ bookingRef: "Booking reference is required." });
  await ensureBookingPaymentColumns();
  const [rows] = await pool.execute<RowDataPacket[]>(
    `${SELECT_MANAGED_BOOKING} WHERE b.booking_ref = ? LIMIT 1`,
    [bookingRef],
  );
  if (rows.length === 0) {
    throw new AppError("NOT_FOUND", "Booking not found.");
  }
  return toManagedBooking(rows[0]);
}
