import { linkedPackages, hasDefaultExport, type PackageDependencyFields, type PackageManifest, type RegistryClient } from '@seanhogg/builderforce-webcontainers-core';

/**
 * The `?deps=` pins that name a package's ONE build: the pins it links to, directly or
 * through another pinned package (the same `linkedPackages` rule the esm.sh CDN port
 * builds the app's URLs with). The pins a request carries beyond those do not change
 * what the package is, but they change its URL, and a browser keeps one module per URL:
 * `react-dom` links its `react` by the pins ITS request carried, the app imports `react`
 * by the pins esm.sh-style URLs give it, and with two URLs the page runs two Reacts.
 * The proxy therefore serves every non-canonical URL as a re-export of the canonical one.
 *
 * Only the manifests of pins REACHABLE from the package are read (one packument each, as
 * the walk discovers them), never one per name in `deps=`.
 */
export interface CanonicalPins {
  /** The pins the package links to. */
  pins: Record<string, string>;
  /** False when a reachable pin's manifest could not be read: what it links to is then unknown, so `pins` may be too small to name the build. */
  complete: boolean;
}

export async function canonicalPins(
  client: RegistryClient,
  name: string,
  manifest: PackageManifest,
  pins: Readonly<Record<string, string>>,
  onError?: (error: unknown, context: string) => void,
): Promise<CanonicalPins> {
  const manifests: Record<string, PackageDependencyFields> = { [name]: manifest };
  const unreadable = new Set<string>();
  const declared = new Set(Object.keys(pins));
  let linked = linkedPackages(name, manifests, declared);
  for (;;) {
    const unread = [...linked].filter((other) => !(other in manifests) && !unreadable.has(other));
    if (unread.length === 0) break;
    await Promise.all(
      unread.map(async (other) => {
        try {
          const found = (await client.packument(other)).versions[pins[other]!];
          if (found) manifests[other] = found;
          else unreadable.add(other);
        } catch (error) {
          unreadable.add(other);
          onError?.(error, `reading the manifest of pinned ${other}@${pins[other]}`);
        }
      }),
    );
    linked = linkedPackages(name, manifests, declared);
  }
  return { pins: Object.fromEntries(Object.entries(pins).filter(([other]) => linked.has(other))), complete: unreadable.size === 0 };
}

/** Whether `pins` already is the canonical set (the same names and versions). */
export const samePins = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean =>
  Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((name) => b[name] === a[name]);

/** A module that is the canonical one at `url`, under another URL: the same instance, so one copy of the package. */
export async function reexportModule(url: string, canonicalSource: string): Promise<string> {
  return `export * from ${JSON.stringify(url)};\n${(await hasDefaultExport(canonicalSource)) ? `export { default } from ${JSON.stringify(url)};\n` : ''}`;
}
