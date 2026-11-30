// Customer App Notifications Inbox (SCRUM-14 / SCRUM-23 / SCRUM-28 — Driver Alerts & Enquiry Responses).
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import AppBar from "../components/AppBar";
import BottomNav from "../components/BottomNav";
import Icon from "../components/Icon";
import MobileFrame from "../components/MobileFrame";
import {
  formatUkDateTime,
  getDriverArrivalNotifications,
  markDriverArrivalNotificationRead,
  markEnquiryResponseRead,
  ukZoneName,
  type DriverArrivalNotification,
  type EnquiryResponseNotification,
} from "../services/support";

const CARD = "rounded-2xl bg-white shadow-[0px_1px_3px_rgba(15,23,42,0.06)]";

type FilterTab = "all" | "driver" | "enquiries";

function getDriverInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "DR";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export default function AlertsPage() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<FilterTab>("all");
  const [notifications, setNotifications] = useState<DriverArrivalNotification[]>([]);
  const [enquiryResponses, setEnquiryResponses] = useState<EnquiryResponseNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [markingKey, setMarkingKey] = useState<string | null>(null);

  const loadNotifications = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      const data = await getDriverArrivalNotifications();
      if (!data.ok) {
        setError(data.message);
        return;
      }
      setNotifications(data.data.notifications ?? []);
      setEnquiryResponses(data.data.enquiryResponses ?? []);
      setUnreadCount(data.data.unreadCount);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load notifications.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNotifications(false);
    const id = window.setInterval(() => {
      void loadNotifications(true);
    }, 15000);
    return () => window.clearInterval(id);
  }, [loadNotifications]);

  async function handleMarkDriverRead(bookingRef: string) {
    const key = `driver-${bookingRef}`;
    setMarkingKey(key);
    try {
      const res = await markDriverArrivalNotificationRead(bookingRef);
      if (!res.ok) return;
      setNotifications((prev) =>
        prev.map((n) => (n.bookingRef === bookingRef ? { ...n, isRead: true, readAt: res.data.readAt } : n)),
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      window.dispatchEvent(new Event("phc-alerts-updated"));
    } catch {
      // ignore transient error
    } finally {
      setMarkingKey(null);
    }
  }

  async function handleMarkEnquiryRead(responseId: number) {
    const key = `enq-${responseId}`;
    setMarkingKey(key);
    try {
      const res = await markEnquiryResponseRead(responseId);
      if (!res.ok) return;
      setEnquiryResponses((prev) =>
        prev.map((e) => (e.id === responseId ? { ...e, isRead: true, readAt: res.data.readAt } : e)),
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      window.dispatchEvent(new Event("phc-alerts-updated"));
    } catch {
      // ignore transient error
    } finally {
      setMarkingKey(null);
    }
  }

  const combinedItems = useMemo(() => {
    const items: Array<
      | { kind: "driver"; sortTime: number; data: DriverArrivalNotification }
      | { kind: "enquiry"; sortTime: number; data: EnquiryResponseNotification }
    > = [];

    if (filter === "all" || filter === "driver") {
      for (const n of notifications) {
        items.push({ kind: "driver", sortTime: new Date(n.notifiedAt).getTime(), data: n });
      }
    }
    if (filter === "all" || filter === "enquiries") {
      for (const e of enquiryResponses) {
        items.push({ kind: "enquiry", sortTime: new Date(e.respondedAt).getTime(), data: e });
      }
    }

    items.sort((a, b) => b.sortTime - a.sortTime);
    return items;
  }, [filter, notifications, enquiryResponses]);

  return (
    <MobileFrame>
      <div className="relative flex min-h-[844px] flex-col bg-[#f4f6fd] pb-24">
        <AppBar title="NOTIFICATIONS" onBack={() => navigate("/home")} backLabel="Back to Home" />

        <main className="flex flex-1 flex-col gap-4 px-5 pt-4" data-testid="alerts-page">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-[22px] leading-7 font-bold text-[#0b2341]">Notifications</h1>
              <p className="text-[13px] text-[#475569]">
                {unreadCount > 0 ? `${unreadCount} unread notification${unreadCount === 1 ? "" : "s"}` : "All caught up"}
              </p>
            </div>
            <button
              type="button"
              data-testid="refresh-alerts-btn"
              onClick={() => void loadNotifications(false)}
              className="cursor-pointer rounded-xl bg-white px-3 py-1.5 text-[13px] font-semibold text-[#0b5cad] shadow-sm hover:bg-[#f8fafc]"
            >
              Refresh
            </button>
          </div>

          {/* Filter Tabs */}
          <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-[#e8eef9] p-1" role="tablist" aria-label="Notification filters">
            {(
              [
                { id: "all", label: "All" },
                { id: "driver", label: "Driver Alerts" },
                { id: "enquiries", label: "Enquiries" },
              ] as const
            ).map((t) => {
              const active = filter === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`filter-tab-${t.id}`}
                  onClick={() => setFilter(t.id)}
                  className={`cursor-pointer rounded-lg px-2 py-2 text-[12.5px] font-semibold transition-colors ${
                    active ? "bg-white text-[#0b2341] shadow-sm" : "text-[#475569] hover:text-[#0b2341]"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          {loading && (
            <div className={`${CARD} p-5 text-center text-[14px] text-[#475569]`}>Loading notifications…</div>
          )}

          {error && (
            <div className="rounded-2xl bg-[#fee2e2] p-4 text-[13.5px] font-medium text-[#b91c1c]">{error}</div>
          )}

          {!loading && !error && combinedItems.length === 0 && (
            <section className={`${CARD} flex flex-col items-center gap-2 p-6 text-center`} data-testid="alerts-empty">
              <span className="flex size-12 items-center justify-center rounded-full bg-[#e8eef9] text-[#0b5cad]">
                <Icon name="bell" size={22} />
              </span>
              <p className="text-[16px] font-bold text-[#0b2341]">No notifications yet</p>
              <p className="text-[13px] text-[#475569]">
                Driver arrival alerts and PrivateHire Support enquiry replies will appear here.
              </p>
            </section>
          )}

          {!loading &&
            !error &&
            combinedItems.map((item) => {
              if (item.kind === "driver") {
                const n = item.data;
                return (
                  <article
                    key={`driver-${n.bookingRef}`}
                    data-testid={`alert-card-${n.bookingRef}`}
                    className={`${CARD} flex flex-col gap-3 p-4 ${!n.isRead ? "ring-2 ring-[#22b8ef]" : ""}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full bg-[#e0f2fe] px-2.5 py-0.5 text-[11px] font-semibold text-[#0369a1]">
                            {n.channelLabel}
                          </span>
                          <span
                            data-testid={`alert-status-${n.bookingRef}`}
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                              n.isRead ? "bg-[#f1f5f9] text-[#475569]" : "bg-[#dcfce7] text-[#15803d]"
                            }`}
                          >
                            {n.isRead ? "Read" : "Unread"}
                          </span>
                        </div>
                        <h2 className="mt-1.5 text-[16px] font-bold text-[#0b2341]">{n.title}</h2>
                        <p className="text-[13px] font-medium text-[#0b5cad]">
                          Estimated arrival: {n.estimatedArrival}
                        </p>
                      </div>
                      <span
                        data-testid={`alert-ref-${n.bookingRef}`}
                        className="shrink-0 whitespace-nowrap font-mono text-[12px] font-bold text-[#0b2341]"
                      >
                        #{n.bookingRef}
                      </span>
                    </div>

                    {n.driverName && (
                      <div
                        data-testid={`alert-driver-${n.bookingRef}`}
                        className="flex items-center gap-3 rounded-xl bg-[#eef3fb] px-3 py-2.5"
                      >
                        <span
                          aria-hidden="true"
                          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#0b5cad] text-[13px] font-bold text-white"
                        >
                          {getDriverInitials(n.driverName)}
                        </span>
                        <div className="min-w-0">
                          <p className="text-[11px] font-semibold tracking-[0.4px] text-[#475569] uppercase">
                            Assigned Driver
                          </p>
                          <p className="truncate text-[14px] font-bold text-[#0b2341]">{n.driverName}</p>
                        </div>
                      </div>
                    )}

                    <dl className="grid grid-cols-2 gap-2 rounded-xl bg-[#f8fafc] p-3 text-[12.5px]">
                      <div>
                        <dt className="text-[#64748b]">Vehicle</dt>
                        <dd className="font-semibold text-[#0b2341]">
                          {n.vehicle.make} {n.vehicle.model}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#64748b]">Colour</dt>
                        <dd className="font-semibold text-[#0b2341]">{n.vehicle.colour}</dd>
                      </div>
                      <div>
                        <dt className="text-[#64748b]">Registration</dt>
                        <dd className="font-mono font-bold text-[#0b2341]">{n.vehicle.registrationNumber}</dd>
                      </div>
                      <div>
                        <dt className="text-[#64748b]">Sent (UK)</dt>
                        <dd className="font-medium text-[#0b2341]">
                          {formatUkDateTime(n.notifiedAt)} {ukZoneName(n.notifiedAt)}
                        </dd>
                      </div>
                    </dl>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => navigate(`/bookings/${n.bookingRef}`)}
                        className="cursor-pointer text-[13px] font-semibold text-[#0b5cad] hover:underline"
                      >
                        View Booking
                      </button>
                      {!n.isRead && (
                        <button
                          type="button"
                          data-testid={`mark-read-btn-${n.bookingRef}`}
                          disabled={markingKey === `driver-${n.bookingRef}`}
                          onClick={() => void handleMarkDriverRead(n.bookingRef)}
                          className="cursor-pointer rounded-xl bg-[#0b5cad] px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-[#0b4a8b] disabled:opacity-50"
                        >
                          {markingKey === `driver-${n.bookingRef}` ? "Updating…" : "Mark as Read"}
                        </button>
                      )}
                    </div>
                  </article>
                );
              }

              const eq = item.data;
              return (
                <article
                  key={`enq-${eq.id}`}
                  data-testid={`enquiry-alert-card-${eq.id}`}
                  className={`${CARD} flex flex-col gap-3 p-4 ${!eq.isRead ? "ring-2 ring-[#22b8ef]" : ""}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full bg-[#e8eef9] px-2.5 py-0.5 text-[11px] font-semibold text-[#0b4a8b]">
                          {eq.senderName}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            eq.enquiryStatus === "RESOLVED"
                              ? "bg-[#dcfce7] text-[#15803d]"
                              : "bg-[#fef3c7] text-[#b45309]"
                          }`}
                        >
                          {eq.enquiryStatus === "RESOLVED" ? "Resolved" : "Awaiting"}
                        </span>
                        <span
                          data-testid={`enquiry-alert-status-${eq.id}`}
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            eq.isRead ? "bg-[#f1f5f9] text-[#475569]" : "bg-[#dcfce7] text-[#15803d]"
                          }`}
                        >
                          {eq.isRead ? "Read" : "Unread"}
                        </span>
                      </div>
                      <p className="mt-1.5 text-[12.5px] font-semibold text-[#475569]">{eq.category}</p>
                    </div>
                    <span
                      data-testid={`enquiry-alert-ref-${eq.id}`}
                      className="shrink-0 whitespace-nowrap font-mono text-[12px] font-bold text-[#0b2341]"
                    >
                      {eq.enquiryRef}
                    </span>
                  </div>

                  <div className="rounded-xl bg-[#f8fafc] p-3 text-[12.5px]">
                    <p className="text-[11px] font-semibold tracking-[0.4px] text-[#64748b] uppercase">
                      Your Enquiry
                    </p>
                    <p className="mt-0.5 whitespace-pre-wrap text-[#334155]">{eq.originalMessage}</p>
                  </div>

                  <div className="rounded-xl bg-[#eef3fb] p-3 text-[13px]">
                    <p className="text-[11px] font-semibold tracking-[0.4px] text-[#0b5cad] uppercase">
                      {eq.senderName} Response
                    </p>
                    <p className="mt-0.5 whitespace-pre-wrap font-medium text-[#0b2341]">{eq.responseBody}</p>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-[12px] text-[#64748b]">
                      {formatUkDateTime(eq.respondedAt)} {ukZoneName(eq.respondedAt)}
                    </span>
                    {!eq.isRead && (
                      <button
                        type="button"
                        data-testid={`mark-enquiry-read-btn-${eq.id}`}
                        disabled={markingKey === `enq-${eq.id}`}
                        onClick={() => void handleMarkEnquiryRead(eq.id)}
                        className="cursor-pointer rounded-xl bg-[#0b5cad] px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-[#0b4a8b] disabled:opacity-50"
                      >
                        {markingKey === `enq-${eq.id}` ? "Updating…" : "Mark as Read"}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
        </main>

        <BottomNav active="alerts" />
      </div>
    </MobileFrame>
  );
}
