// /api/customer/bookings
import { Router } from "express";
import { requireCustomer } from "../middleware/requireCustomer.js";
import { amendCustomerBooking, createCustomerBooking, listCustomerBookings, recheckCustomerBookingHold } from "../services/customerEnquiryService.js";
import { z } from "zod";
import { applyBookingVoucher, getCheckoutBooking, payBooking } from "../services/checkoutService.js";
import { getJourneyReview, submitJourneyReview } from "../services/reviewService.js";
import { PayBookingBody } from "../validation/checkout.js";
import { parseInput } from "../validation/auth.js";
import { AmendBookingBody, CreateBookingBody } from "../validation/bookings.js";
import { CreateReviewBody } from "../validation/reviews.js";

export const customerBookingsRouter = Router();
customerBookingsRouter.use(requireCustomer);

customerBookingsRouter.get("/", async (_req, res) => {
  res.json({ bookings: await listCustomerBookings(res.locals.customerId!) });
});

// Saves the trip once a vehicle is available (201 new, 200 when the same trip was already saved).
customerBookingsRouter.post("/", async (req, res) => {
  const body = parseInput(CreateBookingBody, req.body);
  const { booking, created } = await createCustomerBooking(res.locals.customerId!, body);
  res.status(created ? 201 : 200).json({ booking });
});

// Checkout: one saved trip (own bookings only) and the simulated payment for it.
customerBookingsRouter.get("/:ref", async (req, res) => {
  res.json({ booking: await getCheckoutBooking(res.locals.customerId!, req.params.ref) });
});

// In-place booking amendment (SCRUM-24): preserves booking_ref, enforces >= 24h cutoff & transactional allocation.
customerBookingsRouter.patch("/:ref", async (req, res) => {
  const body = parseInput(AmendBookingBody, req.body);
  res.json(await amendCustomerBooking(res.locals.customerId!, req.params.ref, body));
});

customerBookingsRouter.post("/:ref/recheck", async (req, res) => {
  res.json(await recheckCustomerBookingHold(res.locals.customerId!, req.params.ref));
});

const VoucherBody = z.object({ voucherCode: z.string().nullable().optional() });

customerBookingsRouter.post("/:ref/voucher", async (req, res) => {
  const { voucherCode } = parseInput(VoucherBody, req.body);
  res.json(await applyBookingVoucher(res.locals.customerId!, req.params.ref, voucherCode ?? null));
});

customerBookingsRouter.post("/:ref/pay", async (req, res) => {
  const body = parseInput(PayBookingBody, req.body);
  res.json(await payBooking(res.locals.customerId!, req.params.ref, body));
});

// Journey Review (SCRUM-29): owner-only, COMPLETED-only, one review per booking.
customerBookingsRouter.get("/:ref/review", async (req, res) => {
  res.json(await getJourneyReview(res.locals.customerId!, req.params.ref));
});

customerBookingsRouter.post("/:ref/review", async (req, res) => {
  const body = parseInput(CreateReviewBody, req.body);
  res.status(201).json({ review: await submitJourneyReview(res.locals.customerId!, req.params.ref, body) });
});
