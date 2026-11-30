// Staff customer lookup, verified new-customer creation, and protected account/booking-history queries (SCRUM-106 / SCRUM-27).
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { pool } from "../db.js";
import { AppError, validationError } from "../errors.js";
import { normalizeSearchPhone, validateSearchPhone } from "../validation/customerSearch.js";
import { callerVerificationStore, getVerifiedNewCustomerEntry } from "./callerVerificationService.js";
import { ensureBookingPaymentColumns } from "./checkoutService.js";

export interface CustomerSearchCandidate {
  id: number;
  fullName: string;
  phone: string | null;
  maskedEmail: string;
}

export interface VerifiedCustomerProfile {
  id: number;
  fullName: string;
  email: string;
  phone: string | null;
  homeAddress: string | null;
  cardLast4: string | null;
}

export interface StaffCustomerBooking {
  id: number;
  bookingRef: string;
  serviceName: string;
  pickupLocation: string;
  destination: string;
  journeyDateTime: string;
  vehicleSize: string;
  bookingChannel: "ONLINE" | "TELEPHONE" | "IN_PERSON";
  paymentCollectionMode: "ONLINE" | "COUNTER_CASH" | "COUNTER_CARD" | "PAY_DRIVER";
  status: "SAVED" | "PAID";
  journeyStatus: "CONFIRMED" | "CANCELLED" | "COMPLETED";
  completedAt: string | null;
  notificationMethod: "EMAIL" | "SMS" | null;
  smsArrivalStatus: "SCHEDULED_SIMULATED" | "NOT_SELECTED" | null;
  driverArrivalNotifiedAt: string | null;
}

interface CandidateRow extends RowDataPacket {
  id: number;
  full_name: string;
  phone: string | null;
  email: string;
}

interface ProfileRow extends RowDataPacket {
  id: number;
  full_name: string;
  email: string;
  phone: string | null;
  home_address: string | null;
  card_last4: string | null;
}

interface BookingRow extends RowDataPacket {
  id: number;
  booking_ref: string;
  service_name: string;
  pickup_location: string;
  destination: string;
  journey_datetime: Date;
  vehicle_size: string;
  booking_channel: "ONLINE" | "TELEPHONE" | "IN_PERSON";
  payment_collection_mode: "ONLINE" | "COUNTER_CASH" | "COUNTER_CARD" | "PAY_DRIVER";
  status: "SAVED" | "PAID";
  journey_status: "CONFIRMED" | "CANCELLED" | "COMPLETED";
  completed_at: Date | null;
  notification_method: "EMAIL" | "SMS" | null;
  sms_arrival_status: "SCHEDULED_SIMULATED" | "NOT_SELECTED" | null;
  driver_arrival_notified_at: Date | null;
}

/**
 * Masks an email address for pre-verification candidate disambiguation (e.g. a***@example.com).
 */
export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "***";
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

/**
 * Searches customers by normalized telephone number.
 * Returns minimal candidate fields only; never grants caller verification.
 */
export async function searchCustomersByPhone(rawPhone: string): Promise<CustomerSearchCandidate[]> {
  const phoneError = validateSearchPhone(rawPhone);
  if (phoneError) throw validationError({ phone: phoneError }, phoneError);

  const normalized = normalizeSearchPhone(rawPhone);
  // Older rows got phone_normalized from the db-init backfill, so one indexed lookup covers every customer.
  const [rows] = await pool.execute<CandidateRow[]>(
    `SELECT id, full_name, phone, email
     FROM customers
     WHERE phone_normalized = ?
     ORDER BY full_name ASC, id ASC`,
    [normalized],
  );

  return rows.map((r) => ({
    id: r.id,
    fullName: r.full_name,
    phone: r.phone,
    maskedEmail: maskEmail(r.email),
  }));
}

