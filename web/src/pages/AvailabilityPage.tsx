import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { availabilityApi } from "../api/fleet";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { EmptyState, Skeleton } from "../components/ui/Feedback";
import { Select, TextField } from "../components/ui/Field";
import { Icon } from "../components/ui/Icon";
import {
  DESTINATION_SUGGESTIONS,
  PICKUP_SUGGESTIONS,
  resolveLocationCoordinates,
} from "../../../app/src/data/locations";
import type {
  StaffAvailabilityResult,
  StaffBookingAvailabilityHandoff,
  UnavailableReason,
  VehicleCategory,
} from "../types";

const formatGbp = (pence: number) => `£${(pence / 100).toFixed(2)}`;

const CATEGORY_LABEL: Record<VehicleCategory, string> = {
  standard: "Standard Car",
  "seven-seater": "Seven-Seater",
};

const REASON_LABEL: Record<UnavailableReason, string> = {
  INACTIVE: "Inactive",
  CATEGORY_MISMATCH: "Category Mismatch",
  INSUFFICIENT_CAPACITY: "Capacity Too Small",
  BOOKED_OVERLAP: "Booked Overlap",
};

function londonToUtcMs(date: string, time: string): number {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const offsetMs = (d: Date) => {
    const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - d.getTime();
  };
  const naive = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(naive)) return Number.NaN;
  const guess = naive - offsetMs(new Date(naive));
  return naive - offsetMs(new Date(guess));
}

