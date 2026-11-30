// Non-destructive unit tests for Task 02 server-side booking & customer availability validation.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CreateBookingBody } from "../src/validation/bookings.js";
import { CustomerAvailabilityQuery } from "../src/validation/fleet.js";

const BASE_BOOKING = {
  serviceName: "Airport Transfer" as const,
  pickupLocation: "Manchester Piccadilly, M1 2PB",
  destination: "Manchester Airport Terminal 2, M90 4FF",
  journeyDate: "2027-07-15",
  journeyTime: "14:30",
  passengerCount: 3,
  vehicleSize: "standard" as const,
};

describe("Task 02 server-side booking & customer availability validation", () => {
  it("accepts valid future booking and customer availability inputs", () => {
    assert.equal(CreateBookingBody.safeParse(BASE_BOOKING).success, true);
    assert.equal(
      CustomerAvailabilityQuery.safeParse({
        journeyDate: "2027-07-15",
        journeyTime: "14:30",
        passengerCount: 4,
        vehicleSize: "standard",
      }).success,
      true,
    );
  });

  it("rejects invalid calendar dates and past departures (Europe/London)", () => {
    const badCalendar = CreateBookingBody.safeParse({ ...BASE_BOOKING, journeyDate: "2027-02-30" });
    assert.equal(badCalendar.success, false);

    const pastBooking = CreateBookingBody.safeParse({ ...BASE_BOOKING, journeyDate: "2024-01-10", journeyTime: "09:00" });
    assert.equal(pastBooking.success, false);
    if (!pastBooking.success) {
      assert.equal(pastBooking.error.issues[0].path[0], "journeyTime");
    }

    const pastAvail = CustomerAvailabilityQuery.safeParse({
      journeyDate: "2024-01-10",
      journeyTime: "09:00",
      passengerCount: 2,
      vehicleSize: "standard",
    });
    assert.equal(pastAvail.success, false);
  });

  it("rejects identical pickup and destination (case-insensitive trimmed)", () => {
    const same = CreateBookingBody.safeParse({
      ...BASE_BOOKING,
      pickupLocation: "  Piccadilly Station  ",
      destination: "piccadilly station",
    });
    assert.equal(same.success, false);
    if (!same.success) {
      assert.equal(same.error.issues[0].path[0], "destination");
    }
  });

  it("enforces passenger capacity and supported vehicle categories", () => {
    const overStandard = CreateBookingBody.safeParse({ ...BASE_BOOKING, passengerCount: 5, vehicleSize: "standard" });
    assert.equal(overStandard.success, false);

    const okSeven = CreateBookingBody.safeParse({ ...BASE_BOOKING, passengerCount: 6, vehicleSize: "seven-seater" });
    assert.equal(okSeven.success, true);

    const overSeven = CreateBookingBody.safeParse({ ...BASE_BOOKING, passengerCount: 7, vehicleSize: "seven-seater" });
    assert.equal(overSeven.success, false);

    const badCat = CreateBookingBody.safeParse({ ...BASE_BOOKING, vehicleSize: "minibus" });
    assert.equal(badCat.success, false);
  });
});
