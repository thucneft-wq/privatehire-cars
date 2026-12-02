// /api/staff/bookings (SCRUM-27)
import { Router } from "express";
import { validationError } from "../errors.js";
import { requireStaff } from "../middleware/requireStaff.js";
import {
  completeStaffBooking,
  createStaffBooking,
  CreateStaffBookingBody,
  getStaffBookingByRef,
  listStaffBookings,
  recordStaffBookingPayment,
  sendDriverArrivalNotification,
} from "../services/staffBookingService.js";

export const staffBookingsRouter = Router();
staffBookingsRouter.use(requireStaff);

staffBookingsRouter.get("/", async (req, res) => {
  const bookings = await listStaffBookings({
    q: typeof req.query.q === "string" ? req.query.q : undefined,
    channel: typeof req.query.channel === "string" ? req.query.channel : undefined,
    status: typeof req.query.status === "string" ? req.query.status : undefined,
    journeyStatus: typeof req.query.journeyStatus === "string" ? req.query.journeyStatus : undefined,
  });
  res.json({ bookings });
});

staffBookingsRouter.get("/:ref", async (req, res) => {
  const booking = await getStaffBookingByRef(String(req.params.ref ?? ""));
  res.json({ booking });
});

staffBookingsRouter.post("/", async (req, res) => {
  // Preserve the existing time-field rule and show its message in Staff Web.
  const rawTime = req.body?.journeyTime;
  if (typeof rawTime === "string") {
    const time = CreateStaffBookingBody.shape.journeyTime.safeParse(rawTime);
    if (!time.success) {
      throw validationError({
        journeyTime: rawTime.trim() ? time.error.issues[0].message : "Journey time is required.",
      });
    }
  }
  // Keep staff-booking field guidance from the schema (for example capacity).
  const parsed = CreateStaffBookingBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0] ?? "body");
      fields[field] ??= issue.message;
    }
    throw validationError(fields);
  }
  const body = parsed.data;
  const { booking, created } = await createStaffBooking(
    res.locals.staffId!,
    res.locals.sessionIssuedAt!,
    body,
  );
  res.status(created ? 201 : 200).json({ booking });
});

staffBookingsRouter.post("/:ref/complete", async (req, res) => {
  const booking = await completeStaffBooking(res.locals.staffId!, String(req.params.ref ?? ""));
  res.json({ booking });
});

staffBookingsRouter.post("/:ref/record-payment", async (req, res) => {
  const method = typeof req.body?.method === "string" ? req.body.method : undefined;
  const booking = await recordStaffBookingPayment(res.locals.staffId!, String(req.params.ref ?? ""), method);
  res.json({ booking });
});

staffBookingsRouter.post("/:ref/driver-arrival-notification", async (req, res) => {
  const notification = await sendDriverArrivalNotification(res.locals.staffId!, String(req.params.ref ?? ""));
  res.json({ notification });
});