function defaultFutureUkDate(): string {
  const d = new Date(Date.now() + 24 * 60 * 60_000);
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

export default function AvailabilityPage() {
  const navigate = useNavigate();
  const [journeyDate, setJourneyDate] = useState(defaultFutureUkDate);
  const [journeyTime, setJourneyTime] = useState("10:00");
  const [passengerCount, setPassengerCount] = useState("2");
  const [vehicleSize, setVehicleSize] = useState<"" | VehicleCategory>("");
  const [pickupLocation, setPickupLocation] = useState("");
  const [destination, setDestination] = useState("");

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [bannerError, setBannerError] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<StaffAvailabilityResult | null>(null);

  function validate(): Record<string, string> {
    const errs: Record<string, string> = {};
    if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(journeyDate)) {
      errs.journeyDate = "Journey date must be YYYY-MM-DD.";
    } else if (new Date(`${journeyDate}T00:00:00Z`).toISOString().slice(0, 10) !== journeyDate) {
      errs.journeyDate = "Invalid calendar date.";
    }

    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(journeyTime)) {
      errs.journeyTime = "Journey time must be HH:mm (24-hour UK time).";
    } else if (!errs.journeyDate) {
      const utcMs = londonToUtcMs(journeyDate, journeyTime);
      const londonCheck = Object.fromEntries(
        new Intl.DateTimeFormat("en-GB", {
          timeZone: "Europe/London",
          hourCycle: "h23",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })
          .formatToParts(new Date(utcMs))
          .map((x) => [x.type, x.value]),
      );
      const formattedLondon = `${londonCheck.year}-${londonCheck.month}-${londonCheck.day} ${londonCheck.hour}:${londonCheck.minute}`;
      if (formattedLondon !== `${journeyDate} ${journeyTime}`) {
        errs.journeyTime = "That time does not exist in UK time (clocks spring forward).";
      } else if (Number.isNaN(utcMs) || utcMs <= Date.now()) {
        errs.journeyTime = "Journey date and time must be in the future (UK time).";
      }
    }

    const hasPickup = Boolean(pickupLocation.trim());
    const hasDest = Boolean(destination.trim());
    if (hasPickup !== hasDest) {
      if (!hasPickup) errs.pickupLocation = "Enter both pickup and destination for a route quotation.";
      if (!hasDest) errs.destination = "Enter both pickup and destination for a route quotation.";
    } else if (hasPickup && hasDest) {
      if (pickupLocation.trim().toLowerCase() === destination.trim().toLowerCase()) {
        errs.destination = "Destination must be different from pickup location.";
      } else {
        if (!resolveLocationCoordinates(pickupLocation)) {
          errs.pickupLocation = "Select a supported Manchester location or postcode from the list.";
        }
        if (!resolveLocationCoordinates(destination)) {
          errs.destination = "Select a supported Manchester location or postcode from the list.";
        }
      }
    }

    const pax = Number(passengerCount);
    if (!passengerCount.trim() || !Number.isInteger(pax) || pax < 1) {
      errs.passengerCount = "Passenger count must be a positive whole number.";
    } else if (vehicleSize === "standard" && pax > 4) {
      errs.passengerCount = "Standard Car allows up to 4 passengers.";
    } else if (vehicleSize === "seven-seater" && pax > 6) {
      errs.passengerCount = "Seven-Seater allows up to 6 passengers.";
    }
    return errs;
  }

  async function runSearch() {
    setBannerError("");
    const errs = validate();
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setLoading(true);
    try {
      const data = await availabilityApi.check({
        journeyDate,
        journeyTime,
        passengerCount: Number(passengerCount),
        vehicleSize,
        ...(pickupLocation.trim() && destination.trim()
          ? {
              pickupLocation: pickupLocation.trim(),
              destination: destination.trim(),
            }
          : {}),
      });
      setResult(data);
    } catch (err) {
      if (err instanceof ApiError) {
        if (Object.keys(err.fields).length > 0) setFieldErrors(err.fields);
        setBannerError(err.message);
      } else {
        setBannerError("Could not check availability. Please try again.");
      }
    } finally {
      setLoading(false);
    }
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!loading) void runSearch();
  }

  const hasAvailableMatch =
    result !== null && result.vehicles.available.length > 0 && result.drivers.available.length > 0;

  return (
    <div className="flex flex-col gap-6" data-testid="staff-availability-page">
      <div>
        <h1 className="text-display font-bold text-ink">Vehicle &amp; Driver Availability</h1>
        <p className="text-body text-ink/70">
          Search real-time fleet and driver availability for a UK journey slot and view staff-channel fare quotes (SCRUM-26).
        </p>
      </div>

      <Card title="Search Availability">
        <form noValidate onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <TextField
            id="avail-date"
            label="Journey Date"
            required
            type="date"
            value={journeyDate}
            error={fieldErrors.journeyDate}
            onChange={(e) => setJourneyDate(e.target.value)}
          />
          <TextField
            id="avail-time"
            label="Journey Time (UK)"
            required
            type="time"
            value={journeyTime}
            error={fieldErrors.journeyTime}
            onChange={(e) => setJourneyTime(e.target.value)}
          />
          <TextField
            id="avail-passengers"
            label="Passenger Count"
            required
            type="number"
            min={1}
            max={12}
            step={1}
            value={passengerCount}
            error={fieldErrors.passengerCount}
            onChange={(e) => setPassengerCount(e.target.value)}
          />
          <Select
            id="avail-category"
            label="Vehicle Category"
            value={vehicleSize}
            error={fieldErrors.vehicleSize}
            onChange={(e) => setVehicleSize(e.target.value as "" | VehicleCategory)}
          >
            <option value="">All Categories</option>
            <option value="standard">Standard Car (max 4)</option>
            <option value="seven-seater">Seven-Seater (max 6)</option>
          </Select>

          <div className="sm:col-span-2">
            <TextField
              id="avail-pickup"
              label="Pickup Location (optional for slot check)"
              list="avail-pickup-list"
              value={pickupLocation}
              error={fieldErrors.pickupLocation}
              placeholder="e.g. Manchester Piccadilly Station, M1 2PB"
              onChange={(e) => setPickupLocation(e.target.value)}
            />
            <datalist id="avail-pickup-list">
              {PICKUP_SUGGESTIONS.map((loc) => (
                <option key={loc.id} value={`${loc.name}, ${loc.postcode}`} />
              ))}
            </datalist>
          </div>

          <div className="sm:col-span-2">
            <TextField
              id="avail-destination"
              label="Destination (optional for slot check)"
              list="avail-destination-list"
              value={destination}
              error={fieldErrors.destination}
              placeholder="e.g. Manchester Airport Terminal 2, M90 4FP"
              onChange={(e) => setDestination(e.target.value)}
            />
            <datalist id="avail-destination-list">
              {DESTINATION_SUGGESTIONS.map((loc) => (
                <option key={loc.id} value={`${loc.name}, ${loc.postcode}`} />
              ))}
            </datalist>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2 lg:col-span-4">
            <p className="text-helper text-ink/70">
              Read-only search (60-minute dispatch window). Checking availability does not reserve resources.
            </p>
            <Button
              type="submit"
              data-testid="check-availability-btn"
              loading={loading}
              loadingText="Checking…"
            >
              <Icon name="search" size={18} />
              Check Availability
            </Button>
          </div>
        </form>
      </Card>

      {bannerError && (
        <Alert
          variant="error"
          title="Availability check failed"
          action={{ label: "Retry", onClick: () => void runSearch(), loading }}
        >
          {bannerError}
        </Alert>
      )}

      {loading && (
        <Card>
          <div className="flex flex-col gap-3" role="status" aria-label="Checking availability">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        </Card>
      )}

      {!loading && result && (
        <div className="flex flex-col gap-6" data-testid="availability-results">
          <Alert
            variant={hasAvailableMatch ? "success" : "error"}
            title={
              hasAvailableMatch
                ? `${result.vehicles.available.length} vehicle(s) and ${result.drivers.available.length} driver(s) available`
                : "No complete vehicle & driver match available"
            }
          >
            Slot: <strong>{result.journeyDate} {result.journeyTime} (UK)</strong> ·{" "}
            {result.passengerCount} passenger(s) · {result.durationMinutes}-minute window.
            {!hasAvailableMatch && " Adjust date, time, passenger count, or vehicle category and re-check."}
          </Alert>

          {/* Staff Fare Quotations (SCRUM-26 AC4 — no 15% online-only discount) */}
          <Card title="Staff-Channel Fare Quotations" actions={<span className="text-helper font-semibold text-ink/60">No 15% online discount</span>}>
            <div className="grid gap-4 sm:grid-cols-2" data-testid="staff-fare-quotes">
              {(["standard", "seven-seater"] as const).map((cat) => {
                const quote = result.staffQuotes[cat];
                const isSelectedCat = result.vehicleSize === cat;
                return (
                  <div
                    key={cat}
                    data-testid={`staff-quote-${cat}`}
                    className={`rounded-lg border p-4 ${isSelectedCat ? "border-primary bg-primary/5" : "border-muted bg-surface"}`}
                  >
                    <p className="text-label font-bold text-ink">{CATEGORY_LABEL[cat]}</p>
                    <p className="mt-1 text-display font-bold text-ink">{formatGbp(quote.totalPence)}</p>
                    <p className="mt-1 text-helper text-ink/70">
                      Base: {formatGbp(quote.basePence)} · Online discount: {formatGbp(quote.discountPence)}
                    </p>
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-helper text-ink/60" data-testid="staff-fare-policy-note">
              {result.routeResolved && result.estimatedDistanceMiles != null
                ? `Estimated Distance: ${result.estimatedDistanceMiles} miles (~${result.estimatedDurationMinutes ?? 0} mins) · Distance-based staff pricing (0% online discount).`
                : "Minimum starting fare shown (enter supported pickup & destination above for a route-specific quote)."}
            </p>
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Available Vehicles */}
            <Card title={`Available Vehicles (${result.vehicles.available.length})`}>
              {result.vehicles.available.length === 0 ? (
                <EmptyState
                  icon="car"
                  title="No available vehicles"
                  description="No active vehicles match the passenger count, category, and time window."
                />
              ) : (
                <ul className="flex flex-col gap-2.5" data-testid="available-vehicles-list">
                  {result.vehicles.available.map((v) => (
                    <li key={v.id} className="flex items-center justify-between gap-3 rounded-lg border border-muted p-3">
                      <div>
                        <p className="font-mono text-label font-bold text-ink">{v.registrationNumber}</p>
                        <p className="text-body text-ink">
                          {v.make} {v.model} · {v.colour}
                        </p>
                        <p className="text-helper text-ink/70">
                          {CATEGORY_LABEL[v.vehicleCategory]} · Capacity {v.passengerCapacity} pax
                        </p>
                      </div>
                      <span className="rounded-full border border-success bg-success-fill px-2.5 py-0.5 text-helper font-semibold text-ink">
                        Available
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {/* Available Drivers */}
            <Card title={`Available Drivers (${result.drivers.available.length})`}>
              {result.drivers.available.length === 0 ? (
                <EmptyState
                  icon="user"
                  title="No available drivers"
                  description="All active drivers are already assigned in this 60-minute window, or none are active."
                />
              ) : (
                <ul className="flex flex-col gap-2.5" data-testid="available-drivers-list">
                  {result.drivers.available.map((d) => (
                    <li key={d.id} className="flex items-center justify-between gap-3 rounded-lg border border-muted p-3">
                      <div>
                        <p className="text-label font-bold text-ink">{d.fullName}</p>
                        <p className="font-mono text-helper text-ink/70">Licence: {d.licenceNumber}</p>
                      </div>
                      <span className="rounded-full border border-success bg-success-fill px-2.5 py-0.5 text-helper font-semibold text-ink">
                        Available
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          {/* Unavailable Resources & Reasons (SCRUM-26 AC5) */}
          <Card title="Unavailable Vehicles & Drivers">
            {result.vehicles.unavailable.length === 0 && result.drivers.unavailable.length === 0 ? (
              <p className="text-body text-ink/70">All recorded vehicles and drivers are available for this slot.</p>
            ) : (
              <div className="grid gap-4 lg:grid-cols-2" data-testid="unavailable-resources-list">
                <div>
                  <h3 className="mb-2 text-label font-bold text-ink">Vehicles ({result.vehicles.unavailable.length})</h3>
                  {result.vehicles.unavailable.length === 0 ? (
                    <p className="text-helper text-ink/60">None unavailable.</p>
                  ) : (
                    <ul className="flex flex-col gap-2">
                      {result.vehicles.unavailable.map((v) => (
                        <li key={v.id} className="rounded-lg border border-muted bg-muted/20 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-label font-bold text-ink">
                              {v.registrationNumber} ({v.make} {v.model})
                            </span>
                            <span className="rounded-full border border-error bg-error-fill px-2 py-0.5 text-helper font-semibold text-error">
                              {REASON_LABEL[v.reason]}
                            </span>
                          </div>
                          <p className="mt-1 text-helper text-ink/70">{v.reasonDetail}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <h3 className="mb-2 text-label font-bold text-ink">Drivers ({result.drivers.unavailable.length})</h3>
                  {result.drivers.unavailable.length === 0 ? (
                    <p className="text-helper text-ink/60">None unavailable.</p>
                  ) : (
                    <ul className="flex flex-col gap-2">
                      {result.drivers.unavailable.map((d) => (
                        <li key={d.id} className="rounded-lg border border-muted bg-muted/20 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-label font-bold text-ink">{d.fullName}</span>
                            <span className="rounded-full border border-error bg-error-fill px-2 py-0.5 text-helper font-semibold text-error">
                              {REASON_LABEL[d.reason]}
                            </span>
                          </div>
                          <p className="mt-1 text-helper text-ink/70">{d.reasonDetail}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </Card>

          <Card title="Staff-Assisted Booking Handoff">
            {result.vehicles.available.length > 0 && result.drivers.available.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-4">
                <p className="text-body text-ink/80">
                  Pre-fill the Staff-Assisted Booking form with this checked date, time, passenger count, and first
                  available vehicle &amp; driver.
                </p>
                <Button
                  onClick={() => {
                    const firstVehicle = result.vehicles.available[0];
                    const firstDriver = result.drivers.available[0];
                    const handoff: StaffBookingAvailabilityHandoff = {
                      journeyDate: result.journeyDate,
                      journeyTime: result.journeyTime,
                      passengerCount: result.passengerCount,
                      vehicleCategory: firstVehicle.vehicleCategory,
                      vehicleId: firstVehicle.id,
                      driverId: firstDriver.id,
                      staffQuotePence: result.staffQuotes[firstVehicle.vehicleCategory].totalPence,
                    };
                    navigate("/bookings/new", { state: { availabilityHandoff: handoff } });
                  }}
                >
                  Proceed to Staff Booking
                </Button>
              </div>
            ) : (
              <Alert variant="info" title="No complete vehicle & driver match">
                At least one available vehicle and one available driver are required before proceeding to a booking.
              </Alert>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
