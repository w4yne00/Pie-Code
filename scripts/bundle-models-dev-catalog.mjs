import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export default async function bundleModelsDevCatalog(
  { electronPlatformName, appOutDir, targets, arch },
  fetchImpl = fetch,
  snapshot = process.env.PIE_MODELS_DEV_SNAPSHOT,
) {
  if (electronPlatformName !== "linux" || !targets.some((target) => target.name === "deb")) return;
  const { MODELS_DEV_API_URL, MODELS_DEV_TIMEOUT_MS, parseModelsDevCatalog } =
    await import("../apps/desktop/electron/main/models-dev-catalog.ts");
  const catalogPath = join(appOutDir, "resources", "models.dev", "api.json");
  // electron-builder Arch.arm64. The release kit keeps the original fetch date.
  if (arch === 3 && snapshot) {
    const bytes = await readFile(snapshot);
    const { fetchedAt, catalog } = JSON.parse(bytes);
    if (typeof fetchedAt !== "string" || !Number.isFinite(Date.parse(fetchedAt)) ||
        !parseModelsDevCatalog(catalog).length) {
      throw new Error("Invalid models.dev release snapshot");
    }
    await writeFile(catalogPath, bytes);
    console.log(`Reused models.dev catalog from ${fetchedAt}`);
    return;
  }
  const response = await fetchImpl(MODELS_DEV_API_URL, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(MODELS_DEV_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`models.dev catalog request failed (${response.status})`);
  const catalog = await response.json();
  const providers = parseModelsDevCatalog(catalog);
  if (!providers.length) throw new Error("models.dev catalog contained no usable providers");

  const fetchedAt = new Date().toISOString();
  await writeFile(catalogPath, JSON.stringify({ fetchedAt, catalog }));
  console.log(`Bundled models.dev catalog from ${fetchedAt} (${providers.length} providers)`);
}
