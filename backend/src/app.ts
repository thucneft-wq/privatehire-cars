// Builds the Express app: middleware, routes, error handling.
import cookieParser from "cookie-parser";
import express from "express";
import { pingDatabase } from "./db.js";
import { errorHandler, notFoundHandler } from "./errors.js";
import { customerAuthRouter } from "./routes/customerAuth.js";
import { customerAvailabilityRouter } from "./routes/customerAvailability.js";
import { customerBookingsRouter } from "./routes/customerBookings.js";
import { customerEnquiriesRouter } from "./routes/customerEnquiries.js";
import { customerNotificationsRouter } from "./routes/customerNotifications.js";
import { staffAuthRouter } from "./routes/staffAuth.js";
import { staffAvailabilityRouter } from "./routes/staffAvailability.js";
import { staffBookingsRouter } from "./routes/staffBookings.js";
import { staffCustomersRouter } from "./routes/staffCustomers.js";
import { staffDriversRouter } from "./routes/staffDrivers.js";
import { staffEnquiriesRouter } from "./routes/staffEnquiries.js";
import { staffResponsesRouter } from "./routes/staffResponses.js";
import { staffVehiclesRouter } from "./routes/staffVehicles.js";
import { devRouter } from "./routes/dev.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  // API answers depend on the session cookie: never let the browser reuse a cached copy
  // (Back/Forward navigation would otherwise replay an old signed-in /me after Log Out).
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  app.get("/api/health", async (_req, res) => {
    const dbUp = await pingDatabase();
    res.status(dbUp ? 200 : 503).json({ status: dbUp ? "ok" : "error", database: dbUp ? "up" : "down" });
  });

  app.use("/api/customer/auth", customerAuthRouter);
  app.use("/api/customer/availability", customerAvailabilityRouter);
  app.use("/api/customer/bookings", customerBookingsRouter);
  app.use("/api/customer/enquiries", customerEnquiriesRouter);
  app.use("/api/customer/notifications", customerNotificationsRouter);
  app.use("/api/staff/auth", staffAuthRouter);
  app.use("/api/staff/availability", staffAvailabilityRouter);
  app.use("/api/staff/bookings", staffBookingsRouter);
  app.use("/api/staff/customers", staffCustomersRouter);
  app.use("/api/staff/drivers", staffDriversRouter);
  app.use("/api/staff/enquiries", staffEnquiriesRouter);
  app.use("/api/staff/vehicles", staffVehiclesRouter);
  app.use("/api/staff", staffResponsesRouter); // /responses/:id/retry, /email-settings
  // Test helper: read a verification code that was not really emailed (MOCK provider / reserved test address).
  // Never mounted in production.
  if (process.env.NODE_ENV !== "production") {
    app.use("/api/dev", devRouter);
  }

  app.use("/api", notFoundHandler);
  app.use(errorHandler);
  return app;
}
