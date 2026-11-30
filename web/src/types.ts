// Types shared with the API (backend/). Dates arrive as ISO strings.

export interface Staff {
  id: number;
  fullName: string;
  email: string;
}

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

export type BookingChannel = "ONLINE" | "TELEPHONE" | "IN_PERSON";

export interface StaffCustomerBooking {
  id: number;
  bookingRef: string;
  serviceName: string;
  pickupLocation: string;
  destination: string;
  journeyDateTime: string;
  vehicleSize: string;
  status: "SAVED" | "PAID";
  bookingChannel?: BookingChannel;
  journeyStatus?: "CONFIRMED" | "CANCELLED" | "COMPLETED";
  paymentCollectionMode?: PaymentCollectionMode | null;
  completedAt?: string | null;
  notificationMethod?: "EMAIL" | "SMS" | null;
  smsArrivalStatus?: "SCHEDULED_SIMULATED" | "NOT_SELECTED" | null;
  driverArrivalNotifiedAt?: string | null;
}

export interface StaffManagedBooking {
  id: number;
  bookingRef: string;
  customerId: number;
  customerName: string;
  customerEmail: string;
  customerPhone: string | null;
  bookingChannel: BookingChannel;
  paymentCollectionMode: PaymentCollectionMode;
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

export interface SimulatedOtpResponse {
  deliveryMode: "SIMULATION";
  simulation: true;
  phone: string;
  expiresInMinutes: number;
  maxAttempts: number;
  simulatedCode?: string;
}

export interface NewCustomerBeginResponse {
  allowed: true;
  phoneNormalized: string;
  entryMode: "STAFF_ASSISTED_REGISTRATION_ENTRY";
  message: string;
}

export interface EmailSettings {
  provider: "EMAILJS" | "SMTP" | "MOCK";
  testMode: boolean;
  testRecipient: string | null;
}

export type EnquiryType = "GENERAL" | "TRIP";
export type EnquiryStatus = "AWAITING" | "RESOLVED";
export type SendStatus = "PENDING" | "SENT" | "FAILED";

export interface EnquirySummary {
  id: number;
  code: string;
  type: EnquiryType;
  subject: string;
  status: EnquiryStatus;
  createdAt: string;
  updatedAt: string;
  customer: { fullName: string; email: string };
  bookingRef: string | null;
  responseCount: number;
  lastResponseStatus: "SENT" | "FAILED" | null;
}

export interface EnquiryList {
  items: EnquirySummary[];
  page: number;
  pageSize: number;
  total: number;
  counts: { awaiting: number; resolved: number; general: number; trip: number };
}

export interface Enquiry {
  id: number;
  code: string;
  type: EnquiryType;
  subject: string;
  message: string;
  status: EnquiryStatus;
  createdAt: string;
  updatedAt: string;
  // SCRUM-95 enquiry form (null for older enquiries)
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  category?: string | null;
  tripSnapshot?: {
    pickupLocation: string;
    destination: string;
    journeyDate: string;
    journeyTime: string;
    passengerCount: number;
    vehicleSize: string;
  } | null;
}

export interface Booking {
  id: number;
  bookingRef: string;
  serviceName: string;
  pickupLocation: string;
  destination: string;
  journeyDateTime: string;
  passengerCount: number;
  vehicleSize: string;
  // Payment status (checkout). farePence is the total paid, in pence.
  status?: "SAVED" | "PAID";
  farePence?: number | null;
}

export type ResourceStatus = "ACTIVE" | "INACTIVE";
export type VehicleCategory = "standard" | "seven-seater";

export interface VehicleRecord {
  id: number;
  registrationNumber: string;
  make: string;
  model: string;
  colour: string;
  passengerCapacity: number;
  vehicleCategory: VehicleCategory;
  status: ResourceStatus;
  createdAt: string;
}

export interface CreateVehicleInput {
  registrationNumber: string;
  make: string;
  model: string;
  colour: string;
  passengerCapacity: number;
  vehicleCategory: VehicleCategory;
}

export interface DriverRecord {
  id: number;
  fullName: string;
  phone: string;
  email: string;
  licenceNumber: string;
  status: ResourceStatus;
  createdAt: string;
}

export interface CreateDriverInput {
  fullName: string;
  phone: string;
  email: string;
  licenceNumber: string;
}

export type UnavailableReason = "INACTIVE" | "CATEGORY_MISMATCH" | "INSUFFICIENT_CAPACITY" | "BOOKED_OVERLAP";

export interface UnavailableVehicle extends VehicleRecord {
  reason: UnavailableReason;
  reasonDetail: string;
}

export interface UnavailableDriver extends DriverRecord {
  reason: UnavailableReason;
  reasonDetail: string;
}

export interface FareQuote {
  pricingModel?: "FLAT_V1" | "DISTANCE_V2";
  distanceMiles?: number | null;
  baseFarePence?: number;
  distanceChargePence?: number;
  minimumFareAdjustmentPence?: number;
  basePence: number;
  discountPence: number;
  totalPence: number;
}

export interface StaffAvailabilityResult {
  journeyDate: string;
  journeyTime: string;
  journeyStartUtc: string;
  journeyEndUtc: string;
  durationMinutes: number;
  passengerCount: number;
  vehicleSize: VehicleCategory | null;
  vehicles: {
    available: VehicleRecord[];
    unavailable: UnavailableVehicle[];
  };
  drivers: {
    available: DriverRecord[];
    unavailable: UnavailableDriver[];
  };
  staffQuotes: {
    standard: FareQuote;
    "seven-seater": FareQuote;
  };
  routeResolved?: boolean;
  estimatedDistanceMiles?: number | null;
  estimatedDurationMinutes?: number | null;
}

/** Typed handoff contract for SCRUM-27 Staff-Assisted Booking consumption. */
export interface StaffBookingAvailabilityHandoff {
  journeyDate: string;
  journeyTime: string;
  passengerCount: number;
  vehicleCategory: VehicleCategory;
  vehicleId: number;
  driverId: number;
  staffQuotePence: number;
}

export type StaffPaymentMethod = "visa" | "mastercard" | "amex" | "paypal" | "apple_pay";

export type PaymentCollectionMode = "ONLINE" | "COUNTER_CASH" | "COUNTER_CARD" | "PAY_DRIVER";

export interface StaffBookingPaymentInput {
  paymentMethod: StaffPaymentMethod;
  cardholderName?: string;
  cardNumber?: string;
  expiry?: string;
  cvv?: string;
  billingPostcode?: string;
  walletEmail?: string;
  simulateOutcome?: "approve" | "decline";
}

export interface CreateStaffBookingInput {
  customerId: number;
  channel: "TELEPHONE" | "IN_PERSON";
  serviceName: string;
  pickupLocation: string;
  destination: string;
  pickupLat?: number | null;
  pickupLng?: number | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
  journeyDate: string;
  journeyTime: string;
  passengerCount: number;
  vehicleSize: VehicleCategory;
  vehicleId: number;
  driverId: number;
  idempotencyKey?: string;
  collectionMode?: PaymentCollectionMode;
  payment?: StaffBookingPaymentInput;
}

export interface StaffCreatedBooking {
  id: number;
  bookingRef: string;
  customerId: number;
  customerName: string;
  bookingChannel: "TELEPHONE" | "IN_PERSON";
  serviceName: string;
  pickupLocation: string;
  destination: string;
  journeyDateTime: string;
  passengerCount: number;
  vehicleSize: string;
  status: "SAVED" | "PAID";
  journeyStatus: "CONFIRMED" | "CANCELLED" | "COMPLETED";
  paymentCollectionMode?: PaymentCollectionMode | null;
  fare: FareQuote;
  paymentRef: string | null;
  vehicleRegistration: string;
  driverName: string;
  holdExpiresAt: string | null;
}

export interface EnquiryResponse {
  id: number;
  enquiryId: number;
  clientRequestId: string;
  subject: string;
  body: string;
  intendedTo: string;
  deliveredTo: string | null;
  provider: "EMAILJS" | "SMTP" | "MOCK";
  testMode: boolean;
  sendStatus: SendStatus;
  attemptCount: number;
  errorMessage: string | null;
  createdAt: string;
  sentAt: string | null;
  staff: { id: number; fullName: string };
}

export interface StatusChange {
  id: number;
  fromStatus: EnquiryStatus;
  toStatus: EnquiryStatus;
  reason: "MANUAL" | "AUTO_AFTER_RESPONSE";
  changedAt: string;
  changedBy: { id: number; fullName: string } | null;
}

export interface EnquiryDetail {
  enquiry: Enquiry;
  customer: { id: number; fullName: string; email: string; phone: string | null };
  booking: Booking | null;
  responses: EnquiryResponse[];
  statusHistory: StatusChange[];
}
