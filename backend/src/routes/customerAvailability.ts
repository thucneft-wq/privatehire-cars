// /api/customer/availability — authenticated customer availability check (SCRUM-18).
// Reuses shared MySQL fleet/driver data without exposing staff/driver PII or reserving resources.
import { Router } from "express";
import { requireCustomer } from "../middleware/requireCustomer.js";
import { checkCustomerAvailability } from "../services/availabilityService.js";
import { parseInput } from "../validation/auth.js";
import { CustomerAvailabilityQuery } from "../validation/fleet.js";

export const customerAvailabilityRouter = Router();
customerAvailabilityRouter.use(requireCustomer);

customerAvailabilityRouter.get("/", async (req, res) => {
  const query = parseInput(CustomerAvailabilityQuery, req.query);
  res.json(await checkCustomerAvailability(query));
});
