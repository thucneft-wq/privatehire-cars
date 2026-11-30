// Request schema for saving a trip (POST /api/customer/bookings).
// The app saves a trip automatically once a vehicle is available — the customer then reviews the price and pays (SCRUM-72…90).
import { z } from "zod";
import { resolveLocationCoordinates } from "../../../app/src/data/locations";
import { estimateJourneyDistanceAndDuration } from "../../../app/src/data/pricing";
import { validationError } from "../errors.js";

// Same titles as app/src/data/services.ts (what Staff Portal shows).
export const SERVICE_NAMES = [
  "Local Travel",
  "Long-Distance",
  "Airport Transfer",
  "Hotel Transfer",
  "Airport Meet & Greet",
  "Driver & Car Daily Hire",
] as const;

// App vehicle keys → label stored in bookings.vehicle_size, with the seat limit of each.
export const VEHICLES = {
  standard: { label: "Standard Car", maxPassengers: 4 },
  "seven-seater": { label: "Seven-Seater", maxPassengers: 6 },
} as const;

export function isValidCalendarDate(date: string): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date)) return false;
  return new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}

// Journey date/time is UK local time; the DB stores UTC. Works across GMT/BST changes.
export function londonToUtc(date: string, time: string): Date {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const offsetMs = (d: Date) => {
    const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - d.getTime();
  };
  const naive = Date.parse(`${date}T${time}:00Z`);
  const guess = naive - offsetMs(new Date(naive));
  return new Date(naive - offsetMs(new Date(guess)));
}

/**
 * Verifies that a YYYY-MM-DD + HH:mm pair actually exists in Europe/London
 * (rejects nonexistent spring-forward times like 01:30 on DST transition day).
 */
