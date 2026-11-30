// =============================================================
// BookingHistoryPage — Activity / Booking History (SCRUM-24 AC1)
// Retrieves only the authenticated customer's bookings from GET /api/customer/bookings.
// =============================================================
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import AppBar from "../components/AppBar";
import BottomNav from "../components/BottomNav";
import Icon from "../components/Icon";
import MobileFrame from "../components/MobileFrame";
import { CARD, Chip, splitPlace } from "../components/checkout/CheckoutUi";
import { formatGbp } from "../data/pricing";
import { formatUkDateTime, listMyBookings, type Booking } from "../services/support";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; bookings: Booking[] };

export default function BookingHistoryPage() {
  const navigate = useNavigate();
  const [state, setState] = useState<State>({ status: "loading" });
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    setState({ status: "loading" });
    const r = await listMyBookings();
    if (!r.ok) {
      if (r.reason === "signedOut") {
        navigate("/login", { replace: true });
        return;
      }
      setState({ status: "error", message: r.message });
      return;
    }
    setState({ status: "ready", bookings: r.data.bookings });
  }, [navigate]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered =
    state.status === "ready"
      ? state.bookings.filter((b) => {
          const q = query.trim().toLowerCase();
          if (!q) return true;
          return (
            b.bookingRef.toLowerCase().includes(q) ||
            b.pickupLocation.toLowerCase().includes(q) ||
            b.destination.toLowerCase().includes(q) ||
            b.serviceName.toLowerCase().includes(q)
          );
        })
      : [];

  return (
    <MobileFrame>
      <div
        data-testid="booking-history-page"
        className="relative flex min-h-[844px] flex-col bg-[#f4f7fb] pb-24 font-['Inter',sans-serif] shadow-[0px_20px_25px_-5px_rgba(0,0,0,0.1)]"
      >
        <AppBar title="Activity & Bookings" />

        <main className="flex flex-1 flex-col gap-4 px-5 pt-3">
          <div>
            <h1 className="text-[20px] leading-7 font-bold text-[#0b2341]">Your Bookings</h1>
            <p className="text-[13px] text-[#475569]">Search by booking reference (e.g. PHC-24051) or route</p>
          </div>

          <section className="rounded-2xl border border-[#dbeafe] bg-[#eff6ff] px-3.5 py-2.5 text-[12.5px] text-[#0b2341]">
            <p className="font-semibold">Change your pickup date, time, locations or vehicle.</p>
            <p className="mt-0.5 text-[#475569]">Changes are available up to 24 hours before pickup.</p>
          </section>

          <div className={`${CARD} flex items-center gap-2 px-3.5 py-2.5`}>
            <Icon name="route" size={16} />
            <input
              type="search"
              data-testid="booking-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find by booking reference or location…"
              aria-label="Find booking by reference or location"
              className="min-w-0 flex-1 bg-transparent text-[14px] text-[#0b2341] outline-none"
            />
          </div>

          {state.status === "loading" && (
            <div role="status" className={`${CARD} p-6 text-center text-[14px] text-[#64748b]`}>
              Loading your bookings…
            </div>
          )}

          {state.status === "error" && (
            <section role="alert" data-testid="booking-history-error" className="rounded-2xl bg-[#fbe4e4] p-4 text-center">
              <p className="text-[14px] font-semibold text-[#b91c1c]">{state.message}</p>
              <button
                type="button"
                onClick={() => void load()}
                className="mt-3 inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-[#0284c7] px-4 text-[13.5px] font-semibold text-white"
              >
                <Icon name="repeat" size={14} /> Retry
              </button>
            </section>
          )}

          {state.status === "ready" && filtered.length === 0 && (
            <section data-testid="booking-history-empty" className={`${CARD} p-6 text-center`}>
              <p className="text-[15px] font-bold text-[#0b2341]">
                {state.bookings.length === 0 ? "No bookings yet" : "No matching bookings found"}
              </p>
              <p className="pt-1 text-[13px] text-[#475569]">
                {state.bookings.length === 0
                  ? "Book a ride from Home to see your saved and confirmed trips here."
                  : "Check the booking reference and try again."}
              </p>
              {state.bookings.length === 0 && (
                <button
                  type="button"
                  onClick={() => navigate("/services")}
                  className="mt-4 h-11 w-full cursor-pointer rounded-xl bg-[#0284c7] text-[14px] font-semibold text-white"
                >
                  Book a Ride
                </button>
              )}
            </section>
          )}

          {state.status === "ready" &&
            filtered.map((b) => {
              const [pickupName] = splitPlace(b.pickupLocation);
              const [destName] = splitPlace(b.destination);
              const isPaid = b.status === "PAID";
              const isCompleted = b.journeyStatus === "COMPLETED";
              const journeyStatus = b.journeyStatus ?? "CONFIRMED";
              const canAmend =
                typeof b.canAmend === "boolean"
                  ? b.canAmend
                  : journeyStatus === "CONFIRMED" && Date.parse(b.journeyDateTime) - Date.now() >= 24 * 60 * 60_000;
              const amendReason =
                b.amendmentBlockReason ??
                (journeyStatus !== "CONFIRMED"
                  ? `Bookings with status ${journeyStatus} cannot be amended.`
                  : "Changes are available up to 24 hours before pickup.");
              return (
                <article key={b.bookingRef} data-testid={`booking-card-${b.bookingRef}`} className={`${CARD} flex flex-col gap-3 p-4`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[14px] font-bold text-[#0284c7]">#{b.bookingRef}</span>
                    <Chip tone={isCompleted ? "green" : isPaid ? "green" : "blue"}>
                      {isCompleted ? "COMPLETED" : isPaid ? "PAID · CONFIRMED" : "UNPAID · SAVED"}
                    </Chip>
                  </div>

                  <div>
                    <p className="text-[14px] font-bold text-[#0b2341]">
                      {pickupName} → {destName}
                    </p>
                    <p className="pt-0.5 text-[12.5px] text-[#475569]">
                      {formatUkDateTime(b.journeyDateTime)} · {b.serviceName}
                    </p>
                    <p className="text-[12.5px] text-[#64748b]">
                      {b.vehicleSize} · {b.passengerCount} {b.passengerCount === 1 ? "pax" : "pax"}
                      {b.fare ? ` · ${formatGbp(b.fare.totalPence)}` : ""}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      data-testid={`view-booking-${b.bookingRef}`}
                      onClick={() => navigate(`/bookings/${b.bookingRef}`)}
                      className="flex h-10 min-w-[110px] flex-1 cursor-pointer items-center justify-center rounded-xl bg-[#0284c7] text-[13.5px] font-semibold text-white"
                    >
                      View Details
                    </button>
                    {canAmend ? (
                      <button
                        type="button"
                        data-testid={`amend-booking-${b.bookingRef}`}
                        onClick={() => navigate(`/bookings/${b.bookingRef}/amend`)}
                        className="flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[#0284c7] bg-[#f0f9ff] px-3 text-[13.5px] font-semibold text-[#0284c7] hover:bg-[#e0f2fe]"
                      >
                        <Icon name="pencil" size={14} /> Amend Booking
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled
                        data-testid={`amend-booking-disabled-${b.bookingRef}`}
                        title={amendReason}
                        className="flex h-10 cursor-not-allowed items-center justify-center gap-1.5 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 text-[13px] font-semibold text-[#94a3b8]"
                      >
                        <Icon name="pencil" size={14} /> Amend Booking
                      </button>
                    )}
                    {isCompleted && (
                      <button
                        type="button"
                        data-testid={`review-booking-${b.bookingRef}`}
                        onClick={() => navigate(`/bookings/${b.bookingRef}/review`)}
                        className="flex h-10 cursor-pointer items-center justify-center rounded-xl border border-[#0284c7] bg-white px-3 text-[13.5px] font-semibold text-[#0284c7]"
                      >
                        {b.hasReview ? "Reviewed" : "Leave Review"}
                      </button>
                    )}
                    {isPaid ? (
                      <button
                        type="button"
                        data-testid={`receipt-booking-${b.bookingRef}`}
                        onClick={() => navigate(`/receipt/${b.bookingRef}`)}
                        className="flex h-10 cursor-pointer items-center justify-center rounded-xl border border-[#cbd5e1] bg-white px-3.5 text-[13.5px] font-semibold text-[#0b2341]"
                      >
                        Receipt
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => navigate(`/checkout/${b.bookingRef}/price`)}
                        className="flex h-10 cursor-pointer items-center justify-center rounded-xl border border-[#0284c7] bg-white px-3.5 text-[13.5px] font-semibold text-[#0284c7]"
                      >
                        Pay
                      </button>
                    )}
                  </div>
                  {!canAmend && (
                    <p data-testid={`amend-reason-${b.bookingRef}`} className="text-[11.5px] text-[#64748b]">
                      {amendReason}
                    </p>
                  )}
                </article>
              );
            })}
        </main>

        <BottomNav active="activity" />
      </div>
    </MobileFrame>
  );
}
