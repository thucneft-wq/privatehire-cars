// =============================================================
// support.ts — Gửi câu hỏi (enquiry) tới đội hỗ trợ qua backend/.
// Nhân viên xem và trả lời trong Staff Portal.
// =============================================================
import { clearSession, SERVER_UNAVAILABLE_MESSAGE } from "./auth";
import type { EnquiryErrors, EnquiryType, TripSnapshot } from "../validation/enquiryValidation";
import type { FareQuote, PricingModel } from "../data/pricing";
import type { NotificationMethod, PaymentMethod } from "../validation/checkoutValidation";

export interface Booking {
  id: number;
  bookingRef: string;
  serviceName: string;
  pickupLocation: string;
  destination: string;
  journeyDateTime: string;
  passengerCount: number;
  vehicleSize: string;
  status?: "SAVED" | "PAID";
  journeyStatus?: "CONFIRMED" | "CANCELLED" | "COMPLETED";
  bookingChannel?: "ONLINE" | "TELEPHONE" | "IN_PERSON";
  holdExpiresAt?: string | null;
  fare?: FareQuote | null;
  paymentRef?: string | null;
  canAmend?: boolean;
  amendmentBlockReason?: string | null;
  hasReview?: boolean;
  estimatedDistanceMiles?: number | null;
  estimatedDurationMinutes?: number | null;
  pricingModel?: PricingModel;
}

export interface JourneyReview {
  id: number;
  bookingRef: string;
  rating: number;
  comment: string;
  createdAt: string;
}

export interface MyEnquiry {
  id: number;
  code: string;
  type: EnquiryType;
  subject: string;
  status: "AWAITING" | "RESOLVED";
  createdAt: string;
}

// Kết quả chung: ok + dữ liệu, hoặc lỗi (kèm lỗi từng ô nếu server trả về).
export type SupportResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: "unavailable" | "signedOut" | "declined" | "error"; message: string; fields?: EnquiryErrors };

async function call<T>(path: string, init: { method?: "GET" | "POST" | "PATCH"; body?: unknown } = {}): Promise<SupportResult<T>> {
  let res: Response;
  try {
    res = await fetch(`/api/customer${path}`, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      cache: "no-store", // answers depend on the session cookie
      headers: init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    return { ok: false, reason: "unavailable", message: SERVER_UNAVAILABLE_MESSAGE };
  }
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok) return { ok: true, data: data as T };
  const error = (data?.error ?? {}) as { message?: string; fields?: EnquiryErrors };
  if (res.status >= 500 && !data?.error) return { ok: false, reason: "unavailable", message: SERVER_UNAVAILABLE_MESSAGE };
  if (res.status === 401) {
    clearSession();
    return { ok: false, reason: "signedOut", message: error.message ?? "Your session has expired. Please sign in again." };
  }
  if (res.status === 402) {
    return {
      ok: false,
      reason: "declined",
      message: error.message ?? "Simulated payment authorisation was declined.",
    };
  }
  return {
    ok: false,
    reason: "error",
    message: res.status >= 500 ? "Something went wrong. Please try again." : (error.message ?? "Something went wrong. Please try again."),
    fields: error.fields,
  };
}

export const listMyBookings = () => call<{ bookings: Booking[] }>("/bookings");
export const listMyEnquiries = () => call<{ enquiries: MyEnquiry[] }>("/enquiries");
export const sendEnquiry = (body: {
  type: EnquiryType;
  bookingId: number | null;
  subject: string;
  message: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  category?: string;
  tripSnapshot?: TripSnapshot | null;
}) => call<{ enquiry: { id: number; code: string; status: string; createdAt: string } }>("/enquiries", { method: "POST", body });

// Lưu chuyến khi xe còn trống (để xem giá và thanh toán — SCRUM-72). Gửi lại cùng chuyến thì server trả chuyến cũ.
export interface CustomerAvailabilityResponse {
  available: boolean;
  reserved: false;
  journeyDate: string;
  journeyTime: string;
  journeyStartUtc: string;
  journeyEndUtc: string;
  durationMinutes: number;
  passengerCount: number;
  vehicleSize: "standard" | "seven-seater";
  vehicleLabel: string;
  availableVehicleCount: number;
  fare: FareQuote;
  routeResolved?: boolean;
  estimatedDistanceMiles?: number | null;
  estimatedDurationMinutes?: number | null;
  unavailableReason: "NO_SUITABLE_VEHICLE" | "NO_AVAILABLE_DRIVER" | null;
}

export const checkCustomerAvailability = (params: {
  journeyDate: string;
  journeyTime: string;
  passengerCount: number;
  vehicleSize: string;
  pickupLocation?: string;
  destination?: string;
  pickupLat?: number | null;
  pickupLng?: number | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
}) => {
  const qs = new URLSearchParams({
    journeyDate: params.journeyDate,
    journeyTime: params.journeyTime,
    passengerCount: String(params.passengerCount),
    vehicleSize: params.vehicleSize,
  });
  if (params.pickupLocation) qs.set("pickupLocation", params.pickupLocation);
  if (params.destination) qs.set("destination", params.destination);
  if (typeof params.pickupLat === "number") qs.set("pickupLat", String(params.pickupLat));
  if (typeof params.pickupLng === "number") qs.set("pickupLng", String(params.pickupLng));
  if (typeof params.destinationLat === "number") qs.set("destinationLat", String(params.destinationLat));
  if (typeof params.destinationLng === "number") qs.set("destinationLng", String(params.destinationLng));
  return call<CustomerAvailabilityResponse>(`/availability?${qs.toString()}`);
};

