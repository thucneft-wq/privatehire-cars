import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { vehiclesApi } from "../api/fleet";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Select, TextField } from "../components/ui/Field";
import { Icon } from "../components/ui/Icon";
import { useToast } from "../components/ui/Toast";
import type { VehicleCategory } from "../types";

export default function AddVehiclePage() {
  const navigate = useNavigate();
  const showToast = useToast();

  const [registrationNumber, setRegistrationNumber] = useState("");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [colour, setColour] = useState("");
  const [passengerCapacity, setPassengerCapacity] = useState("4");
  const [vehicleCategory, setVehicleCategory] = useState<VehicleCategory>("standard");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [bannerError, setBannerError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function validate(): Record<string, string> {
    const errs: Record<string, string> = {};
    if (!registrationNumber.trim()) errs.registrationNumber = "Registration number is required.";
    if (!make.trim()) errs.make = "Make is required.";
    if (!model.trim()) errs.model = "Model is required.";
    if (!colour.trim()) errs.colour = "Colour is required.";
    const cap = Number(passengerCapacity);
    if (!passengerCapacity.trim() || !Number.isInteger(cap) || cap < 1 || cap > 255) {
      errs.passengerCapacity = "Passenger capacity must be a positive whole number.";
    }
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
      const { vehicle } = await vehiclesApi.create({
        registrationNumber: registrationNumber.trim(),
        make: make.trim(),
        model: model.trim(),
        colour: colour.trim(),
        passengerCapacity: Number(passengerCapacity),
        vehicleCategory,
      });
      showToast(`Vehicle ${vehicle.registrationNumber} created (Inactive).`);
      navigate(`/vehicles/${vehicle.id}`, {
        replace: true,
        state: { justCreated: true },
      });
    } catch (err) {
      if (err instanceof ApiError) {
        if (Object.keys(err.fields).length > 0) setFieldErrors(err.fields);
        setBannerError(err.message);
      } else {
        setBannerError("Could not save vehicle record. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6" data-testid="add-vehicle-page">
      <div className="flex items-center gap-3">
        <Button variant="icon" aria-label="Back to Vehicles" onClick={() => navigate("/vehicles")}>
          <Icon name="arrowLeft" size={18} />
        </Button>
        <div>
          <h1 className="text-display font-bold text-ink">Add Minicab</h1>
          <p className="text-body text-ink/70">Register a new vehicle. New vehicles default to Inactive until activated.</p>
        </div>
      </div>

      {bannerError && (
        <Alert variant="error" title="Could not save vehicle">
          {bannerError}
        </Alert>
      )}

      <Card title="Vehicle Details">
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          <TextField
            id="vehicle-reg"
            label="Registration Number"
            required
            placeholder="e.g. MC24 ABC"
            value={registrationNumber}
            error={fieldErrors.registrationNumber}
            onChange={(e) => setRegistrationNumber(e.target.value)}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              id="vehicle-make"
              label="Make"
              required
              placeholder="e.g. Mercedes-Benz"
              value={make}
              error={fieldErrors.make}
              onChange={(e) => setMake(e.target.value)}
            />
            <TextField
              id="vehicle-model"
              label="Model"
              required
              placeholder="e.g. E-Class"
              value={model}
              error={fieldErrors.model}
              onChange={(e) => setModel(e.target.value)}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <TextField
              id="vehicle-colour"
              label="Colour"
              required
              placeholder="e.g. Obsidian Black"
              value={colour}
              error={fieldErrors.colour}
              onChange={(e) => setColour(e.target.value)}
            />
            <TextField
              id="vehicle-capacity"
              label="Passenger Capacity"
              required
              type="number"
              min={1}
              max={255}
              step={1}
              value={passengerCapacity}
              error={fieldErrors.passengerCapacity}
              onChange={(e) => setPassengerCapacity(e.target.value)}
            />
            <Select
              id="vehicle-category"
              label="Vehicle Category"
              required
              value={vehicleCategory}
              error={fieldErrors.vehicleCategory}
              onChange={(e) => setVehicleCategory(e.target.value as VehicleCategory)}
            >
              <option value="standard">Standard Car</option>
              <option value="seven-seater">Seven-Seater</option>
            </Select>
          </div>

          <Alert variant="info" title="Default Status: Inactive">
            Saving this form creates the vehicle record with status <strong>Inactive</strong>. It will not appear in journey availability until explicitly activated.
          </Alert>

          <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
            <Button
              variant="secondary"
              data-testid="cancel-vehicle-btn"
              onClick={() => navigate("/vehicles")}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              data-testid="submit-vehicle-btn"
              loading={submitting}
              loadingText="Saving…"
            >
              Save Minicab
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