export async function getVerifiedCustomerProfile(customerId: number): Promise<VerifiedCustomerProfile> {
  const [rows] = await pool.execute<ProfileRow[]>(
    `SELECT id, full_name, email, phone, home_address, card_last4
     FROM customers
     WHERE id = ?
     LIMIT 1`,
    [customerId],
  );
  const row = rows[0];
  if (!row) throw new AppError("NOT_FOUND", "Customer account not found.");
  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    homeAddress: row.home_address,
    cardLast4: row.card_last4,
  };
}

export async function createVerifiedStaffCustomer(
  staffId: number,
  sessionIssuedAt: Date,
  input: { fullName: string; email: string; homeAddress: string },
): Promise<VerifiedCustomerProfile> {
  const entry = await getVerifiedNewCustomerEntry(staffId, sessionIssuedAt);
  const fullName = input.fullName.trim();
  const email = input.email.trim().toLowerCase();
  const homeAddress = input.homeAddress.trim();

  const errs: Record<string, string> = {};
  if (!fullName || !/^[A-Za-z\s'-]{2,100}$/.test(fullName)) {
    errs.fullName = "Full name must be 2–100 letters, spaces, hyphens, or apostrophes.";
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/.test(email) || email.length > 254) {
    errs.email = "Enter a valid email address.";
  }
  if (!homeAddress || homeAddress.length < 5 || homeAddress.length > 255) {
    errs.homeAddress = "Home address must be 5–255 characters.";
  }
  if (Object.keys(errs).length > 0) {
    throw validationError(errs, Object.values(errs)[0]);
  }

  // Random unguessable password hash; email_verified_at stays NULL until customer activates/resets password.
  const unusableHash = await bcrypt.hash(randomBytes(32).toString("hex"), 10);
  try {
    const [res] = await pool.execute<ResultSetHeader>(
      `INSERT INTO customers (full_name, email, home_address, phone, phone_normalized, card_last4, password_hash, email_verified_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, NULL)`,
      [fullName, email, homeAddress, entry.phoneNormalized, entry.phoneNormalized, unusableHash],
    );
    await callerVerificationStore.grantVerification(staffId, res.insertId, sessionIssuedAt);
    return getVerifiedCustomerProfile(res.insertId);
  } catch (err) {
    if ((err as { code?: string }).code === "ER_DUP_ENTRY") {
      throw new AppError("CONFLICT", "An account with this email address already exists.", {
        fields: { email: "An account with this email address already exists." },
      });
    }
    throw err;
  }
}

export async function listVerifiedCustomerBookings(customerId: number): Promise<StaffCustomerBooking[]> {
  // Older databases (production) get bookings.status/fare columns on first use.
  await ensureBookingPaymentColumns();
  const [rows] = await pool.execute<BookingRow[]>(
    `SELECT id, booking_ref, service_name, pickup_location, destination, journey_datetime, vehicle_size,
            booking_channel, payment_collection_mode, status, journey_status, completed_at,
            notification_method, sms_arrival_status, driver_arrival_notified_at
     FROM bookings
     WHERE customer_id = ?
     ORDER BY journey_datetime DESC, id DESC`,
    [customerId],
  );
  return rows.map((r) => ({
    id: r.id,
    bookingRef: r.booking_ref,
    serviceName: r.service_name,
    pickupLocation: r.pickup_location,
    destination: r.destination,
    journeyDateTime: r.journey_datetime.toISOString(),
    vehicleSize: r.vehicle_size,
    bookingChannel: r.booking_channel ?? "ONLINE",
    paymentCollectionMode: r.payment_collection_mode ?? "ONLINE",
    status: r.status,
    journeyStatus: r.journey_status ?? "CONFIRMED",
    completedAt: r.completed_at ? r.completed_at.toISOString() : null,
    notificationMethod: r.notification_method ?? null,
    smsArrivalStatus: r.sms_arrival_status ?? null,
    driverArrivalNotifiedAt: r.driver_arrival_notified_at ? r.driver_arrival_notified_at.toISOString() : null,
  }));
}