export const saveTrip = (body: {
  serviceName: string;
  pickupLocation: string;
  destination: string;
  journeyDate: string; // YYYY-MM-DD
  journeyTime: string; // HH:mm, giờ UK
  passengerCount: number;
  vehicleSize: string; // "standard" | "seven-seater"
  pickupLat?: number | null;
  pickupLng?: number | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
}) => call<{ booking: Booking }>("/bookings", { method: "POST", body });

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
  createdAt: string;
}

// Checkout (SCRUM-72…90): one saved trip, and the simulated payment for it.
export interface CheckoutBooking extends Booking {
  status: "SAVED" | "PAID";
  paymentCollectionMode?: "ONLINE" | "COUNTER_CASH" | "COUNTER_CARD" | "PAY_DRIVER";
  fare: FareQuote;
  holdExpiresAt: string | null;
  serverNow: string;
  originalFarePence: number | null;
  netPaidPence: number | null;
  settlements: BookingSettlement[];
  notificationMethod?: NotificationMethod | null;
  notifyPhone: string | null;
  notifyEmail?: string | null;
  emailConfirmationStatus?: "SENT" | "FAILED" | "SKIPPED_TEST_DOMAIN" | "REDIRECTED_TEST_MODE" | "PENDING" | null;
  emailConfirmationProvider?: string | null;
  smsArrivalStatus?: "SCHEDULED_SIMULATED" | "NOT_SELECTED" | null;
  paymentMethod?: PaymentMethod | null;
  paymentRef: string | null;
  paidAt: string | null;
  cardLast4: string | null;
  customerPhone: string | null;
  customerEmail?: string | null;
  pickupLat?: number | null;
  pickupLng?: number | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
  assignedVehicle?: {
    registrationNumber: string;
    make: string;
    model: string;
    colour: string;
  } | null;
}

export interface PayBookingPayload {
  notificationMethod?: NotificationMethod;
  phone?: string;
  notifyEmail?: string;
  paymentMethod: PaymentMethod;
  cardholderName?: string;
  cardNumber?: string;
  expiry?: string;
  cvv?: string;
  billingPostcode?: string;
  walletEmail?: string;
  expectedTotalPence?: number;
  simulateOutcome?: "approve" | "decline";
}

export const getBooking = (ref: string) => call<{ booking: CheckoutBooking }>(`/bookings/${encodeURIComponent(ref)}`);
export const recheckBookingHold = (ref: string) =>
  call<{ booking: CheckoutBooking }>(`/bookings/${encodeURIComponent(ref)}/recheck`, { method: "POST" });
export const applyBookingVoucher = (ref: string, voucherCode: string | null) =>
  call<{ booking: CheckoutBooking }>(`/bookings/${encodeURIComponent(ref)}/voucher`, {
    method: "POST",
    body: { voucherCode },
  });

export interface AmendBookingSettlementPayload {
  paymentMethod: PaymentMethod;
  cardholderName?: string;
  cardNumber?: string;
  expiry?: string;
  cvv?: string;
  billingPostcode?: string;
  walletEmail?: string;
  simulateOutcome?: "approve" | "decline";
}

export const amendBooking = (
  ref: string,
  body: {
    pickupLocation: string;
    destination: string;
    pickupLat?: number | null;
    pickupLng?: number | null;
    destinationLat?: number | null;
    destinationLng?: number | null;
    journeyDate: string;
    journeyTime: string;
    passengerCount: number;
    vehicleSize: "standard" | "seven-seater";
    idempotencyKey?: string;
    settlement?: AmendBookingSettlementPayload;
  },
) =>
  call<{ booking: Booking; revisedFare: FareQuote; fareDeltaPence: number; settlement: BookingSettlement | null }>(
    `/bookings/${encodeURIComponent(ref)}`,
    { method: "PATCH", body },
  );

export const getBookingReview = (ref: string) =>
  call<{ review: JourneyReview | null; canReview: boolean; reviewBlockReason: string | null }>(
    `/bookings/${encodeURIComponent(ref)}/review`,
  );

export const submitBookingReview = (ref: string, body: { rating: number; comment: string }) =>
  call<{ review: JourneyReview }>(`/bookings/${encodeURIComponent(ref)}/review`, { method: "POST", body });
export const payBooking = (ref: string, body: PayBookingPayload) =>
  call<{ booking: CheckoutBooking; emailSent: boolean }>(`/bookings/${encodeURIComponent(ref)}/pay`, { method: "POST", body });

// Giờ chuyến xe là giờ UK: hiển thị đúng giờ London dù máy đang ở múi giờ nào.
// "GMT" in winter, "BST" in summer: the zone name for that exact date.
export function ukZoneName(iso: string): string {
  const part = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", timeZoneName: "short" }).formatToParts(new Date(iso)).find((p) => p.type === "timeZoneName");
  return part?.value ?? "";
}

export function formatUkDateTime(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

export function formatLocalDate(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));
}

export interface DriverArrivalNotification {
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

export interface EnquiryResponseNotification {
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

export function getDriverArrivalNotifications() {
  return call<{
    unreadCount: number;
    notifications: DriverArrivalNotification[];
    enquiryResponses: EnquiryResponseNotification[];
  }>("/notifications");
}

export function markDriverArrivalNotificationRead(bookingRef: string) {
  return call<{ bookingRef: string; readAt: string }>(
    `/notifications/${encodeURIComponent(bookingRef)}/read`,
    { method: "POST" },
  );
}

export function markEnquiryResponseRead(responseId: number) {
  return call<{ id: number; readAt: string }>(
    `/notifications/enquiries/${responseId}/read`,
    { method: "POST" },
  );
}
