import type { TFunction } from "i18next";

export function isProviderConflict(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "PROVIDER_CONFLICT";
}

export function providerEditError(error: unknown, t: TFunction): string {
  if (isProviderConflict(error)) return t("chat.providerEditConflict");
  return error instanceof Error ? error.message : String(error);
}
