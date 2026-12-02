// Checkout (SCRUM-72…90): đọc chuyến đã lưu của khách và "thanh toán" giả lập.
// Giá luôn do server tính (quoteFare). Khi đã thanh toán, giá và trạng thái được chốt trong bookings.
// Không lưu số thẻ: chỉ dùng 4 số cuối đã có trong customers.
import { randomInt } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { pool } from "../db.js";
import { AppError, validationError } from "../errors.js";
import { emailSettings, sendEmail } from "../email/index.js";
import { formatGbp, quoteFare, type FareQuote, type PricingModel } from "../../../app/src/data/pricing";
import {
  isCardPaymentMethod,
  maskCardLast4,
  normalizePhone,
  PAYMENT_METHOD_LABELS,
  stripCardDigits,
  validateCardDetails,
  validateNotifyEmail,
  validateNotifyPhone,
  type NotificationMethod,
  type PaymentMethod,
} from "../../../app/src/validation/checkoutValidation";
import type { PayBookingBody } from "../validation/checkout.js";
import { isReservedTestEmail } from "./emailVerificationService.js";
import { toBooking, type Booking } from "./customerEnquiryService.js";

export type EmailConfirmationStatus = "SENT" | "FAILED" | "SKIPPED_TEST_DOMAIN" | "REDIRECTED_TEST_MODE" | "PENDING";
export type SmsArrivalStatus = "SCHEDULED_SIMULATED" | "NOT_SELECTED";

export interface AssignedVehicleSummary {
  registrationNumber: string;
  make: string;
  model: string;
  colour: string;
}

export interface BookingSettlement {
  id: number;
  settlementRef: string;
  txType: "ADDITIONAL_PAYMENT" | "SIMULATED_REFUND";
  status: "SUCCEEDED" | "FAILED";
  amountPence: number;
  paymentMethod: PaymentMethod | null;
  cardLast4: string | null;
  previousFarePence: number;
  revisedFarePence: number;
  createdAt: Date;
}

export type PaymentCollectionMode = "ONLINE" | "COUNTER_CASH" | "COUNTER_CARD" | "PAY_DRIVER";

export interface CheckoutBooking extends Booking {
  status: "SAVED" | "PAID";
  bookingChannel: "ONLINE" | "TELEPHONE" | "IN_PERSON";
  paymentCollectionMode: PaymentCollectionMode;
  fare: FareQuote;
  holdExpiresAt: Date | null;
  serverNow: Date;
  originalFarePence: number | null;
  netPaidPence: number | null;
  settlements: BookingSettlement[];
  notificationMethod: NotificationMethod | null;
  notifyPhone: string | null;
  notifyEmail: string | null;
  emailConfirmationStatus: EmailConfirmationStatus | null;
  emailConfirmationProvider?: string | null;
  smsArrivalStatus: SmsArrivalStatus | null;
  paymentMethod: PaymentMethod | null;
  paymentRef: string | null;
  paidAt: Date | null;
  cardLast4: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  assignedVehicle: AssignedVehicleSummary | null;
  pickupLat?: number | null;
  pickupLng?: number | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
  estimatedDistanceMiles?: number | null;
  estimatedDurationMinutes?: number | null;
  pricingModel?: PricingModel;
}

interface CheckoutRow extends RowDataPacket {
  id: number;
  booking_ref: string;
  service_name: string;
  pickup_location: string;
  destination: string;
  journey_datetime: Date;
  passenger_count: number;
  vehicle_size: string;
  status: "SAVED" | "PAID";
  booking_channel: "ONLINE" | "TELEPHONE" | "IN_PERSON";
  payment_collection_mode: PaymentCollectionMode;
  hold_expires_at: Date | null;
  fare_pence: number | null;
  original_fare_pence: number | null;
  discount_pence: number | null;
  voucher_code: string | null;
  voucher_discount_pence: number | null;
  notification_method: NotificationMethod | null;
  notify_phone: string | null;
  notify_email: string | null;
  email_confirmation_status: EmailConfirmationStatus | null;
  email_confirmation_provider?: string | null;
  sms_arrival_status: SmsArrivalStatus | null;
  payment_method: string | null;
  payment_card_last4: string | null;
  payment_ref: string | null;
  paid_at: Date | null;
  card_last4: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  vehicle_reg: string | null;
  vehicle_make: string | null;
  vehicle_model: string | null;
  vehicle_colour: string | null;
  pickup_lat?: number | string | null;
  pickup_lng?: number | string | null;
  destination_lat?: number | string | null;
  destination_lng?: number | string | null;
  estimated_distance_miles?: number | string | null;
  estimated_duration_minutes?: number | null;
  pricing_model?: PricingModel | null;
  pricing_snapshot_json?: string | null;
}

