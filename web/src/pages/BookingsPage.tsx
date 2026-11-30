// Staff Web Booking Management (/bookings) — displays all Online, Telephone, and In-Person bookings
// with search, channel/status filters, and direct navigation to booking operations without customer OTP.
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { staffBookingsApi } from "../api/fleet";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Select, TextField } from "../components/ui/Field";
import { Icon } from "../components/ui/Icon";
import { Spinner } from "../components/ui/Spinner";
import { formatDateTime, UK_TIME_ZONE } from "../lib/format";
import type { StaffManagedBooking } from "../types";

const formatGbp = (pence: number) => `£${(pence / 100).toFixed(2)}`;

export default function BookingsPage() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [bookings, setBookings] = useState<StaffManagedBooking[]>([]);

  const [q, setQ] = useState("");
  const [channel, setChannel] = useState("");
  const [status, setStatus] = useState("");
  const [journeyStatus, setJourneyStatus] = useState("");

  const loadBookings = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await staffBookingsApi.list({ q, channel, status, journeyStatus });
      setBookings(res.bookings);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load bookings.");
    } finally {
      setLoading(false);
    }
  }, [q, channel, status, journeyStatus]);

  useEffect(() => {
    void loadBookings();
  }, [loadBookings]);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6" data-testid="staff-bookings-page">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-title font-bold text-ink">Booking Management</h1>
          <p className="mt-1 text-body text-ink/70">
            View and manage all Customer App (Online), Telephone, and In Person bookings.
          </p>
        </div>
        <Button onClick={() => navigate("/customers")}>
          <Icon name="check" size={16} />
          New Booking (via Customer Lookup)
        </Button>
      </header>

      <Card title="Search &amp; Filters">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <TextField
            label="Search"
            name="q"
            placeholder="Ref, customer, or location…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <Select
            label="Booking Channel"
            name="channel"
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
          >
            <option value="">All Channels</option>
            <option value="ONLINE">Online (Customer App)</option>
            <option value="TELEPHONE">Telephone</option>
            <option value="IN_PERSON">In Person</option>
          </Select>
          <Select
            label="Payment Status"
            name="status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">All Payment Statuses</option>
            <option value="SAVED">SAVED (Unpaid)</option>
            <option value="PAID">PAID</option>
          </Select>
          <Select
            label="Journey Status"
            name="journeyStatus"
            value={journeyStatus}
            onChange={(e) => setJourneyStatus(e.target.value)}
          >
            <option value="">All Journey Statuses</option>
            <option value="CONFIRMED">CONFIRMED</option>
            <option value="COMPLETED">COMPLETED</option>
            <option value="CANCELLED">CANCELLED</option>
          </Select>
        </div>
      </Card>

      {error && (
        <Alert variant="error" title="Could not load bookings">
          {error}
        </Alert>
      )}

      <Card title={`Bookings (${bookings.length})`}>
        {loading ? (
          <div className="flex items-center gap-2 py-4 text-body text-ink/70">
            <Spinner small label="Loading bookings…" />
            Loading bookings…
          </div>
        ) : bookings.length === 0 ? (
          <p className="py-4 text-body text-ink/70">No bookings match the current search or filters.</p>
        ) : (
          <ul className="divide-y divide-muted" data-testid="bookings-list">
            {bookings.map((b) => (
              <li
                key={b.id}
                data-testid={`booking-row-${b.bookingRef}`}
                className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-body font-bold text-ink">{b.bookingRef}</span>
                    <span className="text-body font-semibold text-ink">· {b.customerName}</span>
                    <span className="inline-flex items-center rounded-full border border-muted bg-muted px-2.5 py-0.5 text-helper font-semibold text-ink">
                      {b.bookingChannel}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-helper font-semibold ${
                        b.status === "PAID"
                          ? "border-success/30 bg-success/10 text-success"
                          : "border-muted bg-surface text-ink"
                      }`}
                    >
                      {b.status}
                    </span>
                    <span className="inline-flex items-center rounded-full border border-muted bg-surface px-2.5 py-0.5 text-helper font-semibold text-ink/80">
                      {b.journeyStatus}
                    </span>
                    {b.driverArrivalNotifiedAt && (
                      <span className="inline-flex items-center rounded-full border border-success/30 bg-success/10 px-2.5 py-0.5 text-helper font-semibold text-success">
                        Arrival SMS Sent (Simulated)
                      </span>
                    )}
                  </div>

                  <p className="text-label text-ink">
                    {b.serviceName}: {b.pickupLocation} → {b.destination}
                  </p>

                  <p className="text-helper text-ink/70">
                    {formatDateTime(b.journeyDateTime, UK_TIME_ZONE)} (UK) · {b.passengerCount} pax ·{" "}
                    {b.vehicleSize} ·{" "}
                    {b.vehicleRegistration
                      ? `${b.vehicleRegistration} (${b.vehicleMake ?? ""} ${b.vehicleModel ?? ""})`.trim()
                      : "Unassigned vehicle"}{" "}
                    · {b.driverName ?? "Unassigned driver"} · {b.paymentCollectionMode}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  <span className="text-subtitle font-bold text-ink tabular-nums">{formatGbp(b.farePence)}</span>
                  <Button
                    variant="secondary"
                    data-testid={`view-booking-${b.bookingRef}`}
                    onClick={() => navigate(`/bookings/${b.bookingRef}`)}
                  >
                    View Booking Details
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
