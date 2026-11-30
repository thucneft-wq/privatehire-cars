// /api/customer/notifications (SCRUM-14 / SCRUM-23 / SCRUM-28)
import { Router } from "express";
import { requireCustomer } from "../middleware/requireCustomer.js";
import {
  listCustomerDriverArrivalNotifications,
  markCustomerNotificationRead,
  markEnquiryResponseRead,
} from "../services/customerNotificationService.js";

export const customerNotificationsRouter = Router();
customerNotificationsRouter.use(requireCustomer);

customerNotificationsRouter.get("/", async (_req, res) => {
  const data = await listCustomerDriverArrivalNotifications(res.locals.customerId!);
  res.json(data);
});

customerNotificationsRouter.post("/enquiries/:id/read", async (req, res) => {
  const id = Number(req.params.id);
  const result = await markEnquiryResponseRead(res.locals.customerId!, id);
  res.json(result);
});

customerNotificationsRouter.post("/:ref/read", async (req, res) => {
  const result = await markCustomerNotificationRead(res.locals.customerId!, String(req.params.ref ?? ""));
  res.json(result);
});