export function isValidLondonLocalDateTime(date: string, time: string): boolean {
  const utc = londonToUtc(date, time);
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const p = Object.fromEntries(fmt.formatToParts(utc).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}` === `${date} ${time}`;
}

const place = z.string().trim().min(1, "Location is required.").max(255, "Location is too long.");
const optLat = z.number().finite().min(-90).max(90).nullable().optional();
const optLng = z.number().finite().min(-180).max(180).nullable().optional();

export function resolveJourneyRoute(input: {
  pickupLocation: string;
  destination: string;
  pickupLat?: number | null;
  pickupLng?: number | null;
  destinationLat?: number | null;
  destinationLng?: number | null;
}) {
  const pickupResolved =
    typeof input.pickupLat === "number" &&
    Number.isFinite(input.pickupLat) &&
    typeof input.pickupLng === "number" &&
    Number.isFinite(input.pickupLng)
      ? { lat: Number(input.pickupLat.toFixed(6)), lng: Number(input.pickupLng.toFixed(6)) }
      : resolveLocationCoordinates(input.pickupLocation);

  const destResolved =
    typeof input.destinationLat === "number" &&
    Number.isFinite(input.destinationLat) &&
    typeof input.destinationLng === "number" &&
    Number.isFinite(input.destinationLng)
      ? { lat: Number(input.destinationLat.toFixed(6)), lng: Number(input.destinationLng.toFixed(6)) }
      : resolveLocationCoordinates(input.destination);

  const fields: Record<string, string> = {};
  if (!pickupResolved) {
    fields.pickupLocation = "Select a supported Manchester location, postcode, or pin on the map.";
  }
  if (!destResolved) {
    fields.destination = "Select a supported Manchester location, postcode, or pin on the map.";
  }
  if (Object.keys(fields).length > 0) {
    throw validationError(fields, Object.values(fields)[0]);
  }

  const estimate = estimateJourneyDistanceAndDuration(pickupResolved!, destResolved!);
  return {
    pickupLat: pickupResolved!.lat,
    pickupLng: pickupResolved!.lng,
    destinationLat: destResolved!.lat,
    destinationLng: destResolved!.lng,
    estimatedDistanceMiles: estimate.estimatedDistanceMiles,
    estimatedDurationMinutes: estimate.estimatedDurationMinutes,
  };
}

export const CreateBookingBody = z
  .object({
    serviceName: z.enum(SERVICE_NAMES),
    pickupLocation: place,
    destination: place,
    pickupLat: optLat,
    pickupLng: optLng,
    destinationLat: optLat,
    destinationLng: optLng,
    journeyDate: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "Journey date must be YYYY-MM-DD."),
    journeyTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Journey time must be HH:mm (24-hour UK time)."),
    passengerCount: z.number().int("Passenger count must be a whole number.").min(1, "Passenger count must be at least 1."),
    vehicleSize: z.enum(["standard", "seven-seater"]),
  })
  .superRefine((b, ctx) => {
    if (b.destination.toLowerCase() === b.pickupLocation.toLowerCase()) {
      ctx.addIssue({
        code: "custom",
        path: ["destination"],
        message: "Destination must be different from pickup location.",
      });
    }
    if (!isValidCalendarDate(b.journeyDate)) {
      ctx.addIssue({ code: "custom", path: ["journeyDate"], message: "Invalid calendar date." });
    } else if (!isValidLondonLocalDateTime(b.journeyDate, b.journeyTime)) {
      ctx.addIssue({
        code: "custom",
        path: ["journeyTime"],
        message: "That time does not exist in UK time (clocks spring forward).",
      });
    } else if (londonToUtc(b.journeyDate, b.journeyTime).getTime() <= Date.now()) {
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
  });
export type CreateBookingBody = z.infer<typeof CreateBookingBody>;

export const AmendBookingBody = z
  .object({
    pickupLocation: place,
    destination: place,
    pickupLat: optLat,
    pickupLng: optLng,
    destinationLat: optLat,
    destinationLng: optLng,
    journeyDate: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "Journey date must be YYYY-MM-DD."),
    journeyTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Journey time must be HH:mm (24-hour UK time)."),
    passengerCount: z.number().int("Passenger count must be a whole number.").min(1, "Passenger count must be at least 1."),
    vehicleSize: z.enum(["standard", "seven-seater"]),
    idempotencyKey: z.string().trim().min(8).max(64).optional(),
    settlement: z
      .object({
        paymentMethod: z.enum(["visa", "mastercard", "amex", "paypal", "apple_pay", "google_pay"]),
        cardholderName: z.string().trim().max(100).optional(),
        cardNumber: z.string().trim().max(30).optional(),
        expiry: z.string().trim().max(10).optional(),
        cvv: z.string().trim().max(6).optional(),
        billingPostcode: z.string().trim().max(12).optional(),
        walletEmail: z.string().trim().max(254).optional(),
        simulateOutcome: z.enum(["approve", "decline"]).optional(),
      })
      .optional(),
  })
  .superRefine((b, ctx) => {
    if (b.destination.toLowerCase() === b.pickupLocation.toLowerCase()) {
      ctx.addIssue({
        code: "custom",
        path: ["destination"],
        message: "Destination must be different from pickup location.",
      });
    }
    if (!isValidCalendarDate(b.journeyDate)) {
      ctx.addIssue({ code: "custom", path: ["journeyDate"], message: "Invalid calendar date." });
    } else if (!isValidLondonLocalDateTime(b.journeyDate, b.journeyTime)) {
      ctx.addIssue({
        code: "custom",
        path: ["journeyTime"],
        message: "That time does not exist in UK time (clocks spring forward).",
      });
    } else if (londonToUtc(b.journeyDate, b.journeyTime).getTime() <= Date.now()) {
      ctx.addIssue({
        code: "custom",
        path: ["journeyTime"],
        message: "Amended journey date and time must be in the future (UK time).",
      });
    }
    if (b.passengerCount > VEHICLES[b.vehicleSize].maxPassengers) {
      ctx.addIssue({
        code: "custom",
        path: ["passengerCount"],
        message: `${VEHICLES[b.vehicleSize].label} allows up to ${VEHICLES[b.vehicleSize].maxPassengers} passengers.`,
      });
    }
  });
export type AmendBookingBody = z.infer<typeof AmendBookingBody>;
