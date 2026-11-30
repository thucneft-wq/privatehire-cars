// Non-destructive unit tests for SCRUM-109 Slice 1 (pricing, vehicle/driver/availability validation).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { quoteFare } from "../../app/src/data/pricing.js";
import {
  AvailabilityQuery,
  CreateDriverBody,
  CreateVehicleBody,
  normalizeLicenceNumber,
  normalizeRegistration,
} from "../src/validation/fleet.js";

describe("Slice 1 pricing & validation", () => {
  it("keeps 15% online discount by default and removes discount for staff channels (DISTANCE_V2 + FLAT_V1)", () => {
    assert.deepEqual(quoteFare("Standard Car", { pricingModel: "DISTANCE_V2", distanceMiles: 10 }), {
      pricingModel: "DISTANCE_V2",
      distanceMiles: 10,
      baseFarePence: 500,
      distanceChargePence: 2000,
      minimumFareAdjustmentPence: 0,
      basePence: 2500,
      discountPence: 375,
      voucherCode: null,
      voucherDiscountPence: 0,
      totalPence: 2125,
    });
    assert.deepEqual(quoteFare("Seven-Seater", { pricingModel: "DISTANCE_V2", distanceMiles: 10 }), {
      pricingModel: "DISTANCE_V2",
      distanceMiles: 10,
      baseFarePence: 800,
      distanceChargePence: 3000,
      minimumFareAdjustmentPence: 0,
      basePence: 3800,
      discountPence: 570,
      voucherCode: null,
      voucherDiscountPence: 0,
      totalPence: 3230,
    });

    assert.deepEqual(quoteFare("Standard Car", { applyOnlineDiscount: false, pricingModel: "DISTANCE_V2", distanceMiles: 10 }), {
      pricingModel: "DISTANCE_V2",
      distanceMiles: 10,
      baseFarePence: 500,
      distanceChargePence: 2000,
      minimumFareAdjustmentPence: 0,
      basePence: 2500,
      discountPence: 0,
      voucherCode: null,
      voucherDiscountPence: 0,
      totalPence: 2500,
    });
    assert.deepEqual(quoteFare("Seven-Seater", { applyOnlineDiscount: false, pricingModel: "DISTANCE_V2", distanceMiles: 10 }), {
      pricingModel: "DISTANCE_V2",
      distanceMiles: 10,
      baseFarePence: 800,
      distanceChargePence: 3000,
      minimumFareAdjustmentPence: 0,
      basePence: 3800,
      discountPence: 0,
      voucherCode: null,
      voucherDiscountPence: 0,
      totalPence: 3800,
    });

    // Legacy FLAT_V1 regression coverage
    assert.equal(quoteFare("Standard Car", { pricingModel: "FLAT_V1" })?.totalPence, 8075);
    assert.equal(quoteFare("Seven-Seater", { pricingModel: "FLAT_V1" })?.totalPence, 11475);
    assert.equal(quoteFare("Standard Car", { applyOnlineDiscount: false, pricingModel: "FLAT_V1" })?.totalPence, 9500);
    assert.equal(quoteFare("Seven-Seater", { applyOnlineDiscount: false, pricingModel: "FLAT_V1" })?.totalPence, 13500);
  });

  it("validates vehicle fields, optional vehicleCategory defaulting to standard, and positive integer capacity", () => {
    const omittedCat = CreateVehicleBody.safeParse({
      registrationNumber: " ab12 cde ",
      make: "Ford",
      model: "Tourneo",
      colour: "Silver",
      passengerCapacity: 8,
    });
    assert.equal(omittedCat.success, true);
    if (omittedCat.success) assert.equal(omittedCat.data.vehicleCategory, "standard");
    assert.equal(normalizeRegistration(" ab12 cde "), "AB12CDE");

    const explicitSeven = CreateVehicleBody.safeParse({
      registrationNumber: "XY99 MPV",
      make: "Ford",
      model: "Galaxy",
      colour: "Blue",
      passengerCapacity: 7,
      vehicleCategory: "seven-seater",
    });
    assert.equal(explicitSeven.success, true);
    if (explicitSeven.success) assert.equal(explicitSeven.data.vehicleCategory, "seven-seater");

    const badCat = CreateVehicleBody.safeParse({
      registrationNumber: "XY99 MPV",
      make: "Ford",
      model: "Galaxy",
      colour: "Blue",
      passengerCapacity: 7,
      vehicleCategory: "limousine",
    });
    assert.equal(badCat.success, false);

    for (const badCap of [0, -2, 4.5]) {
      const bad = CreateVehicleBody.safeParse({
        registrationNumber: "AB12 CDE",
        make: "Ford",
        model: "Tourneo",
        colour: "Silver",
        passengerCapacity: badCap,
      });
      assert.equal(bad.success, false);
    }
  });

  it("validates driver fields and normalizes licence numbers", () => {
    const ok = CreateDriverBody.safeParse({
      fullName: "Sam Reid",
      phone: "+44 7700 900111",
      email: "SAM.REID@EXAMPLE.COM",
      licenceNumber: " reid 901234 ",
    });
    assert.equal(ok.success, true);
    assert.equal(normalizeLicenceNumber(" reid 901234 "), "REID901234");

    const bad = CreateDriverBody.safeParse({
      fullName: "Sam Reid",
      phone: "not-a-phone",
      email: "bad-email",
      licenceNumber: "",
    });
    assert.equal(bad.success, false);
  });

  it("validates availability query date, time, DST gaps, past times, and passenger capacity", () => {
    assert.equal(
      AvailabilityQuery.safeParse({
        journeyDate: "2027-12-01",
        journeyTime: "14:30",
        passengerCount: 4,
        vehicleSize: "standard",
      }).success,
      true,
    );
    assert.equal(
      AvailabilityQuery.safeParse({
        journeyDate: "2027-02-30",
        journeyTime: "14:30",
        passengerCount: 2,
      }).success,
      false,
    );
    // Past date rejected (D12J-02)
    assert.equal(
      AvailabilityQuery.safeParse({
        journeyDate: "2025-01-01",
        journeyTime: "10:00",
        passengerCount: 2,
      }).success,
      false,
    );
    // Nonexistent UK DST spring-forward local time rejected (D12J-02)
    assert.equal(
      AvailabilityQuery.safeParse({
        journeyDate: "2027-03-28",
        journeyTime: "01:30",
        passengerCount: 2,
      }).success,
      false,
    );
    assert.equal(
      AvailabilityQuery.safeParse({
        journeyDate: "2027-12-01",
        journeyTime: "14:30",
        passengerCount: 5,
        vehicleSize: "standard",
      }).success,
      false,
    );
  });
});
