// =============================================================
// PaymentMethodPage — SCRUM-20 Payment Selection, Validation Error & Amex Details
// Uses PrivateHire Cars Design System (CheckoutUi). Simulated payment only;
// full card numbers and CVV/CID are never persisted in storage, DB, or logs.
// =============================================================
import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import MobileFrame from "../../components/MobileFrame";
import Icon from "../../components/Icon";
import { CARD, CheckoutHeader, Chip, Stepper, splitPlace } from "../../components/checkout/CheckoutUi";
import HoldCountdownBanner from "../../components/checkout/HoldCountdownBanner";
import { formatGbp } from "../../data/pricing";
import { getCurrentUser } from "../../services/auth";
import { formatUkDateTime, getBooking, payBooking, type CheckoutBooking } from "../../services/support";
import {
  isCardPaymentMethod,
  PAYMENT_METHOD_LABELS,
  validateCardDetails,
  type CardFieldErrors,
  type NotificationMethod,
  type PaymentMethod,
} from "../../validation/checkoutValidation";

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; booking: CheckoutBooking };

const PAYMENT_OPTIONS: ReadonlyArray<{ id: PaymentMethod; title: string; subtitle: string; badge: string }> = [
  { id: "paypal", title: "PayPal", subtitle: "PayPal Wallet or Guest Checkout (Simulated)", badge: "Wallet" },
  { id: "visa", title: "Visa", subtitle: "16-digit Visa credit or debit card", badge: "Card" },
  { id: "mastercard", title: "Mastercard", subtitle: "16-digit Mastercard credit or debit card", badge: "Card" },
  { id: "amex", title: "American Express", subtitle: "15-digit card, 4-digit CID & billing postcode", badge: "Amex" },
  { id: "apple_pay", title: "Apple Pay", subtitle: "Simulated Apple Pay express checkout", badge: "Express" },
  { id: "google_pay", title: "Google Pay", subtitle: "Simulated Google Pay express checkout", badge: "Express" },
];

// Synthetic Luhn-valid test card numbers only (never real bank cards).
const SYNTHETIC_CARDS: Record<"visa" | "mastercard" | "amex", { number: string; expiry: string; cvv: string; postcode?: string }> = {
  visa: { number: "4242 4242 4242 4242", expiry: "08/28", cvv: "123" },
  mastercard: { number: "5555 5555 5555 4444", expiry: "09/28", cvv: "456" },
  amex: { number: "3782 822463 10005", expiry: "11/28", cvv: "1234", postcode: "M1 2PB" },
};

interface StoredNotifyPref {
  notificationMethod: NotificationMethod;
  phone: string;
  notifyEmail: string;
}

function readStoredNotifyPref(ref: string): StoredNotifyPref | null {
  try {
    const raw = sessionStorage.getItem(`phc_checkout_notify_${ref}`);
    if (!raw) return null;
    if (raw.startsWith("{")) return JSON.parse(raw) as StoredNotifyPref;
    return { notificationMethod: "SMS", phone: raw, notifyEmail: "" };
  } catch {
    return null;
  }
}

