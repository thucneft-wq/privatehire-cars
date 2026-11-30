// =============================================================
// PaymentFailedPage — SCRUM-20 Payment Failed Screen
// Preserves booking reference, journey details, and allocation so the customer
// can retry payment, change payment method, or return to price review.
// =============================================================
import { useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import MobileFrame from "../../components/MobileFrame";
import Icon from "../../components/Icon";
import { CARD, CheckoutHeader, Chip, splitPlace } from "../../components/checkout/CheckoutUi";
import { formatGbp } from "../../data/pricing";
import { getCurrentUser } from "../../services/auth";
import { formatUkDateTime, getBooking, type CheckoutBooking } from "../../services/support";
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from "../../validation/checkoutValidation";

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; booking: CheckoutBooking };

export default function PaymentFailedPage() {
  const { ref = "" } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const user = getCurrentUser();
  const navState = location.state as { declineMessage?: string; paymentMethod?: PaymentMethod } | null;

  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let active = true;
    void getBooking(ref).then((r) => {
      if (!active) return;
      if (!r.ok) {
        if (r.reason === "signedOut") return navigate("/login", { replace: true });
        setState({ status: "error", message: r.message });
        return;
      }
      setState({ status: "ready", booking: r.data.booking });
    });
    return () => {
      active = false;
    };
  }, [ref, navigate]);

  if (state.status === "loading") {
    return (
      <MobileFrame>
        <div role="status" className="flex flex-1 items-center justify-center text-[14px] text-[#64748b]">
          Loading booking status…
        </div>
      </MobileFrame>
    );
  }
  if (state.status === "error") {
    return (
      <MobileFrame>
        <main className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <h1 className="text-[20px] font-bold text-[#0b2341]">{state.message}</h1>
          <button type="button" onClick={() => navigate("/home")} className="h-12 w-full cursor-pointer rounded-xl bg-[#0b2341] text-[15px] font-semibold text-white">
            Back to Home
          </button>
        </main>
      </MobileFrame>
    );
  }

  const { booking } = state;
  if (booking.status === "PAID") return <Navigate to={`/checkout/${booking.bookingRef}/success`} replace />;

  const [pickupName] = splitPlace(booking.pickupLocation);
  const [destName] = splitPlace(booking.destination);
  const methodLabel = navState?.paymentMethod ? PAYMENT_METHOD_LABELS[navState.paymentMethod] : "Payment method";
  const declineMessage =
    navState?.declineMessage ?? "Simulated payment authorisation was declined. No charge was made and your booking remains saved.";

  return (
    <MobileFrame>
      <CheckoutHeader
        title="Payment Failed"
        subtitle={`Ref ${booking.bookingRef}`}
        onBack={() => navigate(`/checkout/${booking.bookingRef}/payment`)}
        onClose={() => navigate("/home")}
        avatarName={user?.fullName ?? "Guest"}
      />

      <main className="flex flex-1 flex-col gap-4 px-5 pt-3 pb-8" data-testid="payment-failed-page">
        <section className="flex flex-col items-center gap-3 pt-2 text-center">
          <span className="flex size-20 items-center justify-center rounded-full bg-[#fee2e2]">
            <span className="flex size-14 items-center justify-center rounded-full bg-[#dc2626] text-white">
              <Icon name="alertCircle" size={28} />
            </span>
          </span>
          <h1 className="text-[22px] font-bold tracking-[0.3px] text-[#b91c1c] uppercase">Payment Failed</h1>
          <p data-testid="decline-reason" className="text-[14px] leading-5 text-[#334155]">
            {declineMessage}
          </p>
        </section>

        <section className={`${CARD} p-4`} aria-label="Preserved booking details">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-bold tracking-[0.5px] text-[#334155] uppercase">Booking Status</span>
            <Chip tone="red">UNPAID · SAVED</Chip>
          </div>
          <dl className="mt-3 flex flex-col gap-2 text-[13px]">
            <div className="flex justify-between">
              <dt className="text-[#64748b]">Booking Reference</dt>
              <dd className="font-semibold text-[#0284c7]">{booking.bookingRef}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[#64748b]">Attempted Method</dt>
              <dd className="font-semibold text-[#0b2341]">{methodLabel}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[#64748b]">Journey</dt>
              <dd className="text-right font-semibold text-[#0b2341]">
                {pickupName} → {destName}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[#64748b]">Date &amp; Time</dt>
              <dd className="text-[#0b2341]">{formatUkDateTime(booking.journeyDateTime)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[#64748b]">Amount Due</dt>
              <dd className="font-bold text-[#0b2341]">{formatGbp(booking.fare.totalPence)} GBP</dd>
            </div>
          </dl>
        </section>

        <button
          type="button"
          data-testid="retry-payment-btn"
          onClick={() => navigate(`/checkout/${booking.bookingRef}/payment`)}
          className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#0284c7] text-[15px] font-semibold text-white"
        >
          <Icon name="repeat" size={16} /> Retry Payment
        </button>

        <button
          type="button"
          data-testid="change-payment-method-btn"
          onClick={() => navigate(`/checkout/${booking.bookingRef}/payment`, { state: { resetMethod: true } })}
          className={`${CARD} flex h-12 w-full cursor-pointer items-center justify-center gap-2 text-[15px] font-semibold text-[#0b2341] hover:bg-[#fbfdff]`}
        >
          Change Payment Method
        </button>

        <button
          type="button"
          data-testid="back-to-price-review-btn"
          onClick={() => navigate(`/checkout/${booking.bookingRef}/price`)}
          className="mx-auto cursor-pointer text-[14px] font-medium text-[#334155] hover:underline"
        >
          Return to Price Review
        </button>
      </main>
    </MobileFrame>
  );
}
