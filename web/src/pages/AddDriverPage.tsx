import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { driversApi } from "../api/fleet";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { TextField } from "../components/ui/Field";
import { Icon } from "../components/ui/Icon";
import { useToast } from "../components/ui/Toast";

export default function AddDriverPage() {
  const navigate = useNavigate();
  const showToast = useToast();

  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [licenceNumber, setLicenceNumber] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [bannerError, setBannerError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function validate(): Record<string, string> {
    const errs: Record<string, string> = {};
    if (!fullName.trim()) errs.fullName = "Full name is required.";
    const p = phone.trim();
    if (!p) {
      errs.phone = "Phone number is required.";
    } else if (!/^[+\d][\d\s()-]{6,25}$/.test(p)) {
      errs.phone = "Enter a valid UK or international telephone number (e.g. +44 7700 900123 or 07700 900123).";
    }
    const em = email.trim();
    if (!em) {
      errs.email = "Email address is required.";
    } else if (!/^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/.test(em)) {
      errs.email = "Enter a valid email address.";
    }
    if (!licenceNumber.trim()) errs.licenceNumber = "Driver licence number is required.";
    return errs;
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    setBannerError("");
    const errs = validate();
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setSubmitting(true);
    try {
      const { driver } = await driversApi.create({
        fullName: fullName.trim(),
        phone: phone.trim(),
        email: email.trim().toLowerCase(),
        licenceNumber: licenceNumber.trim(),
      });
      showToast(`Driver ${driver.fullName} created (Inactive).`);
      navigate(`/drivers/${driver.id}`, {
        replace: true,
        state: { justCreated: true },
      });
    } catch (err) {
      if (err instanceof ApiError) {
        if (Object.keys(err.fields).length > 0) setFieldErrors(err.fields);
        setBannerError(err.message);
      } else {
        setBannerError("Could not save driver record. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6" data-testid="add-driver-page">
      <div className="flex items-center gap-3">
        <Button variant="icon" aria-label="Back to Drivers" onClick={() => navigate("/drivers")}>
          <Icon name="arrowLeft" size={18} />
        </Button>
        <div>
          <h1 className="text-display font-bold text-ink">Add Driver</h1>
          <p className="text-body text-ink/70">Register a new driver. New drivers default to Inactive until activated.</p>
        </div>
      </div>

      {bannerError && (
        <Alert variant="error" title="Could not save driver">
          {bannerError}
        </Alert>
      )}

      <Card title="Driver Details">
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          <TextField
            id="driver-name"
            label="Full Name"
            required
            placeholder="e.g. Sarah Jenkins"
            value={fullName}
            error={fieldErrors.fullName}
            onChange={(e) => setFullName(e.target.value)}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              id="driver-phone"
              label="Phone Number"
              required
              type="tel"
              placeholder="+44 7700 900123"
              hint="UK (+44 / 07...) or international format"
              value={phone}
              error={fieldErrors.phone}
              onChange={(e) => setPhone(e.target.value)}
            />
            <TextField
              id="driver-email"
              label="Email Address"
              required
              type="email"
              placeholder="driver@privatehire.test"
              value={email}
              error={fieldErrors.email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <TextField
            id="driver-licence"
            label="Driving Licence Number"
            required
            placeholder="e.g. JEN240102"
            value={licenceNumber}
            error={fieldErrors.licenceNumber}
            onChange={(e) => setLicenceNumber(e.target.value)}
          />

          <Alert variant="info" title="Default Status: Inactive">
            Saving this form creates the driver record with status <strong>Inactive</strong>. It will not appear in journey availability until explicitly activated.
          </Alert>

          <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
            <Button
              variant="secondary"
              data-testid="cancel-driver-btn"
              onClick={() => navigate("/drivers")}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              data-testid="submit-driver-btn"
              loading={submitting}
              loadingText="Saving…"
            >
              Save Driver
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
