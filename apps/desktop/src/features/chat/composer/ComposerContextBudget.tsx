import { useEffect, useState } from "react";
import type { TFunction } from "i18next";
import { automaticCompactionThresholdFor, contextBudgetLimitsFor, effectiveContextWindow } from "@pi-desktop/shared";
import { Button, Input } from "../../../components/ui";
import { api } from "../../../lib/api";
import { composerModelBinding, composerModelMetadata, sameComposerModelId } from "../../../lib/composer-models";
import { useAppStore } from "../../../stores/app-store";

export function ComposerContextBudget({ t, providerId, modelId, disabled }: {
  t: TFunction;
  providerId: string;
  modelId: string;
  disabled: boolean;
}) {
  const provider = useAppStore((state) => state.providers.find((item) => item.id === providerId));
  const metadata = useAppStore((state) => composerModelMetadata(state.providerModels[providerId], modelId));
  const binding = provider && composerModelBinding(provider, modelId);
  const showToast = useAppStore((state) => state.showToast);
  const [request, setRequest] = useState("");
  const [threshold, setThreshold] = useState("");
  const [saving, setSaving] = useState(false);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setRequest(binding?.requestBudget?.toString() ?? "");
    setThreshold(binding?.compactionThreshold?.toString() ?? "");
    setInvalid(false);
  }, [providerId, modelId, binding?.requestBudget, binding?.compactionThreshold]);

  if (!provider || !binding || provider.ownerPluginId) return null;
  const limits = contextBudgetLimitsFor({
    contextWindow: effectiveContextWindow(metadata?.contextWindow, binding.contextWindow, binding.contextWindowSource),
    catalogContextWindow: metadata?.catalogSource === "models.dev" ? metadata.contextWindow : undefined,
    maxTokens: binding.maxTokens,
  });
  const parse = (value: string): number | undefined => value === "" ? undefined : Number(value);
  const requestValue = parse(request);
  const thresholdValue = parse(threshold);
  const isValid = (value: string, parsed: number | undefined) =>
    value === "" || (/^[0-9]+$/.test(value) && parsed !== undefined && Number.isSafeInteger(parsed) && parsed > 0);

  async function save(reset: boolean) {
    const nextRequest = reset ? undefined : requestValue;
    const nextThreshold = reset ? undefined : thresholdValue;
    const hardLimit = nextRequest ?? limits.hardLimit;
    if (!reset && (!isValid(request, nextRequest) || !isValid(threshold, nextThreshold)
      || hardLimit > limits.hardLimit || (nextThreshold !== undefined && nextThreshold > hardLimit))) {
      setInvalid(true);
      return;
    }
    setSaving(true);
    setInvalid(false);
    try {
      const latest = (await api.listProviders()).providers.find((item) => item.id === providerId);
      if (!latest || !composerModelBinding(latest, modelId)) throw new Error(t("chat.modelBudgetMissing"));
      const models = latest.models.map((item) => sameComposerModelId(item.id, modelId)
        ? { ...item, requestBudget: nextRequest, compactionThreshold: nextThreshold }
        : item);
      const result = await api.updateProvider({ id: providerId, models, expectedUpdatedAt: latest.updatedAt });
      if (!result.provider) throw new Error(t("chat.modelBudgetMissing"));
      const updated = result.provider;
      useAppStore.setState((state) => ({
        providers: state.providers.map((item) => item.id === providerId ? updated : item),
      }));
      if (reset) { setRequest(""); setThreshold(""); }
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      showToast(code === "PROVIDER_CONFLICT" ? t("chat.modelBudgetConflict") : error instanceof Error ? error.message : String(error), { variant: "error" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="composer-context-budget" onKeyDown={(event) => {
      if (event.key !== "Escape") event.stopPropagation();
    }}>
      <label>
        <span>{t("chat.modelRequestBudget")}</span>
        <Input aria-label={t("chat.modelRequestBudget")} aria-invalid={invalid} inputMode="numeric" value={request}
          placeholder={String(limits.hardLimit)} disabled={disabled || saving}
          onChange={(event) => { setRequest(event.target.value); setInvalid(false); }} />
      </label>
      <label>
        <span>{t("chat.modelCompactionThreshold")}</span>
        <Input aria-label={t("chat.modelCompactionThreshold")} aria-invalid={invalid} inputMode="numeric" value={threshold}
          placeholder={String(automaticCompactionThresholdFor({ hardLimit: requestValue && requestValue <= limits.hardLimit ? requestValue : limits.hardLimit }))}
          disabled={disabled || saving} onChange={(event) => { setThreshold(event.target.value); setInvalid(false); }} />
      </label>
      <p>{t("chat.modelBudgetHint", { max: limits.hardLimit })}</p>
      {invalid ? <p role="alert">{t("chat.modelBudgetInvalid")}</p> : null}
      <div>
        <Button type="button" size="sm" disabled={disabled || saving} onClick={() => void save(false)}>{t("chat.modelBudgetSave")}</Button>
        <Button type="button" size="sm" disabled={disabled || saving} onClick={() => void save(true)}>{t("chat.modelBudgetReset")}</Button>
      </div>
    </div>
  );
}
