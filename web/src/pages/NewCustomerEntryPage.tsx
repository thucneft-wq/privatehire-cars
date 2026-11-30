// New Customer Creation page for SCRUM-25 / SCRUM-27.
// Protected by backend caller verification (GET /api/staff/customers/new/entry).
// Saves a verified-phone customer record via POST /api/staff/customers/new
// with an unguessable password hash and email_verified_at = NULL, then hands off to /bookings/new.
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { customersApi } from "../api/customers";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { TextField } from "../components/ui/Field";
import { Icon } from "../components/ui/Icon";
import { Spinner } from "../components/ui/Spinner";
import { useToast } from "../components/ui/Toast";

export default function NewCustomerEntryPage() {
  const navigate = useNavigate();
  const showToast = useToast();
  const [checking, setChecking] = useState(true);
  const [blockedMessage, setBlockedMessage] = useState("");
  const [verifiedPhone, setVerifiedPhone] = useState("");

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [homeAddress, setHomeAddress] = useState("");
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    customersApi
      .getNewCustomerEntry()
      .then((res) => {
        if (!active) return;
        setVerifiedPhone(res.phoneNormalized);
        setBlockedMessage("");
      })
      .catch((err) => {
        if (!active) return;
        setBlockedMessage(
          err instanceof ApiError
            ? err.message
            : "Telephone verification is required before accessing new-customer account creation.",
        );
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitError("");
    setFieldErrors({});
    setSaving(true);
    try {
      const res = await customersApi.createVerifiedCustomer({
        fullName: fullName.trim(),
        email: email.trim(),
        homeAddress: homeAddress.trim() || undefined,
      });
      showToast(`Customer ${res.customer.fullName} created`, "success");
      navigate(`/bookings/new?customerId=${res.customer.id}`);
    } catch (err) {
      if (err instanceof ApiError) {
        setSubmitError(err.message);
        if (err.fields) setFieldErrors(err.fields);
      } else {
        setSubmitError("Could not create customer account.");
      }
    } finally {
      setSaving(false);
    }
  }

  if (checking) {
    return (
      <div className="mx-auto flex w-full max-w-2xl items-center gap-3 py-10 text-body text-ink">
        <Spinner small label="Verifying caller session…" />
        Verifying caller session…
      </div>
    );
  }

  if (blockedMessage) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
        <h1 className="text-title font-bold text-ink">New Customer</h1>
        <Alert variant="error" title="Verification Required">
          {blockedMessage}
        </Alert>
        <div>
          <Button variant="secondary" onClick={() => navigate("/customers")}>
            <Icon name="arrowLeft" size={18} />
            Back to Customer Lookup
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-title font-bold text-ink">New Customer</h1>
          <p className="mt-1 text-body text-ink/70">
            Create a customer account for the verified caller telephone number and continue to booking.
          </p>
        </div>
        <span className="inline-flex items-center whitespace-nowrap rounded-full border border-success/30 bg-success/10 px-2.5 py-0.5 text-helper font-semibold text-success">
          Caller Phone Verified
        </span>
      </header>

      <Alert variant="info" title="Staff-assisted customer registration">
        This customer account will be saved with the verified telephone number. Email verification remains pending until
        the customer verifies their email in the Customer App.
      </Alert>

      <Card title="New Customer Details">
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {submitError && (
            <Alert variant="error" title="Could not save customer">
              {submitError}
            </Alert>
          )}
          <TextField
            label="Verified telephone number"
            name="verifiedPhone"
            value={verifiedPhone}
            readOnly
            disabled
            hint="Locked to the verified caller telephone number. Return to Customer Lookup to verify a different number."
          />
          <TextField
            label="Full Name"
            name="fullName"
            placeholder="e.g. Jordan Taylor"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            error={fieldErrors.fullName}
            required
          />
          <TextField
            label="Email Address"
            name="email"
            type="email"
            placeholder="e.g. jordan.taylor@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={fieldErrors.email}
            required
          />
          <TextField
            label="Home Address"
            name="homeAddress"
            placeholder="e.g. 14 High Street, London"
            value={homeAddress}
            onChange={(e) => setHomeAddress(e.target.value)}
            error={fieldErrors.homeAddress}
            required
          />

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <Button type="button" variant="secondary" onClick={() => navigate("/customers")} disabled={saving}>
              <Icon name="arrowLeft" size={18} />
              Back to Customer Lookup
            </Button>
            <Button type="submit" loading={saving}>
              Save Customer &amp; Continue to Booking
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
