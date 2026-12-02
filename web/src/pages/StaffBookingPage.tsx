// Staff-Assisted Booking page (SCRUM-27).
// Supports creating TELEPHONE or IN_PERSON bookings for a verified customer,
// consuming optional availability handoff state, live availability check,
// and optional simulated payment or 15-minute reservation hold.
import { useEffect, useState, type FormEvent } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { customersApi } from "../api/customers";
import { availabilityApi, staffBookingsApi } from "../api/fleet";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Select, TextField } from "../components/ui/Field";
import { Icon } from "../components/ui/Icon";
import { Spinner } from "../components/ui/Spinner";
import {
  DESTINATION_SUGGESTIONS,
  PICKUP_SUGGESTIONS,
  resolveLocationCoordinates,
} from "../../../app/src/data/locations";
import {
  estimateJourneyDistanceAndDuration,
  quoteFare,
  VEHICLE_LABELS,
} from "../../../app/src/data/pricing";
import { useToast } from "../components/ui/Toast";
import type {
  PaymentCollectionMode,
  StaffAvailabilityResult,
  StaffBookingAvailabilityHandoff,
  StaffBookingPaymentInput,
  StaffCreatedBooking,
  StaffPaymentMethod,
  VehicleCategory,
  VerifiedCustomerProfile,
} from "../types";

const SERVICE_OPTIONS = [
  "Local Travel",
  "Long-Distance",
  "Airport Transfer",
  "Hotel Transfer",
  "Airport Meet & Greet",
  "Driver & Car Daily Hire",
] as const;

const PAYMENT_COLLECTION_OPTIONS: Array<{ value: PaymentCollectionMode; label: string }> = [
  { value: "PAY_NOW", label: "Pay Now" },
  { value: "PAY_DRIVER", label: "Pay Driver After Journey" },
];

const formatGbp = (pence: number) => `£${(pence / 100).toFixed(2)}`;

