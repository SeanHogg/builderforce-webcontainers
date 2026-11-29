/**
 * Which executable `npx <package>` runs, as npm's npx (libnpmexec) decides it:
 * the package's only bin, else the bin named like the package; a package with no
 * bin, or several and none named like it, has no executable to run.
 */
import { normalizeBin } from '../installer/bins.js';
import { parseInstallSpec, type PackageJson } from '../installer/spec.js';

/** The name `spec` installs under (`@scope/pkg@1.2` → `@scope/pkg`); undefined for a spec that is not a registry name. */
export function installedName(spec: string): string | undefined {
  try {
    return parseInstallSpec(spec).name;
  } catch {
    return undefined;
  }
}

/** The bin `npx` runs for an installed package, or undefined (npm: "could not determine executable to run"). */
export function binToRun(manifest: PackageJson | undefined): string | undefined {
  if (!manifest?.name) return undefined;
  const bins = normalizeBin(manifest.name, manifest.bin);
  if (new Set(Object.values(bins)).size === 1) return Object.keys(bins)[0];
  const own = manifest.name.replace(/^@[^/]+\//, '');
  return own in bins ? own : undefined;
}
