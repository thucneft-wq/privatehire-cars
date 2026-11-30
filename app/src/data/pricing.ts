// =============================================================
// pricing.ts — Shared distance-based & legacy flat pricing engine (App, Web & Backend).
// All monetary values are integer pence to prevent floating-point rounding drift.
// =============================================================
import type { LatLng } from "./locations";

export const ONLINE_DISCOUNT_PERCENT = 15;
export const LOYALTY_VOUCHER_CODE = "LOYAL10";
export const LOYALTY_VOUCHER_PERCENT = 10;

export const ROAD_APPROXIMATION_FACTOR = 1.25;
export const AVERAGE_URBAN_SPEED_MPH = 22;

export type PricingModel = "FLAT_V1" | "DISTANCE_V2";

// Legacy flat rates preserved strictly for FLAT_V1 historical bookings & receipts.
export const BASE_FARE_PENCE: Record<string, number> = { "Standard Car": 9500, "Seven-Seater": 13500 };

export interface DistanceRateSpec {
  baseFarePence: number;
  perMilePence: number;
  minimumFarePence: number;
}

export const DISTANCE_RATES_PENCE: Record<string, DistanceRateSpec> = {
  "Standard Car": { baseFarePence: 500, perMilePence: 200, minimumFarePence: 1000 },
  "Seven-Seater": { baseFarePence: 800, perMilePence: 300, minimumFarePence: 1500 },
};

// App vehicle key → label stored in bookings.vehicle_size (same labels as backend/src/validation/bookings.ts).
export const VEHICLE_LABELS: Record<string, string> = { standard: "Standard Car", "seven-seater": "Seven-Seater" };

export interface FareQuote {
  pricingModel?: PricingModel;
  distanceMiles?: number | null;
  baseFarePence?: number;
  distanceChargePence?: number;
  minimumFareAdjustmentPence?: number;
  basePence: number;
  discountPence: number;
  voucherCode?: string | null;
  voucherDiscountPence?: number;
  totalPence: number;
}

export interface JourneyDistanceEstimate {
  straightLineMiles: number;
  estimatedDistanceMiles: number;
  estimatedDurationMinutes: number;
  roadFactor: number;
}

export function haversineMiles(a: LatLng, b: LatLng): number {
  const R = 3958.7613; // Earth radius in statute miles
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function estimateJourneyDistanceAndDuration(
  pickup: LatLng,
  destination: LatLng,
  roadFactor: number = ROAD_APPROXIMATION_FACTOR,
): JourneyDistanceEstimate {
  const straightLineMiles = haversineMiles(pickup, destination);
  const estimatedDistanceMiles = Math.max(0.1, Math.round(straightLineMiles * roadFactor * 10) / 10);
  const estimatedDurationMinutes = Math.max(5, Math.round((estimatedDistanceMiles / AVERAGE_URBAN_SPEED_MPH) * 60));
  return {
    straightLineMiles: Math.round(straightLineMiles * 100) / 100,
    estimatedDistanceMiles,
    estimatedDurationMinutes,
    roadFactor,
  };
}

export function quoteFare(
  vehicleLabel: string,
  options: {
    applyOnlineDiscount?: boolean;
    voucherCode?: string | null;
    pricingModel?: PricingModel;
    distanceMiles?: number | null;
  } = {},
): FareQuote | null {
  const useDistance =
    options.pricingModel === "DISTANCE_V2" ||
    (options.pricingModel !== "FLAT_V1" && typeof options.distanceMiles === "number");

  let pricingModel: PricingModel = "FLAT_V1";
  let baseFarePence: number;
  let distanceChargePence = 0;
  let minimumFareAdjustmentPence = 0;
  let basePence: number;
  let distanceMiles: number | null = null;

  if (useDistance) {
    const spec = DISTANCE_RATES_PENCE[vehicleLabel];
    if (!spec) return null;
    pricingModel = "DISTANCE_V2";
    distanceMiles = Math.max(0, Math.round((options.distanceMiles ?? 0) * 100) / 100);
    baseFarePence = spec.baseFarePence;
    distanceChargePence = Math.round(distanceMiles * spec.perMilePence);
    const rawFarePence = baseFarePence + distanceChargePence;
    minimumFareAdjustmentPence = Math.max(0, spec.minimumFarePence - rawFarePence);
    basePence = rawFarePence + minimumFareAdjustmentPence;
  } else {
    const flatBase = BASE_FARE_PENCE[vehicleLabel];
    if (flatBase === undefined) return null;
    baseFarePence = flatBase;
    basePence = flatBase;
  }

  const applyDiscount = options.applyOnlineDiscount ?? true;
  const discountPence = applyDiscount ? Math.round((basePence * ONLINE_DISCOUNT_PERCENT) / 100) : 0;
  const afterOnlinePence = basePence - discountPence;
  const normalizedVoucher = options.voucherCode?.trim().toUpperCase() || null;
  const hasLoyal10 = normalizedVoucher === LOYALTY_VOUCHER_CODE;
  const voucherDiscountPence = hasLoyal10 ? Math.round((afterOnlinePence * LOYALTY_VOUCHER_PERCENT) / 100) : 0;

  return {
    pricingModel,
    distanceMiles,
    baseFarePence,
    distanceChargePence,
    minimumFareAdjustmentPence,
    basePence,
    discountPence,
    voucherCode: hasLoyal10 ? LOYALTY_VOUCHER_CODE : null,
    voucherDiscountPence,
    totalPence: afterOnlinePence - voucherDiscountPence,
  };
}

export const formatGbp = (pence: number): string => `£${(pence / 100).toFixed(2)}`;
