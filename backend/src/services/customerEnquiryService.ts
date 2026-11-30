// Customer side: own bookings, sending an enquiry, listing own enquiries.
// A customer can only ever read or reference their own bookings and enquiries.
import { randomInt, randomUUID } from "node:crypto";
import type { Connection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { pool } from "../db.js";
import { AppError, validationError } from "../errors.js";
import { ENQUIRY_MESSAGES, validateEnquiry, type EnquiryForm } from "../../../app/src/validation/enquiryValidation";
import { enquiryCode } from "../validation/reply.js";
import { londonToUtc, resolveJourneyRoute, VEHICLES, type AmendBookingBody, type CreateBookingBody } from "../validation/bookings.js";
import { quoteFare, type FareQuote, type PricingModel } from "../../../app/src/data/pricing";
import { ensureJourneyReviewsTable } from "./reviewService.js";
import { validateEnquiryContact } from "../../../app/src/validation/enquiryValidation";
import {
  isCardPaymentMethod,
  maskCardLast4,
  normalizePhone,
  PAYMENT_METHOD_LABELS,
  stripCardDigits,
  validateCardDetails,
  type PaymentMethod,
} from "../../../app/src/validation/checkoutValidation";
import {
  ensureBookingPaymentColumns,
  getCheckoutBooking,
  type BookingSettlement,
  type CheckoutBooking,
} from "./checkoutService.js";

export { londonToUtc };

const ALLOCATION_WINDOW_MINUTES = 60;
export const RESERVATION_HOLD_MINUTES = 15;

// Databases created before SCRUM-95 (e.g. production) get the enquiry contact columns on first use.
let enquiryColumnsReady: Promise<unknown> | null = null;
export const ensureEnquiryContactColumns = () =>
  (enquiryColumnsReady ??= (async () => {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'enquiries' AND COLUMN_NAME = 'category'",
    );
    if (Number(rows[0].n) === 0) {
      await pool.query(`ALTER TABLE enquiries
        ADD COLUMN contact_name VARCHAR(100) NULL,
        ADD COLUMN contact_email VARCHAR(254) NULL,
        ADD COLUMN contact_phone VARCHAR(30) NULL,
        ADD COLUMN category VARCHAR(80) NULL,
        ADD COLUMN trip_snapshot JSON NULL`);
    }
  })().catch((err) => {
    enquiryColumnsReady = null;
    throw err;
  }));

export const AMENDMENT_CUTOFF_HOURS = 24;
export const AMENDMENT_CUTOFF_MS = AMENDMENT_CUTOFF_HOURS * 60 * 60_000;

export function getAmendmentEligibility(
  journeyDateTime: Date,
  journeyStatus: "CONFIRMED" | "CANCELLED" | "COMPLETED" = "CONFIRMED",
  now: Date = new Date(),
): { canAmend: boolean; reason: string | null } {
  if (journeyStatus !== "CONFIRMED") {
    return { canAmend: false, reason: `Bookings with status ${journeyStatus} cannot be amended.` };
  }
  if (journeyDateTime.getTime() - now.getTime() < AMENDMENT_CUTOFF_MS) {
    return {
      canAmend: false,
      reason: `Amendments are only permitted at least ${AMENDMENT_CUTOFF_HOURS} hours before the journey.`,
    };
  }
  return { canAmend: true, reason: null };
}

export interface Booking {
  id: number;
  bookingRef: string;
  serviceName: string;
  pickupLocation: string;
  destination: string;
  journeyDateTime: Date;
  passengerCount: number;
  vehicleSize: string;
  status?: "SAVED" | "PAID";
  journeyStatus?: "CONFIRMED" | "CANCELLED" | "COMPLETED";
  bookingChannel?: "ONLINE" | "TELEPHONE" | "IN_PERSON";
  holdExpiresAt?: Date | null;
  fare?: FareQuote | null;
  paymentRef?: string | null;
  canAmend?: boolean;
  amendmentBlockReason?: string | null;
  hasReview?: boolean;
  estimatedDistanceMiles?: number | null;
  estimatedDurationMinutes?: number | null;
  pricingModel?: PricingModel;
}

interface BookingRow extends RowDataPacket {
  id: number;
  booking_ref: string;
  service_name: string;
  pickup_location: string;
  destination: string;
  journey_datetime: Date;
  passenger_count: number;
  vehicle_size: string;
  status?: "SAVED" | "PAID";
  journey_status?: "CONFIRMED" | "CANCELLED" | "COMPLETED";
  booking_channel?: "ONLINE" | "TELEPHONE" | "IN_PERSON";
  hold_expires_at?: Date | null;
  fare_pence?: number | null;
  discount_pence?: number | null;
  voucher_code?: string | null;
  voucher_discount_pence?: number | null;
  estimated_distance_miles?: number | string | null;
  estimated_duration_minutes?: number | null;
  pricing_model?: PricingModel | null;
  pricing_snapshot_json?: string | null;
  payment_ref?: string | null;
  review_id?: number | null;
}

