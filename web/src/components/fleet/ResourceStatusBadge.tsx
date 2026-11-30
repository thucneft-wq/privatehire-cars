import type { ResourceStatus } from "../../types";
import { cn } from "../../lib/cn";
import { Icon } from "../ui/Icon";

export function ResourceStatusBadge({ status }: { status: ResourceStatus }) {
  return status === "ACTIVE" ? (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-success bg-success-fill px-2.5 py-0.5 text-helper font-semibold text-ink")}>
      <Icon name="check" size={14} className="text-success" />
      Active
    </span>
  ) : (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-muted bg-muted px-2.5 py-0.5 text-helper font-semibold text-ink")}>
      <Icon name="clock" size={14} />
      Inactive
    </span>
  );
}
