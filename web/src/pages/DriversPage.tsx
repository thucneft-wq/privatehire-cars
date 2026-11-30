import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { driversApi } from "../api/fleet";
import { ResourceStatusBadge } from "../components/fleet/ResourceStatusBadge";
import { Alert } from "../components/ui/Alert";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { EmptyState, Skeleton } from "../components/ui/Feedback";
import { Icon } from "../components/ui/Icon";
import { useAsync } from "../lib/useAsync";
import type { ResourceStatus } from "../types";

export default function DriversPage() {
  const navigate = useNavigate();
  const [statusFilter, setStatusFilter] = useState<"ALL" | ResourceStatus>("ALL");
  const [query, setQuery] = useState("");
  const { data, loading, error, reload } = useAsync((signal) => driversApi.list(signal), []);

  const drivers = data?.drivers ?? [];
  const filtered = drivers.filter((d) => {
    if (statusFilter !== "ALL" && d.status !== statusFilter) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      d.fullName.toLowerCase().includes(q) ||
      d.licenceNumber.toLowerCase().includes(q) ||
      d.email.toLowerCase().includes(q) ||
      d.phone.toLowerCase().includes(q)
    );
  });

  return (
    <div className="flex flex-col gap-6" data-testid="drivers-page">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-display font-bold text-ink">Drivers</h1>
          <p className="text-body text-ink/70">Manage chauffeur/driver records and Active / Inactive availability status (SCRUM-61).</p>
        </div>
        <Button data-testid="add-driver-btn" onClick={() => navigate("/drivers/new")}>
          <Icon name="user" size={18} />
          Add Driver
        </Button>
      </div>

      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Icon name="search" size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink/50" />
            <input
              type="search"
              aria-label="Search drivers"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, licence number, phone, or email…"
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
                {st === "ALL" ? `All (${drivers.length})` : st === "ACTIVE" ? "Active" : "Inactive"}
              </button>
            ))}
          </div>
        </div>

        {loading && (
          <div className="flex flex-col gap-3" role="status" aria-label="Loading drivers">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        )}

        {!loading && error && (
          <Alert variant="error" title="Could not load drivers" action={{ label: "Retry", onClick: reload }}>
            {error.message}
          </Alert>
        )}

        {!loading && !error && filtered.length === 0 && (
          <EmptyState
            icon="user"
            title={drivers.length === 0 ? "No drivers recorded yet" : "No drivers match your filter"}
            description={
              drivers.length === 0
                ? "Add a driver record to manage chauffeur availability. New drivers default to Inactive."
                : "Try clearing your search or status filter."
            }
            action={
              drivers.length === 0 ? (
                <Button onClick={() => navigate("/drivers/new")}>Add Driver</Button>
              ) : undefined
            }
          />
        )}

        {!loading && !error && filtered.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-body" data-testid="drivers-table">
              <thead>
                <tr className="border-b border-muted text-helper font-semibold text-ink/60 uppercase">
                  <th className="py-2.5 pr-4">Full Name</th>
                  <th className="py-2.5 pr-4">Licence Number</th>
                  <th className="py-2.5 pr-4">Phone</th>
                  <th className="py-2.5 pr-4">Email</th>
                  <th className="py-2.5 pr-4">Status</th>
                  <th className="py-2.5 text-right">Details</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((d) => (
                  <tr
                    key={d.id}
                    data-testid={`driver-row-${d.id}`}
                    className="border-b border-muted/60 last:border-b-0 hover:bg-muted/20"
                  >
                    <td className="py-3 pr-4 font-semibold text-ink">{d.fullName}</td>
                    <td className="py-3 pr-4 font-mono text-ink">{d.licenceNumber}</td>
                    <td className="py-3 pr-4 text-ink/80">{d.phone}</td>
                    <td className="py-3 pr-4 text-ink/80">{d.email}</td>
                    <td className="py-3 pr-4">
                      <ResourceStatusBadge status={d.status} />
                    </td>
                    <td className="py-3 text-right">
                      <Button
                        variant="secondary"
                        className="h-9 px-3 text-label"
                        onClick={() => navigate(`/drivers/${d.id}`)}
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
