// Non-destructive unit tests for Task 04 notification preference validation.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateNotifyEmail, validateNotifyPhone } from "../../app/src/validation/checkoutValidation.js";
import { PayBookingBody } from "../src/validation/checkout.js";

describe("Task 04 notification preference validation", () => {
  it("validates email and SMS notification contacts", () => {
    assert.equal(validateNotifyEmail("alex.morgan@privatehire.test"), "");
    assert.ok(validateNotifyEmail(""));
    assert.ok(validateNotifyEmail("not-an-email"));

    assert.equal(validateNotifyPhone("+44 7911 123456"), "");
    assert.ok(validateNotifyPhone(""));
    assert.ok(validateNotifyPhone("+44 7700 ABC89"));
  });

  it("accepts EMAIL and SMS notificationMethod in PayBookingBody", () => {
    assert.equal(
      PayBookingBody.safeParse({
        notificationMethod: "EMAIL",
        notifyEmail: "alex@privatehire.test",
        paymentMethod: "paypal",
      }).success,
      true,
    );
    assert.equal(
      PayBookingBody.safeParse({
        notificationMethod: "SMS",
        phone: "+44 7911 123456",
        paymentMethod: "apple_pay",
      }).success,
      true,
    );
    assert.equal(
      PayBookingBody.safeParse({
        notificationMethod: "PIGEON",
        paymentMethod: "paypal",
      }).success,
      false,
    );
  });
});
