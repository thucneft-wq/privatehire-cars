import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import Icon from "../Icon";
import { recheckBookingHold, type CheckoutBooking } from "../../services/support";

interface HoldCountdownBannerProps {
  booking: CheckoutBooking;
  onBookingUpdated?: (updated: CheckoutBooking) => void;
  onExpiredChange?: (expired: boolean) => void;
}

function formatRemaining(ms: number): string {
  const totalSeconds = Math.min(900, Math.max(0, Math.ceil(ms / 1000)));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * Server-derived 15-minute Fare & Driver Hold countdown (DEC-01).
 * Uses serverNow + monotonic performance.now() delta so client clock manipulation cannot extend eligibility.
 */
export default function HoldCountdownBanner({ booking, onBookingUpdated, onExpiredChange }: HoldCountdownBannerProps) {
  const navigate = useNavigate();
  const [rechecking, setRechecking] = useState(false);
  const [recheckError, setRecheckError] = useState("");

  const anchorRef = useRef<{ expiresMs: number; serverNowMs: number; perfAtSync: number } | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(() => {
    if (!booking.holdExpiresAt || booking.status === "PAID") return 0;
    return Math.max(0, Date.parse(booking.holdExpiresAt) - Date.parse(booking.serverNow));
  });

  useEffect(() => {
    if (!booking.holdExpiresAt || booking.status === "PAID") {
      anchorRef.current = null;
      setRemainingMs(0);
      onExpiredChange?.(false);
      return;
    }
    const expiresMs = Date.parse(booking.holdExpiresAt);
    const serverNowMs = Date.parse(booking.serverNow);
    const perfAtSync = performance.now();
    anchorRef.current = { expiresMs, serverNowMs, perfAtSync };

    const compute = () => {
      const a = anchorRef.current;
      if (!a) return 0;
      const elapsed = performance.now() - a.perfAtSync;
      return Math.max(0, a.expiresMs - (a.serverNowMs + elapsed));
    };

    const initial = compute();
    setRemainingMs(initial);
    onExpiredChange?.(initial <= 0);

    const timer = window.setInterval(() => {
      const next = compute();
      setRemainingMs(next);
      onExpiredChange?.(next <= 0);
      if (next <= 0) window.clearInterval(timer);
    }, 1000);

    return () => window.clearInterval(timer);
  }, [booking.holdExpiresAt, booking.serverNow, booking.status, onExpiredChange]);

  if (booking.status === "PAID" || !booking.holdExpiresAt) return null;

  const isExpired = remainingMs <= 0;
  const isUrgent = !isExpired && remainingMs <= 120_000;

  async function handleRecheck() {
    if (rechecking) return;
    setRechecking(true);
    setRecheckError("");
    const res = await recheckBookingHold(booking.bookingRef);
    setRechecking(false);
    if (res.ok) {
      onBookingUpdated?.(res.data.booking);
      return;
    }
    if (res.reason === "signedOut") {
      navigate("/login", { replace: true });
      return;
    }
    setRecheckError(res.message);
  }

  if (isExpired) {
    return (
      <section
        role="alert"
        data-testid="hold-expired-banner"
        className="rounded-2xl border border-[#fecaca] bg-[#fef2f2] p-4 shadow-[0px_1px_3px_rgba(15,23,42,0.06)]"
      >
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 shrink-0 text-[#dc2626]">
            <Icon name="alertCircle" size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[14px] font-bold text-[#991b1b]">Reservation Hold Expired</p>
            <p className="mt-0.5 text-[12.5px] leading-5 text-[#7f1d1d]">
              Your 15-minute fare and vehicle hold has expired. Re-check availability to acquire a new hold before paying.
            </p>
            {recheckError && (
              <p className="mt-2 rounded-lg bg-white/80 px-2.5 py-1.5 text-[12px] font-semibold text-[#991b1b]">{recheckError}</p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="recheck-hold-btn"
                disabled={rechecking}
                onClick={handleRecheck}
                className="flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-[#0284c7] px-4 text-[13px] font-semibold text-white disabled:cursor-wait disabled:opacity-60"
              >
                <Icon name="repeat" size={14} /> {rechecking ? "Rechecking…" : "Recheck Availability"}
              </button>
              {recheckError && (
                <button
                  type="button"
                  onClick={() => navigate("/journey")}
                  className="flex h-10 cursor-pointer items-center justify-center rounded-xl border border-[#cbd5e1] bg-white px-3 text-[13px] font-semibold text-[#0b2341]"
                >
                  Change Journey
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      data-testid="hold-countdown-banner"
      className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 ${
        isUrgent ? "border-[#fcd34d] bg-[#fffbeb]" : "border-[#bae6fd] bg-[#e8f1fd]"
      }`}
    >
      <div className="flex items-center gap-2.5">
        <span className={isUrgent ? "text-[#b45309]" : "text-[#0284c7]"}>
          <Icon name="clock" size={17} />
        </span>
        <div>
          <p className="text-[12.5px] font-bold text-[#0b2341]">Fare &amp; Driver Hold</p>
          <p className="text-[11.5px] text-[#475569]">Price &amp; vehicle reserved for checkout</p>
        </div>
      </div>
      <span
        data-testid="hold-countdown-timer"
        className={`rounded-lg px-2.5 py-1 font-mono text-[14px] font-bold ${
          isUrgent ? "bg-[#fef3c7] text-[#92400e]" : "bg-white text-[#0b2341]"
        }`}
      >
        {formatRemaining(remainingMs)}
      </span>
    </section>
  );
}
