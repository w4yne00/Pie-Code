import { useState } from "react";
import type { TFunction } from "i18next";
import type { ProviderPublic } from "@pi-desktop/shared";
import { api } from "../../../../lib/api";
import { composerModelBinding, sameComposerModelId } from "../../../../lib/composer-models";
import { isProviderConflict } from "../../../../lib/provider-edit-error";
import { useAppStore } from "../../../../stores/app-store";

export function useComposerContextBudget(providerId: string, modelId: string, t: TFunction) {
  const provider = useAppStore((state) => state.providers.find((item) => item.id === providerId));
  const [saving, setSaving] = useState(false);

  async function save(snapshot: ProviderPublic, requestBudget?: number, compactionThreshold?: number) {
    const models = snapshot.models.map((item) => sameComposerModelId(item.id, modelId)
      ? { ...item, requestBudget, compactionThreshold }
      : item);
    setSaving(true);
    try {
      const result = await api.updateProvider({ id: providerId, models, expectedUpdatedAt: snapshot.updatedAt });
      if (!result.provider) throw new Error(t("chat.modelBudgetMissing"));
      replaceProvider(result.provider);
    } catch (error) {
      if (!isProviderConflict(error)) throw error;
      const latest = (await api.listProviders()).providers.find((item) => item.id === providerId);
      if (!latest || !composerModelBinding(latest, modelId)) throw new Error(t("chat.modelBudgetMissing"));
      replaceProvider(latest);
      useAppStore.getState().showToast(t("chat.modelBudgetConflict"), { variant: "error" });
    } finally {
      setSaving(false);
    }
  }

  return { provider, saving, save };
}

function replaceProvider(updated: ProviderPublic) {
  useAppStore.setState((state) => ({
    providers: state.providers.map((item) => item.id === updated.id && item.updatedAt <= updated.updatedAt ? updated : item),
  }));
}
