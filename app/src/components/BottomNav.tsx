// Thanh điều hướng dưới (Home / Activity / Alerts / Profile) — kiểu thiết kế Sprint 1:
// icon 22px, nhãn 12px, mục đang mở màu xanh #0b5cad, nền trắng mờ.
// Giữ data-testid tab-* và data-node-id 6:1030 / 6:1051 (self-test bấm theo chúng).
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getDriverArrivalNotifications } from "../services/support";
import Icon, { type IconName } from "./Icon";

type Tab = "home" | "activity" | "alerts" | "profile";

const TABS: { id: Tab; label: string; icon: IconName; to: string; nodeId?: string }[] = [
  { id: "home", label: "Home", icon: "house", to: "/home", nodeId: "6:1030" },
  { id: "activity", label: "Activity", icon: "clock", to: "/bookings" },
  { id: "alerts", label: "Alerts", icon: "bell", to: "/alerts" },
  { id: "profile", label: "Profile", icon: "userCircle", to: "/profile", nodeId: "6:1051" },
];

export default function BottomNav({ active }: { active: Tab }) {
  const navigate = useNavigate();
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    let activeMount = true;
    const fetchUnread = () => {
      getDriverArrivalNotifications()
        .then((res) => {
          if (activeMount && res.ok) setUnreadCount(res.data.unreadCount);
        })
        .catch(() => undefined);
    };
    fetchUnread();
    const interval = window.setInterval(fetchUnread, 15000);
    const onUpdated = () => fetchUnread();
    window.addEventListener("phc-alerts-updated", onUpdated);
    return () => {
      activeMount = false;
      window.clearInterval(interval);
      window.removeEventListener("phc-alerts-updated", onUpdated);
    };
  }, []);

  return (
    <nav className="absolute right-0 bottom-0 left-0 z-10 border-t border-[#e2e8f0] bg-white/95 px-4 pt-2.5 pb-3 backdrop-blur-md">
      <ul className="flex items-center justify-around">
        {TABS.map((tab) => {
          const isActive = tab.id === active;
          return (
            <li key={tab.id}>
              <button
                type="button"
                data-testid={`tab-${tab.id}`}
                data-node-id={tab.nodeId}
                aria-current={isActive ? "page" : undefined}
                onClick={() => navigate(tab.to)}
                className={`relative flex w-16 cursor-pointer flex-col items-center gap-1 font-['Inter',sans-serif] text-[12px] leading-4 ${
                  isActive ? "font-medium text-[#0b5cad]" : "text-[#334155]"
                }`}
              >
                <span className="relative inline-flex">
                  <Icon name={tab.icon} size={22} strokeWidth={isActive ? 2.1 : 1.8} />
                  {tab.id === "alerts" && unreadCount > 0 && (
                    <span
                      data-testid="alerts-unread-badge"
                      className="absolute -top-1.5 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#dc2626] px-1 text-[10px] font-bold text-white"
                    >
                      {unreadCount}
                    </span>
                  )}
                </span>
                {tab.label}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
