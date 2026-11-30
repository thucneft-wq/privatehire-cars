import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { vehiclesApi } from "../api/fleet";
import { ResourceStatusBadge } from "../components/fleet/ResourceStatusBadge";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { EmptyState, Skeleton } from "../components/ui/Feedback";
import { Icon } from "../components/ui/Icon";
import { useAsync } from "../lib/useAsync";
import type { ResourceStatus, VehicleRecord } from "../types";

const CATEGORY_LABEL: Record<VehicleRecord["vehicleCategory"], string> = {
  standard: "Standard Car",
  "seven-seater": "Seven-Seater",
};

export default function VehiclesPage() {
  const navigate = useNavigate();
  const [statusFilter, setStatusFilter] = useState<"ALL" | ResourceStatus>("ALL");
  const [query, setQuery] = useState("");
  const { data, loading, error, reload } = useAsync((signal) => vehiclesApi.list(signal), []);

  const vehicles = data?.vehicles ?? [];
  const filtered = vehicles.filter((v) => {
    if (statusFilter !== "ALL" && v.status !== statusFilter) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      v.registrationNumber.toLowerCase().includes(q) ||
      v.make.toLowerCase().includes(q) ||
      v.model.toLowerCase().includes(q) ||
      v.colour.toLowerCase().includes(q)
    );
  });

  return (
    <div className="flex flex-col gap-6" data-testid="vehicles-page">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-display font-bold text-ink">Vehicles</h1>
          <p className="text-body text-ink/70">Manage minicab fleet records and Active / Inactive availability status (SCRUM-60).</p>
        </div>
        <Button data-testid="add-vehicle-btn" onClick={() => navigate("/vehicles/new")}>
          <Icon name="car" size={18} />
          Add Minicab
        </Button>
      </div>

      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Icon name="search" size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink/50" />
            <input
              type="search"
              aria-label="Search vehicles"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search registration, make, model, or colour…"
              className="h-10 w-full rounded-lg border border-line bg-surface pr-3 pl-9 text-body text-ink placeholder:text-line"
            />
          </div>
          <div className="flex items-center gap-1.5" role="group" aria-label="Filter by status">
            {(["ALL", "ACTIVE", "INACTIVE"] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`cursor-pointer rounded-lg px-3 py-1.5 text-label font-semibold transition-colors ${
                  statusFilter === st ? "bg-primary/15 text-primary-pressed" : "bg-muted/40 text-ink hover:bg-muted"
                }`}
              >
                {st === "ALL" ? `All (${vehicles.length})` : st === "ACTIVE" ? "Active" : "Inactive"}
              </button>
            ))}
          </div>
        </div>

        {loading && (
          <div className="flex flex-col gap-3" role="status" aria-label="Loading vehicles">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        )}

        {!loading && error && (
          <Alert
            variant="error"
            title="Could not load vehicles"
            action={{ label: "Retry", onClick: reload }}
          >
            {error.message}
          </Alert>
        )}

        {!loading && !error && filtered.length === 0 && (
          <EmptyState
            icon="car"
            title={vehicles.length === 0 ? "No vehicles recorded yet" : "No vehicles match your filter"}
            description={
              vehicles.length === 0
                ? "Add a minicab record to start managing fleet vehicles. New vehicles default to Inactive."
                : "Try clearing your search or status filter."
            }
            action={
              vehicles.length === 0 ? (
                <Button onClick={() => navigate("/vehicles/new")}>Add Minicab</Button>
              ) : undefined
            }
          />
        )}

        {!loading && !error && filtered.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-body" data-testid="vehicles-table">
              <thead>
                <tr className="border-b border-muted text-helper font-semibold text-ink/60 uppercase">
                  <th className="py-2.5 pr-4">Registration</th>
                  <th className="py-2.5 pr-4">Make &amp; Model</th>
                  <th className="py-2.5 pr-4">Colour</th>
                  <th className="py-2.5 pr-4">Category</th>
                  <th className="py-2.5 pr-4">Capacity</th>
                  <th className="py-2.5 pr-4">Status</th>
                  <th className="py-2.5 text-right">Details</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((v) => (
                  <tr
                    key={v.id}
                    data-testid={`vehicle-row-${v.id}`}
                    className="border-b border-muted/60 last:border-b-0 hover:bg-muted/20"
                  >
                    <td className="py-3 pr-4 font-mono font-bold text-ink">{v.registrationNumber}</td>
                    <td className="py-3 pr-4 font-semibold text-ink">
                      {v.make} {v.model}
                    </td>
                    <td className="py-3 pr-4 text-ink/80">{v.colour}</td>
                    <td className="py-3 pr-4 text-ink/80">{CATEGORY_LABEL[v.vehicleCategory]}</td>
                    <td className="py-3 pr-4 tabular-nums text-ink">{v.passengerCapacity} pax</td>
                    <td className="py-3 pr-4">
                      <ResourceStatusBadge status={v.status} />
                    </td>
                    <td className="py-3 text-right">
                      <Button
                        variant="secondary"
                        className="h-9 px-3 text-label"
                        onClick={() => navigate(`/vehicles/${v.id}`)}
                      >
                        View
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