function defaultFutureUkDate(): string {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `staff-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function StaffBookingPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const showToast = useToast();

  const handoff = (location.state as { availabilityHandoff?: StaffBookingAvailabilityHandoff } | null)
    ?.availabilityHandoff;
  const customerIdParam = searchParams.get("customerId");
  const parsedCustomerId = customerIdParam ? Number(customerIdParam) : NaN;

  // Customer verification state
  const [loadingCustomer, setLoadingCustomer] = useState(Boolean(customerIdParam));
  const [customerError, setCustomerError] = useState("");
  const [customer, setCustomer] = useState<VerifiedCustomerProfile | null>(null);

  // Journey & channel form state
  const [channel, setChannel] = useState<"TELEPHONE" | "IN_PERSON">("TELEPHONE");
  const [serviceName, setServiceName] = useState<string>("Airport Transfer");
  const [pickupLocation, setPickupLocation] = useState("");
  const [destination, setDestination] = useState("");
  const [journeyDate, setJourneyDate] = useState(handoff?.journeyDate ?? defaultFutureUkDate);
  const [journeyTime, setJourneyTime] = useState(handoff?.journeyTime ?? "10:00");
  const [passengerCount, setPassengerCount] = useState(String(handoff?.passengerCount ?? 2));
  const [vehicleSize, setVehicleSize] = useState<VehicleCategory>(handoff?.vehicleCategory ?? "standard");

  // Availability & resource selection
  const [checkingAvail, setCheckingAvail] = useState(false);
  const [availError, setAvailError] = useState("");
  const [availability, setAvailability] = useState<StaffAvailabilityResult | null>(null);
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>(handoff ? String(handoff.vehicleId) : "");
  const [selectedDriverId, setSelectedDriverId] = useState<string>(handoff ? String(handoff.driverId) : "");

  // Payment collection option (Pay Now vs Pay Driver After Journey)
  const [collectionMode, setCollectionMode] = useState<PaymentCollectionMode>("PAY_NOW");
  const [paymentMethod, setPaymentMethod] = useState<StaffPaymentMethod>("counter_cash");
  const [cashConfirmed, setCashConfirmed] = useState(false);
  const [qrOutcome, setQrOutcome] = useState<"approve" | "decline">("approve");

  // Submission state
  const [idempotencyKey, setIdempotencyKey] = useState(makeIdempotencyKey);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [createdBooking, setCreatedBooking] = useState<StaffCreatedBooking | null>(null);

  useEffect(() => {
    if (!customerIdParam || !Number.isInteger(parsedCustomerId) || parsedCustomerId <= 0) {
      setLoadingCustomer(false);
      setCustomer(null);
      return;
    }
    let active = true;
    setLoadingCustomer(true);
    setCustomerError("");
    customersApi
      .getProfile(parsedCustomerId)
      .then((res) => {
        if (!active) return;
        setCustomer(res.customer);
      })
      .catch((err) => {
        if (!active) return;
        setCustomer(null);
        setCustomerError(
          err instanceof ApiError
            ? err.message
            : "Caller verification in Customer Lookup is required before creating a staff booking.",
        );
      })
      .finally(() => {
        if (active) setLoadingCustomer(false);
      });
    return () => {
      active = false;
    };
  }, [customerIdParam, parsedCustomerId]);

  async function runAvailabilityCheck(
    opts?: { preferredVehicleId?: number; preferredDriverId?: number },
  ) {
    setAvailError("");
    setCheckingAvail(true);
    try {
      const res = await availabilityApi.check({
        journeyDate,
        journeyTime,
        passengerCount: Number(passengerCount) || 1,
        vehicleSize,
      });
      setAvailability(res);
      const matchingVehicles = res.vehicles.available.filter((v) => v.vehicleCategory === vehicleSize);
      const prefV = opts?.preferredVehicleId
        ? matchingVehicles.find((v) => v.id === opts.preferredVehicleId)
        : undefined;
      setSelectedVehicleId(prefV ? String(prefV.id) : matchingVehicles[0] ? String(matchingVehicles[0].id) : "");

      const prefD = opts?.preferredDriverId
        ? res.drivers.available.find((d) => d.id === opts.preferredDriverId)
        : undefined;
      setSelectedDriverId(prefD ? String(prefD.id) : res.drivers.available[0] ? String(res.drivers.available[0].id) : "");
    } catch (err) {
      setAvailability(null);
      setAvailError(err instanceof ApiError ? err.message : "Could not check availability.");
    } finally {
      setCheckingAvail(false);
    }
  }

  useEffect(() => {
    if (handoff) {
      void runAvailabilityCheck({
        preferredVehicleId: handoff.vehicleId,
        preferredDriverId: handoff.driverId,
      });
    }
    // Run once on initial mount when arriving with availability handoff
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitError("");
    const nextFieldErrors: Record<string, string> = {};
    if (!customer) {
      setFieldErrors({});
      setSubmitError(
        "Caller verification is required. Please verify and select a customer in Customer Lookup before creating a booking.",
      );
      return;
    }
    if (!pickupLocation.trim()) nextFieldErrors.pickupLocation = "Pickup location is required.";
    if (!destination.trim()) nextFieldErrors.destination = "Destination is required.";
    const resolvedPickup = resolveLocationCoordinates(pickupLocation);
    const resolvedDest = resolveLocationCoordinates(destination);
    if (!nextFieldErrors.pickupLocation && !resolvedPickup) {
      nextFieldErrors.pickupLocation = "Select a supported Manchester location or postcode from the list.";
    }
    if (!nextFieldErrors.destination && !resolvedDest) {
      nextFieldErrors.destination = "Select a supported Manchester location or postcode from the list.";
    }
    if (!journeyDate) nextFieldErrors.journeyDate = "Journey date is required.";
    if (!journeyTime) nextFieldErrors.journeyTime = "Journey time is required.";
    const pax = Number(passengerCount);
    if (!Number.isInteger(pax) || pax < 1 || pax > 6) {
      nextFieldErrors.passengerCount = "Passenger count must be between 1 and 6.";
    }
    if (!selectedVehicleId) nextFieldErrors.vehicleId = "Please select an available vehicle.";
    if (!selectedDriverId) nextFieldErrors.driverId = "Please select an available driver.";
    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setSubmitError(
        !selectedVehicleId || !selectedDriverId
          ? "Please check live availability and select both an available vehicle and an available driver."
          : "Please complete all required journey details before creating the booking.",
      );
      return;
    }
    setFieldErrors({});
    setSubmitting(true);
    try {
      let paymentPayload: StaffBookingPaymentInput | undefined;
      if (collectionMode === "PAY_NOW") {
        if (paymentMethod === "counter_cash") {
          if (!cashConfirmed) {
            setSubmitError("Confirm that cash has been received before completing Pay Now.");
            setSubmitting(false);
            return;
          }
          paymentPayload = {
            paymentMethod: "counter_cash",
            confirmed: true,
            simulateOutcome: "approve",
          };
        } else {
          paymentPayload = {
            paymentMethod: "qr_simulated",
            confirmed: qrOutcome === "approve",
            simulateOutcome: qrOutcome,
          };
        }
      }

      const res = await staffBookingsApi.create({
        customerId: customer.id,
        channel,
        serviceName,
        pickupLocation: pickupLocation.trim(),
        destination: destination.trim(),
        pickupLat: resolvedPickup?.lat ?? null,
        pickupLng: resolvedPickup?.lng ?? null,
        destinationLat: resolvedDest?.lat ?? null,
        destinationLng: resolvedDest?.lng ?? null,
        journeyDate,
        journeyTime,
        passengerCount: Number(passengerCount),
        vehicleSize,
        vehicleId: Number(selectedVehicleId),
        driverId: Number(selectedDriverId),
        idempotencyKey,
        collectionMode,
        payment: paymentPayload,
      });
      setCreatedBooking(res.booking);
      showToast(`Booking ${res.booking.bookingRef} created`, "success");
    } catch (err) {
      if (err instanceof ApiError) {
        setSubmitError(err.message);
        if (err.fields) setFieldErrors(err.fields);
      } else {
        setSubmitError("Could not create staff booking.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleResetForAnother() {
    setCreatedBooking(null);
    setPickupLocation("");
    setDestination("");
    setSubmitError("");
    setFieldErrors({});
    setIdempotencyKey(makeIdempotencyKey());
    void runAvailabilityCheck();
  }

  const matchingVehicles = availability
    ? availability.vehicles.available.filter((v) => v.vehicleCategory === vehicleSize)
    : [];
  const resolvedPickupCoords = resolveLocationCoordinates(pickupLocation);
  const resolvedDestCoords = resolveLocationCoordinates(destination);
  const distanceEstimate =
    resolvedPickupCoords && resolvedDestCoords
      ? estimateJourneyDistanceAndDuration(resolvedPickupCoords, resolvedDestCoords)
      : null;
  const standardQuote = quoteFare(VEHICLE_LABELS.standard, {
    applyOnlineDiscount: false,
    pricingModel: "DISTANCE_V2",
    distanceMiles: distanceEstimate?.estimatedDistanceMiles ?? 0,
  })!;
  const sevenSeaterQuote = quoteFare(VEHICLE_LABELS["seven-seater"], {
    applyOnlineDiscount: false,
    pricingModel: "DISTANCE_V2",
    distanceMiles: distanceEstimate?.estimatedDistanceMiles ?? 0,
  })!;
  const activeQuote = vehicleSize === "seven-seater" ? sevenSeaterQuote : standardQuote;

  if (createdBooking) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <header>
          <h1 className="text-title font-bold text-ink">Staff Booking Confirmed</h1>
          <p className="mt-1 text-body text-ink/70">
            Booking recorded via {createdBooking.bookingChannel === "TELEPHONE" ? "Telephone" : "In Person"} channel
            (standard staff pricing, 0% online discount).
          </p>
        </header>

        <Alert variant="success" title={`Booking Reference: ${createdBooking.bookingRef}`}>
          {createdBooking.status === "PAID"
            ? `Confirmed and PAID (Receipt Ref: ${createdBooking.paymentRef ?? "Counter"}). Confirmation email queued for ${createdBooking.customerName}.`
            : `Confirmed — UNPAID (Pay Driver After Journey). No paid receipt has been generated; collect payment after the journey.`}
        </Alert>

        <Card title="Booking Summary">
          <dl className="grid gap-3 text-body sm:grid-cols-2">
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Customer</dt>
              <dd className="font-semibold text-ink">{createdBooking.customerName}</dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Channel &amp; Payment Status</dt>
              <dd className="font-semibold text-ink">
                {createdBooking.bookingChannel} · {createdBooking.status === "PAID" ? "PAID" : "UNPAID"}
              </dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Service</dt>
              <dd>{createdBooking.serviceName}</dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Journey (UK)</dt>
              <dd>
                {new Date(createdBooking.journeyDateTime).toLocaleString("en-GB", {
                  timeZone: "Europe/London",
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Pickup</dt>
              <dd>{createdBooking.pickupLocation}</dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Destination</dt>
              <dd>{createdBooking.destination}</dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Allocated Vehicle &amp; Driver</dt>
              <dd>
                <span className="font-mono font-semibold">{createdBooking.vehicleRegistration}</span> ·{" "}
                {createdBooking.driverName}
              </dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Total Fare (0% Online Discount)</dt>
              <dd className="text-subtitle font-bold text-ink">{formatGbp(createdBooking.fare.totalPence)}</dd>
            </div>
          </dl>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button onClick={handleResetForAnother}>Create Another Booking</Button>
            {createdBooking.status === "PAID" && (
              <Button variant="secondary" onClick={() => window.print()}>
                Print Payment Receipt
              </Button>
            )}
            <Button variant="secondary" onClick={() => navigate("/customers")}>
              <Icon name="arrowLeft" size={18} />
              Back to Customer Lookup
            </Button>
          </div>
        </Card>

        {createdBooking.status === "PAID" ? (
          <Card title="Payment Receipt (Simulated)" data-testid="staff-payment-receipt">
            <dl className="grid gap-3 text-body sm:grid-cols-2">
              <div>
                <dt className="text-helper font-semibold text-ink/60 uppercase">Receipt / Transaction Ref</dt>
                <dd className="font-mono font-semibold text-ink">{createdBooking.paymentRef ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-helper font-semibold text-ink/60 uppercase">Payment Method</dt>
                <dd className="font-semibold text-ink">
                  {paymentMethod === "counter_cash" ? "Cash" : "QR Payment (Simulated)"}
                </dd>
              </div>
              <div>
                <dt className="text-helper font-semibold text-ink/60 uppercase">Payment Status</dt>
                <dd className="font-semibold text-success">
                  {paymentMethod === "counter_cash" ? "PAID (Cash)" : "PAID (Simulated QR)"}
                </dd>
              </div>
              <div>
                <dt className="text-helper font-semibold text-ink/60 uppercase">Amount Paid</dt>
                <dd className="font-bold text-ink">{formatGbp(createdBooking.fare.totalPence)} GBP</dd>
              </div>
              <div>
                <dt className="text-helper font-semibold text-ink/60 uppercase">Online Discount</dt>
                <dd className="text-ink">£0.00 (0% staff-assisted channel)</dd>
              </div>
            </dl>
          </Card>
        ) : (
          <Alert variant="info" title="Payment Pending — Pay Driver After Journey">
            This booking is confirmed as UNPAID. No paid receipt is issued until payment is recorded after the journey.
          </Alert>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <header>
        <h1 className="text-title font-bold text-ink">New Staff-Assisted Booking</h1>
        <p className="mt-1 text-body text-ink/70">
          Create a Telephone or In-Person booking for a verified customer with live vehicle &amp; driver allocation.
        </p>
      </header>

      {/* Customer verification gate */}
      <Card title="1. Verified Customer">
        {loadingCustomer ? (
          <div className="flex items-center gap-2 text-body text-ink/70">
            <Spinner small label="Loading verified customer…" />
            Loading verified customer…
          </div>
        ) : customer ? (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-body font-bold text-ink">{customer.fullName}</p>
              <p className="text-helper text-ink/70">
                {customer.phone ?? "No phone"} · {customer.email}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center rounded-full border border-success/30 bg-success/10 px-2.5 py-0.5 text-helper font-semibold text-success">
                Caller Verified
              </span>
              <Button variant="secondary" onClick={() => navigate("/customers")}>
                Switch Customer
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <Alert variant="info" title="Verified customer required">
              {customerError ||
                "Verify an existing caller or register a new caller in Customer Lookup before creating a staff booking."}
            </Alert>
            <div>
              <Button onClick={() => navigate("/customers")}>Go to Customer Lookup</Button>
            </div>
          </div>
        )}
      </Card>

      {!loadingCustomer && customer && (
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-6">
        <Card title="2. Booking Channel &amp; Journey Details">
          <div className="grid gap-4 sm:grid-cols-2">
            <Select
              label="Booking Channel"
              name="channel"
              value={channel}
              onChange={(e) => setChannel(e.target.value as "TELEPHONE" | "IN_PERSON")}
              error={fieldErrors.channel}
            >
              <option value="TELEPHONE">Telephone</option>
              <option value="IN_PERSON">In Person</option>
            </Select>

            <Select
              label="Service Type"
              name="serviceName"
              value={serviceName}
              onChange={(e) => setServiceName(e.target.value)}
              error={fieldErrors.serviceName}
            >
              {SERVICE_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>

            <TextField
              label="Pickup Location"
              name="pickupLocation"
              list="staff-pickup-locations"
              value={pickupLocation}
              onChange={(e) => setPickupLocation(e.target.value)}
              placeholder="e.g. Manchester Piccadilly Station, M1 2PB"
              error={fieldErrors.pickupLocation}
              required
            />
            <datalist id="staff-pickup-locations">
              {PICKUP_SUGGESTIONS.map((loc) => (
                <option key={loc.id} value={`${loc.name}, ${loc.postcode}`} />
              ))}
            </datalist>

            <TextField
              label="Destination"
              name="destination"
              list="staff-destination-locations"
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              placeholder="e.g. Manchester Airport Terminal 2, M90 4FP"
              error={fieldErrors.destination}
              required
            />
            <datalist id="staff-destination-locations">
              {DESTINATION_SUGGESTIONS.map((loc) => (
                <option key={loc.id} value={`${loc.name}, ${loc.postcode}`} />
              ))}
            </datalist>

            <TextField
              label="Journey Date (UK)"
              name="journeyDate"
              type="date"
              value={journeyDate}
              onChange={(e) => setJourneyDate(e.target.value)}
              error={fieldErrors.journeyDate}
              required
            />

            <TextField
              label="Journey Time (UK 24h)"
              name="journeyTime"
              type="time"
              value={journeyTime}
              onChange={(e) => setJourneyTime(e.target.value)}
              error={fieldErrors.journeyTime}
              required
            />

            <TextField
              label="Passengers"
              name="passengerCount"
              type="number"
              min={1}
              max={6}
              value={passengerCount}
              onChange={(e) => setPassengerCount(e.target.value)}
              error={fieldErrors.passengerCount}
              required
            />

            <Select
              label="Vehicle Category"
              name="vehicleSize"
              value={vehicleSize}
              onChange={(e) => {
                const nextCat = e.target.value as VehicleCategory;
                setVehicleSize(nextCat);
                if (availability) {
                  const firstMatch = availability.vehicles.available.find((v) => v.vehicleCategory === nextCat);
                  setSelectedVehicleId(firstMatch ? String(firstMatch.id) : "");
                }
              }}
              error={fieldErrors.vehicleSize}
            >
              <option value="standard">
                Standard Car (up to 4 passengers — {formatGbp(standardQuote.totalPence)})
              </option>
              <option value="seven-seater">
                Seven-Seater (up to 6 passengers — {formatGbp(sevenSeaterQuote.totalPence)})
              </option>
            </Select>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-muted pt-4">
            <div className="text-helper text-ink/70" data-testid="staff-fare-breakdown">
              <p>
                {distanceEstimate ? (
                  <>
                    Estimated Distance: <strong className="text-ink">{distanceEstimate.estimatedDistanceMiles} miles</strong>{" "}
                    (~{distanceEstimate.estimatedDurationMinutes} mins)
                  </>
                ) : (
                  <span>Select supported pickup &amp; destination to calculate distance-based fare (minimum fare shown).</span>
                )}
              </p>
              <p className="mt-0.5">
                Base: {formatGbp(activeQuote.baseFarePence ?? activeQuote.basePence)} · Distance:{" "}
                {formatGbp(activeQuote.distanceChargePence ?? 0)}
                {(activeQuote.minimumFareAdjustmentPence ?? 0) > 0
                  ? ` · Min. Adj.: ${formatGbp(activeQuote.minimumFareAdjustmentPence!)}`
                  : ""}{" "}
                · Online Discount: £0.00 · Staff Fare ({vehicleSize === "seven-seater" ? "Seven-Seater" : "Standard Car"}):{" "}
                <strong data-testid="staff-active-fare" className="text-ink">
                  {formatGbp(activeQuote.totalPence)}
                </strong>
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              loading={checkingAvail}
              loadingText="Checking…"
              onClick={() => void runAvailabilityCheck()}
            >
              <Icon name="clock" size={18} />
              Check Live Availability
            </Button>
          </div>
        </Card>

        <Card title="3. Vehicle &amp; Driver Allocation">
          {availError && (
            <Alert variant="error" title="Availability check failed">
              {availError}
            </Alert>
          )}
          {!availability && !availError && (
            <p className="text-body text-ink/70">
              Click <strong>Check Live Availability</strong> above to load available vehicles and drivers for this slot.
            </p>
          )}
          {availability && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Select
                label={`Available Vehicle (${matchingVehicles.length})`}
                name="vehicleId"
                value={selectedVehicleId}
                onChange={(e) => setSelectedVehicleId(e.target.value)}
                error={fieldErrors.vehicleId}
                required
              >
                <option value="">Select a vehicle…</option>
                {matchingVehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.registrationNumber} — {v.make} {v.model} ({v.passengerCapacity} seats)
                  </option>
                ))}
              </Select>

              <Select
                label={`Available Driver (${availability.drivers.available.length})`}
                name="driverId"
                value={selectedDriverId}
                onChange={(e) => setSelectedDriverId(e.target.value)}
                error={fieldErrors.driverId}
                required
              >
                <option value="">Select a driver…</option>
                {availability.drivers.available.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.fullName} ({d.licenceNumber})
                  </option>
                ))}
              </Select>
            </div>
          )}
        </Card>

        <Card title="4. Payment Collection Option">
          <div className="flex flex-col gap-4">
            <Select
              label="Collection Mode"
              name="collectionMode"
              value={collectionMode}
              onChange={(e) => setCollectionMode(e.target.value as PaymentCollectionMode)}
            >
              {PAYMENT_COLLECTION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>

            {collectionMode === "PAY_NOW" ? (
              <div className="flex flex-col gap-4 rounded-lg border border-line bg-slate-50/70 p-4">
                <p className="text-helper font-semibold text-ink">
                  Select Immediate Payment Method (0% online discount)
                </p>

                <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Immediate payment method">
                  <button
                    type="button"
                    data-testid="pay-now-cash-card"
                    onClick={() => {
                      setPaymentMethod("counter_cash");
                      setQrOutcome("approve");
                    }}
                    className={`flex items-start gap-3 rounded-lg border p-3.5 text-left transition ${
                      paymentMethod === "counter_cash"
                        ? "border-brand bg-white ring-2 ring-brand/20"
                        : "border-line bg-white hover:border-ink/30"
                    }`}
                  >
                    <span className="mt-0.5 rounded-md bg-slate-100 p-2 text-ink">
                      <Icon name="banknote" size={18} />
                    </span>
                    <div>
                      <p className="text-body font-semibold text-ink">Cash</p>
                      <p className="text-helper text-ink/70">Record cash received by staff at booking time.</p>
                    </div>
                  </button>

                  <button
                    type="button"
                    data-testid="pay-now-qr-card"
                    onClick={() => {
                      setPaymentMethod("qr_simulated");
                      setCashConfirmed(false);
                    }}
                    className={`flex items-start gap-3 rounded-lg border p-3.5 text-left transition ${
                      paymentMethod === "qr_simulated"
                        ? "border-brand bg-white ring-2 ring-brand/20"
                        : "border-line bg-white hover:border-ink/30"
                    }`}
                  >
                    <span className="mt-0.5 rounded-md bg-slate-100 p-2 text-ink">
                      <Icon name="qrCode" size={18} />
                    </span>
                    <div>
                      <p className="text-body font-semibold text-ink">QR Payment (Simulated)</p>
                      <p className="text-helper text-ink/70">Demonstration QR scan without card entry.</p>
                    </div>
                  </button>
                </div>

                {paymentMethod === "counter_cash" ? (
                  <label className="flex items-center gap-2.5 rounded-md border border-line bg-white px-3.5 py-3 text-body text-ink">
                    <input
                      type="checkbox"
                      data-testid="cash-received-checkbox"
                      checked={cashConfirmed}
                      onChange={(e) => setCashConfirmed(e.target.checked)}
                    />
                    <span>
                      Confirm cash payment of <strong>{formatGbp(activeQuote.totalPence)}</strong> has been received
                    </span>
                  </label>
                ) : (
                  <div
                    data-testid="simulated-qr-panel"
                    className="flex flex-col gap-3 rounded-lg border border-line bg-white p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-brand/30 bg-accent-fill px-2.5 py-0.5 text-helper font-semibold text-ink">
                        Demonstration Payment — Simulated QR
                      </span>
                      <span className="text-body font-bold text-ink">{formatGbp(activeQuote.totalPence)} GBP</span>
                    </div>

                    <div className="flex flex-col items-center gap-3 rounded-md border border-dashed border-line bg-slate-50 p-4 sm:flex-row">
                      <svg
                        width="88"
                        height="88"
                        viewBox="0 0 88 88"
                        aria-label="Simulated demonstration QR code"
                        className="shrink-0 rounded border border-line bg-white p-1.5 text-ink"
                      >
                        <rect x="6" y="6" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="4" />
                        <rect x="13" y="13" width="8" height="8" fill="currentColor" />
                        <rect x="60" y="6" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="4" />
                        <rect x="67" y="13" width="8" height="8" fill="currentColor" />
                        <rect x="6" y="60" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="4" />
                        <rect x="13" y="67" width="8" height="8" fill="currentColor" />
                        <rect x="36" y="10" width="6" height="6" fill="currentColor" />
                        <rect x="46" y="10" width="6" height="6" fill="currentColor" />
                        <rect x="36" y="22" width="16" height="6" fill="currentColor" />
                        <rect x="10" y="36" width="14" height="6" fill="currentColor" />
                        <rect x="32" y="36" width="10" height="10" fill="currentColor" />
                        <rect x="48" y="36" width="14" height="6" fill="currentColor" />
                        <rect x="70" y="36" width="10" height="10" fill="currentColor" />
                        <rect x="36" y="54" width="8" height="14" fill="currentColor" />
                        <rect x="52" y="52" width="10" height="10" fill="currentColor" />
                        <rect x="68" y="54" width="12" height="8" fill="currentColor" />
                        <rect x="52" y="70" width="26" height="8" fill="currentColor" />
                      </svg>
                      <div className="flex flex-col gap-1 text-helper text-ink/80">
                        <p className="font-semibold text-ink">Simulated PrivateHire Cars QR Checkout</p>
                        <p>
                          For demonstration only. No real bank QR code is generated and no real money is transferred.
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-4 text-body text-ink">
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="qrOutcome"
                          value="approve"
                          checked={qrOutcome === "approve"}
                          onChange={() => setQrOutcome("approve")}
                        />
                        <span>Simulate Successful QR Payment</span>
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="qrOutcome"
                          value="decline"
                          checked={qrOutcome === "decline"}
                          onChange={() => setQrOutcome("decline")}
                        />
                        <span>Simulate Failed / Cancelled QR Payment</span>
                      </label>
                    </div>
                  </div>
                )}

                <p className="text-helper text-ink/70">
                  Simulated staff payment boundary: booking is marked PAID and a receipt is generated only after payment confirmation succeeds.
                </p>
              </div>
            ) : (
              <p className="text-helper text-ink/70">
                Booking is confirmed without immediate payment (status: UNPAID). Customer pays the driver after the journey, and no paid receipt is generated until payment is recorded.
              </p>
            )}
          </div>
        </Card>

        {submitError && (
          <Alert variant="error" title="Could not create staff booking">
            {submitError}
          </Alert>
        )}

        <div className="flex flex-wrap items-center justify-end gap-3">
          <Button type="button" variant="secondary" onClick={() => navigate("/customers")} disabled={submitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            loading={submitting}
            loadingText="Creating booking…"
          >
            {collectionMode === "PAY_NOW"
              ? `Create Booking & Confirm Payment (${formatGbp(activeQuote.totalPence)})`
              : `Create Confirmed Booking (Unpaid — ${formatGbp(activeQuote.totalPence)})`}
          </Button>
        </div>
      </form>
      )}
    </div>
  );
}