export default function PaymentMethodPage() {
  const { ref = "" } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const user = getCurrentUser();
  const navState = location.state as { notificationMethod?: NotificationMethod; phone?: string; notifyPhone?: string; notifyEmail?: string; resetMethod?: boolean } | null;

  const [state, setState] = useState<State>({ status: "loading" });
  const [method, setMethod] = useState<PaymentMethod>("visa");
  const [cardholderName, setCardholderName] = useState(user?.fullName ?? "");
  const [cardNumber, setCardNumber] = useState("");
  const [expiry, setExpiry] = useState("");
  const [cvv, setCvv] = useState("");
  const [billingPostcode, setBillingPostcode] = useState("");
  const [walletEmail, setWalletEmail] = useState(user?.email ?? "");
  const [simulateDecline, setSimulateDecline] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<CardFieldErrors>({});
  const [bannerError, setBannerError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [holdExpired, setHoldExpired] = useState(false);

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
          Loading payment options…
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
  if (booking.bookingChannel === "IN_PERSON" || (booking.paymentCollectionMode && booking.paymentCollectionMode !== "ONLINE")) {
    return (
      <MobileFrame>
        <CheckoutHeader
          title="Payment Method"
          subtitle={`Ref ${booking.bookingRef}`}
          onBack={() => navigate(`/bookings/${booking.bookingRef}`)}
          onClose={() => navigate("/home")}
          avatarName={user?.fullName ?? "Guest"}
        />
        <main className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center" data-testid="payment-restricted-panel">
          <h1 className="text-[20px] font-bold text-[#0b2341]">Online Payment Unavailable</h1>
          <p className="text-[14px] text-[#475569]">
            Booking #{booking.bookingRef} is configured for{" "}
            {booking.paymentCollectionMode === "PAY_DRIVER" ? "Pay Driver After Journey" : "in-person counter settlement"}{" "}
            and cannot be paid online.
          </p>
          <button
            type="button"
            onClick={() => navigate(`/bookings/${booking.bookingRef}`)}
            className="h-12 w-full cursor-pointer rounded-xl bg-[#0b2341] text-[15px] font-semibold text-white"
          >
            Back to Booking Details
          </button>
        </main>
      </MobileFrame>
    );
  }

  const storedPref = readStoredNotifyPref(booking.bookingRef);
  const notificationMethod: NotificationMethod = navState?.notificationMethod ?? storedPref?.notificationMethod ?? booking.notificationMethod ?? "SMS";
  const notifyPhone = navState?.phone ?? navState?.notifyPhone ?? storedPref?.phone ?? booking.notifyPhone ?? booking.customerPhone ?? "";
  const notifyEmail = navState?.notifyEmail ?? storedPref?.notifyEmail ?? booking.notifyEmail ?? booking.customerEmail ?? user?.email ?? "";
  if (notificationMethod === "SMS" && !notifyPhone) return <Navigate to={`/checkout/${booking.bookingRef}/notify`} replace />;
  if (notificationMethod === "EMAIL" && !notifyEmail) return <Navigate to={`/checkout/${booking.bookingRef}/notify`} replace />;

  const [pickupName] = splitPlace(booking.pickupLocation);
  const [destName] = splitPlace(booking.destination);
  const isCard = isCardPaymentMethod(method);
  const isAmex = method === "amex";
  const hasValidationErrors = Object.keys(fieldErrors).length > 0 || Boolean(bannerError);

  function selectMethod(next: PaymentMethod) {
    setMethod(next);
    setFieldErrors({});
    setBannerError("");
  }

  function fillSyntheticCard() {
    if (!isCardPaymentMethod(method)) return;
    const sample = SYNTHETIC_CARDS[method];
    setCardholderName(user?.fullName ?? "Alex Morgan");
    setCardNumber(sample.number);
    setExpiry(sample.expiry);
    setCvv(sample.cvv);
    if (sample.postcode) setBillingPostcode(sample.postcode);
    setFieldErrors({});
    setBannerError("");
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    setBannerError("");

    if (isCardPaymentMethod(method)) {
      const errs = validateCardDetails(method, { cardholderName, cardNumber, expiry, cvv, billingPostcode });
      setFieldErrors(errs);
      if (Object.keys(errs).length > 0) {
        setBannerError("Please correct the highlighted card details before continuing.");
        return;
      }
    } else {
      setFieldErrors({});
    }

    setSubmitting(true);
    const res = await payBooking(booking.bookingRef, {
      notificationMethod,
      phone: notifyPhone,
      notifyEmail,
      paymentMethod: method,
      ...(isCardPaymentMethod(method)
        ? { cardholderName, cardNumber, expiry, cvv, ...(isAmex ? { billingPostcode } : {}) }
        : { walletEmail }),
      expectedTotalPence: booking.fare.totalPence,
      simulateOutcome: simulateDecline ? "decline" : "approve",
    });
    setSubmitting(false);

    if (res.ok) {
      navigate(`/checkout/${booking.bookingRef}/success`, { state: { emailSent: res.data.emailSent } });
      return;
    }
    if (res.reason === "signedOut") return navigate("/login", { replace: true });
    if (res.reason === "declined") {
      navigate(`/checkout/${booking.bookingRef}/payment-failed`, {
        state: { declineMessage: res.message, paymentMethod: method },
      });
      return;
    }

    if (res.fields) {
      setFieldErrors(res.fields as CardFieldErrors);
    }
    setBannerError(res.message);
  }

  const inputCls = (hasErr: boolean) =>
    `mt-1 w-full rounded-xl border-2 bg-white px-3 py-2.5 text-[14.5px] text-[#0f172a] outline-none ${
      hasErr ? "border-[#ef4444]" : "border-[#cbd5e1] focus:border-[#0284c7]"
    }`;

  return (
    <MobileFrame>
      <CheckoutHeader
        title="Payment Method"
        subtitle={`Ref ${booking.bookingRef}`}
        onBack={() => navigate(`/checkout/${booking.bookingRef}/notify`)}
        onClose={() => navigate("/home")}
        avatarName={user?.fullName ?? "Guest"}
      />
      <div className="pt-1 pb-3">
        <Stepper items={["1. Route", "2. Vehicle", "3. Review", "4. Pay"]} current={3} />
      </div>

      <main className="flex flex-1 flex-col gap-4 px-5 pb-8" data-testid="payment-method-page">
        <HoldCountdownBanner
          booking={booking}
          onExpiredChange={setHoldExpired}
          onBookingUpdated={(updated) => {
            setBannerError("");
            setState({ status: "ready", booking: updated });
          }}
        />
        <div>
          <h1 className="text-[22px] leading-7 font-bold text-[#0b2341]">Select Payment Method</h1>
          <p className="pt-1 text-[13px] leading-5 text-[#475569]">
            Simulated prototype checkout — no real card, bank, or gateway charge is performed.
          </p>
        </div>

        {/* Preserved Journey & Reviewed Fare Summary */}
        <section className={`${CARD} p-3.5`} aria-label="Journey and fare summary">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12px] font-bold tracking-[0.5px] text-[#0b2341] uppercase">Booking #{booking.bookingRef}</p>
            <Chip>SAVED · 15% APPLIED</Chip>
          </div>
          <p className="mt-1.5 text-[13px] font-semibold text-[#0b2341]">
            {pickupName} → {destName}
          </p>
          <p className="text-[12px] text-[#64748b]">
            {formatUkDateTime(booking.journeyDateTime)} · {booking.vehicleSize}
          </p>
          <p data-testid="review-notify-pref" className="mt-0.5 text-[12px] text-[#0369a1]">
            Notifications: {notificationMethod === "EMAIL" ? `Email (${notifyEmail})` : `SMS (${notifyPhone})`}
          </p>
          <div className="mt-2.5 flex items-center justify-between rounded-xl bg-[#e8f1fd] px-3.5 py-2">
            <div>
              <span className="block text-[11px] font-bold text-[#0b2341] uppercase">Total Payable</span>
              <span className="text-[11px] text-[#475569]">
                Orig {formatGbp(booking.fare.basePence)} · Save {formatGbp(booking.fare.discountPence)}
                {(booking.fare.voucherDiscountPence ?? 0) > 0
                  ? ` + ${booking.fare.voucherCode ?? "LOYAL10"} -${formatGbp(booking.fare.voucherDiscountPence ?? 0)}`
                  : ""}
              </span>
            </div>
            <span data-testid="payment-fare-total" className="text-[20px] font-bold text-[#0b2341]">
              {formatGbp(booking.fare.totalPence)}
            </span>
          </div>
        </section>

        {/* Payment Validation Error Summary Banner */}
        {hasValidationErrors && (
          <section
            role="alert"
            data-testid="payment-validation-banner"
            className="flex items-start gap-2.5 rounded-2xl border border-[#fecaca] bg-[#fef2f2] p-3 text-[13px] text-[#b91c1c]"
          >
            <span className="mt-0.5 shrink-0">
              <Icon name="alertCircle" size={18} />
            </span>
            <div>
              <p className="font-bold">Payment Validation Error</p>
              <p className="pt-0.5 text-[12px]">{bannerError || "Please check the highlighted payment fields."}</p>
            </div>
          </section>
        )}

        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-3.5">
          {/* Group 1: PayPal Wallet / Guest Checkout */}
          <section className="flex flex-col gap-1.5" aria-label="PayPal Wallet or Guest Checkout">
            <p className="text-[11px] font-bold tracking-[0.5px] text-[#64748b] uppercase">1. PayPal Wallet / Guest Checkout</p>
            {PAYMENT_OPTIONS.filter((o) => o.id === "paypal").map((opt) => {
              const selected = method === opt.id;
              return (
                <label
                  key={opt.id}
                  data-testid={`payment-option-${opt.id}`}
                  className={`${CARD} flex cursor-pointer items-center gap-3 border-2 p-3 transition ${
                    selected ? "border-[#0284c7] bg-[#f8fbff]" : "border-transparent"
                  }`}
                >
                  <input
                    type="radio"
                    name="paymentMethod"
                    value={opt.id}
                    checked={selected}
                    onChange={() => selectMethod(opt.id)}
                    className="size-4 accent-[#0284c7]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14px] font-bold text-[#0b2341]">{opt.title}</span>
                      <Chip tone="blue">{selected ? "SELECTED" : opt.badge}</Chip>
                    </div>
                    <p className="text-[11.5px] text-[#475569]">{opt.subtitle}</p>
                  </div>
                </label>
              );
            })}
          </section>

          {/* Group 2: Credit / Debit Card (Visa, Mastercard, American Express) */}
          <section className="flex flex-col gap-1.5" aria-label="Credit or Debit Card">
            <p className="text-[11px] font-bold tracking-[0.5px] text-[#64748b] uppercase">2. Credit / Debit Card</p>
            <div className="grid grid-cols-3 gap-2">
              {PAYMENT_OPTIONS.filter((o) => o.id === "visa" || o.id === "mastercard" || o.id === "amex").map((opt) => {
                const selected = method === opt.id;
                return (
                  <label
                    key={opt.id}
                    data-testid={`payment-option-${opt.id}`}
                    className={`${CARD} flex cursor-pointer flex-col items-center justify-center gap-1 border-2 px-2 py-2.5 text-center transition ${
                      selected ? "border-[#0284c7] bg-[#f8fbff]" : "border-transparent"
                    }`}
                  >
                    <input
                      type="radio"
                      name="paymentMethod"
                      value={opt.id}
                      checked={selected}
                      onChange={() => selectMethod(opt.id)}
                      className="sr-only"
                    />
                    <span className="text-[12.5px] font-bold text-[#0b2341]">{opt.id === "amex" ? "Amex" : opt.title}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        selected ? "bg-[#0284c7] text-white" : "bg-[#e0f2fe] text-[#0369a1]"
                      }`}
                    >
                      {selected ? "Selected" : opt.badge}
                    </span>
                  </label>
                );
              })}
            </div>
          </section>

          {/* Group 3: Digital Wallet (Apple Pay, Google Pay) */}
          <section className="flex flex-col gap-1.5" aria-label="Digital Wallet">
            <p className="text-[11px] font-bold tracking-[0.5px] text-[#64748b] uppercase">3. Digital Wallet</p>
            <div className="grid grid-cols-2 gap-2">
              {PAYMENT_OPTIONS.filter((o) => o.id === "apple_pay" || o.id === "google_pay").map((opt) => {
                const selected = method === opt.id;
                return (
                  <label
                    key={opt.id}
                    data-testid={`payment-option-${opt.id}`}
                    className={`${CARD} flex cursor-pointer items-center justify-between gap-2 border-2 px-3 py-2.5 transition ${
                      selected ? "border-[#0284c7] bg-[#f8fbff]" : "border-transparent"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="paymentMethod"
                        value={opt.id}
                        checked={selected}
                        onChange={() => selectMethod(opt.id)}
                        className="size-3.5 accent-[#0284c7]"
                      />
                      <span className="text-[13px] font-bold text-[#0b2341]">{opt.title}</span>
                    </div>
                    <Chip tone="blue">{selected ? "SELECTED" : opt.badge}</Chip>
                  </label>
                );
              })}
            </div>
          </section>

          {/* Card Details (Visa / Mastercard / American Express) */}
          {isCard && (
            <section className={`${CARD} flex flex-col gap-3 p-4`} data-testid="card-details-form">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[15px] font-bold text-[#0b2341]">{PAYMENT_METHOD_LABELS[method]} Details</h2>
                <button
                  type="button"
                  data-testid="fill-synthetic-card"
                  onClick={fillSyntheticCard}
                  className="cursor-pointer rounded-lg bg-[#eef3fb] px-2.5 py-1 text-[11.5px] font-semibold text-[#0284c7] hover:bg-[#dbeafe]"
                >
                  Use Demo Card Details
                </button>
              </div>
              <p className="rounded-lg bg-[#f8fafc] px-3 py-2 text-[12px] text-[#475569]">
                Demo payment only. Enter fictional card details. Do not use real bank card information.
              </p>

              <div>
                <label htmlFor="cardholderName" className="text-[12.5px] font-semibold text-[#0b2341]">
                  Cardholder Name
                </label>
                <input
                  id="cardholderName"
                  type="text"
                  autoComplete="off"
                  value={cardholderName}
                  onChange={(e) => setCardholderName(e.target.value)}
                  placeholder="Alex Morgan"
                  className={inputCls(Boolean(fieldErrors.cardholderName))}
                />
                {fieldErrors.cardholderName && (
                  <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">
                    {fieldErrors.cardholderName}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="cardNumber" className="text-[12.5px] font-semibold text-[#0b2341]">
                  {isAmex ? "15-Digit American Express Number" : "16-Digit Card Number"}
                </label>
                <input
                  id="cardNumber"
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  value={cardNumber}
                  onChange={(e) => setCardNumber(e.target.value)}
                  placeholder={isAmex ? "3782 822463 10005" : "4242 4242 4242 4242"}
                  className={inputCls(Boolean(fieldErrors.cardNumber))}
                />
                {fieldErrors.cardNumber && (
                  <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">
                    {fieldErrors.cardNumber}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="expiry" className="text-[12.5px] font-semibold text-[#0b2341]">
                    Expiry (MM/YY)
                  </label>
                  <input
                    id="expiry"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={expiry}
                    onChange={(e) => setExpiry(e.target.value)}
                    placeholder="08/28"
                    className={inputCls(Boolean(fieldErrors.expiry))}
                  />
                  {fieldErrors.expiry && (
                    <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">
                      {fieldErrors.expiry}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="cvv" className="text-[12.5px] font-semibold text-[#0b2341]">
                    {isAmex ? "4-Digit CID" : "3-Digit CVV"}
                  </label>
                  <input
                    id="cvv"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    value={cvv}
                    onChange={(e) => setCvv(e.target.value)}
                    placeholder={isAmex ? "1234" : "123"}
                    className={inputCls(Boolean(fieldErrors.cvv))}
                  />
                  {fieldErrors.cvv && (
                    <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">
                      {fieldErrors.cvv}
                    </p>
                  )}
                </div>
              </div>

              {isAmex && (
                <div data-testid="amex-postcode-field">
                  <label htmlFor="billingPostcode" className="text-[12.5px] font-semibold text-[#0b2341]">
                    Billing Postcode (Required for American Express)
                  </label>
                  <input
                    id="billingPostcode"
                    type="text"
                    autoComplete="off"
                    value={billingPostcode}
                    onChange={(e) => setBillingPostcode(e.target.value)}
                    placeholder="M1 2PB"
                    className={inputCls(Boolean(fieldErrors.billingPostcode))}
                  />
                  {fieldErrors.billingPostcode && (
                    <p role="alert" className="mt-1 text-[12px] font-semibold text-[#dc2626]">
                      {fieldErrors.billingPostcode}
                    </p>
                  )}
                </div>
              )}
            </section>
          )}

          {/* Simulated Wallet Section */}
          {!isCard && (
            <section className={`${CARD} flex flex-col gap-2.5 p-4`} data-testid="wallet-details-panel">
              <h2 className="text-[15px] font-bold text-[#0b2341]">{PAYMENT_METHOD_LABELS[method]} (Simulated)</h2>
              <p className="text-[12.5px] leading-5 text-[#475569]">
                This prototype simulates {PAYMENT_METHOD_LABELS[method]} authorisation without contacting an external payment provider.
              </p>
              {method === "paypal" && (
                <div>
                  <label htmlFor="walletEmail" className="text-[12.5px] font-semibold text-[#0b2341]">
                    PayPal Account Email
                  </label>
                  <input
                    id="walletEmail"
                    type="email"
                    value={walletEmail}
                    onChange={(e) => setWalletEmail(e.target.value)}
                    placeholder="alex.morgan@example.com"
                    className={inputCls(false)}
                  />
                </div>
              )}
            </section>
          )}

          {/* Prototype Simulation Outcome Control (Task 12D Part C) */}
          <fieldset className={`${CARD} flex flex-col gap-2 p-3.5`} aria-label="Demo Payment Mode">
            <legend className="px-1 text-[11px] font-bold tracking-[0.5px] text-[#64748b] uppercase">
              Demo Payment Mode
            </legend>
            <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-medium text-[#0b2341]">
              <input
                type="radio"
                name="demoPaymentMode"
                data-testid="simulate-approve-toggle"
                checked={!simulateDecline}
                onChange={() => setSimulateDecline(false)}
                className="size-4 accent-[#0284c7]"
              />
              <span>Simulate Successful Payment</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-medium text-[#0b2341]">
              <input
                type="radio"
                name="demoPaymentMode"
                data-testid="simulate-decline-toggle"
                checked={simulateDecline}
                onChange={() => setSimulateDecline(true)}
                className="size-4 accent-[#dc2626]"
              />
              <span>Simulate Declined Payment</span>
            </label>
          </fieldset>

          <button
            type="submit"
            data-testid="confirm-payment-btn"
            disabled={submitting || holdExpired}
            className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#0284c7] text-[15px] font-semibold text-white disabled:cursor-not-allowed disabled:bg-[#94a3b8]"
          >
            {submitting ? "Authorising (Simulated)…" : `Pay ${formatGbp(booking.fare.totalPence)}`} {!submitting && <Icon name="lock" size={16} />}
          </button>

          <button
            type="button"
            onClick={() => navigate(`/checkout/${booking.bookingRef}/price`)}
            className="mx-auto cursor-pointer text-[13.5px] font-medium text-[#334155] hover:underline"
          >
            Back to Price Review
          </button>
        </form>
      </main>
    </MobileFrame>
  );
}
