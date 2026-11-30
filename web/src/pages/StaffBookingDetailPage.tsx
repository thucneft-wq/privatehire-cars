// Staff Web Booking Detail & Operations (/bookings/:ref) — allows staff to view any operational booking
// and perform eligible actions (Send Driver Arrival Notification, Record Payment Received, Mark Completed)
// without requiring customer OTP verification.
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { staffBookingsApi } from "../api/fleet";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Icon } from "../components/ui/Icon";
import { Spinner } from "../components/ui/Spinner";
import { useToast } from "../components/ui/Toast";
import { formatDateTime, UK_TIME_ZONE } from "../lib/format";
import type { StaffManagedBooking } from "../types";

const formatGbp = (pence: number) => `£${(pence / 100).toFixed(2)}`;

export default function StaffBookingDetailPage() {
  const { ref = "" } = useParams();
  const navigate = useNavigate();
  const showToast = useToast();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [booking, setBooking] = useState<StaffManagedBooking | null>(null);

  const [actionError, setActionError] = useState("");
  const [arrivalNotice, setArrivalNotice] = useState("");
  const [busyAction, setBusyAction] = useState<"arrival" | "payment" | "complete" | null>(null);

  const loadBooking = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await staffBookingsApi.get(ref);
      setBooking(res.booking);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load booking details.");
    } finally {
      setLoading(false);
    }
  }, [ref]);

  useEffect(() => {
    void loadBooking();
  }, [loadBooking]);

  if (loading) {
    return (
      <div className="mx-auto flex w-full max-w-4xl items-center gap-2 py-8 text-body text-ink/70">
        <Spinner small label="Loading booking…" />
        Loading booking details…
      </div>
    );
  }

  if (error || !booking) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <Alert variant="error" title="Booking unavailable">
          {error || "Booking not found."}
        </Alert>
        <div>
          <Button variant="secondary" onClick={() => navigate("/bookings")}>
            Back to Bookings
          </Button>
        </div>
      </div>
    );
  }

  const smsEnabled =
    booking.notificationMethod !== "EMAIL" &&
    booking.smsArrivalStatus !== "NOT_SELECTED" &&
    Boolean(booking.customerPhone);
  const canSendArrival =
    (booking.status === "PAID" || booking.paymentCollectionMode === "PAY_DRIVER") &&
    booking.journeyStatus === "CONFIRMED" &&
    Boolean(booking.vehicleRegistration) &&
    Boolean(booking.driverName) &&
    !booking.driverArrivalNotifiedAt;

  const arrivalIneligibleReason = booking.driverArrivalNotifiedAt
    ? "Driver arrival notification has already been sent."
    : booking.journeyStatus !== "CONFIRMED"
      ? `Arrival notifications are only available for CONFIRMED bookings (current status: ${booking.journeyStatus}).`
      : booking.status !== "PAID" && booking.paymentCollectionMode !== "PAY_DRIVER"
        ? `Payment is still pending (${booking.paymentCollectionMode}). Record payment or use Pay Driver before sending an arrival notification.`
        : !booking.vehicleRegistration || !booking.driverName
          ? "Assign both a vehicle and a driver before sending an arrival notification."
          : null;

  const canRecordPayment = booking.status === "SAVED" && booking.journeyStatus !== "CANCELLED";
  const canComplete =
    (booking.status === "PAID" || booking.paymentCollectionMode === "PAY_DRIVER") &&
    booking.journeyStatus === "CONFIRMED" &&
    new Date(booking.journeyDateTime).getTime() <= Date.now();

  async function handleSendArrival() {
    if (!booking) return;
    setActionError("");
    setArrivalNotice("");
    setBusyAction("arrival");
    try {
      const res = await staffBookingsApi.sendDriverArrivalNotification(booking.bookingRef);
      setBooking((prev) =>
        prev ? { ...prev, driverArrivalNotifiedAt: res.notification.driverArrivalNotifiedAt } : prev,
      );
      setArrivalNotice(res.notification.message);
      showToast(`Driver arrival notification sent for ${booking.bookingRef}`, "success");
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Could not send driver arrival notification.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRecordPayment() {
    if (!booking) return;
    setActionError("");
    setBusyAction("payment");
    try {
      const res = await staffBookingsApi.recordPayment(booking.bookingRef);
      setBooking((prev) =>
        prev
          ? {
              ...prev,
              status: res.booking.status,
              paymentRef: res.booking.paymentRef,
              paymentCollectionMode: res.booking.paymentCollectionMode ?? prev.paymentCollectionMode,
            }
          : prev,
      );
      showToast(`Payment recorded for ${booking.bookingRef}`, "success");
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Could not record payment.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleComplete() {
    if (!booking) return;
    setActionError("");
    setBusyAction("complete");
    try {
      const res = await staffBookingsApi.complete(booking.bookingRef);
      setBooking((prev) =>
        prev
          ? { ...prev, journeyStatus: res.booking.journeyStatus, completedAt: res.booking.completedAt }
          : prev,
      );
      showToast(`${booking.bookingRef} marked COMPLETED`, "success");
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Could not mark journey completed.");
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6" data-testid="staff-booking-detail-page">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Button variant="text" onClick={() => navigate("/bookings")} className="mb-1 px-0">
            <Icon name="arrowLeft" size={16} /> Back to Bookings
          </Button>
          <h1 className="font-mono text-title font-bold text-ink">{booking.bookingRef}</h1>
          <p className="text-body text-ink/70">
            {booking.bookingChannel} · {booking.serviceName} · {formatGbp(booking.farePence)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-full border border-muted bg-muted px-3 py-1 text-label font-semibold text-ink">
            {booking.status}
          </span>
          <span className="inline-flex items-center rounded-full border border-muted bg-surface px-3 py-1 text-label font-semibold text-ink">
            {booking.journeyStatus}
          </span>
          {booking.driverArrivalNotifiedAt && (
            <span
              data-testid={`arrival-sent-badge-${booking.bookingRef}`}
              className="inline-flex items-center rounded-full border border-success/30 bg-success/10 px-3 py-1 text-label font-semibold text-success"
            >
              Arrival SMS Sent (Simulated)
            </span>
          )}
        </div>
      </header>

      {actionError && (
        <Alert variant="error" title="Action failed">
          {actionError}
        </Alert>
      )}
      {arrivalNotice && (
        <Alert variant="success" title="Simulated Driver Arrival SMS Sent">
          {arrivalNotice}
        </Alert>
      )}

      <Card title="Booking &amp; Allocation Details">
        <dl className="grid gap-4 text-body sm:grid-cols-2">
          <div>
            <dt className="text-helper font-semibold text-ink/60 uppercase">Customer</dt>
            <dd className="font-semibold text-ink">{booking.customerName}</dd>
            <dd className="text-helper text-ink/70">
              {booking.customerPhone ?? "No phone"} · {booking.customerEmail}
            </dd>
          </div>
          <div>
            <dt className="text-helper font-semibold text-ink/60 uppercase">Journey (UK Time)</dt>
            <dd className="font-semibold text-ink">{formatDateTime(booking.journeyDateTime, UK_TIME_ZONE)}</dd>
            <dd className="text-helper text-ink/70">
              {booking.passengerCount} passengers · {booking.vehicleSize}
            </dd>
          </div>
          <div>
            <dt className="text-helper font-semibold text-ink/60 uppercase">Pickup</dt>
            <dd>{booking.pickupLocation}</dd>
          </div>
          <div>
            <dt className="text-helper font-semibold text-ink/60 uppercase">Destination</dt>
            <dd>{booking.destination}</dd>
          </div>
          <div>
            <dt className="text-helper font-semibold text-ink/60 uppercase">Assigned Vehicle</dt>
            <dd>
              {booking.vehicleRegistration ? (
                <>
                  <span className="font-mono font-semibold">{booking.vehicleRegistration}</span> ·{" "}
                  {booking.vehicleColour} {booking.vehicleMake} {booking.vehicleModel}
                </>
              ) : (
                "Unassigned"
              )}
            </dd>
          </div>
          <div>
            <dt className="text-helper font-semibold text-ink/60 uppercase">Assigned Driver</dt>
            <dd className="font-semibold text-ink">{booking.driverName ?? "Unassigned"}</dd>
          </div>
          <div>
            <dt className="text-helper font-semibold text-ink/60 uppercase">Payment &amp; Collection</dt>
            <dd>
              {formatGbp(booking.farePence)} · {booking.paymentCollectionMode}
              {booking.paymentRef ? ` · ${booking.paymentRef}` : ""}
            </dd>
          </div>
          <div>
            <dt className="text-helper font-semibold text-ink/60 uppercase">Notification Preference</dt>
            <dd>
              {booking.notificationMethod ?? "Staff Default (SMS)"}
              {booking.smsArrivalStatus ? ` · ${booking.smsArrivalStatus}` : ""}
            </dd>
          </div>
        </dl>
      </Card>

      <Card title="Operational Actions">
        <div className="flex flex-col gap-3">
          <p className="text-helper text-ink/70" data-testid="applicable-channels">
            Applicable notification channels:{" "}
            <strong className="text-ink">
              {smsEnabled ? "In-App Notification + Simulated SMS" : "In-App Notification only (SMS not selected)"}
            </strong>
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {canSendArrival && (
              <Button
                data-testid={`send-arrival-btn-${booking.bookingRef}`}
                loading={busyAction === "arrival"}
                loadingText="Sending…"
                onClick={() => void handleSendArrival()}
              >
                Send Driver Arrival Notification
              </Button>
            )}
            {canRecordPayment && (
              <Button
                variant="secondary"
                data-testid={`record-payment-btn-${booking.bookingRef}`}
                loading={busyAction === "payment"}
                loadingText="Recording…"
                onClick={() => void handleRecordPayment()}
              >
                Record Payment Received
              </Button>
            )}
            {canComplete && (
              <Button
                variant="secondary"
                data-testid={`complete-booking-btn-${booking.bookingRef}`}
                loading={busyAction === "complete"}
                loadingText="Completing…"
                onClick={() => void handleComplete()}
              >
                Mark Completed
              </Button>
            )}
          </div>
          {arrivalIneligibleReason && (
            <p className="text-helper text-ink/70" data-testid="arrival-ineligible-reason">
              {arrivalIneligibleReason}
            </p>
          )}
        </div>
      </Card>
    </div>
  );
}
