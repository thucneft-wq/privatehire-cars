// =============================================================
// checkoutValidation.ts — Kiểm tra số điện thoại nhận thông báo chuyến (màn Notification).
// Dùng chung app + backend. Không đổi validatePhone trong rules.ts (câu báo lỗi đăng ký là yêu cầu cố định).
// =============================================================

export const CHECKOUT_MESSAGES = {
  phoneRequired: "Phone number is required.",
  phoneFormat: "Check telephone number format (e.g. +44 7...).",
  agreeRequired: "Please confirm you have reviewed the fare.",
} as const;

// Bỏ khoảng trắng, dấu gạch, ngoặc. Giữ dấu + ở đầu nếu có.
export function normalizePhone(value: string): string {
  return value.trim().replace(/[\s\-()]/g, "");
}

export function validateNotifyPhone(value?: string): string {
  const phone = normalizePhone(value ?? "");
  if (!phone) return CHECKOUT_MESSAGES.phoneRequired;
  if (!/^\+?\d{10,15}$/.test(phone)) return CHECKOUT_MESSAGES.phoneFormat;
  return "";
}

export const NOTIFICATION_METHODS = ["EMAIL", "SMS"] as const;
export type NotificationMethod = (typeof NOTIFICATION_METHODS)[number];

export function validateNotifyEmail(value?: string): string {
  const email = (value ?? "").trim().toLowerCase();
  if (!email) return "Email address is required.";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/.test(email)) {
    return "Enter a valid email address (e.g. name@example.com).";
  }
  return "";
}

export const PAYMENT_METHODS = ["paypal", "visa", "mastercard", "amex", "apple_pay", "google_pay"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  paypal: "PayPal",
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "American Express",
  apple_pay: "Apple Pay",
  google_pay: "Google Pay",
};

export const isCardPaymentMethod = (m: PaymentMethod): m is "visa" | "mastercard" | "amex" =>
  m === "visa" || m === "mastercard" || m === "amex";

export interface CardDetailsInput {
  cardholderName?: string;
  cardNumber?: string;
  expiry?: string;
  cvv?: string;
  billingPostcode?: string;
}

export type CardFieldErrors = Partial<Record<keyof CardDetailsInput, string>>;

export function stripCardDigits(value: string): string {
  return value.replace(/[\s-]/g, "");
}

export function luhnValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (dbl) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function matchesCardBrand(method: "visa" | "mastercard" | "amex", digits: string): boolean {
  if (method === "visa") return /^4\d{15}$/.test(digits);
  if (method === "amex") return /^3[47]\d{13}$/.test(digits);
  // Mastercard: 51-55 or 2221-2720, 16 digits
  if (!/^\d{16}$/.test(digits)) return false;
  const p2 = Number(digits.slice(0, 2));
  const p4 = Number(digits.slice(0, 4));
  return (p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720);
}

export function validateCardDetails(
  method: "visa" | "mastercard" | "amex",
  input: CardDetailsInput,
  now: Date = new Date(),
): CardFieldErrors {
  const errors: CardFieldErrors = {};

  const name = (input.cardholderName ?? "").trim();
  if (!name) {
    errors.cardholderName = "Cardholder name is required.";
  }

  const digits = stripCardDigits(input.cardNumber ?? "");
  if (!digits) {
    errors.cardNumber = "Card number is required.";
  } else if (!/^\d+$/.test(digits)) {
    errors.cardNumber = "Card number must contain digits only.";
  } else if (method === "amex" && digits.length !== 15) {
    errors.cardNumber = "American Express card numbers must be 15 digits.";
  } else if (method !== "amex" && digits.length !== 16) {
    errors.cardNumber = `${PAYMENT_METHOD_LABELS[method]} card numbers must be 16 digits.`;
  }

  const expiry = (input.expiry ?? "").trim();
  const expMatch = /^(\d{2})\/(\d{2}|\d{4})$/.exec(expiry);
  if (!expiry) {
    errors.expiry = "Expiry date is required.";
  } else if (!expMatch) {
    errors.expiry = "Use MM/YY format.";
  } else {
    const month = Number(expMatch[1]);
    const year = expMatch[2].length === 2 ? 2000 + Number(expMatch[2]) : Number(expMatch[2]);
    const curYear = now.getUTCFullYear();
    const curMonth = now.getUTCMonth() + 1;
    if (month < 1 || month > 12) {
      errors.expiry = "Enter a valid expiry month (01–12).";
    } else if (year < curYear || (year === curYear && month < curMonth)) {
      errors.expiry = "Card has expired.";
    }
  }

  const cvv = (input.cvv ?? "").trim();
  const expectedCvvLen = method === "amex" ? 4 : 3;
  if (!cvv) {
    errors.cvv = method === "amex" ? "4-digit CID is required." : "Security code (CVV) is required.";
  } else if (!new RegExp(`^\\d{${expectedCvvLen}}$`).test(cvv)) {
    errors.cvv = method === "amex" ? "Enter a 4-digit American Express CID." : "Enter a 3-digit CVV.";
  }

  if (method === "amex") {
    const postcode = (input.billingPostcode ?? "").trim();
    if (!postcode) {
      errors.billingPostcode = "Billing postcode is required for American Express.";
    } else if (!/^[A-Za-z0-9\s-]{3,12}$/.test(postcode)) {
      errors.billingPostcode = "Enter a valid billing postcode.";
    }
  }

  return errors;
}

export function maskCardLast4(cardNumber?: string): string | null {
  const digits = stripCardDigits(cardNumber ?? "");
  return /^\d{4,}$/.test(digits) ? digits.slice(-4) : null;
}
