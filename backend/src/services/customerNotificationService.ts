// Customer-facing notifications: driver arrival SMS alerts + enquiry responses (SCRUM-14 / SCRUM-23 / SCRUM-28).
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../db.js";
import { AppError } from "../errors.js";
import { enquiryCode } from "../validation/reply.js";
import { ensureBookingPaymentColumns } from "./checkoutService.js";
import { ensureEnquiryResponseColumns } from "./responseService.js";

export interface CustomerDriverArrivalNotification {
  bookingRef: string;
  title: string;
  estimatedArrival: string;
  channelLabel: string;
  smsPhone: string | null;
  driverName: string | null;
  vehicle: {
    make: string;
    model: string;
    colour: string;
    registrationNumber: string;
  };
  notifiedAt: string;
  readAt: string | null;
  isRead: boolean;
}

export interface CustomerEnquiryResponseNotification {
  id: number;
  enquiryId: number;
  enquiryRef: string;
  category: string;
  originalMessage: string;
  responseBody: string;
  senderName: string;
  enquiryStatus: "AWAITING" | "RESOLVED";
  respondedAt: string;
  readAt: string | null;
  isRead: boolean;
}

export async function listCustomerDriverArrivalNotifications(customerId: number): Promise<{
  unreadCount: number;
  notifications: CustomerDriverArrivalNotification[];
  enquiryResponses: CustomerEnquiryResponseNotification[];
}> {
  await ensureBookingPaymentColumns();
  await ensureEnquiryResponseColumns();

  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT b.booking_ref, b.notify_phone, b.notification_method, b.sms_arrival_status,
            b.driver_arrival_notified_at, b.driver_arrival_read_at,
            d.full_name AS driver_name,
            v.make AS vehicle_make, v.model AS vehicle_model, v.colour AS vehicle_colour,
            v.registration_number AS vehicle_reg
     FROM bookings b
     JOIN vehicles v ON v.id = b.assigned_vehicle_id
     LEFT JOIN drivers d ON d.id = b.assigned_driver_id
     WHERE b.customer_id = ?
       AND b.driver_arrival_notified_at IS NOT NULL
     ORDER BY b.driver_arrival_notified_at DESC, b.id DESC`,
    [customerId],
  );

  const notifications: CustomerDriverArrivalNotification[] = rows.map((r) => {
    const smsEnabled =
      r.notification_method !== "EMAIL" &&
      r.sms_arrival_status !== "NOT_SELECTED" &&
      Boolean(r.notify_phone);
    return {
      bookingRef: String(r.booking_ref),
      title: "Your driver is on the way",
      estimatedArrival: "10–15 minutes (simulated)",
      channelLabel: smsEnabled ? "Simulated SMS" : "In-App Notification",
      smsPhone: smsEnabled && r.notify_phone ? String(r.notify_phone) : null,
      driverName: r.driver_name ? String(r.driver_name) : null,
      vehicle: {
        make: String(r.vehicle_make),
        model: String(r.vehicle_model),
        colour: String(r.vehicle_colour),
        registrationNumber: String(r.vehicle_reg),
      },
      notifiedAt: (r.driver_arrival_notified_at as Date).toISOString(),
      readAt: r.driver_arrival_read_at ? (r.driver_arrival_read_at as Date).toISOString() : null,
      isRead: r.driver_arrival_read_at !== null,
    };
  });

  const [enqRows] = await pool.execute<RowDataPacket[]>(
    `SELECT r.id, r.enquiry_id, e.type, e.category, e.message AS original_message,
            e.status AS enquiry_status, r.body AS response_body,
            r.created_at, r.sent_at, r.customer_read_at
     FROM enquiry_responses r
     JOIN enquiries e ON e.id = r.enquiry_id
     WHERE e.customer_id = ?
       AND r.send_status IN ('SENT', 'FAILED')
     ORDER BY COALESCE(r.sent_at, r.created_at) DESC, r.id DESC`,
    [customerId],
  );

  const enquiryResponses: CustomerEnquiryResponseNotification[] = enqRows.map((r) => ({
    id: Number(r.id),
    enquiryId: Number(r.enquiry_id),
    enquiryRef: enquiryCode(Number(r.enquiry_id)),
    category: String(r.category || (r.type === "TRIP" ? "Trip Enquiry" : "General Enquiry")),
    originalMessage: String(r.original_message ?? ""),
    responseBody: String(r.response_body ?? ""),
    senderName: "PrivateHire Support",
    enquiryStatus: (String(r.enquiry_status) === "RESOLVED" ? "RESOLVED" : "AWAITING") as "AWAITING" | "RESOLVED",
    respondedAt: ((r.sent_at ?? r.created_at) as Date).toISOString(),
    readAt: r.customer_read_at ? (r.customer_read_at as Date).toISOString() : null,
    isRead: r.customer_read_at !== null,
  }));

  const unreadCount =
    notifications.filter((n) => !n.isRead).length + enquiryResponses.filter((e) => !e.isRead).length;
  return { unreadCount, notifications, enquiryResponses };
}

export async function markCustomerNotificationRead(
  customerId: number,
  bookingRefRaw: string,
): Promise<{ bookingRef: string; readAt: string }> {
  const bookingRef = bookingRefRaw.trim().toUpperCase();
  await ensureBookingPaymentColumns();
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT id, driver_arrival_read_at
     FROM bookings
     WHERE booking_ref = ? AND customer_id = ? AND driver_arrival_notified_at IS NOT NULL
     LIMIT 1`,
    [bookingRef, customerId],
  );
  if (rows.length === 0) {
    throw new AppError("NOT_FOUND", "Notification not found.");
  }

  await pool.execute(
    `UPDATE bookings
     SET driver_arrival_read_at = COALESCE(driver_arrival_read_at, UTC_TIMESTAMP())
     WHERE id = ?`,
    [rows[0].id],
  );
  const [updated] = await pool.execute<RowDataPacket[]>(
    "SELECT driver_arrival_read_at FROM bookings WHERE id = ?",
    [rows[0].id],
  );
  return {
    bookingRef,
    readAt: (updated[0].driver_arrival_read_at as Date).toISOString(),
  };
}

export async function markEnquiryResponseRead(
  customerId: number,
  responseId: number,
): Promise<{ id: number; readAt: string }> {
  if (!Number.isInteger(responseId) || responseId <= 0) {
    throw new AppError("NOT_FOUND", "Enquiry response notification not found.");
  }
  await ensureEnquiryResponseColumns();
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT r.id
     FROM enquiry_responses r
     JOIN enquiries e ON e.id = r.enquiry_id
     WHERE r.id = ? AND e.customer_id = ? AND r.send_status IN ('SENT', 'FAILED')
     LIMIT 1`,
    [responseId, customerId],
  );
  if (rows.length === 0) {
    throw new AppError("NOT_FOUND", "Enquiry response notification not found.");
  }

  await pool.execute(
    `UPDATE enquiry_responses
     SET customer_read_at = COALESCE(customer_read_at, UTC_TIMESTAMP())
     WHERE id = ?`,
    [responseId],
  );
  const [updated] = await pool.execute<RowDataPacket[]>(
    "SELECT customer_read_at FROM enquiry_responses WHERE id = ?",
    [responseId],
  );
  return {
    id: responseId,
    readAt: (updated[0].customer_read_at as Date).toISOString(),
  };
}
