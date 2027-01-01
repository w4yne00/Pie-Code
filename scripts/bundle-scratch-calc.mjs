import { execFileSync } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const ARM64 = 3; // electron-builder Arch.arm64
const inspector = fileURLToPath(new URL("./inspect-local-scratch-calc.py", import.meta.url));

export function bundleScratchCalc({ electronPlatformName, arch, targets, appOutDir }, env = process.env) {
  if (electronPlatformName !== "linux" || arch !== ARM64 || !env.PI_CODE_OFFICE_RUNTIME_DIR ||
      !targets.some(target => target.name === "deb")) return;
  if (targets.length !== 1) throw new Error("Build Scratch Calculator only with dist:kylin.");
  stageScratchCalc(env.PIE_SCRATCH_CALC_ARCHIVE, join(appOutDir, "resources/plugins/pi.scratch-calc"));
}

export function stageScratchCalc(archive, destination) {
  if (!archive || !isAbsolute(archive)) throw new Error("Set PIE_SCRATCH_CALC_ARCHIVE to the absolute 0.3.4 archive path.");
  execFileSync("python3", [inspector, archive, destination], { stdio: "pipe" });
}
