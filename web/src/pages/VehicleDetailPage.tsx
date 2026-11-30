import { useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { vehiclesApi } from "../api/fleet";
import { ResourceStatusBadge } from "../components/fleet/ResourceStatusBadge";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Skeleton } from "../components/ui/Feedback";
import { Icon } from "../components/ui/Icon";
import { useToast } from "../components/ui/Toast";
import { useAsync } from "../lib/useAsync";
import type { ResourceStatus } from "../types";

export default function VehicleDetailPage() {
  const { id } = useParams();
  const numericId = Number(id);
  const navigate = useNavigate();
  const location = useLocation();
  const showToast = useToast();
  const navState = location.state as { justCreated?: boolean } | null;

  const { data, loading, error, reload } = useAsync(
    (signal) => vehiclesApi.get(numericId, signal),
    [numericId],
  );
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [statusError, setStatusError] = useState("");
  const [statusOverride, setStatusOverride] = useState<ResourceStatus | null>(null);

  const vehicle = data?.vehicle ? { ...data.vehicle, status: statusOverride ?? data.vehicle.status } : null;

  async function toggleStatus() {
    if (!vehicle || updatingStatus) return;
    const next: ResourceStatus = vehicle.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    setUpdatingStatus(true);
    setStatusError("");
    try {
      const res = await vehiclesApi.updateStatus(vehicle.id, next);
      setStatusOverride(res.vehicle.status);
      showToast(`Vehicle ${res.vehicle.registrationNumber} marked ${res.vehicle.status}.`);
    } catch (err) {
      setStatusError(err instanceof ApiError ? err.message : "Could not update vehicle status.");
    } finally {
      setUpdatingStatus(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6" data-testid="vehicle-detail-page">
      <div className="flex items-center gap-3">
        <Button variant="icon" aria-label="Back to Vehicles" onClick={() => navigate("/vehicles")}>
          <Icon name="arrowLeft" size={18} />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="text-display font-bold text-ink">
            {vehicle ? vehicle.registrationNumber : "Vehicle Details"}
          </h1>
          <p className="text-body text-ink/70">SCRUM-60 Fleet Vehicle Record</p>
        </div>
        {vehicle && <ResourceStatusBadge status={vehicle.status} />}
      </div>

      {navState?.justCreated && vehicle && (
        <Alert variant="success" title="Vehicle record created">
          <strong>{vehicle.registrationNumber}</strong> ({vehicle.make} {vehicle.model}) has been saved as <strong>{vehicle.status}</strong>.
        </Alert>
      )}

      {statusError && (
        <Alert variant="error" title="Status update failed">
          {statusError}
        </Alert>
      )}

      {loading && (
        <Card>
          <div className="flex flex-col gap-3" role="status" aria-label="Loading vehicle details">
            <Skeleton className="h-6 w-1/2" />
            <Skeleton className="h-24 w-full" />
          </div>
        </Card>
      )}

      {!loading && error && (
        <Alert variant="error" title="Could not load vehicle" action={{ label: "Retry", onClick: reload }}>
          {error.message}
        </Alert>
      )}

      {!loading && !error && vehicle && (
        <Card
          title="Saved Vehicle Specification"
          actions={
            <Button
              variant={vehicle.status === "ACTIVE" ? "secondary" : "primary"}
              data-testid="toggle-vehicle-status-btn"
              loading={updatingStatus}
              loadingText="Updating…"
              onClick={toggleStatus}
            >
              {vehicle.status === "ACTIVE" ? "Set Inactive" : "Activate Vehicle"}
            </Button>
          }
        >
          <dl className="grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Registration Number</dt>
              <dd data-testid="detail-vehicle-reg" className="mt-1 font-mono text-heading font-bold text-ink">
                {vehicle.registrationNumber}
              </dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Availability Status</dt>
              <dd className="mt-1">
                <ResourceStatusBadge status={vehicle.status} />
              </dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Make</dt>
              <dd className="mt-1 text-body font-semibold text-ink">{vehicle.make}</dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Model</dt>
              <dd className="mt-1 text-body font-semibold text-ink">{vehicle.model}</dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Colour</dt>
              <dd className="mt-1 text-body text-ink">{vehicle.colour}</dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Passenger Capacity</dt>
              <dd className="mt-1 text-body font-semibold text-ink">{vehicle.passengerCapacity} passengers</dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Vehicle Category</dt>
              <dd className="mt-1 text-body text-ink">
                {vehicle.vehicleCategory === "seven-seater" ? "Seven-Seater" : "Standard Car"}
              </dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Created At (UTC)</dt>
              <dd className="mt-1 text-body text-ink/80">{new Date(vehicle.createdAt).toLocaleString("en-GB", { timeZone: "UTC" })}</dd>
            </div>
          </dl>
        </Card>
      )}
    </div>
  );
}
