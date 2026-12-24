import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { MessageUsage } from "@pi-desktop/shared";
import { SegmentedControl } from "../../../components/ui";
import { UsageDetails } from "./UsageDetails";

export function ContextStatistics({ request, turn, session, loading }: {
  request: MessageUsage;
  turn: MessageUsage;
  session?: MessageUsage;
  loading: boolean;
}) {
  const { t } = useTranslation();
  const [scope, setScope] = useState<"request" | "turn" | "session">("session");
  const selected = { request, turn, session }[scope];
  return (
    <div className="context-statistics">
      <SegmentedControl value={scope} onChange={setScope} label={t("chat.usageProviderUsage")}
        options={[
          { value: "request", label: t("chat.usageLastRequest") },
          { value: "turn", label: t("chat.usageTurn") },
          { value: "session", label: t("chat.usageSession") },
        ]} />
      {selected ? <UsageDetails key={scope} usage={selected} /> : (
        <div role="status" aria-busy={loading}>
          {t(loading ? "common.loading" : "chat.usageTimingUnavailable")}
        </div>
      )}
    </div>
  );
}
