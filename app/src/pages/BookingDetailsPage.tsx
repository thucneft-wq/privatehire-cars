// =============================================================
// BookingDetailsPage — Customer Booking Details & Amendment Eligibility (SCRUM-24)
// Loads persisted booking from GET /api/customer/bookings/:ref (owner-only).
// =============================================================
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import MobileFrame from "../components/MobileFrame";
import Icon from "../components/Icon";
import { CARD, CheckoutHeader, Chip, splitPlace } from "../components/checkout/CheckoutUi";
import { formatGbp } from "../data/pricing";
import { getCurrentUser } from "../services/auth";
import { formatUkDateTime, getBooking, getBookingReview, ukZoneName, type CheckoutBooking, type JourneyReview } from "../services/support";
import { PAYMENT_METHOD_LABELS } from "../validation/checkoutValidation";

const AMENDMENT_CUTOFF_MS = 24 * 60 * 60_000;

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; booking: CheckoutBooking; review: JourneyReview | null; canReview: boolean };

export default function BookingDetailsPage() {
  const { ref = "" } = useParams();
  const navigate = useNavigate();
  const user = getCurrentUser();
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let active = true;
    void Promise.all([getBooking(ref), getBookingReview(ref)]).then(([bRes, rRes]) => {
      if (!active) return;
      if (!bRes.ok) {
        if (bRes.reason === "signedOut") return navigate("/login", { replace: true });
        setState({ status: "error", message: bRes.message });
        return;
      }
      setState({
        status: "ready",
        booking: bRes.data.booking,
        review: rRes.ok ? rRes.data.review : null,
        canReview: rRes.ok ? rRes.data.canReview : false,
      });
    });
    return () => {
      active = false;
    };
  }, [ref, navigate]);

  if (state.status === "loading") {
    return (
      <MobileFrame>
        <div role="status" className="flex flex-1 items-center justify-center text-[14px] text-[#64748b]">
          Loading booking details…
        </div>
      </MobileFrame>
    );
  }

  if (state.status === "error") {
    return (
      <MobileFrame>
        <main className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center" data-testid="booking-details-error">
          <h1 className="text-[20px] font-bold text-[#0b2341]">{state.message}</h1>
          <button type="button" onClick={() => navigate("/bookings")} className="h-12 w-full cursor-pointer rounded-xl bg-[#0b2341] text-[15px] font-semibold text-white">
            Back to Activity
          </button>
        </main>
      </MobileFrame>
    );
  }

  const { booking } = state;
  const isPaid = booking.status === "PAID";
  const [pickupName, pickupArea] = splitPlace(booking.pickupLocation);
  const [destName, destArea] = splitPlace(booking.destination);
  const msUntilJourney = Date.parse(booking.journeyDateTime) - Date.now();
  const journeyStatus = booking.journeyStatus ?? "CONFIRMED";
  const canAmend = journeyStatus === "CONFIRMED" && msUntilJourney >= AMENDMENT_CUTOFF_MS;
  const blockReason =
    journeyStatus !== "CONFIRMED"
      ? `Bookings with status ${journeyStatus} cannot be amended.`
      : msUntilJourney < AMENDMENT_CUTOFF_MS
        ? "Amendments are only permitted at least 24 hours before the scheduled journey."
        : null;

  return (
    <MobileFrame>
      <CheckoutHeader
        title="Booking Details"
        subtitle={`Ref #${booking.bookingRef}`}
        onBack={() => navigate("/bookings")}
        onClose={() => navigate("/home")}
        avatarName={user?.fullName ?? "Guest"}
      />

      <main className="flex flex-1 flex-col gap-4 px-5 pt-2 pb-8" data-testid="booking-details-page">
        <section className={`${CARD} flex items-center justify-between p-4`}>
          <div>
            <p className="text-[11px] font-semibold tracking-[0.5px] text-[#64748b] uppercase">Booking Reference</p>
            <p data-testid="details-booking-ref" className="text-[20px] font-bold text-[#0b2341]">
              #{booking.bookingRef}
            </p>
          </div>
          <Chip tone={isPaid ? "green" : "blue"}>{isPaid ? "PAID · CONFIRMED" : "UNPAID · SAVED"}</Chip>
        </section>

        <section className={`${CARD} p-4`}>
          <h2 className="flex items-center gap-2 text-[13px] font-bold tracking-[0.5px] text-[#0b2341] uppercase">
            <Icon name="route" size={15} /> Journey Details
          </h2>
          <dl className="mt-3 flex flex-col gap-2 text-[13px]">
            <div className="flex justify-between gap-3">
              <dt className="text-[#64748b]">Channel</dt>
              <dd data-testid="details-booking-channel" className="text-right font-semibold text-[#0b2341]">
                {booking.bookingChannel === "TELEPHONE"
                  ? "Telephone"
                  : booking.bookingChannel === "IN_PERSON"
                    ? "In Person"
                    : "Online"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#64748b]">Service</dt>
              <dd className="text-right font-semibold text-[#0b2341]">{booking.serviceName}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#64748b]">Pickup</dt>
              <dd className="text-right font-semibold text-[#0b2341]">
                {pickupName}
                {pickupArea ? `, ${pickupArea}` : ""}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#64748b]">Destination</dt>
              <dd className="text-right font-semibold text-[#0b2341]">
                {destName}
                {destArea ? `, ${destArea}` : ""}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#64748b]">Date &amp; Time</dt>
              <dd className="text-right font-semibold text-[#0b2341]">
                {formatUkDateTime(booking.journeyDateTime)} {ukZoneName(booking.journeyDateTime)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#64748b]">Vehicle &amp; Capacity</dt>
              <dd className="text-right font-semibold text-[#0b2341]">
                {booking.vehicleSize} · {booking.passengerCount} pax
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[#64748b]">Fare</dt>
              <dd className="text-right font-bold text-[#0b2341]">{formatGbp(booking.fare.totalPence)}</dd>
            </div>
            {isPaid && booking.paymentRef && (
              <div className="flex justify-between gap-3">
                <dt className="text-[#64748b]">Payment</dt>
                <dd className="text-right text-[#0b2341]">
                  {booking.paymentMethod ? PAYMENT_METHOD_LABELS[booking.paymentMethod] : "Card"} · {booking.paymentRef}
                </dd>
              </div>
            )}
          </dl>
        </section>

        {/* Amendment Eligibility */}
        <section className={`${CARD} p-4`} aria-label="Amendment eligibility">
          <h2 className="text-[13px] font-bold tracking-[0.5px] text-[#0b2341] uppercase">Amendment Policy</h2>
          <p className="mt-1.5 text-[13px] text-[#334155]">
            Change your pickup date, time, locations or vehicle. Changes are available up to 24 hours before pickup.
          </p>
          {canAmend ? (
            <p className="mt-1.5 text-[12.5px] font-medium text-[#166534]">
              Eligible for in-place amendment. Your booking reference #{booking.bookingRef} will be preserved.
            </p>
          ) : (
            <p data-testid="amendment-blocked-reason" className="mt-1.5 text-[12.5px] font-medium text-[#b91c1c]">
              {blockReason}
            </p>
          )}
        </section>

        {state.review && (
          <section className={`${CARD} p-4`} data-testid="existing-review-card">
            <div className="flex items-center justify-between">
              <h2 className="text-[13px] font-bold tracking-[0.5px] text-[#0b2341] uppercase">Your Journey Review</h2>
              <Chip tone="green">{state.review.rating} / 5 ★</Chip>
            </div>
            <p className="mt-2 text-[13px] text-[#334155]">{state.review.comment}</p>
          </section>
        )}

        {state.canReview && (
          <button
            type="button"
            data-testid="leave-review-btn"
            onClick={() => navigate(`/bookings/${booking.bookingRef}/review`)}
            className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#0284c7] text-[15px] font-semibold text-white"
          >
            Leave Journey Review
          </button>
        )}

        <button
          type="button"
          data-testid="amend-booking-btn"
          disabled={!canAmend}
          onClick={() => navigate(`/bookings/${booking.bookingRef}/amend`)}
          className={`flex h-12 w-full items-center justify-center gap-2 rounded-xl text-[15px] font-semibold ${
            canAmend
              ? "cursor-pointer bg-[#0284c7] text-white"
              : "cursor-not-allowed border border-[#e2e8f0] bg-[#f1f5f9] text-[#94a3b8]"
          }`}
        >
          <Icon name="pencil" size={16} /> Amend Booking
        </button>

        {isPaid ? (
          <button
            type="button"
            data-testid="details-view-receipt-btn"
            onClick={() => navigate(`/receipt/${booking.bookingRef}`)}
            className={`${CARD} flex h-12 w-full cursor-pointer items-center justify-center gap-2 text-[15px] font-semibold text-[#0b2341]`}
          >
            <Icon name="receipt" size={16} /> View Receipt
          </button>
        ) : booking.bookingChannel !== "IN_PERSON" && booking.paymentCollectionMode !== "PAY_DRIVER" ? (
          <button
            type="button"
            data-testid="details-pay-online-btn"
            onClick={() => navigate(`/checkout/${booking.bookingRef}/price`)}
            className={`${CARD} flex h-12 w-full cursor-pointer items-center justify-center gap-2 text-[15px] font-semibold text-[#0284c7]`}
          >
            Continue to Checkout &amp; Pay
          </button>
        ) : (
          <div
            data-testid="details-offline-payment-note"
            className="rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-4 py-3 text-center text-[13px] text-[#475569]"
          >
            Payment will be collected {booking.paymentCollectionMode === "PAY_DRIVER" ? "by the driver on journey" : "in person at the counter"}. Paid receipt is available after payment is recorded.
          </div>
        )}
      </main>
    </MobileFrame>
  );
}
