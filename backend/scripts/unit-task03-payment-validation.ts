// Non-destructive unit tests for Task 03 payment method & card validation.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { maskCardLast4, validateCardDetails } from "../../app/src/validation/checkoutValidation.js";
import { PayBookingBody } from "../src/validation/checkout.js";

describe("Task 03 payment method & card validation", () => {
  it("accepts valid Visa, Mastercard, and American Express synthetic cards", () => {
    const fixedNow = new Date("2026-11-29T12:00:00Z");

    assert.deepEqual(
      validateCardDetails("visa", { cardholderName: "Nguyễn Thức", cardNumber: "2345 2345 2345 2345", expiry: "08/28", cvv: "123" }, fixedNow),
      {},
    );
    assert.deepEqual(
      validateCardDetails("mastercard", { cardholderName: "Alex Morgan", cardNumber: "1234 5678 9012 3456", expiry: "09/28", cvv: "456" }, fixedNow),
      {},
    );
    assert.deepEqual(
      validateCardDetails(
        "amex",
        { cardholderName: "Alex Morgan", cardNumber: "1111 222233 44445", expiry: "11/28", cvv: "1234", billingPostcode: "M1 2PB" },
        fixedNow,
      ),
      {},
    );
    assert.equal(maskCardLast4("3782 822463 10005"), "0005");
  });

  it("rejects empty name, wrong digit count, expired cards, wrong CVV/CID length, and missing Amex postcode", () => {
    const fixedNow = new Date("2026-11-29T12:00:00Z");

    const expired = validateCardDetails("visa", { cardholderName: "Alex Morgan", cardNumber: "2345234523452345", expiry: "10/26", cvv: "123" }, fixedNow);
    assert.equal(expired.expiry, "Card has expired.");

    const shortVisa = validateCardDetails("visa", { cardholderName: "", cardNumber: "234523452345", expiry: "08/28", cvv: "123" }, fixedNow);
    assert.ok(shortVisa.cardholderName);
    assert.ok(shortVisa.cardNumber);

    const amexShort = validateCardDetails("amex", { cardholderName: "Alex Morgan", cardNumber: "378282246310005", expiry: "11/28", cvv: "123", billingPostcode: "" }, fixedNow);
    assert.ok(amexShort.cvv);
    assert.ok(amexShort.billingPostcode);
  });

  it("validates supported and unsupported payment methods in PayBookingBody", () => {
    assert.equal(PayBookingBody.safeParse({ phone: "+44 7911 123456", paymentMethod: "paypal" }).success, true);
    assert.equal(PayBookingBody.safeParse({ phone: "+44 7911 123456", paymentMethod: "apple_pay" }).success, true);
    assert.equal(PayBookingBody.safeParse({ phone: "+44 7911 123456", paymentMethod: "google_pay" }).success, true);
    assert.equal(PayBookingBody.safeParse({ phone: "+44 7911 123456", paymentMethod: "crypto" }).success, false);
  });
});