let settlementsReady: Promise<unknown> | null = null;
export const ensureBookingSettlementsTable = () =>
  (settlementsReady ??= pool
    .query(
      `CREATE TABLE IF NOT EXISTS booking_settlements (
        id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        booking_id          INT UNSIGNED NOT NULL,
        customer_id         INT UNSIGNED NOT NULL,
        settlement_ref      VARCHAR(32)  NOT NULL UNIQUE,
        idempotency_key     VARCHAR(64)  NOT NULL,
        tx_type             ENUM('ADDITIONAL_PAYMENT','SIMULATED_REFUND') NOT NULL,
        status              ENUM('SUCCEEDED','FAILED') NOT NULL,
        amount_pence        INT UNSIGNED NOT NULL,
        payment_method      VARCHAR(30)  NULL,
        card_last4          CHAR(4)      NULL,
        previous_fare_pence INT UNSIGNED NOT NULL,
        revised_fare_pence  INT UNSIGNED NOT NULL,
        created_at          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_booking_settlement_idempotency (booking_id, idempotency_key),
        FOREIGN KEY (booking_id)  REFERENCES bookings(id)  ON DELETE CASCADE,
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    )
    .catch((err) => {
      settlementsReady = null;
      throw err;
    }));

// Databases created before checkout (e.g. production) get the payment & notification columns on first use.
let columnsReady: Promise<unknown> | null = null;
export const ensureBookingPaymentColumns = () =>
  (columnsReady ??= (async () => {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'status'",
    );
    if (Number(rows[0].n) === 0) {
      await pool.query(`ALTER TABLE bookings
        ADD COLUMN status ENUM('SAVED','PAID') NOT NULL DEFAULT 'SAVED',
        ADD COLUMN hold_expires_at DATETIME NULL,
        ADD COLUMN fare_pence INT UNSIGNED NULL,
        ADD COLUMN original_fare_pence INT UNSIGNED NULL,
        ADD COLUMN discount_pence INT UNSIGNED NULL,
        ADD COLUMN notify_phone VARCHAR(30) NULL,
        ADD COLUMN notification_method ENUM('EMAIL','SMS') NULL,
        ADD COLUMN notify_email VARCHAR(254) NULL,
        ADD COLUMN email_confirmation_status ENUM('SENT','FAILED','SKIPPED_TEST_DOMAIN','REDIRECTED_TEST_MODE','PENDING') NULL,
        ADD COLUMN sms_arrival_status ENUM('SCHEDULED_SIMULATED','NOT_SELECTED') NULL,
        ADD COLUMN payment_method VARCHAR(30) NULL,
        ADD COLUMN payment_card_last4 CHAR(4) NULL,
        ADD COLUMN payment_ref VARCHAR(20) NULL,
        ADD COLUMN paid_at DATETIME NULL`);
    } else {
      const [pmRows] = await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'payment_method'",
      );
      if (Number(pmRows[0].n) === 0) {
        await pool.query(`ALTER TABLE bookings
          ADD COLUMN payment_method VARCHAR(30) NULL AFTER notify_phone,
          ADD COLUMN payment_card_last4 CHAR(4) NULL AFTER payment_method`);
      }
      const [nmRows] = await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'notification_method'",
      );
      if (Number(nmRows[0].n) === 0) {
        await pool.query(`ALTER TABLE bookings
          ADD COLUMN notification_method ENUM('EMAIL','SMS') NULL AFTER notify_phone,
          ADD COLUMN notify_email VARCHAR(254) NULL AFTER notification_method,
          ADD COLUMN email_confirmation_status ENUM('SENT','FAILED','SKIPPED_TEST_DOMAIN','REDIRECTED_TEST_MODE','PENDING') NULL AFTER notify_email,
          ADD COLUMN sms_arrival_status ENUM('SCHEDULED_SIMULATED','NOT_SELECTED') NULL AFTER email_confirmation_status`);
      }
      const [holdRows] = await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'hold_expires_at'",
      );
      if (Number(holdRows[0].n) === 0) {
        await pool.query(`ALTER TABLE bookings ADD COLUMN hold_expires_at DATETIME NULL AFTER assigned_driver_id`);
      }
      const [origRows] = await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'original_fare_pence'",
      );
      if (Number(origRows[0].n) === 0) {
        await pool.query(`ALTER TABLE bookings ADD COLUMN original_fare_pence INT UNSIGNED NULL AFTER fare_pence`);
      }
      const [chanRows] = await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'booking_channel'",
      );
      if (Number(chanRows[0].n) === 0) {
        await pool.query(`ALTER TABLE bookings
          ADD COLUMN booking_channel ENUM('ONLINE','TELEPHONE','IN_PERSON') NOT NULL DEFAULT 'ONLINE' AFTER journey_status,
          ADD COLUMN staff_id INT UNSIGNED NULL AFTER booking_channel,
          ADD COLUMN idempotency_key VARCHAR(64) NULL AFTER staff_id,
          ADD UNIQUE KEY uq_bookings_customer_idempotency (customer_id, idempotency_key)`);
      }
      const [compRows] = await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'completed_at'",
      );
      if (Number(compRows[0].n) === 0) {
        await pool.query(`ALTER TABLE bookings
          ADD COLUMN completed_at DATETIME NULL AFTER paid_at,
          ADD COLUMN completed_by_staff_id INT UNSIGNED NULL AFTER completed_at`);
      }
      const [uatRows] = await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'voucher_code'",
      );
      if (Number(uatRows[0].n) === 0) {
        await pool.query(`ALTER TABLE bookings
          ADD COLUMN voucher_code VARCHAR(32) NULL AFTER discount_pence,
          ADD COLUMN voucher_discount_pence INT UNSIGNED NULL AFTER voucher_code,
          ADD COLUMN payment_collection_mode ENUM('ONLINE','COUNTER_CASH','COUNTER_CARD','PAY_DRIVER') NOT NULL DEFAULT 'ONLINE' AFTER booking_channel`);
      }
      const [arrRows] = await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'driver_arrival_notified_at'",
      );
      const [enumRows] = await pool.query<RowDataPacket[]>(
        "SELECT COLUMN_TYPE AS ct FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'email_confirmation_status'",
      );
      if (enumRows[0]?.ct && !String(enumRows[0].ct).includes("REDIRECTED_TEST_MODE")) {
        await pool.query(
          "ALTER TABLE bookings MODIFY COLUMN email_confirmation_status ENUM('SENT','FAILED','SKIPPED_TEST_DOMAIN','REDIRECTED_TEST_MODE','PENDING') NULL",
        );
      }
      if (Number(arrRows[0].n) === 0) {
        await pool.query(`ALTER TABLE bookings
          ADD COLUMN driver_arrival_notified_at DATETIME NULL AFTER sms_arrival_status,
          ADD COLUMN driver_arrival_sent_by_staff_id INT UNSIGNED NULL AFTER driver_arrival_notified_at,
          ADD COLUMN driver_arrival_read_at DATETIME NULL AFTER driver_arrival_sent_by_staff_id`);
      }
      const [distRows] = await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'pricing_model'",
      );
      if (Number(distRows[0].n) === 0) {
        await pool.query(`ALTER TABLE bookings
          ADD COLUMN pickup_lat DECIMAL(9,6) NULL AFTER pickup_location,
          ADD COLUMN pickup_lng DECIMAL(9,6) NULL AFTER pickup_lat,
          ADD COLUMN destination_lat DECIMAL(9,6) NULL AFTER destination,
          ADD COLUMN destination_lng DECIMAL(9,6) NULL AFTER destination_lat,
          ADD COLUMN estimated_distance_miles DECIMAL(6,2) NULL AFTER destination_lng,
          ADD COLUMN estimated_duration_minutes SMALLINT UNSIGNED NULL AFTER estimated_distance_miles,
          ADD COLUMN pricing_model ENUM('FLAT_V1','DISTANCE_V2') NOT NULL DEFAULT 'FLAT_V1' AFTER fare_pence,
          ADD COLUMN pricing_snapshot_json TEXT NULL AFTER pricing_model`);
      }
      const [provRows] = await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'email_confirmation_provider'",
      );
      if (Number(provRows[0].n) === 0) {
        await pool.query(
          `ALTER TABLE bookings ADD COLUMN email_confirmation_provider VARCHAR(20) NULL AFTER email_confirmation_status`,
        );
      }
    }
    await ensureBookingSettlementsTable();
  })().catch((err) => {
    columnsReady = null;
    throw err;
  }));

const SELECT_CHECKOUT = `SELECT b.id, b.booking_ref, b.service_name, b.pickup_location, b.destination, b.journey_datetime,
       b.pickup_lat, b.pickup_lng, b.destination_lat, b.destination_lng,
       b.estimated_distance_miles, b.estimated_duration_minutes, b.pricing_model, b.pricing_snapshot_json,
       b.passenger_count, b.vehicle_size, b.status, b.booking_channel, b.payment_collection_mode,
       b.hold_expires_at, b.fare_pence, b.original_fare_pence, b.discount_pence,
       b.voucher_code, b.voucher_discount_pence,
       b.notification_method, b.notify_phone, b.notify_email, b.email_confirmation_status, b.email_confirmation_provider, b.sms_arrival_status,
       b.payment_method, b.payment_card_last4, b.payment_ref, b.paid_at,
       c.card_last4, c.phone AS customer_phone, c.email AS customer_email,
       v.registration_number AS vehicle_reg, v.make AS vehicle_make, v.model AS vehicle_model, v.colour AS vehicle_colour
     FROM bookings b
     JOIN customers c ON c.id = b.customer_id
     LEFT JOIN vehicles v ON v.id = b.assigned_vehicle_id
     WHERE b.booking_ref = ? AND b.customer_id = ?`;

interface SettlementRow extends RowDataPacket {
  id: number;
  settlement_ref: string;
  tx_type: "ADDITIONAL_PAYMENT" | "SIMULATED_REFUND";
  status: "SUCCEEDED" | "FAILED";
  amount_pence: number;
  payment_method: string | null;
  card_last4: string | null;
  previous_fare_pence: number;
  revised_fare_pence: number;
  created_at: Date;
}

function toCheckout(r: CheckoutRow, settlements: BookingSettlement[] = [], now: Date = new Date()): CheckoutBooking {
  const bookingChannel = r.booking_channel ?? "ONLINE";
  const paymentCollectionMode = r.payment_collection_mode ?? "ONLINE";
  const voucherDisc = r.voucher_discount_pence ?? 0;
  const pricingModel: PricingModel = r.pricing_model ?? "FLAT_V1";
  const distanceMiles = r.estimated_distance_miles != null ? Number(r.estimated_distance_miles) : null;
  let snap: Partial<FareQuote> | null = null;
  if (r.pricing_snapshot_json) {
    try {
      snap = JSON.parse(r.pricing_snapshot_json) as Partial<FareQuote>;
    } catch {
      snap = null;
    }
  }
  // fare_pence = current confirmed fare, discount_pence = online discount, voucher_discount_pence = voucher discount.
  const fare: FareQuote | null =
    r.status === "PAID" && r.fare_pence !== null && r.discount_pence !== null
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
  if (!fare) throw new Error(`No fare configured for vehicle "${r.vehicle_size}"`);
  // Expose assigned vehicle registration/colour/make only once PAID (SCRUM-23 AC4/AC5), never driver PII.
  const assignedVehicle: AssignedVehicleSummary | null =
    r.status === "PAID" && r.vehicle_reg && r.vehicle_make && r.vehicle_model && r.vehicle_colour
      ? {
          registrationNumber: r.vehicle_reg,
          make: r.vehicle_make,
          model: r.vehicle_model,
          colour: r.vehicle_colour,
        }
      : null;

  const originalFarePence =
    r.status === "PAID" ? (r.original_fare_pence ?? r.fare_pence ?? fare.totalPence) : null;
  let netPaidPence: number | null = r.status === "PAID" ? originalFarePence : null;
  if (netPaidPence !== null) {
    for (const s of settlements) {
      if (s.status !== "SUCCEEDED") continue;
      if (s.txType === "ADDITIONAL_PAYMENT") netPaidPence += s.amountPence;
      else if (s.txType === "SIMULATED_REFUND") netPaidPence -= s.amountPence;
    }
  }

  return {
    ...toBooking(r),
    status: r.status,
    bookingChannel,
    paymentCollectionMode,
    fare,
    holdExpiresAt: r.status === "PAID" ? null : (r.hold_expires_at ?? null),
    serverNow: now,
    originalFarePence,
    netPaidPence,
    settlements,
    notificationMethod: r.notification_method ?? null,
    notifyPhone: r.notify_phone,
    notifyEmail: r.notify_email ?? null,
    emailConfirmationStatus: r.email_confirmation_status ?? null,
    emailConfirmationProvider: r.email_confirmation_provider ?? null,
    smsArrivalStatus: r.sms_arrival_status ?? null,
    paymentMethod: (r.payment_method as PaymentMethod | null) ?? null,
    paymentRef: r.payment_ref,
    paidAt: r.paid_at,
    cardLast4: r.payment_card_last4 ?? r.card_last4,
    customerPhone: r.customer_phone,
    customerEmail: r.customer_email ?? null,
    assignedVehicle,
    pickupLat: r.pickup_lat != null ? Number(r.pickup_lat) : null,
    pickupLng: r.pickup_lng != null ? Number(r.pickup_lng) : null,
    destinationLat: r.destination_lat != null ? Number(r.destination_lat) : null,
    destinationLng: r.destination_lng != null ? Number(r.destination_lng) : null,
    estimatedDistanceMiles: distanceMiles,
    estimatedDurationMinutes: r.estimated_duration_minutes ?? null,
    pricingModel,
  };
}

function toSettlement(s: SettlementRow): BookingSettlement {
  return {
    id: s.id,
    settlementRef: s.settlement_ref,
    txType: s.tx_type,
    status: s.status,
    amountPence: s.amount_pence,
    paymentMethod: (s.payment_method as PaymentMethod | null) ?? null,
    cardLast4: s.card_last4,
    previousFarePence: s.previous_fare_pence,
    revisedFarePence: s.revised_fare_pence,
    createdAt: s.created_at,
  };
}

// Only the customer's own booking. Anyone else's ref (or an unknown ref) is "not found".
export async function getCheckoutBooking(
  customerId: number,
  ref: string,
  now: Date = new Date(),
): Promise<CheckoutBooking> {
  await ensureBookingPaymentColumns();
  const [rows] = await pool.execute<CheckoutRow[]>(SELECT_CHECKOUT, [ref, customerId]);
  if (rows.length === 0) throw new AppError("NOT_FOUND", "Booking not found.");
  const [sRows] = await pool.execute<SettlementRow[]>(
    `SELECT id, settlement_ref, tx_type, status, amount_pence, payment_method, card_last4,
            previous_fare_pence, revised_fare_pence, created_at
     FROM booking_settlements
     WHERE booking_id = ? AND status = 'SUCCEEDED'
     ORDER BY id ASC`,
    [rows[0].id],
  );
  return toCheckout(rows[0], sRows.map(toSettlement), now);
}

// Confirmation email. Never fails the payment: returns persisted status.
async function sendConfirmation(
  customerId: number,
  booking: CheckoutBooking,
  paymentRef: string,
  overrideEmail?: string | null,
): Promise<{ emailSent: boolean; emailStatus: EmailConfirmationStatus; emailProvider: string | null }> {
  const [rows] = await pool.execute<RowDataPacket[]>("SELECT full_name, email FROM customers WHERE id = ?", [customerId]);
  const customer = rows[0] as { full_name: string; email: string };
  const targetEmail = (overrideEmail || customer.email).trim().toLowerCase();
  if (isReservedTestEmail(targetEmail)) {
    return { emailSent: false, emailStatus: "SKIPPED_TEST_DOMAIN", emailProvider: null };
  }

  const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" }).format(
    booking.journeyDateTime,
  );
  const vehicleInfo = booking.assignedVehicle
    ? `${booking.vehicleSize} (${booking.assignedVehicle.colour} ${booking.assignedVehicle.make} ${booking.assignedVehicle.model}, Reg: ${booking.assignedVehicle.registrationNumber})`
    : booking.vehicleSize;
  const result = await sendEmail({
    customerEmail: targetEmail,
    customerName: customer.full_name,
    subject: `Your PrivateHire Cars booking ${booking.bookingRef} is confirmed`,
    body:
      `Thank you. We have received your payment of ${formatGbp(booking.fare.totalPence)}.\n\n` +
      `Booking reference: ${booking.bookingRef}\n` +
      `Payment reference: ${paymentRef}\n` +
      `Route: ${booking.pickupLocation} → ${booking.destination}\n` +
      `Date and time: ${when} (UK time)\n` +
      `Vehicle: ${vehicleInfo}\n`,
    enquiryCode: "Booking confirmation",
  });
  if (!result.ok) console.warn(`[checkout] confirmation email to ${targetEmail} failed: ${result.error}`);
  const emailStatus: EmailConfirmationStatus = !result.ok
    ? "FAILED"
    : result.redirected
      ? "REDIRECTED_TEST_MODE"
      : "SENT";
  return { emailSent: result.ok && !result.redirected, emailStatus, emailProvider: emailSettings.provider };
}

// "Pay" for a saved trip. Idempotent: paying an already-paid booking returns it unchanged.
// Rejects expired SAVED holds without extending hold_expires_at on failure or retry.
// Never persists full card numbers or CVV/CID; only paymentMethod and masked last4 are stored.
export async function payBooking(
  customerId: number,
  ref: string,
  input: PayBookingBody,
  now?: Date,
): Promise<{ booking: CheckoutBooking; emailSent: boolean }> {
  const method = input.notificationMethod ?? "SMS";
  let persistedPhone: string | null = null;
  let persistedEmail: string | null = null;

  if (method === "SMS") {
    const phoneError = validateNotifyPhone(input.phone);
    if (phoneError) throw validationError({ phone: phoneError }, phoneError);
    persistedPhone = normalizePhone(input.phone);
  } else {
    const emailError = validateNotifyEmail(input.notifyEmail);
    if (emailError) throw validationError({ notifyEmail: emailError }, emailError);
    persistedEmail = input.notifyEmail.trim().toLowerCase();
  }

  if (isCardPaymentMethod(input.paymentMethod)) {
    const cardErrors = validateCardDetails(input.paymentMethod, {
      cardholderName: input.cardholderName,
      cardNumber: input.cardNumber,
      expiry: input.expiry,
      cvv: input.cvv,
      billingPostcode: input.billingPostcode,
    });
    const firstErr = Object.values(cardErrors)[0];
    if (firstErr) throw validationError(cardErrors, firstErr);
  }

  await ensureBookingPaymentColumns();

  const digits = stripCardDigits(input.cardNumber ?? "");

  const conn = await pool.getConnection();
  let paymentRef = "";
  let bookingId = 0;
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute<CheckoutRow[]>(`${SELECT_CHECKOUT} FOR UPDATE`, [ref, customerId]);
    if (rows.length === 0) {
      await conn.rollback();
      throw new AppError("NOT_FOUND", "Booking not found.");
    }
    const row = rows[0];
    bookingId = row.id;
    let effectiveNow = now;
    if (!effectiveNow) {
      const [timeRows] = await conn.execute<RowDataPacket[]>("SELECT UTC_TIMESTAMP() AS db_now");
      effectiveNow = timeRows[0].db_now as Date;
    }
    const current = toCheckout(row, [], effectiveNow);

    if (current.status === "PAID") {
      await conn.commit();
      return { booking: await getCheckoutBooking(customerId, ref, effectiveNow), emailSent: false };
    }

    if (row.hold_expires_at !== null && row.hold_expires_at.getTime() <= effectiveNow.getTime()) {
      await conn.execute(
        "UPDATE bookings SET assigned_vehicle_id = NULL, assigned_driver_id = NULL WHERE id = ? AND status = 'SAVED'",
        [row.id],
      );
      await conn.commit();
      throw new AppError(
        "CONFLICT",
        "Your 15-minute reservation hold has expired. Please re-check availability before paying.",
      );
    }

    if (current.bookingChannel === "IN_PERSON" || current.paymentCollectionMode !== "ONLINE") {
      await conn.rollback();
      throw new AppError(
        "CONFLICT",
        "This booking is configured for counter or driver payment and cannot be paid online.",
      );
    }

    if (input.expectedTotalPence !== undefined && input.expectedTotalPence !== current.fare.totalPence) {
      await conn.rollback();
      throw new AppError("CONFLICT", "The fare for this booking has changed. Please review the updated price.");
    }

    if (input.simulateOutcome === "decline") {
      await conn.rollback();
      const methodLabel = PAYMENT_METHOD_LABELS[input.paymentMethod];
      throw new AppError(
        "PAYMENT_DECLINED",
        `Simulated ${methodLabel} authorisation was declined. No charge was made — please retry or choose another payment method.`,
      );
    }

    const paymentCardLast4 = isCardPaymentMethod(input.paymentMethod) ? maskCardLast4(digits) : null;
    paymentRef = `TXN-${randomInt(10000, 100000)}`;
    const smsArrivalStatus: SmsArrivalStatus = method === "SMS" ? "SCHEDULED_SIMULATED" : "NOT_SELECTED";

    const [r] = await conn.execute<ResultSetHeader>(
      `UPDATE bookings
       SET status = 'PAID', hold_expires_at = NULL,
           fare_pence = ?, original_fare_pence = COALESCE(original_fare_pence, ?), discount_pence = ?,
           voucher_code = ?, voucher_discount_pence = ?,
           notification_method = ?, notify_phone = ?, notify_email = ?,
           email_confirmation_status = 'PENDING', sms_arrival_status = ?,
           payment_method = ?, payment_card_last4 = ?, payment_ref = ?, paid_at = ?
       WHERE id = ? AND status = 'SAVED' AND (hold_expires_at IS NULL OR hold_expires_at > ?)`,
      [
        current.fare.totalPence,
        current.fare.totalPence,
        current.fare.discountPence,
        current.fare.voucherCode ?? null,
        current.fare.voucherDiscountPence ?? 0,
        method,
        persistedPhone,
        persistedEmail,
        smsArrivalStatus,
        input.paymentMethod,
        paymentCardLast4,
        paymentRef,
        effectiveNow,
        current.id,
        effectiveNow,
      ],
    );
    if (r.affectedRows === 0) {
      await conn.commit();
      const latest = await getCheckoutBooking(customerId, ref, effectiveNow);
      if (latest.status === "PAID") return { booking: latest, emailSent: false };
      throw new AppError(
        "CONFLICT",
        "Your 15-minute reservation hold has expired. Please re-check availability before paying.",
      );
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => undefined);
    throw err;
  } finally {
    conn.release();
  }

  const paidBooking = await getCheckoutBooking(customerId, ref, now);
  const { emailSent, emailStatus, emailProvider } = await sendConfirmation(customerId, paidBooking, paymentRef, persistedEmail);
  await pool.execute("UPDATE bookings SET email_confirmation_status = ?, email_confirmation_provider = ? WHERE id = ?", [
    emailStatus,
    emailProvider,
    bookingId,
  ]);
  const booking = await getCheckoutBooking(customerId, ref, now);
  return { booking, emailSent };
}

/**
 * Applies or removes the simulated LOYAL10 loyalty voucher on an unpaid SAVED booking.
 */
export async function applyBookingVoucher(
  customerId: number,
  ref: string,
  rawCode: string | null,
): Promise<{ booking: CheckoutBooking }> {
  await ensureBookingPaymentColumns();
  const normalized = rawCode?.trim().toUpperCase() || null;
  if (normalized && normalized !== "LOYAL10") {
    throw validationError(
      { voucherCode: "Invalid voucher code. Use LOYAL10 for the 10% simulated loyalty discount." },
      "Invalid voucher code. Use LOYAL10 for the 10% simulated loyalty discount.",
    );
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute<CheckoutRow[]>(`${SELECT_CHECKOUT} FOR UPDATE`, [ref, customerId]);
    if (rows.length === 0) {
      await conn.rollback();
      throw new AppError("NOT_FOUND", "Booking not found.");
    }
    const row = rows[0];
    if (row.status === "PAID") {
      await conn.rollback();
      throw new AppError("CONFLICT", "Vouchers cannot be modified after payment.");
    }
    if (row.hold_expires_at !== null && row.hold_expires_at.getTime() <= Date.now()) {
      await conn.rollback();
      throw new AppError("CONFLICT", "Reservation hold has expired. Please re-check availability first.");
    }
    const bookingChannel = row.booking_channel ?? "ONLINE";
    const quote = quoteFare(row.vehicle_size, {
      applyOnlineDiscount: bookingChannel === "ONLINE",
      voucherCode: normalized,
      pricingModel: row.pricing_model ?? "FLAT_V1",
      distanceMiles: row.estimated_distance_miles != null ? Number(row.estimated_distance_miles) : null,
    });
    if (!quote) throw new Error(`No fare configured for vehicle "${row.vehicle_size}"`);

    await conn.execute(
      `UPDATE bookings SET voucher_code = ?, voucher_discount_pence = ? WHERE id = ?`,
      [quote.voucherCode ?? null, quote.voucherDiscountPence ?? 0, row.id],
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => undefined);
    throw err;
  } finally {
    conn.release();
  }
  return { booking: await getCheckoutBooking(customerId, ref) };
}
