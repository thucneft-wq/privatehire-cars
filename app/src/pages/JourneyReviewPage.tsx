// =============================================================
// JourneyReviewPage — SCRUM-29 Overall Journey Review
// Restricted to completed bookings (journey_status === 'COMPLETED') owned by the customer.
// Enforces one review per booking; overall star rating (1..5) + written comment.
// =============================================================
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import MobileFrame from "../components/MobileFrame";
import Icon from "../components/Icon";
import { CARD, CheckoutHeader, Chip, splitPlace } from "../components/checkout/CheckoutUi";
import { getCurrentUser } from "../services/auth";
import {
  formatUkDateTime,
  getBooking,
  getBookingReview,
  submitBookingReview,
  type CheckoutBooking,
  type JourneyReview,
} from "../services/support";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; booking: CheckoutBooking; review: JourneyReview | null; canReview: boolean; blockReason: string | null }
  | { status: "submitted"; booking: CheckoutBooking; review: JourneyReview };

export default function JourneyReviewPage() {
  const { ref = "" } = useParams();
  const navigate = useNavigate();
  const user = getCurrentUser();

  const [state, setState] = useState<State>({ status: "loading" });
  const [rating, setRating] = useState<number>(0);
  const [comment, setComment] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ rating?: string; comment?: string }>({});
  const [bannerError, setBannerError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setState({ status: "loading" });
    const [bRes, rRes] = await Promise.all([getBooking(ref), getBookingReview(ref)]);
    if (!bRes.ok) {
      if (bRes.reason === "signedOut") return navigate("/login", { replace: true });
      setState({ status: "error", message: bRes.message });
      return;
    }
    if (!rRes.ok) {
      if (rRes.reason === "signedOut") return navigate("/login", { replace: true });
      setState({ status: "error", message: rRes.message });
      return;
    }
    setState({
      status: "ready",
      booking: bRes.data.booking,
      review: rRes.data.review,
      canReview: rRes.data.canReview,
      blockReason: rRes.data.reviewBlockReason,
    });
  }, [ref, navigate]);

  useEffect(() => {
    void load();
  }, [load]);

  if (state.status === "loading") {
    return (
      <MobileFrame>
        <div role="status" className="flex flex-1 items-center justify-center text-[14px] text-[#64748b]">
          Loading journey review…
        </div>
      </MobileFrame>
    );
  }

  if (state.status === "error") {
    return (
      <MobileFrame>
        <main className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center" data-testid="review-load-error">
          <h1 className="text-[20px] font-bold text-[#0b2341]">{state.message}</h1>
          <button type="button" onClick={() => void load()} className="h-11 w-full cursor-pointer rounded-xl bg-[#0284c7] text-[14px] font-semibold text-white">
            Retry
          </button>
          <button type="button" onClick={() => navigate("/bookings")} className="h-11 w-full cursor-pointer rounded-xl border border-[#cbd5e1] bg-white text-[14px] font-semibold text-[#0b2341]">
            Back to Activity
          </button>
        </main>
      </MobileFrame>
    );
  }

  const { booking } = state;
  const [pickupName] = splitPlace(booking.pickupLocation);
  const [destName] = splitPlace(booking.destination);

  if (state.status === "submitted" || state.review) {
    const submitted = state.status === "submitted" ? state.review : state.review!;
    return (
      <MobileFrame>
        <CheckoutHeader
          title="Journey Review"
          subtitle={`Ref #${booking.bookingRef}`}
          onBack={() => navigate(`/bookings/${booking.bookingRef}`)}
          onClose={() => navigate("/home")}
          avatarName={user?.fullName ?? "Guest"}
        />
        <main className="flex flex-1 flex-col gap-4 px-5 pt-4 pb-8" data-testid="review-submitted-view">
          <section className="flex flex-col items-center gap-2 text-center">
            <span className="flex size-16 items-center justify-center rounded-full bg-[#dcfce7] text-[#166534]">
              <Icon name="check" size={28} strokeWidth={3} />
            </span>
            <h1 className="text-[21px] font-bold text-[#0b2341]">
              {state.status === "submitted" ? "Thank You for Your Review" : "Journey Review Submitted"}
            </h1>
            <p className="text-[13.5px] text-[#475569]">
              Your overall review for booking <strong>#{booking.bookingRef}</strong> has been recorded.
            </p>
          </section>

          <section className={`${CARD} p-4`}>
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-bold text-[#64748b] uppercase">Overall Rating</span>
              <Chip tone="green">{submitted.rating} / 5 ★</Chip>
            </div>
            <p data-testid="submitted-review-comment" className="mt-3 rounded-xl bg-[#f8fafc] p-3 text-[13.5px] leading-5 text-[#0b2341]">
              {submitted.comment}
            </p>
          </section>

          <button
            type="button"
            onClick={() => navigate(`/bookings/${booking.bookingRef}`)}
            className="flex h-12 w-full cursor-pointer items-center justify-center rounded-xl bg-[#0284c7] text-[15px] font-semibold text-white"
          >
            Back to Booking Details
          </button>
        </main>
      </MobileFrame>
    );
  }

  if (!state.canReview) {
    return (
      <MobileFrame>
        <CheckoutHeader
          title="Journey Review"
          subtitle={`Ref #${booking.bookingRef}`}
          onBack={() => navigate(`/bookings/${booking.bookingRef}`)}
          onClose={() => navigate("/home")}
          avatarName={user?.fullName ?? "Guest"}
        />
        <main className="flex flex-1 flex-col gap-4 px-5 pt-6 pb-8" data-testid="review-ineligible">
          <section className="rounded-2xl bg-[#fbe4e4] p-4 text-center">
            <h1 className="text-[18px] font-bold text-[#b91c1c]">Review Not Available</h1>
            <p className="pt-1 text-[13.5px] text-[#334155]">
              {state.blockReason ?? "Only completed journeys can be reviewed."}
            </p>
          </section>
          <button
            type="button"
            onClick={() => navigate(`/bookings/${booking.bookingRef}`)}
            className="flex h-12 w-full cursor-pointer items-center justify-center rounded-xl bg-[#0b2341] text-[15px] font-semibold text-white"
          >
            Back to Booking Details
          </button>
        </main>
      </MobileFrame>
    );
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    setBannerError("");

    const errs: { rating?: string; comment?: string } = {};
    if (rating < 1 || rating > 5) errs.rating = "Please select an overall star rating (1–5).";
    if (comment.trim().length < 5) errs.comment = "Please enter a written review (at least 5 characters).";
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setSubmitting(true);
    const res = await submitBookingReview(booking.bookingRef, { rating, comment: comment.trim() });
    setSubmitting(false);

    if (res.ok) {
      setState({ status: "submitted", booking, review: res.data.review });
      return;
    }
    if (res.reason === "signedOut") return navigate("/login", { replace: true });
    if (res.fields) setFieldErrors(res.fields as { rating?: string; comment?: string });
    setBannerError(res.message);
  }

  return (
    <MobileFrame>
      <CheckoutHeader
        title="Review Journey"
        subtitle={`Ref #${booking.bookingRef}`}
        onBack={() => navigate(`/bookings/${booking.bookingRef}`)}
        onClose={() => navigate("/home")}
        avatarName={user?.fullName ?? "Guest"}
      />

      <main className="flex flex-1 flex-col gap-4 px-5 pt-2 pb-8" data-testid="journey-review-page">
        <section className={`${CARD} p-4`}>
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-bold text-[#0284c7]">#{booking.bookingRef}</span>
            <Chip tone="green">COMPLETED</Chip>
          </div>
          <p className="mt-1.5 text-[14px] font-bold text-[#0b2341]">
            {pickupName} → {destName}
          </p>
          <p className="text-[12px] text-[#64748b]">{formatUkDateTime(booking.journeyDateTime)} (UK)</p>
        </section>

        {bannerError && (
          <section role="alert" data-testid="review-error-banner" className="rounded-2xl border border-[#fecaca] bg-[#fef2f2] p-3.5 text-[13px] font-medium text-[#b91c1c]">
            {bannerError}
          </section>
        )}

        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          <section className={`${CARD} p-4`}>
            <h1 className="text-[16px] font-bold text-[#0b2341]">Overall Journey Rating</h1>
            <p className="pt-0.5 text-[12.5px] text-[#475569]">How was your overall journey experience?</p>

            <div className="mt-3 flex items-center justify-between gap-2" role="group" aria-label="Overall star rating">
              {[1, 2, 3, 4, 5].map((star) => {
                const active = star <= rating;
                return (
                  <button
                    key={star}
                    type="button"
                    data-testid={`star-rating-${star}`}
                    aria-pressed={rating === star}
                    onClick={() => {
                      setRating(star);
                      setFieldErrors((f) => ({ ...f, rating: undefined }));
                    }}
                    className={`flex h-11 flex-1 cursor-pointer items-center justify-center gap-1 rounded-xl border-2 text-[14px] font-bold transition ${
                      active ? "border-[#0284c7] bg-[#e0f2fe] text-[#0b2341]" : "border-[#e2e8f0] bg-white text-[#64748b]"
                    }`}
                  >
                    <span className={active ? "text-[#f59e0b]" : "text-[#cbd5e1]"}>★</span> {star}
                  </button>
                );
              })}
            </div>
            {fieldErrors.rating && (
              <p role="alert" className="mt-2 text-[12px] font-semibold text-[#dc2626]">
                {fieldErrors.rating}
              </p>
            )}
          </section>

          <section className={`${CARD} p-4`}>
            <label htmlFor="review-comment" className="text-[14px] font-bold text-[#0b2341]">
              Written Review
            </label>
            <textarea
              id="review-comment"
              data-testid="review-comment-input"
              rows={4}
              value={comment}
              onChange={(e) => {
                setComment(e.target.value);
                setFieldErrors((f) => ({ ...f, comment: undefined }));
              }}
              placeholder="Share details about your journey experience…"
              className={`mt-2 w-full rounded-xl border-2 bg-white p-3 text-[14px] text-[#0f172a] outline-none ${
                fieldErrors.comment ? "border-[#ef4444]" : "border-[#cbd5e1] focus:border-[#0284c7]"
              }`}
            />
            {fieldErrors.comment && (
              <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">
                {fieldErrors.comment}
              </p>
            )}
          </section>

          <button
            type="submit"
            data-testid="submit-review-btn"
            disabled={submitting}
            className="flex h-12 w-full cursor-pointer items-center justify-center rounded-xl bg-[#0284c7] text-[15px] font-semibold text-white disabled:cursor-wait disabled:bg-[#94a3b8]"
          >
            {submitting ? "Submitting Review…" : "Submit Journey Review"}
          </button>
        </form>
      </main>
    </MobileFrame>
  );
}