export const toBooking = (r: BookingRow): Booking => {
  const status = r.status ?? "SAVED";
  const journeyStatus = r.journey_status ?? "CONFIRMED";
  const bookingChannel = r.booking_channel ?? "ONLINE";
  const pricingModel: PricingModel = r.pricing_model ?? "FLAT_V1";
  const distanceMiles = r.estimated_distance_miles != null ? Number(r.estimated_distance_miles) : null;
  const voucherDisc = r.voucher_discount_pence ?? 0;
  let snap: Partial<FareQuote> | null = null;
  if (r.pricing_snapshot_json) {
    try {
      snap = JSON.parse(r.pricing_snapshot_json) as Partial<FareQuote>;
    } catch {
      snap = null;
    }
  }
  const fare =
    status === "PAID" && r.fare_pence != null && r.discount_pence != null
      ? {
          pricingModel,
          distanceMiles,
          baseFarePence: snap?.baseFarePence ?? r.fare_pence + r.discount_pence + voucherDisc,
          distanceChargePence: snap?.distanceChargePence ?? 0,
          minimumFareAdjustmentPence: snap?.minimumFareAdjustmentPence ?? 0,
          basePence: r.fare_pence + r.discount_pence + voucherDisc,
          discountPence: r.discount_pence,
          voucherCode: r.voucher_code ?? null,
          voucherDiscountPence: voucherDisc,
          totalPence: r.fare_pence,
        }
      : quoteFare(r.vehicle_size, {
          applyOnlineDiscount: bookingChannel === "ONLINE",
          voucherCode: r.voucher_code ?? null,
          pricingModel,
          distanceMiles,
        });
  const elig = getAmendmentEligibility(r.journey_datetime, journeyStatus);
  return {
    id: r.id,
    bookingRef: r.booking_ref,
    serviceName: r.service_name,
    pickupLocation: r.pickup_location,
    destination: r.destination,
    journeyDateTime: r.journey_datetime,
    passengerCount: r.passenger_count,
    vehicleSize: r.vehicle_size,
    status,
    journeyStatus,
    bookingChannel,
    holdExpiresAt: status === "PAID" ? null : (r.hold_expires_at ?? null),
    fare,
    paymentRef: r.payment_ref ?? null,
    canAmend: elig.canAmend,
    amendmentBlockReason: elig.reason,
    hasReview: r.review_id != null,
    estimatedDistanceMiles: distanceMiles,
    estimatedDurationMinutes: r.estimated_duration_minutes ?? null,
    pricingModel,
  };
};

export async function releaseExpiredHolds(conn: Connection, now: Date = new Date()): Promise<void> {
  await conn.execute(
    `UPDATE bookings
     SET assigned_vehicle_id = NULL, assigned_driver_id = NULL
     WHERE status = 'SAVED'
       AND hold_expires_at IS NOT NULL
       AND hold_expires_at <= ?
       AND (assigned_vehicle_id IS NOT NULL OR assigned_driver_id IS NOT NULL)`,
    [now],
  );
}

export async function listCustomerBookings(customerId: number): Promise<Booking[]> {
  await ensureBookingPaymentColumns();
  await ensureJourneyReviewsTable();
  const [rows] = await pool.execute<BookingRow[]>(
    `SELECT b.id, b.booking_ref, b.service_name, b.pickup_location, b.destination, b.journey_datetime,
            b.passenger_count, b.vehicle_size, b.status, b.journey_status, b.booking_channel, b.hold_expires_at,
            b.fare_pence, b.discount_pence, b.voucher_code, b.voucher_discount_pence,
            b.estimated_distance_miles, b.estimated_duration_minutes, b.pricing_model, b.pricing_snapshot_json,
            b.payment_ref, jr.id AS review_id
     FROM bookings b
     LEFT JOIN journey_reviews jr ON jr.booking_id = b.id
     WHERE b.customer_id = ?
     ORDER BY b.journey_datetime ASC`,
    [customerId],
  );
  return rows.map(toBooking);
}

