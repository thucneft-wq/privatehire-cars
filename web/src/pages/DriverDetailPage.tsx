import { useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { driversApi } from "../api/fleet";
import { ResourceStatusBadge } from "../components/fleet/ResourceStatusBadge";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Skeleton } from "../components/ui/Feedback";
import { Icon } from "../components/ui/Icon";
import { useToast } from "../components/ui/Toast";
import { useAsync } from "../lib/useAsync";
import type { ResourceStatus } from "../types";

export default function DriverDetailPage() {
  const { id } = useParams();
  const numericId = Number(id);
  const navigate = useNavigate();
  const location = useLocation();
  const showToast = useToast();
  const navState = location.state as { justCreated?: boolean } | null;

  const { data, loading, error, reload } = useAsync(
    (signal) => driversApi.get(numericId, signal),
    [numericId],
  );
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [statusError, setStatusError] = useState("");
  const [statusOverride, setStatusOverride] = useState<ResourceStatus | null>(null);

  const driver = data?.driver ? { ...data.driver, status: statusOverride ?? data.driver.status } : null;

  async function toggleStatus() {
    if (!driver || updatingStatus) return;
    const next: ResourceStatus = driver.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    setUpdatingStatus(true);
    setStatusError("");
    try {
      const res = await driversApi.updateStatus(driver.id, next);
      setStatusOverride(res.driver.status);
      showToast(`Driver ${res.driver.fullName} marked ${res.driver.status}.`);
    } catch (err) {
      setStatusError(err instanceof ApiError ? err.message : "Could not update driver status.");
    } finally {
      setUpdatingStatus(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6" data-testid="driver-detail-page">
      <div className="flex items-center gap-3">
        <Button variant="icon" aria-label="Back to Drivers" onClick={() => navigate("/drivers")}>
          <Icon name="arrowLeft" size={18} />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="text-display font-bold text-ink">
            {driver ? driver.fullName : "Driver Details"}
          </h1>
          <p className="text-body text-ink/70">SCRUM-61 Driver Record</p>
        </div>
        {driver && <ResourceStatusBadge status={driver.status} />}
      </div>

      {navState?.justCreated && driver && (
        <Alert variant="success" title="Driver record created">
          <strong>{driver.fullName}</strong> (Licence: {driver.licenceNumber}) has been saved as <strong>{driver.status}</strong>.
        </Alert>
      )}

      {statusError && (
        <Alert variant="error" title="Status update failed">
          {statusError}
        </Alert>
      )}

      {loading && (
        <Card>
          <div className="flex flex-col gap-3" role="status" aria-label="Loading driver details">
            <Skeleton className="h-6 w-1/2" />
            <Skeleton className="h-24 w-full" />
          </div>
        </Card>
      )}

      {!loading && error && (
        <Alert variant="error" title="Could not load driver" action={{ label: "Retry", onClick: reload }}>
          {error.message}
        </Alert>
      )}

      {!loading && !error && driver && (
        <Card
          title="Saved Driver Profile"
          actions={
            <Button
              variant={driver.status === "ACTIVE" ? "secondary" : "primary"}
              data-testid="toggle-driver-status-btn"
              loading={updatingStatus}
              loadingText="Updating…"
              onClick={toggleStatus}
            >
              {driver.status === "ACTIVE" ? "Set Inactive" : "Activate Driver"}
            </Button>
          }
        >
          <dl className="grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Full Name</dt>
              <dd data-testid="detail-driver-name" className="mt-1 text-heading font-bold text-ink">
                {driver.fullName}
              </dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Availability Status</dt>
              <dd className="mt-1">
                <ResourceStatusBadge status={driver.status} />
              </dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Driving Licence Number</dt>
              <dd data-testid="detail-driver-licence" className="mt-1 font-mono text-body font-semibold text-ink">
                {driver.licenceNumber}
              </dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Phone Number</dt>
              <dd className="mt-1 text-body text-ink">{driver.phone}</dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Email Address</dt>
              <dd className="mt-1 text-body text-ink">{driver.email}</dd>
            </div>
            <div>
              <dt className="text-helper font-semibold text-ink/60 uppercase">Created At (UTC)</dt>
              <dd className="mt-1 text-body text-ink/80">{new Date(driver.createdAt).toLocaleString("en-GB", { timeZone: "UTC" })}</dd>
            </div>
          </dl>
        </Card>
      )}
    </div>
  );
}
