// =============================================================
// AmendBookingPage — SCRUM-24 In-Place Booking Amendment
// Edits pickup, destination, date, time, vehicle size & passenger count
// on an existing booking (PATCH /api/customer/bookings/:ref) while preserving booking_ref.
// =============================================================
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import MobileFrame from "../components/MobileFrame";
import Icon from "../components/Icon";
import LocationPicker, {
  resolveInitialLocation,
  type LocationPickerView,
  type LocationTarget,
} from "../components/LocationPicker";
import { CARD, CheckoutHeader, Chip } from "../components/checkout/CheckoutUi";
import { resolveLocationCoordinates } from "../data/locations";
import { estimateJourneyDistanceAndDuration, formatGbp, quoteFare, VEHICLE_LABELS } from "../data/pricing";
import { getCurrentUser } from "../services/auth";
import { amendBooking, formatUkDateTime, getBooking, type Booking, type BookingSettlement, type CheckoutBooking } from "../services/support";
import { validateDestination, validatePickupLocation } from "../validation/journeyValidation";
import {
  isCardPaymentMethod,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  validateCardDetails,
  type CardFieldErrors,
  type PaymentMethod,
} from "../validation/checkoutValidation";

const DEMO_CARDS: Record<"visa" | "mastercard" | "amex", { number: string; expiry: string; cvv: string; postcode?: string }> = {
  visa: { number: "4242 4242 4242 4242", expiry: "08/28", cvv: "123" },
  mastercard: { number: "5555 5555 5555 4444", expiry: "09/28", cvv: "456" },
  amex: { number: "3782 822463 10005", expiry: "11/28", cvv: "1234", postcode: "M1 2PB" },
};

const VEHICLE_KEY: Record<string, "standard" | "seven-seater"> = Object.fromEntries(
  Object.entries(VEHICLE_LABELS).map(([k, v]) => [v, k as "standard" | "seven-seater"]),
);

function ukDateAndTime(iso: string): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; booking: CheckoutBooking }
  | {
      status: "success";
      booking: Booking;
      revisedTotalPence: number;
      fareDeltaPence: number;
      originalPaidPence: number | null;
      settlement: BookingSettlement | null;
    };