// Saves the trip the customer just checked after revalidating availability inside a transaction.
// Saving the same non-cancelled trip again returns the existing one if active, or re-acquires a new 15-min hold if expired.
export async function createCustomerBooking(
  customerId: number,
  b: CreateBookingBody,
  now: Date = new Date(),
): Promise<{ booking: Booking; created: boolean }> {
  await ensureBookingPaymentColumns();
  const at = londonToUtc(b.journeyDate, b.journeyTime);
  if (Number.isNaN(at.getTime())) {
    throw validationError({ journeyDate: "Invalid value." });
  }
  const route = resolveJourneyRoute({
    pickupLocation: b.pickupLocation,
    destination: b.destination,
    pickupLat: b.pickupLat,
    pickupLng: b.pickupLng,
    destinationLat: b.destinationLat,
    destinationLng: b.destinationLng,
  });
  const endAt = new Date(at.getTime() + ALLOCATION_WINDOW_MINUTES * 60_000);
  const holdExpiresAt = new Date(now.getTime() + RESERVATION_HOLD_MINUTES * 60_000);
  const vehicleLabel = VEHICLES[b.vehicleSize].label;
  const initialFare = quoteFare(vehicleLabel, {
    applyOnlineDiscount: true,
    pricingModel: "DISTANCE_V2",
    distanceMiles: route.estimatedDistanceMiles,
  })!;
  const snapshotJson = JSON.stringify(initialFare);
  const values = [customerId, b.serviceName, b.pickupLocation, b.destination, at, b.passengerCount, vehicleLabel];
  const select = `SELECT id, booking_ref, service_name, pickup_location, destination, journey_datetime,
            passenger_count, vehicle_size, status, journey_status, booking_channel, hold_expires_at,
            fare_pence, discount_pence, voucher_code, voucher_discount_pence,
            estimated_distance_miles, estimated_duration_minutes, pricing_model, pricing_snapshot_json, payment_ref
     FROM bookings WHERE customer_id = ? AND journey_status <> 'CANCELLED'
       AND service_name = ? AND pickup_location = ? AND destination = ?
       AND journey_datetime = ? AND passenger_count = ? AND vehicle_size = ? LIMIT 1 FOR UPDATE`;

  const conn = await pool.getConnection();
  try {
    for (let txAttempt = 0; txAttempt < 3; txAttempt++) {
      try {
        await conn.beginTransaction();

        // Lock candidate active vehicles & drivers FIRST in deterministic ID order so concurrent
        // requests serialize before taking any gap locks on bookings (prevents InnoDB deadlocks).
        const [candidateVehicles] = await conn.execute<RowDataPacket[]>(
          `SELECT id FROM vehicles
           WHERE status = 'ACTIVE' AND vehicle_category = ? AND passenger_capacity >= ?
           ORDER BY id ASC FOR UPDATE`,
          [b.vehicleSize, b.passengerCount],
        );
        const [candidateDrivers] = await conn.execute<RowDataPacket[]>(
          `SELECT id FROM drivers WHERE status = 'ACTIVE' ORDER BY id ASC FOR UPDATE`,
        );

        await releaseExpiredHolds(conn, now);

        const [existing] = await conn.execute<BookingRow[]>(select, values);
        const existingRow = existing[0];
        const existingExpired =
          existingRow !== undefined &&
          (existingRow.status ?? "SAVED") === "SAVED" &&
          existingRow.hold_expires_at != null &&
          existingRow.hold_expires_at.getTime() <= now.getTime();

        if (existingRow && !existingExpired) {
          await conn.commit();
          return { booking: toBooking(existingRow), created: false };
        }

        const [overlapRows] = await conn.execute<RowDataPacket[]>(
          `SELECT assigned_vehicle_id, assigned_driver_id
           FROM bookings
           WHERE journey_status <> 'CANCELLED'
             AND id <> ?
             AND (assigned_vehicle_id IS NOT NULL OR assigned_driver_id IS NOT NULL)
             AND (status = 'PAID' OR hold_expires_at IS NULL OR hold_expires_at > ?)
             AND journey_datetime < ?
             AND DATE_ADD(journey_datetime, INTERVAL ? MINUTE) > ?
           FOR UPDATE`,
          [existingRow ? existingRow.id : 0, now, endAt, ALLOCATION_WINDOW_MINUTES, at],
        );

        const busyVehicles = new Set<number>();
        const busyDrivers = new Set<number>();
        for (const row of overlapRows) {
          if (row.assigned_vehicle_id !== null) busyVehicles.add(Number(row.assigned_vehicle_id));
          if (row.assigned_driver_id !== null) busyDrivers.add(Number(row.assigned_driver_id));
        }

        const chosenVehicle = candidateVehicles.find((v) => !busyVehicles.has(Number(v.id)));
        const chosenDriver = candidateDrivers.find((d) => !busyDrivers.has(Number(d.id)));
        if (!chosenVehicle || !chosenDriver) {
          await conn.rollback();
          throw new AppError("CONFLICT", "No suitable vehicle and driver are available for the selected date and time.");
        }

        if (existingRow && existingExpired) {
          await conn.execute(
            `UPDATE bookings
             SET assigned_vehicle_id = ?, assigned_driver_id = ?, hold_expires_at = ?
             WHERE id = ? AND status = 'SAVED'`,
            [Number(chosenVehicle.id), Number(chosenDriver.id), holdExpiresAt, existingRow.id],
          );
          const [refreshed] = await conn.execute<BookingRow[]>(
            `SELECT id, booking_ref, service_name, pickup_location, destination, journey_datetime,
                    passenger_count, vehicle_size, status, journey_status, hold_expires_at, fare_pence, discount_pence, payment_ref
             FROM bookings WHERE id = ?`,
            [existingRow.id],
          );
          await conn.commit();
          return { booking: toBooking(refreshed[0]), created: false };
        }

        for (let attempt = 0; attempt < 5; attempt++) {
          const ref = `PHC-${randomInt(10000, 100000)}`;
          try {
            const [r] = await conn.execute<ResultSetHeader>(
              `INSERT INTO bookings
                 (booking_ref, customer_id, service_name, pickup_location, destination,
                  pickup_lat, pickup_lng, destination_lat, destination_lng,
                  estimated_distance_miles, estimated_duration_minutes,
                  journey_datetime, passenger_count, vehicle_size, status, journey_status,
                  fare_pence, original_fare_pence, discount_pence, pricing_model, pricing_snapshot_json,
                  assigned_vehicle_id, assigned_driver_id, hold_expires_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SAVED', 'CONFIRMED', ?, ?, ?, 'DISTANCE_V2', ?, ?, ?, ?)`,
              [
                ref,
                customerId,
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
                initialFare.totalPence,
                initialFare.totalPence,
                initialFare.discountPence,
                snapshotJson,
                Number(chosenVehicle.id),
                Number(chosenDriver.id),
                holdExpiresAt,
              ],
            );
            const [rows] = await conn.execute<BookingRow[]>(
              `SELECT id, booking_ref, service_name, pickup_location, destination, journey_datetime,
                      passenger_count, vehicle_size, status, journey_status, booking_channel, hold_expires_at,
                      fare_pence, discount_pence, voucher_code, voucher_discount_pence,
                      estimated_distance_miles, estimated_duration_minutes, pricing_model, pricing_snapshot_json, payment_ref
               FROM bookings WHERE id = ?`,
              [r.insertId],
            );
            await conn.commit();
            return { booking: toBooking(rows[0]), created: true };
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
    throw new Error("Could not complete booking transaction.");
  } finally {
    conn.release();
  }
}

/**
 * Explicit hold revalidation for an expired SAVED booking (DEC-01).
 * Re-acquires a 15-minute hold in place without creating duplicate booking records.
 */
export async function recheckCustomerBookingHold(
  customerId: number,
  ref: string,
  now: Date = new Date(),
): Promise<{ booking: CheckoutBooking }> {
  await ensureBookingPaymentColumns();
  const holdExpiresAt = new Date(now.getTime() + RESERVATION_HOLD_MINUTES * 60_000);

  const conn = await pool.getConnection();
  try {
    for (let txAttempt = 0; txAttempt < 3; txAttempt++) {
      try {
        await conn.beginTransaction();

        const [currentRows] = await conn.execute<BookingRow[]>(
          `SELECT id, booking_ref, service_name, pickup_location, destination, journey_datetime,
                  passenger_count, vehicle_size, status, journey_status, hold_expires_at
           FROM bookings
           WHERE booking_ref = ? AND customer_id = ?
           LIMIT 1 FOR UPDATE`,
          [ref, customerId],
        );
        if (currentRows.length === 0) {
          await conn.rollback();
          throw new AppError("NOT_FOUND", "Booking not found.");
        }
        const current = currentRows[0];
        if (current.status === "PAID") {
          await conn.commit();
          return { booking: await getCheckoutBooking(customerId, ref, now) };
        }
        if (current.journey_status === "CANCELLED") {
          await conn.rollback();
          throw new AppError("CONFLICT", "Cancelled bookings cannot acquire a reservation hold.");
        }
        if (current.hold_expires_at && current.hold_expires_at.getTime() > now.getTime()) {
          await conn.commit();
          return { booking: await getCheckoutBooking(customerId, ref, now) };
        }

        const vehicleKey = current.vehicle_size.toLowerCase().includes("seven") ? "seven-seater" : "standard";
        const [candidateVehicles] = await conn.execute<RowDataPacket[]>(
          `SELECT id FROM vehicles
           WHERE status = 'ACTIVE' AND vehicle_category = ? AND passenger_capacity >= ?
           ORDER BY id ASC FOR UPDATE`,
          [vehicleKey, current.passenger_count],
        );
        const [candidateDrivers] = await conn.execute<RowDataPacket[]>(
          `SELECT id FROM drivers WHERE status = 'ACTIVE' ORDER BY id ASC FOR UPDATE`,
        );

        await releaseExpiredHolds(conn, now);

        const startAt = current.journey_datetime;
        const endAt = new Date(startAt.getTime() + ALLOCATION_WINDOW_MINUTES * 60_000);
        const [overlapRows] = await conn.execute<RowDataPacket[]>(
          `SELECT assigned_vehicle_id, assigned_driver_id
           FROM bookings
           WHERE journey_status <> 'CANCELLED'
             AND id <> ?
             AND (assigned_vehicle_id IS NOT NULL OR assigned_driver_id IS NOT NULL)
             AND (status = 'PAID' OR hold_expires_at IS NULL OR hold_expires_at > ?)
             AND journey_datetime < ?
             AND DATE_ADD(journey_datetime, INTERVAL ? MINUTE) > ?
           FOR UPDATE`,
          [current.id, now, endAt, ALLOCATION_WINDOW_MINUTES, startAt],
        );

        const busyVehicles = new Set<number>();
        const busyDrivers = new Set<number>();
        for (const row of overlapRows) {
          if (row.assigned_vehicle_id !== null) busyVehicles.add(Number(row.assigned_vehicle_id));
          if (row.assigned_driver_id !== null) busyDrivers.add(Number(row.assigned_driver_id));
        }

        const chosenVehicle = candidateVehicles.find((v) => !busyVehicles.has(Number(v.id)));
        const chosenDriver = candidateDrivers.find((d) => !busyDrivers.has(Number(d.id)));
        if (!chosenVehicle || !chosenDriver) {
          await conn.rollback();
          throw new AppError("CONFLICT", "No suitable vehicle and driver are currently available for this journey slot.");
        }

        await conn.execute(
          `UPDATE bookings
           SET assigned_vehicle_id = ?, assigned_driver_id = ?, hold_expires_at = ?
           WHERE id = ? AND status = 'SAVED'`,
          [Number(chosenVehicle.id), Number(chosenDriver.id), holdExpiresAt, current.id],
        );

        await conn.commit();
        return { booking: await getCheckoutBooking(customerId, ref, now) };
      } catch (err) {
        await conn.rollback().catch(() => undefined);
        if ((err as { code?: string }).code === "ER_LOCK_DEADLOCK" && txAttempt < 2) continue;
        throw err;
      }
    }
    throw new Error("Could not recheck reservation hold.");
  } finally {
    conn.release();
  }
}

export interface AmendBookingResult {
  booking: Booking;
  revisedFare: FareQuote;
  fareDeltaPence: number;
  settlement: BookingSettlement | null;
}

/**
 * Amends an eligible customer booking in place (SCRUM-24 & DEC-02).
 * Preserves booking_ref and historical payment records, enforces >= 24h cutoff,
 * revalidates fleet/driver availability excluding this booking's own allocation,
 * and handles simulated additional payment or simulated refund settlement for PAID bookings.
 */
export async function amendCustomerBooking(
  customerId: number,
  ref: string,
  b: AmendBookingBody,
  now: Date = new Date(),
): Promise<AmendBookingResult> {
  await ensureBookingPaymentColumns();
  const newAt = londonToUtc(b.journeyDate, b.journeyTime);
  if (Number.isNaN(newAt.getTime())) {
    throw validationError({ journeyDate: "Invalid calendar date." });
  }
  const newEndAt = new Date(newAt.getTime() + ALLOCATION_WINDOW_MINUTES * 60_000);
  const newVehicleLabel = VEHICLES[b.vehicleSize].label;

  if (b.settlement && isCardPaymentMethod(b.settlement.paymentMethod)) {
    const cardErrors = validateCardDetails(b.settlement.paymentMethod, {
      cardholderName: b.settlement.cardholderName,
      cardNumber: b.settlement.cardNumber,
      expiry: b.settlement.expiry,
      cvv: b.settlement.cvv,
      billingPostcode: b.settlement.billingPostcode,
    });
    const firstErr = Object.values(cardErrors)[0];
    if (firstErr) throw validationError(cardErrors, firstErr);
  }

  const conn = await pool.getConnection();
  try {
    for (let txAttempt = 0; txAttempt < 3; txAttempt++) {
      try {
        await conn.beginTransaction();

        // Lock active vehicles & drivers first in deterministic ID order to prevent deadlocks with createCustomerBooking.
        const [candidateVehicles] = await conn.execute<RowDataPacket[]>(
          `SELECT id FROM vehicles
           WHERE status = 'ACTIVE' AND vehicle_category = ? AND passenger_capacity >= ?
           ORDER BY id ASC FOR UPDATE`,
          [b.vehicleSize, b.passengerCount],
        );
        const [candidateDrivers] = await conn.execute<RowDataPacket[]>(
          `SELECT id FROM drivers WHERE status = 'ACTIVE' ORDER BY id ASC FOR UPDATE`,
        );

        await releaseExpiredHolds(conn, now);

        const [currentRows] = await conn.execute<
          (BookingRow & {
            assigned_vehicle_id: number | null;
            assigned_driver_id: number | null;
            payment_method: string | null;
            payment_card_last4: string | null;
            pickup_lat: number | string | null;
            pickup_lng: number | string | null;
            destination_lat: number | string | null;
            destination_lng: number | string | null;
          })[]
        >(
          `SELECT id, booking_ref, service_name, pickup_location, destination, journey_datetime,
                  pickup_lat, pickup_lng, destination_lat, destination_lng,
                  estimated_distance_miles, estimated_duration_minutes, pricing_model, pricing_snapshot_json,
                  passenger_count, vehicle_size, status, journey_status, booking_channel, hold_expires_at,
                  fare_pence, discount_pence, voucher_code, voucher_discount_pence,
                  payment_ref, payment_method, payment_card_last4,
                  assigned_vehicle_id, assigned_driver_id
           FROM bookings
           WHERE booking_ref = ? AND customer_id = ?
           LIMIT 1 FOR UPDATE`,
          [ref, customerId],
        );

        if (currentRows.length === 0) {
          await conn.rollback();
          throw new AppError("NOT_FOUND", "Booking not found.");
        }

        const current = currentRows[0];
        const pricingModel: PricingModel = current.pricing_model ?? "FLAT_V1";
        let resolvedRoute: ReturnType<typeof resolveJourneyRoute> | null = null;
        if (pricingModel === "DISTANCE_V2") {
          const samePickup = current.pickup_location.trim() === b.pickupLocation.trim();
          const sameDest = current.destination.trim() === b.destination.trim();
          resolvedRoute = resolveJourneyRoute({
            pickupLocation: b.pickupLocation,
            destination: b.destination,
            pickupLat: b.pickupLat ?? (samePickup && current.pickup_lat != null ? Number(current.pickup_lat) : null),
            pickupLng: b.pickupLng ?? (samePickup && current.pickup_lng != null ? Number(current.pickup_lng) : null),
            destinationLat: b.destinationLat ?? (sameDest && current.destination_lat != null ? Number(current.destination_lat) : null),
            destinationLng: b.destinationLng ?? (sameDest && current.destination_lng != null ? Number(current.destination_lng) : null),
          });
        }
        const channelRevisedFare = quoteFare(newVehicleLabel, {
          applyOnlineDiscount: (current.booking_channel ?? "ONLINE") === "ONLINE",
          voucherCode: current.voucher_code ?? null,
          pricingModel,
          distanceMiles:
            resolvedRoute?.estimatedDistanceMiles ??
            (current.estimated_distance_miles != null ? Number(current.estimated_distance_miles) : null),
        })!;

        // Idempotency check for duplicate settlement requests
        if (b.idempotencyKey) {
          const [existingSettlement] = await conn.execute<RowDataPacket[]>(
            `SELECT id, settlement_ref, tx_type, status, amount_pence, payment_method, card_last4,
                    previous_fare_pence, revised_fare_pence, created_at
             FROM booking_settlements
             WHERE booking_id = ? AND idempotency_key = ? AND status = 'SUCCEEDED'
             LIMIT 1`,
            [current.id, b.idempotencyKey],
          );
          if (existingSettlement.length > 0) {
            const s = existingSettlement[0];
            await conn.commit();
            return {
              booking: toBooking(current),
              revisedFare: channelRevisedFare,
              fareDeltaPence: 0,
              settlement: {
                id: Number(s.id),
                settlementRef: String(s.settlement_ref),
                txType: s.tx_type as "ADDITIONAL_PAYMENT" | "SIMULATED_REFUND",
                status: "SUCCEEDED",
                amountPence: Number(s.amount_pence),
                paymentMethod: (s.payment_method as PaymentMethod | null) ?? null,
                cardLast4: (s.card_last4 as string | null) ?? null,
                previousFarePence: Number(s.previous_fare_pence),
                revisedFarePence: Number(s.revised_fare_pence),
                createdAt: s.created_at as Date,
              },
            };
          }
        }

        const eligibility = getAmendmentEligibility(current.journey_datetime, current.journey_status ?? "CONFIRMED", now);
        if (!eligibility.canAmend) {
          await conn.rollback();
          throw new AppError("CONFLICT", eligibility.reason!);
        }

        // Exclude this booking's own id and expired SAVED holds from overlap checks.
        const [overlapRows] = await conn.execute<RowDataPacket[]>(
          `SELECT assigned_vehicle_id, assigned_driver_id
           FROM bookings
           WHERE journey_status <> 'CANCELLED'
             AND id <> ?
             AND (assigned_vehicle_id IS NOT NULL OR assigned_driver_id IS NOT NULL)
             AND (status = 'PAID' OR hold_expires_at IS NULL OR hold_expires_at > ?)
             AND journey_datetime < ?
             AND DATE_ADD(journey_datetime, INTERVAL ? MINUTE) > ?
           FOR UPDATE`,
          [current.id, now, newEndAt, ALLOCATION_WINDOW_MINUTES, newAt],
        );

        const busyVehicles = new Set<number>();
        const busyDrivers = new Set<number>();
        for (const row of overlapRows) {
          if (row.assigned_vehicle_id !== null) busyVehicles.add(Number(row.assigned_vehicle_id));
          if (row.assigned_driver_id !== null) busyDrivers.add(Number(row.assigned_driver_id));
        }

        const freeVehicles = candidateVehicles.map((v) => Number(v.id)).filter((id) => !busyVehicles.has(id));
        const freeDrivers = candidateDrivers.map((d) => Number(d.id)).filter((id) => !busyDrivers.has(id));

        const chosenVehicleId =
          current.assigned_vehicle_id !== null && freeVehicles.includes(Number(current.assigned_vehicle_id))
            ? Number(current.assigned_vehicle_id)
            : freeVehicles[0];
        const chosenDriverId =
          current.assigned_driver_id !== null && freeDrivers.includes(Number(current.assigned_driver_id))
            ? Number(current.assigned_driver_id)
            : freeDrivers[0];

        if (!chosenVehicleId || !chosenDriverId) {
          await conn.rollback();
          throw new AppError("CONFLICT", "No suitable vehicle and driver are available for the requested amendment.");
        }

        const arrivalDetailsChanged =
          current.pickup_location.trim() !== b.pickupLocation.trim() ||
          current.destination.trim() !== b.destination.trim() ||
          new Date(current.journey_datetime).getTime() !== newAt.getTime() ||
          Number(current.assigned_vehicle_id ?? 0) !== chosenVehicleId ||
          Number(current.assigned_driver_id ?? 0) !== chosenDriverId;

        const currentTotalPence =
          current.status === "PAID" && current.fare_pence != null
            ? current.fare_pence
            : (quoteFare(current.vehicle_size, {
                applyOnlineDiscount: (current.booking_channel ?? "ONLINE") === "ONLINE",
                voucherCode: current.voucher_code ?? null,
                pricingModel,
                distanceMiles: current.estimated_distance_miles != null ? Number(current.estimated_distance_miles) : null,
              })?.totalPence ?? channelRevisedFare.totalPence);
        const fareDeltaPence = channelRevisedFare.totalPence - currentTotalPence;
        const revisedSnapshotJson =
          pricingModel === "DISTANCE_V2" ? JSON.stringify(channelRevisedFare) : (current.pricing_snapshot_json ?? null);

        let settlement: BookingSettlement | null = null;
        if (current.status === "PAID" && fareDeltaPence !== 0) {
          const idemKey = b.idempotencyKey ?? randomUUID();
          if (fareDeltaPence > 0) {
            if (!b.settlement) {
              await conn.rollback();
              throw validationError(
                { settlement: "Simulated additional payment details are required for this fare increase." },
                "Simulated additional payment details are required for this fare increase.",
              );
            }
            const digits = stripCardDigits(b.settlement.cardNumber ?? "");
            if (b.settlement.simulateOutcome === "decline") {
              await conn.rollback();
              const methodLabel = PAYMENT_METHOD_LABELS[b.settlement.paymentMethod];
              throw new AppError(
                "PAYMENT_DECLINED",
                `Simulated ${methodLabel} additional payment was declined. Original booking and allocation were preserved.`,
              );
            }
            const cardLast4 = isCardPaymentMethod(b.settlement.paymentMethod) ? maskCardLast4(digits) : null;
            const settlementRef = `SET-${randomInt(10000, 100000)}`;
            const [sRes] = await conn.execute<ResultSetHeader>(
              `INSERT INTO booking_settlements
                 (booking_id, customer_id, settlement_ref, idempotency_key, tx_type, status, amount_pence,
                  payment_method, card_last4, previous_fare_pence, revised_fare_pence, created_at)
               VALUES (?, ?, ?, ?, 'ADDITIONAL_PAYMENT', 'SUCCEEDED', ?, ?, ?, ?, ?, ?)`,
              [
                current.id,
                customerId,
                settlementRef,
                idemKey,
                fareDeltaPence,
                b.settlement.paymentMethod,
                cardLast4,
                currentTotalPence,
                channelRevisedFare.totalPence,
                now,
              ],
            );
            settlement = {
              id: sRes.insertId,
              settlementRef,
              txType: "ADDITIONAL_PAYMENT",
              status: "SUCCEEDED",
              amountPence: fareDeltaPence,
              paymentMethod: b.settlement.paymentMethod,
              cardLast4,
              previousFarePence: currentTotalPence,
              revisedFarePence: channelRevisedFare.totalPence,
              createdAt: now,
            };
          } else {
            const refundPence = Math.abs(fareDeltaPence);
            const settlementRef = `REF-${randomInt(10000, 100000)}`;
            const refundMethod = (current.payment_method as PaymentMethod | null) ?? null;
            const refundLast4 = current.payment_card_last4 ?? null;
            const [sRes] = await conn.execute<ResultSetHeader>(
              `INSERT INTO booking_settlements
                 (booking_id, customer_id, settlement_ref, idempotency_key, tx_type, status, amount_pence,
                  payment_method, card_last4, previous_fare_pence, revised_fare_pence, created_at)
               VALUES (?, ?, ?, ?, 'SIMULATED_REFUND', 'SUCCEEDED', ?, ?, ?, ?, ?, ?)`,
              [
                current.id,
                customerId,
                settlementRef,
                idemKey,
                refundPence,
                refundMethod,
                refundLast4,
                currentTotalPence,
                channelRevisedFare.totalPence,
                now,
              ],
            );
            settlement = {
              id: sRes.insertId,
              settlementRef,
              txType: "SIMULATED_REFUND",
              status: "SUCCEEDED",
              amountPence: refundPence,
              paymentMethod: refundMethod,
              cardLast4: refundLast4,
              previousFarePence: currentTotalPence,
              revisedFarePence: channelRevisedFare.totalPence,
              createdAt: now,
            };
          }

          await conn.execute(
            `UPDATE bookings
             SET pickup_location = ?, destination = ?, journey_datetime = ?,
                 pickup_lat = ?, pickup_lng = ?, destination_lat = ?, destination_lng = ?,
                 estimated_distance_miles = ?, estimated_duration_minutes = ?, pricing_snapshot_json = ?,
                 passenger_count = ?, vehicle_size = ?, assigned_vehicle_id = ?, assigned_driver_id = ?,
                 fare_pence = ?, original_fare_pence = COALESCE(original_fare_pence, ?), discount_pence = ?,
                 voucher_discount_pence = ?,
                 driver_arrival_notified_at = CASE WHEN ? THEN NULL ELSE driver_arrival_notified_at END,
                 driver_arrival_sent_by_staff_id = CASE WHEN ? THEN NULL ELSE driver_arrival_sent_by_staff_id END,
                 driver_arrival_read_at = CASE WHEN ? THEN NULL ELSE driver_arrival_read_at END
             WHERE id = ? AND customer_id = ?`,
            [
              b.pickupLocation,
              b.destination,
              newAt,
              resolvedRoute ? resolvedRoute.pickupLat : (current.pickup_lat ?? null),
              resolvedRoute ? resolvedRoute.pickupLng : (current.pickup_lng ?? null),
              resolvedRoute ? resolvedRoute.destinationLat : (current.destination_lat ?? null),
              resolvedRoute ? resolvedRoute.destinationLng : (current.destination_lng ?? null),
              resolvedRoute ? resolvedRoute.estimatedDistanceMiles : (current.estimated_distance_miles ?? null),
              resolvedRoute ? resolvedRoute.estimatedDurationMinutes : (current.estimated_duration_minutes ?? null),
              revisedSnapshotJson,
              b.passengerCount,
              newVehicleLabel,
              chosenVehicleId,
              chosenDriverId,
              channelRevisedFare.totalPence,
              currentTotalPence,
              channelRevisedFare.discountPence,
              channelRevisedFare.voucherDiscountPence ?? 0,
              arrivalDetailsChanged ? 1 : 0,
              arrivalDetailsChanged ? 1 : 0,
              arrivalDetailsChanged ? 1 : 0,
              current.id,
              customerId,
            ],
          );
        } else {
          await conn.execute(
            `UPDATE bookings
             SET pickup_location = ?, destination = ?, journey_datetime = ?,
                 pickup_lat = ?, pickup_lng = ?, destination_lat = ?, destination_lng = ?,
                 estimated_distance_miles = ?, estimated_duration_minutes = ?, pricing_snapshot_json = ?,
                 fare_pence = CASE WHEN ? = 'DISTANCE_V2' THEN ? ELSE fare_pence END,
                 discount_pence = CASE WHEN ? = 'DISTANCE_V2' THEN ? ELSE discount_pence END,
                 voucher_discount_pence = CASE WHEN ? = 'DISTANCE_V2' THEN ? ELSE voucher_discount_pence END,
                 passenger_count = ?, vehicle_size = ?, assigned_vehicle_id = ?, assigned_driver_id = ?,
                 driver_arrival_notified_at = CASE WHEN ? THEN NULL ELSE driver_arrival_notified_at END,
                 driver_arrival_sent_by_staff_id = CASE WHEN ? THEN NULL ELSE driver_arrival_sent_by_staff_id END,
                 driver_arrival_read_at = CASE WHEN ? THEN NULL ELSE driver_arrival_read_at END
             WHERE id = ? AND customer_id = ?`,
            [
              b.pickupLocation,
              b.destination,
              newAt,
              resolvedRoute ? resolvedRoute.pickupLat : (current.pickup_lat ?? null),
              resolvedRoute ? resolvedRoute.pickupLng : (current.pickup_lng ?? null),
              resolvedRoute ? resolvedRoute.destinationLat : (current.destination_lat ?? null),
              resolvedRoute ? resolvedRoute.destinationLng : (current.destination_lng ?? null),
              resolvedRoute ? resolvedRoute.estimatedDistanceMiles : (current.estimated_distance_miles ?? null),
              resolvedRoute ? resolvedRoute.estimatedDurationMinutes : (current.estimated_duration_minutes ?? null),
              revisedSnapshotJson,
              pricingModel,
              channelRevisedFare.totalPence,
              pricingModel,
              channelRevisedFare.discountPence,
              pricingModel,
              channelRevisedFare.voucherDiscountPence ?? 0,
              b.passengerCount,
              newVehicleLabel,
              chosenVehicleId,
              chosenDriverId,
              arrivalDetailsChanged ? 1 : 0,
              arrivalDetailsChanged ? 1 : 0,
              arrivalDetailsChanged ? 1 : 0,
              current.id,
              customerId,
            ],
          );
        }

        const [updatedRows] = await conn.execute<BookingRow[]>(
          `SELECT id, booking_ref, service_name, pickup_location, destination, journey_datetime,
                  passenger_count, vehicle_size, status, journey_status, booking_channel, hold_expires_at,
                  fare_pence, discount_pence, voucher_code, voucher_discount_pence,
                  estimated_distance_miles, estimated_duration_minutes, pricing_model, pricing_snapshot_json, payment_ref
           FROM bookings WHERE id = ?`,
          [current.id],
        );

        await conn.commit();
        return {
          booking: toBooking(updatedRows[0]),
          revisedFare: channelRevisedFare,
          fareDeltaPence,
          settlement,
        };
      } catch (err) {
        await conn.rollback().catch(() => undefined);
        if ((err as { code?: string }).code === "ER_LOCK_DEADLOCK" && txAttempt < 2) continue;
        throw err;
      }
    }
    throw new Error("Could not complete amendment transaction.");
  } finally {
    conn.release();
  }
}

export async function createEnquiry(customerId: number, form: EnquiryForm) {
  await ensureEnquiryContactColumns();
  const hasContact = form.contactName !== undefined || form.contactEmail !== undefined || form.category !== undefined;
  const errors = { ...validateEnquiry(form), ...(hasContact ? validateEnquiryContact(form) : {}) };
  if (Object.keys(errors).length > 0) throw validationError(errors);

  const type = form.type as "GENERAL" | "TRIP";
  // GENERAL enquiries are never linked to a booking. TRIP ones use the customer's own saved booking, or a planned trip.
  const bookingId = type === "TRIP" && form.bookingId ? form.bookingId : null;
  if (bookingId !== null) {
    const [own] = await pool.execute<RowDataPacket[]>("SELECT 1 FROM bookings WHERE id = ? AND customer_id = ?", [
      bookingId,
      customerId,
    ]);
    if (own.length === 0) throw validationError({ bookingId: ENQUIRY_MESSAGES.bookingRequired });
  }

  const [r] = await pool.execute<ResultSetHeader>(
    `INSERT INTO enquiries (customer_id, type, booking_id, subject, message, contact_name, contact_email, contact_phone, category, trip_snapshot)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      customerId,
      type,
      bookingId,
      form.subject.trim(),
      form.message.trim(),
      form.contactName?.trim() || null,
      form.contactEmail?.trim() || null,
      form.contactPhone?.trim() ? normalizePhone(form.contactPhone) : null,
      form.category?.trim() || null,
      type === "TRIP" && bookingId === null && form.tripSnapshot ? JSON.stringify(form.tripSnapshot) : null,
    ],
  );
  const [rows] = await pool.execute<RowDataPacket[]>("SELECT status, created_at FROM enquiries WHERE id = ?", [r.insertId]);
  return { id: r.insertId, code: enquiryCode(r.insertId), status: rows[0].status as string, createdAt: rows[0].created_at as Date };
}

export async function listCustomerEnquiries(customerId: number) {
  const [rows] = await pool.execute<RowDataPacket[]>(
    "SELECT id, type, subject, status, created_at FROM enquiries WHERE customer_id = ? ORDER BY created_at DESC, id DESC",
    [customerId],
  );
  return rows.map((r) => ({
    id: r.id as number,
    code: enquiryCode(r.id),
    type: r.type as string,
    subject: r.subject as string,
    status: r.status as string,
    createdAt: r.created_at as Date,
  }));
}
