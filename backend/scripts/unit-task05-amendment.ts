// Non-destructive unit tests for Task 05 booking amendment validation & 24-hour cutoff.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AmendBookingBody } from "../src/validation/bookings.js";
import { AMENDMENT_CUTOFF_MS, getAmendmentEligibility } from "../src/services/customerEnquiryService.js";

describe("Task 05 booking amendment validation & 24h cutoff", () => {
  it("validates editable amendment fields", () => {
    assert.equal(
      AmendBookingBody.safeParse({
        pickupLocation: "Manchester Piccadilly",
        destination: "Manchester Airport T2",
        journeyDate: "2027-11-10",
        journeyTime: "12:00",
        passengerCount: 4,
        vehicleSize: "standard",
      }).success,
      true,
    );

    // Identical pickup & destination rejected
    assert.equal(
      AmendBookingBody.safeParse({
        pickupLocation: "Piccadilly",
        destination: " piccadilly ",
        journeyDate: "2027-11-10",
        journeyTime: "12:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }).success,
      false,
    );

    // Past departure rejected
    assert.equal(
      AmendBookingBody.safeParse({
        pickupLocation: "Piccadilly",
        destination: "Airport",
        journeyDate: "2024-05-01",
        journeyTime: "12:00",
        passengerCount: 2,
        vehicleSize: "standard",
      }).success,
      false,
    );

    // Over-capacity rejected
    assert.equal(
      AmendBookingBody.safeParse({
        pickupLocation: "Piccadilly",
        destination: "Airport",
        journeyDate: "2027-11-10",
        journeyTime: "12:00",
        passengerCount: 5,
        vehicleSize: "standard",
      }).success,
      false,
    );
  });

  it("enforces exact 24-hour amendment cutoff boundary and status gate", () => {
    const now = new Date("2026-12-01T10:00:00Z");
    const exactCutoff = new Date(now.getTime() + AMENDMENT_CUTOFF_MS);
    const justInside = new Date(now.getTime() + AMENDMENT_CUTOFF_MS - 1);

    assert.equal(getAmendmentEligibility(exactCutoff, "CONFIRMED", now).canAmend, true);
    assert.equal(getAmendmentEligibility(justInside, "CONFIRMED", now).canAmend, false);
    assert.equal(getAmendmentEligibility(exactCutoff, "CANCELLED", now).canAmend, false);
    assert.equal(getAmendmentEligibility(exactCutoff, "COMPLETED", now).canAmend, false);
  });
});