export default function AmendBookingPage() {
  const { ref = "" } = useParams();
  const navigate = useNavigate();
  const user = getCurrentUser();

  const [state, setState] = useState<State>({ status: "loading" });
  const [pickupLocation, setPickupLocation] = useState("");
  const [destination, setDestination] = useState("");
  const [pickupCoords, setPickupCoords] = useState<{ x: number; y: number; lat: string; lng: string; latNum: number; lngNum: number } | null>(null);
  const [destinationCoords, setDestinationCoords] = useState<{ x: number; y: number; lat: string; lng: string; latNum: number; lngNum: number } | null>(null);
  const [pickerState, setPickerState] = useState<{ target: LocationTarget; view: LocationPickerView } | null>(null);
  const [journeyDate, setJourneyDate] = useState("");
  const [journeyTime, setJourneyTime] = useState("");
  const [vehicleSize, setVehicleSize] = useState<"standard" | "seven-seater">("standard");
  const [passengerCount, setPassengerCount] = useState(1);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [bannerError, setBannerError] = useState("");
  const [saving, setSaving] = useState(false);

  // Paid upgrade simulated settlement state (DEC-02)
  const [settlementMethod, setSettlementMethod] = useState<PaymentMethod>("visa");
  const [cardholderName, setCardholderName] = useState(user?.fullName ?? "");
  const [cardNumber, setCardNumber] = useState("");
  const [expiry, setExpiry] = useState("");
  const [cvv, setCvv] = useState("");
  const [billingPostcode, setBillingPostcode] = useState("");
  const [simulateDecline, setSimulateDecline] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => `amd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  useEffect(() => {
    let active = true;
    void getBooking(ref).then((r) => {
      if (!active) return;
      if (!r.ok) {
        if (r.reason === "signedOut") return navigate("/login", { replace: true });
        setState({ status: "error", message: r.message });
        return;
      }
      const b = r.data.booking;
      const uk = ukDateAndTime(b.journeyDateTime);
      const initPickup = resolveInitialLocation(b.pickupLocation, "pickup");
      const initDest = resolveInitialLocation(b.destination, "destination");
      setPickupLocation(b.pickupLocation);
      setDestination(b.destination);
      if (b.pickupLat != null && b.pickupLng != null) {
        setPickupCoords({
          ...initPickup.pin,
          lat: Number(b.pickupLat).toFixed(4),
          lng: Math.abs(Number(b.pickupLng)).toFixed(4),
          latNum: Number(b.pickupLat),
          lngNum: Number(b.pickupLng),
        });
      } else {
        setPickupCoords(resolveLocationCoordinates(b.pickupLocation) ? { ...initPickup.pin, ...initPickup.coords } : null);
      }
      if (b.destinationLat != null && b.destinationLng != null) {
        setDestinationCoords({
          ...initDest.pin,
          lat: Number(b.destinationLat).toFixed(4),
          lng: Math.abs(Number(b.destinationLng)).toFixed(4),
          latNum: Number(b.destinationLat),
          lngNum: Number(b.destinationLng),
        });
      } else {
        setDestinationCoords(resolveLocationCoordinates(b.destination) ? { ...initDest.pin, ...initDest.coords } : null);
      }
      setJourneyDate(uk.date);
      setJourneyTime(uk.time);
      setVehicleSize(VEHICLE_KEY[b.vehicleSize] ?? "standard");
      setPassengerCount(b.passengerCount);
      setState({ status: "ready", booking: b });
    });
    return () => {
      active = false;
    };
  }, [ref, navigate]);

  if (state.status === "loading") {
    return (
      <MobileFrame>
        <div role="status" className="flex flex-1 items-center justify-center text-[14px] text-[#64748b]">
          Loading booking for amendment…
        </div>
      </MobileFrame>
    );
  }

  if (state.status === "error") {
    return (
      <MobileFrame>
        <main className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <h1 className="text-[20px] font-bold text-[#0b2341]">{state.message}</h1>
          <button type="button" onClick={() => navigate("/bookings")} className="h-12 w-full cursor-pointer rounded-xl bg-[#0b2341] text-[15px] font-semibold text-white">
            Back to Activity
          </button>
        </main>
      </MobileFrame>
    );
  }

  if (state.status === "success") {
    const { booking, revisedTotalPence, fareDeltaPence, originalPaidPence, settlement } = state;
    return (
      <MobileFrame>
        <CheckoutHeader
          title="Amendment Confirmed"
          subtitle={`Ref #${booking.bookingRef}`}
          onBack={() => navigate(`/bookings/${booking.bookingRef}`)}
          onClose={() => navigate("/home")}
          avatarName={user?.fullName ?? "Guest"}
        />
        <main className="flex flex-1 flex-col gap-4 px-5 pt-4 pb-8" data-testid="amendment-success">
          <section className="flex flex-col items-center gap-2 text-center">
            <span className="flex size-16 items-center justify-center rounded-full bg-[#dcfce7] text-[#166534]">
              <Icon name="check" size={28} strokeWidth={3} />
            </span>
            <h1 className="text-[21px] font-bold text-[#0b2341]">Booking Amended</h1>
            <p className="text-[13.5px] text-[#475569]">
              Your booking reference <strong>#{booking.bookingRef}</strong> has been updated.
            </p>
          </section>

          <section className={`${CARD} p-4`}>
            <dl className="flex flex-col gap-2 text-[13px]">
              <div className="flex justify-between gap-3">
                <dt className="text-[#64748b]">Booking Reference</dt>
                <dd data-testid="amended-booking-ref" className="font-bold text-[#0284c7]">
                  #{booking.bookingRef}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#64748b]">Pickup</dt>
                <dd className="text-right font-semibold text-[#0b2341]">{booking.pickupLocation}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#64748b]">Destination</dt>
                <dd className="text-right font-semibold text-[#0b2341]">{booking.destination}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#64748b]">Date &amp; Time</dt>
                <dd className="text-right font-semibold text-[#0b2341]">{formatUkDateTime(booking.journeyDateTime)} (UK)</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#64748b]">Vehicle</dt>
                <dd className="text-right font-semibold text-[#0b2341]">
                  {booking.vehicleSize} · {booking.passengerCount} pax
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#64748b]">Confirmed Fare</dt>
                <dd data-testid="amended-confirmed-fare" className="text-right font-bold text-[#0b2341]">
                  {formatGbp(revisedTotalPence)}
                </dd>
              </div>
            </dl>
            {settlement && (
              <div data-testid="amendment-settlement-confirmation" className="mt-3 rounded-xl bg-[#eef3fb] p-3 text-[12.5px] text-[#0b2341]">
                <p className="font-bold">
                  {settlement.txType === "ADDITIONAL_PAYMENT"
                    ? `Simulated Additional Payment: +${formatGbp(settlement.amountPence)}`
                    : `Simulated Refund Issued: -${formatGbp(settlement.amountPence)}`}
                </p>
                <p className="mt-0.5 text-[#475569]">
                  Settlement Ref: <strong data-testid="amendment-settlement-ref">{settlement.settlementRef}</strong>
                  {originalPaidPence !== null ? ` · Previous Paid: ${formatGbp(originalPaidPence)}` : ""}
                </p>
              </div>
            )}
            {!settlement && originalPaidPence !== null && fareDeltaPence === 0 && (
              <p className="mt-3 rounded-xl bg-[#eef3fb] p-3 text-[12.5px] text-[#334155]">
                No additional payment or refund required. Amount already paid remains {formatGbp(originalPaidPence)}.
              </p>
            )}
          </section>

          <button
            type="button"
            data-testid="back-to-details-btn"
            onClick={() => navigate(`/bookings/${booking.bookingRef}`)}
            className="flex h-12 w-full cursor-pointer items-center justify-center rounded-xl bg-[#0284c7] text-[15px] font-semibold text-white"
          >
            View Updated Booking Details
          </button>
        </main>
      </MobileFrame>
    );
  }

  const { booking } = state;
  if (pickerState) {
    return (
      <LocationPicker
        target={pickerState.target}
        initialView={pickerState.view}
        currentAddress={pickerState.target === "pickup" ? pickupLocation : destination}
        currentCoords={pickerState.target === "pickup" ? pickupCoords : destinationCoords}
        onSelect={(selected) => {
          if (pickerState.target === "pickup") {
            setPickupLocation(selected.address);
            setPickupCoords({
              x: selected.x,
              y: selected.y,
              lat: selected.lat,
              lng: selected.lng,
              latNum: selected.latNum,
              lngNum: selected.lngNum,
            });
            setFieldErrors((prev) => ({ ...prev, pickupLocation: undefined as unknown as string }));
          } else {
            setDestination(selected.address);
            setDestinationCoords({
              x: selected.x,
              y: selected.y,
              lat: selected.lat,
              lng: selected.lng,
              latNum: selected.latNum,
              lngNum: selected.lngNum,
            });
            setFieldErrors((prev) => ({ ...prev, destination: undefined as unknown as string }));
          }
          setPickerState(null);
        }}
        onClose={() => setPickerState(null)}
      />
    );
  }
  const isPaid = booking.status === "PAID";
  const maxPax = vehicleSize === "standard" ? 4 : 6;
  const isOnlineBooking = (booking.bookingChannel ?? "ONLINE") === "ONLINE";
  const pricingModel = booking.pricingModel ?? "FLAT_V1";
  const resolvedPickup =
    pickupCoords != null
      ? { lat: pickupCoords.latNum, lng: pickupCoords.lngNum }
      : resolveLocationCoordinates(pickupLocation);
  const resolvedDest =
    destinationCoords != null
      ? { lat: destinationCoords.latNum, lng: destinationCoords.lngNum }
      : resolveLocationCoordinates(destination);
  const distanceEstimate =
    pricingModel === "DISTANCE_V2" && resolvedPickup && resolvedDest
      ? estimateJourneyDistanceAndDuration(resolvedPickup, resolvedDest)
      : null;
  const revisedFare = quoteFare(VEHICLE_LABELS[vehicleSize], {
    applyOnlineDiscount: isOnlineBooking,
    voucherCode: booking.fare.voucherCode ?? null,
    pricingModel,
    distanceMiles: distanceEstimate?.estimatedDistanceMiles ?? booking.estimatedDistanceMiles ?? null,
  })!;
  const currentPaidPence = isPaid ? booking.fare.totalPence : 0;
  const originalFarePence = isPaid ? (booking.originalFarePence ?? booking.fare.totalPence) : 0;
  const fareDeltaPence = isPaid ? revisedFare.totalPence - currentPaidPence : 0;
  const needsAdditionalPayment = isPaid && fareDeltaPence > 0;
  const hasSimulatedRefund = isPaid && fareDeltaPence < 0;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving) return;
    setBannerError("");

    const errs: Record<string, string> = {};
    const pErr = validatePickupLocation(pickupLocation);
    if (pErr) errs.pickupLocation = pErr;
    const dErr = validateDestination(destination, pickupLocation);
    if (dErr) errs.destination = dErr;
    if (pricingModel === "DISTANCE_V2") {
      if (!errs.pickupLocation && !resolvedPickup) {
        errs.pickupLocation = "Select a supported Manchester location, postcode, or pin on the map.";
      }
      if (!errs.destination && !resolvedDest) {
        errs.destination = "Select a supported Manchester location, postcode, or pin on the map.";
      }
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(journeyDate)) errs.journeyDate = "Enter a valid date (YYYY-MM-DD).";
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(journeyTime)) errs.journeyTime = "Enter a valid 24h UK time (HH:mm).";
    if (passengerCount < 1 || passengerCount > maxPax) errs.passengerCount = `${VEHICLE_LABELS[vehicleSize]} allows up to ${maxPax} passengers.`;

    if (needsAdditionalPayment && isCardPaymentMethod(settlementMethod)) {
      const cardErrs: CardFieldErrors = validateCardDetails(settlementMethod, {
        cardholderName,
        cardNumber,
        expiry,
        cvv,
        billingPostcode,
      });
      for (const [k, v] of Object.entries(cardErrs)) {
        if (v) errs[k] = v;
      }
    }

    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setSaving(true);
    const res = await amendBooking(booking.bookingRef, {
      pickupLocation: pickupLocation.trim(),
      destination: destination.trim(),
      pickupLat: resolvedPickup?.lat ?? null,
      pickupLng: resolvedPickup?.lng ?? null,
      destinationLat: resolvedDest?.lat ?? null,
      destinationLng: resolvedDest?.lng ?? null,
      journeyDate,
      journeyTime,
      passengerCount,
      vehicleSize,
      idempotencyKey,
      ...(needsAdditionalPayment
        ? {
            settlement: {
              paymentMethod: settlementMethod,
              ...(isCardPaymentMethod(settlementMethod)
                ? {
                    cardholderName,
                    cardNumber,
                    expiry,
                    cvv,
                    ...(settlementMethod === "amex" ? { billingPostcode } : {}),
                  }
                : { walletEmail: user?.email }),
              simulateOutcome: simulateDecline ? "decline" : "approve",
            },
          }
        : {}),
    });
    setSaving(false);

    if (res.ok) {
      setState({
        status: "success",
        booking: res.data.booking,
        revisedTotalPence: res.data.revisedFare.totalPence,
        fareDeltaPence: res.data.fareDeltaPence,
        originalPaidPence: booking.status === "PAID" ? booking.fare.totalPence : null,
        settlement: res.data.settlement,
      });
      return;
    }

    if (res.reason === "signedOut") return navigate("/login", { replace: true });
    if (res.reason === "declined") {
      setIdempotencyKey(`amd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    }
    if (res.fields) setFieldErrors(res.fields as Record<string, string>);
    setBannerError(res.message);
  }

  const inputCls = (err?: string) =>
    `mt-1 w-full rounded-xl border-2 bg-white px-3 py-2.5 text-[14px] text-[#0f172a] outline-none ${
      err ? "border-[#ef4444]" : "border-[#cbd5e1] focus:border-[#0284c7]"
    }`;

  return (
    <MobileFrame>
      <CheckoutHeader
        title="Amend Booking"
        subtitle={`Ref #${booking.bookingRef}`}
        onBack={() => navigate(`/bookings/${booking.bookingRef}`)}
        onClose={() => navigate("/home")}
        avatarName={user?.fullName ?? "Guest"}
      />

      <main className="flex flex-1 flex-col gap-4 px-5 pt-2 pb-8" data-testid="amend-booking-page">
        <div className="flex items-center justify-between">
          <h1 className="text-[20px] font-bold text-[#0b2341]">Edit Journey Details</h1>
          <Chip>#{booking.bookingRef}</Chip>
        </div>

        {bannerError && (
          <section role="alert" data-testid="amendment-error-banner" className="rounded-2xl border border-[#fecaca] bg-[#fef2f2] p-3.5 text-[13px] font-medium text-[#b91c1c]">
            {bannerError}
          </section>
        )}

        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-3.5">
          <section className={`${CARD} flex flex-col gap-3 p-4`}>
            <div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="amend-pickup" className="text-[12.5px] font-semibold text-[#0b2341]">
                  Pickup Location
                </label>
                <button
                  type="button"
                  data-testid="amend-search-pickup"
                  onClick={() => setPickerState({ target: "pickup", view: "search" })}
                  className="flex cursor-pointer items-center gap-1 text-[12.5px] font-semibold text-[#0b5cad] hover:underline"
                >
                  <Icon name="map" size={14} /> Search / Map
                </button>
              </div>
              <input
                id="amend-pickup"
                type="text"
                value={pickupLocation}
                onChange={(e) => {
                  const val = e.target.value;
                  setPickupLocation(val);
                  const r = resolveLocationCoordinates(val);
                  setPickupCoords(
                    r
                      ? {
                          x: 50,
                          y: 42,
                          lat: r.lat.toFixed(4),
                          lng: Math.abs(r.lng).toFixed(4),
                          latNum: r.lat,
                          lngNum: r.lng,
                        }
                      : null,
                  );
                }}
                className={inputCls(fieldErrors.pickupLocation)}
              />
              {pickupCoords && (
                <p data-testid="amend-pickup-coords" className="mt-1 flex items-center gap-1 text-[11px] text-[#475569]">
                  <Icon name="mapPin" size={12} /> Map coords: {pickupCoords.lat}° N, {pickupCoords.lng}° W
                </p>
              )}
              {fieldErrors.pickupLocation && <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">{fieldErrors.pickupLocation}</p>}
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="amend-destination" className="text-[12.5px] font-semibold text-[#0b2341]">
                  Destination
                </label>
                <button
                  type="button"
                  data-testid="amend-search-destination"
                  onClick={() => setPickerState({ target: "destination", view: "search" })}
                  className="flex cursor-pointer items-center gap-1 text-[12.5px] font-semibold text-[#0b5cad] hover:underline"
                >
                  <Icon name="mapPin" size={14} /> Search / Map
                </button>
              </div>
              <input
                id="amend-destination"
                type="text"
                value={destination}
                onChange={(e) => {
                  const val = e.target.value;
                  setDestination(val);
                  const r = resolveLocationCoordinates(val);
                  setDestinationCoords(
                    r
                      ? {
                          x: 50,
                          y: 42,
                          lat: r.lat.toFixed(4),
                          lng: Math.abs(r.lng).toFixed(4),
                          latNum: r.lat,
                          lngNum: r.lng,
                        }
                      : null,
                  );
                }}
                className={inputCls(fieldErrors.destination)}
              />
              {destinationCoords && (
                <p data-testid="amend-destination-coords" className="mt-1 flex items-center gap-1 text-[11px] text-[#475569]">
                  <Icon name="mapPin" size={12} /> Map coords: {destinationCoords.lat}° N, {destinationCoords.lng}° W
                </p>
              )}
              {fieldErrors.destination && <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">{fieldErrors.destination}</p>}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0">
                <label htmlFor="amend-date" className="text-[12.5px] font-semibold text-[#0b2341]">
                  Date (YYYY-MM-DD)
                </label>
                <input id="amend-date" type="date" value={journeyDate} onChange={(e) => setJourneyDate(e.target.value)} className={inputCls(fieldErrors.journeyDate)} />
                {fieldErrors.journeyDate && <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">{fieldErrors.journeyDate}</p>}
              </div>
              <div className="min-w-0">
                <label htmlFor="amend-time" className="text-[12.5px] font-semibold text-[#0b2341]">
                  Time (UK HH:mm)
                </label>
                <input id="amend-time" type="time" value={journeyTime} onChange={(e) => setJourneyTime(e.target.value)} className={inputCls(fieldErrors.journeyTime)} />
                {fieldErrors.journeyTime && <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">{fieldErrors.journeyTime}</p>}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3">
              <div className="min-w-0">
                <label htmlFor="amend-vehicle" className="text-[12.5px] font-semibold text-[#0b2341]">
                  Vehicle Size
                </label>
                <select
                  id="amend-vehicle"
                  value={vehicleSize}
                  onChange={(e) => setVehicleSize(e.target.value as "standard" | "seven-seater")}
                  className={inputCls(fieldErrors.vehicleSize)}
                >
                  <option value="standard">Standard Car (max 4)</option>
                  <option value="seven-seater">Seven-Seater (max 6)</option>
                </select>
              </div>
              <div className="min-w-0">
                <label htmlFor="amend-passengers" className="text-[12.5px] font-semibold text-[#0b2341]">
                  Passengers
                </label>
                <input
                  id="amend-passengers"
                  type="number"
                  min={1}
                  max={6}
                  value={passengerCount}
                  onChange={(e) => setPassengerCount(Number(e.target.value) || 1)}
                  className={inputCls(fieldErrors.passengerCount)}
                />
                {fieldErrors.passengerCount && <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">{fieldErrors.passengerCount}</p>}
              </div>
            </div>
          </section>

          <section data-testid="amend-settlement-summary" className={`${CARD} flex flex-col gap-2.5 p-4`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-semibold tracking-[0.5px] text-[#64748b] uppercase">Fare &amp; Settlement Summary</p>
              {isOnlineBooking && <Chip>15% ONLINE DISCOUNT</Chip>}
            </div>
            <dl className="flex flex-col gap-1.5 text-[13px]">
              {isPaid && (
                <>
                  <div className="flex justify-between">
                    <dt className="text-[#64748b]">Original Booking Fare</dt>
                    <dd data-testid="amend-original-fare" className="font-semibold text-[#0b2341]">{formatGbp(originalFarePence)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-[#64748b]">Amount Already Paid</dt>
                    <dd data-testid="amend-paid-amount" className="font-semibold text-[#0b2341]">{formatGbp(currentPaidPence)}</dd>
                  </div>
                </>
              )}
              {pricingModel === "DISTANCE_V2" && (
                <>
                  {distanceEstimate && (
                    <div className="flex justify-between">
                      <dt className="text-[#64748b]">Estimated Distance</dt>
                      <dd data-testid="amend-estimated-distance" className="font-semibold text-[#0b2341]">
                        {distanceEstimate.estimatedDistanceMiles} miles (~{distanceEstimate.estimatedDurationMinutes} mins)
                      </dd>
                    </div>
                  )}
                  {revisedFare.baseFarePence != null && (
                    <div className="flex justify-between">
                      <dt className="text-[#64748b]">Base Fare</dt>
                      <dd className="text-[#475569]">{formatGbp(revisedFare.baseFarePence)}</dd>
                    </div>
                  )}
                  {revisedFare.distanceChargePence != null && (
                    <div className="flex justify-between">
                      <dt className="text-[#64748b]">Distance Charge</dt>
                      <dd className="text-[#475569]">{formatGbp(revisedFare.distanceChargePence)}</dd>
                    </div>
                  )}
                  {(revisedFare.minimumFareAdjustmentPence ?? 0) > 0 && (
                    <div className="flex justify-between">
                      <dt className="text-[#64748b]">Minimum Fare Adjustment</dt>
                      <dd className="text-[#475569]">{formatGbp(revisedFare.minimumFareAdjustmentPence!)}</dd>
                    </div>
                  )}
                </>
              )}
              <div className="flex justify-between">
                <dt className="text-[#64748b]">Subtotal Before Discounts</dt>
                <dd className="text-[#475569]">{formatGbp(revisedFare.basePence)}</dd>
              </div>
              {isOnlineBooking && (
                <div className="flex justify-between">
                  <dt className="text-[#dc2626]">Online Discount (15%)</dt>
                  <dd className="font-semibold text-[#dc2626]">-{formatGbp(revisedFare.discountPence)}</dd>
                </div>
              )}
              {(revisedFare.voucherDiscountPence ?? 0) > 0 && (
                <div className="flex justify-between">
                  <dt className="text-[#dc2626]">Loyalty Voucher ({revisedFare.voucherCode} · 10%)</dt>
                  <dd className="font-semibold text-[#dc2626]">-{formatGbp(revisedFare.voucherDiscountPence!)}</dd>
                </div>
              )}
              <div className="flex justify-between border-t border-[#e2e8f0] pt-1.5">
                <dt className="font-bold text-[#0b2341]">Revised Fare</dt>
                <dd data-testid="amend-revised-fare" className="text-[16px] font-bold text-[#0b2341]">
                  {formatGbp(revisedFare.totalPence)}
                </dd>
              </div>
              {isPaid && (
                <div className="flex justify-between">
                  <dt className="font-semibold text-[#0b2341]">
                    {needsAdditionalPayment
                      ? "Additional Payment Required"
                      : hasSimulatedRefund
                        ? "Simulated Refund"
                        : "Settlement Difference"}
                  </dt>
                  <dd
                    data-testid="amend-fare-delta"
                    className={`font-bold ${
                      needsAdditionalPayment ? "text-[#0284c7]" : hasSimulatedRefund ? "text-[#166534]" : "text-[#475569]"
                    }`}
                  >
                    {needsAdditionalPayment
                      ? `+${formatGbp(fareDeltaPence)}`
                      : hasSimulatedRefund
                        ? `-${formatGbp(Math.abs(fareDeltaPence))}`
                        : "£0.00"}
                  </dd>
                </div>
              )}
            </dl>
          </section>

          {needsAdditionalPayment && (
            <section data-testid="amend-additional-payment-panel" className={`${CARD} flex flex-col gap-3 p-4`}>
              <div className="flex items-center justify-between">
                <h2 className="text-[14px] font-bold text-[#0b2341]">Simulated Additional Payment</h2>
                <Chip>+{formatGbp(fareDeltaPence)}</Chip>
              </div>
              <p className="text-[12px] text-[#475569]">
                Authorise the fare difference to complete your upgrade (simulated only — no real charge).
              </p>

              <div>
                <label htmlFor="amend-pay-method" className="text-[12.5px] font-semibold text-[#0b2341]">
                  Payment Method
                </label>
                <select
                  id="amend-pay-method"
                  value={settlementMethod}
                  onChange={(e) => {
                    setSettlementMethod(e.target.value as PaymentMethod);
                    setFieldErrors((prev) => ({
                      ...prev,
                      cardNumber: undefined as unknown as string,
                      expiry: undefined as unknown as string,
                      cvv: undefined as unknown as string,
                      billingPostcode: undefined as unknown as string,
                    }));
                  }}
                  className={inputCls()}
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {PAYMENT_METHOD_LABELS[m]}
                    </option>
                  ))}
                </select>
              </div>

              {isCardPaymentMethod(settlementMethod) && (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] text-[#64748b]">Simulated card details only</span>
                    <button
                      type="button"
                      data-testid="amend-demo-card-btn"
                      onClick={() => {
                        const demo = DEMO_CARDS[settlementMethod];
                        if (!cardholderName.trim()) setCardholderName(user?.fullName ?? "Alex Morgan");
                        setCardNumber(demo.number);
                        setExpiry(demo.expiry);
                        setCvv(demo.cvv);
                        if (demo.postcode) setBillingPostcode(demo.postcode);
                        setFieldErrors((prev) => ({
                          ...prev,
                          cardholderName: undefined as unknown as string,
                          cardNumber: undefined as unknown as string,
                          expiry: undefined as unknown as string,
                          cvv: undefined as unknown as string,
                          billingPostcode: undefined as unknown as string,
                        }));
                      }}
                      className="cursor-pointer rounded-lg border border-[#0284c7] bg-[#f0f9ff] px-2.5 py-1 text-[12px] font-semibold text-[#0284c7] hover:bg-[#e0f2fe]"
                    >
                      Use Demo Card Details
                    </button>
                  </div>
                  <div>
                    <label htmlFor="amend-cardholder" className="text-[12.5px] font-semibold text-[#0b2341]">
                      Cardholder Name
                    </label>
                    <input
                      id="amend-cardholder"
                      type="text"
                      value={cardholderName}
                      onChange={(e) => setCardholderName(e.target.value)}
                      placeholder="Alex Morgan"
                      className={inputCls(fieldErrors.cardholderName)}
                    />
                    {fieldErrors.cardholderName && <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">{fieldErrors.cardholderName}</p>}
                  </div>
                  <div>
                    <label htmlFor="amend-cardnumber" className="text-[12.5px] font-semibold text-[#0b2341]">
                      Card Number
                    </label>
                    <input
                      id="amend-cardnumber"
                      type="text"
                      inputMode="numeric"
                      value={cardNumber}
                      onChange={(e) => setCardNumber(e.target.value)}
                      placeholder={settlementMethod === "amex" ? "3782 822463 10005" : "4242 4242 4242 4242"}
                      className={inputCls(fieldErrors.cardNumber)}
                    />
                    {fieldErrors.cardNumber && <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">{fieldErrors.cardNumber}</p>}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="amend-expiry" className="text-[12.5px] font-semibold text-[#0b2341]">
                        Expiry (MM/YY)
                      </label>
                      <input
                        id="amend-expiry"
                        type="text"
                        value={expiry}
                        onChange={(e) => setExpiry(e.target.value)}
                        placeholder="08/28"
                        className={inputCls(fieldErrors.expiry)}
                      />
                      {fieldErrors.expiry && <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">{fieldErrors.expiry}</p>}
                    </div>
                    <div>
                      <label htmlFor="amend-cvv" className="text-[12.5px] font-semibold text-[#0b2341]">
                        {settlementMethod === "amex" ? "CID" : "CVV"}
                      </label>
                      <input
                        id="amend-cvv"
                        type="password"
                        value={cvv}
                        onChange={(e) => setCvv(e.target.value)}
                        placeholder={settlementMethod === "amex" ? "1234" : "123"}
                        className={inputCls(fieldErrors.cvv)}
                      />
                      {fieldErrors.cvv && <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">{fieldErrors.cvv}</p>}
                    </div>
                  </div>
                  {settlementMethod === "amex" && (
                    <div>
                      <label htmlFor="amend-postcode" className="text-[12.5px] font-semibold text-[#0b2341]">
                        Billing Postcode
                      </label>
                      <input
                        id="amend-postcode"
                        type="text"
                        value={billingPostcode}
                        onChange={(e) => setBillingPostcode(e.target.value)}
                        placeholder="M1 2PB"
                        className={inputCls(fieldErrors.billingPostcode)}
                      />
                      {fieldErrors.billingPostcode && <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">{fieldErrors.billingPostcode}</p>}
                    </div>
                  )}
                </>
              )}

              <div className="flex flex-col gap-1.5 rounded-xl bg-[#f8fafc] p-3">
                <p className="text-[11.5px] font-semibold text-[#475569] uppercase">Simulation Outcome</p>
                <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-medium text-[#0b2341]">
                  <input
                    type="radio"
                    name="amendSimulateOutcome"
                    data-testid="amend-simulate-approve"
                    checked={!simulateDecline}
                    onChange={() => setSimulateDecline(false)}
                    className="size-4 accent-[#0284c7]"
                  />
                  <span>Simulate Successful Payment</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-medium text-[#0b2341]">
                  <input
                    type="radio"
                    name="amendSimulateOutcome"
                    data-testid="amend-simulate-decline"
                    checked={simulateDecline}
                    onChange={() => setSimulateDecline(true)}
                    className="size-4 accent-[#dc2626]"
                  />
                  <span>Simulate Declined Payment</span>
                </label>
              </div>
            </section>
          )}

          <button
            type="submit"
            data-testid="submit-amendment-btn"
            disabled={saving}
            className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#0284c7] text-[15px] font-semibold text-white disabled:cursor-wait disabled:bg-[#94a3b8]"
          >
            {saving
              ? "Checking Availability & Settling…"
              : needsAdditionalPayment
                ? `Pay +${formatGbp(fareDeltaPence)} & Save Amendment`
                : hasSimulatedRefund
                  ? `Confirm Refund -${formatGbp(Math.abs(fareDeltaPence))} & Save`
                  : "Save Amendment"}
          </button>

          <button
            type="button"
            onClick={() => navigate(`/bookings/${booking.bookingRef}`)}
            className="mx-auto cursor-pointer text-[14px] font-medium text-[#334155] hover:underline"
          >
            Cancel
          </button>
        </form>
      </main>
    </MobileFrame>
  );
}
