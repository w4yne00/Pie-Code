import { useState } from "react";
import type { TFunction } from "i18next";
import { automaticCompactionThresholdFor, contextBudgetLimitsFor, effectiveContextWindow, type ProviderPublic } from "@pi-desktop/shared";
import { Button, Field, Input } from "../../../components/ui";
import { useComposerContextBudget } from "./hooks/useComposerContextBudget";
import { composerModelBinding, composerModelMetadata } from "../../../lib/composer-models";
import { useAppStore } from "../../../stores/app-store";

export function ComposerContextBudget({ t, providerId, modelId, disabled }: {
  t: TFunction;
  providerId: string;
  modelId: string;
  disabled: boolean;
}) {
  const { provider, saving, save } = useComposerContextBudget(providerId, modelId, t);
  const metadata = useAppStore((state) => composerModelMetadata(state.providerModels[providerId], modelId));
  const [draft, setDraft] = useState<{ provider: ProviderPublic; request: string; threshold: string }>();
  const [invalid, setInvalid] = useState(false);

  if (!provider || provider.ownerPluginId) return null;
  // Keep the values and their revision together until the draft is resolved.
  const snapshot = draft?.provider ?? provider;
  const binding = composerModelBinding(snapshot, modelId);
  if (!binding) return null;
  const request = draft?.request ?? binding.requestBudget?.toString() ?? "";
  const threshold = draft?.threshold ?? binding.compactionThreshold?.toString() ?? "";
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

  async function submit(reset: boolean) {
    const nextRequest = reset ? undefined : requestValue;
    const nextThreshold = reset ? undefined : thresholdValue;
    const hardLimit = nextRequest ?? limits.hardLimit;
    if (!reset && (!isValid(request, nextRequest) || !isValid(threshold, nextThreshold)
      || hardLimit > limits.hardLimit || (nextThreshold !== undefined && nextThreshold > hardLimit))) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    try {
      await save(snapshot, nextRequest, nextThreshold);
      setDraft(undefined);
    } catch (error) {
      useAppStore.getState().showToast(error instanceof Error ? error.message : String(error), { variant: "error" });
    }
  }

  return (
    <div className="composer-context-budget" onKeyDown={(event) => {
      if (event.key !== "Escape") event.stopPropagation();
    }}>
      <Field label={t("chat.modelRequestBudget")}>
        <Input aria-label={t("chat.modelRequestBudget")} aria-invalid={invalid} inputMode="numeric" value={request}
          placeholder={String(limits.hardLimit)} disabled={disabled || saving}
          onChange={(event) => { setDraft({ provider: snapshot, request: event.target.value, threshold }); setInvalid(false); }} />
      </Field>
      <Field label={t("chat.modelCompactionThreshold")}>
        <Input aria-label={t("chat.modelCompactionThreshold")} aria-invalid={invalid} inputMode="numeric" value={threshold}
          placeholder={String(automaticCompactionThresholdFor({ hardLimit: requestValue && requestValue <= limits.hardLimit ? requestValue : limits.hardLimit }))}
          disabled={disabled || saving} onChange={(event) => { setDraft({ provider: snapshot, request, threshold: event.target.value }); setInvalid(false); }} />
      </Field>
      <p>{t("chat.modelBudgetHint", { max: limits.hardLimit })}</p>
      {invalid ? <p role="alert">{t("chat.modelBudgetInvalid")}</p> : null}
      <div>
        <Button type="button" size="sm" disabled={disabled || saving} onClick={() => void submit(false)}>{t("chat.modelBudgetSave")}</Button>
        <Button type="button" size="sm" disabled={disabled || saving} onClick={() => void submit(true)}>{t("chat.modelBudgetReset")}</Button>
      </div>
    </div>
  );
}
