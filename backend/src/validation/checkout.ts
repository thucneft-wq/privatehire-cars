// Request schema for paying a saved trip (POST /api/customer/bookings/:ref/pay).
// Shared phone, email & card rules live in app/src/validation/checkoutValidation.ts.
import { z } from "zod";
import { NOTIFICATION_METHODS, PAYMENT_METHODS } from "../../../app/src/validation/checkoutValidation";

export const PayBookingBody = z.object({
  notificationMethod: z.enum(NOTIFICATION_METHODS).default("SMS"),
  phone: z.string().default(""),
  notifyEmail: z.string().default(""),
  paymentMethod: z.enum(PAYMENT_METHODS),
  cardholderName: z.string().optional(),
  cardNumber: z.string().optional(),
  expiry: z.string().optional(),
  cvv: z.string().optional(),
  billingPostcode: z.string().optional(),
  walletEmail: z.string().trim().email("Enter a valid wallet email address.").optional().or(z.literal("")),
  expectedTotalPence: z.number().int().positive().optional(),
  simulateOutcome: z.enum(["approve", "decline"]).default("approve"),
});
export type PayBookingBody = z.infer<typeof PayBookingBody>;
