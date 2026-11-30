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
  StaffCreatedBooking,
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

const COLLECTION_OPTIONS_BY_CHANNEL: Record<
  "TELEPHONE" | "IN_PERSON",
  Array<{ value: PaymentCollectionMode; label: string }>
> = {
  TELEPHONE: [
    { value: "ONLINE", label: "Pay Online via Customer App" },
    { value: "PAY_DRIVER", label: "Pay Driver After Journey" },
  ],
  IN_PERSON: [
    { value: "COUNTER_CASH", label: "Cash at Counter" },
    { value: "COUNTER_CARD", label: "Card at Counter" },
    { value: "PAY_DRIVER", label: "Pay Driver After Journey" },
  ],
};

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

  // Payment collection option (channel-specific)
  const [collectionMode, setCollectionMode] = useState<PaymentCollectionMode>("ONLINE");

  useEffect(() => {
    const allowed = COLLECTION_OPTIONS_BY_CHANNEL[channel];
    if (!allowed.some((opt) => opt.value === collectionMode)) {
      setCollectionMode(allowed[0].value);
    }
  }, [channel, collectionMode]);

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
            ? `Payment recorded (${createdBooking.paymentRef ?? "counter"}).`
            : createdBooking.holdExpiresAt
              ? `Reserved on a 15-minute hold until ${new Date(createdBooking.holdExpiresAt).toLocaleString("en-GB", { timeZone: "Europe/London" })} UK.`
              : `Confirmed (${createdBooking.paymentCollectionMode === "PAY_DRIVER" ? "Pay Driver on Journey" : "Pay Online via Customer App"}) — no 15-minute expiry.`}
        </Alert>

        <Card title="Booking Summary">
          <dl className="grid gap-3 text-body sm:grid-cols-2">
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Customer</dt>
              <dd className="font-semibold text-ink">{createdBooking.customerName}</dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Channel &amp; Status</dt>
              <dd className="font-semibold text-ink">
                {createdBooking.bookingChannel} · {createdBooking.status}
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
            <Button variant="secondary" onClick={() => navigate("/customers")}>
              <Icon name="arrowLeft" size={18} />
              Back to Customer Lookup
            </Button>
          </div>
        </Card>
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
          <div className="flex flex-col gap-3">
            <Select
              label="Collection Mode"
              name="collectionMode"
              value={collectionMode}
              onChange={(e) => setCollectionMode(e.target.value as PaymentCollectionMode)}
            >
              {COLLECTION_OPTIONS_BY_CHANNEL[channel].map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
            <p className="text-helper text-ink/70">
              {collectionMode === "COUNTER_CASH" || collectionMode === "COUNTER_CARD"
                ? "Counter settlement is recorded as paid immediately (standard staff pricing, 0% online discount)."
                : collectionMode === "PAY_DRIVER"
                  ? "Confirmed unpaid booking — customer pays the driver on journey. Never expires after 15 minutes."
                  : "Confirmed unpaid booking — customer can pay online via the Customer App using standard staff pricing (0% online discount). Never expires after 15 minutes."}
            </p>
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
            {collectionMode === "COUNTER_CASH" || collectionMode === "COUNTER_CARD"
              ? `Create Booking & Record Payment (${formatGbp(activeQuote.totalPence)})`
              : `Create Confirmed Booking (${formatGbp(activeQuote.totalPence)})`}
          </Button>
        </div>
      </form>
      )}
    </div>
  );
}
