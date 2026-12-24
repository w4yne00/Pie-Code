import { createRequire } from "node:module";
import { join } from "node:path";
import { repositoryRoot } from "../../../../scripts/e2e/boot.mjs";

const root = repositoryRoot();
const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");
const desktopModules = join(root, "apps/desktop/node_modules");

export function bundleRendererFixture(source, outfile) {
  return build({
    stdin: { contents: source, resolveDir: join(root, "apps/desktop/src"), loader: "tsx" },
    outfile,
    bundle: true,
    jsx: "automatic",
    format: "esm",
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env": '{"DEV":false,"MODE":"production"}',
    },
    loader: { ".css": "empty", ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl" },
    alias: {
      "@pi-desktop/i18n": join(root, "packages/i18n/src"),
      "@pi-desktop/shared": join(root, "packages/shared/src"),
      react: join(desktopModules, "react"),
      "react-dom": join(desktopModules, "react-dom"),
    },
    nodePaths: [desktopModules],
  });
}
