import { checkKylinPlugins } from "./kylin-freeze.mjs";
import { bundleScratchCalc } from "./bundle-scratch-calc.mjs";
import bundleModelsDevCatalog from "./bundle-models-dev-catalog.mjs";
import bundleOfflineOffice from "./bundle-offline-office.mjs";

export default async function bundleDesktopResources(context) {
  bundleScratchCalc(context);
  const plugins = await bundleOfflineOffice(context);
  if (plugins) checkKylinPlugins(plugins);
  await bundleModelsDevCatalog(context);
}
