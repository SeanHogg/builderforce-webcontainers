/**
 * What the launcher itself acts on, from the manifest and the launcher's options: the same-origin
 * proxies (`ingress.proxies`), setup steps, start page, egress, CDN pins and the diagnostics
 * folder. The manifest is read by core's `parseManifest` (the one parser) and the field readers
 * are core's (`manifest/hostSettings.ts`); this adds only what needs the host — is this egress
 * origin acceptable (`manifestEgress.ts`), is this proxy target loopback (`ingressProxy.ts`),
 * is the start page a real file (`launchPage.ts`). A launcher option beats the manifest's field.
 * Each refusal is a `ManifestIssue`, shown on the launcher page next to the manifest's own.
 */
import { cdnPinsOf, ingressProxiesOf, parseManifest, workspacePathOf, type IngressProxy, type ManifestIssue } from '@seanhogg/builderforce-webcontainers-core/manifest';
import { validateManifestEgress } from '../../manifestEgress.js';
import { resolveIngressProxies, type ResolvedProxy } from './ingressProxy.js';
import { isLaunchPageError, validateLaunchPage } from './launchPage.js';

/** The launcher options that stand in for (and win over) the manifest's fields. */
export interface HostSettingsOverrides {
  ingress?: readonly IngressProxy[];
  setup?: readonly string[];
  startPage?: string;
  egress?: readonly string[];
  /** `name@range` pins. */
  cdnPins?: readonly string[];
  /** Hosts besides loopback a proxy may target (never settable by a manifest). */
  ingressAllowedHosts?: readonly string[];
}

export interface HostSettings {
  proxies: ResolvedProxy[];
  setup: string[];
  /** A validated, project-relative page; undefined when none (or it was refused: an issue says why). */
  startPage?: string;
  egress: string[];
  cdnPins: Record<string, string>;
  /** Project-relative diagnostics folder (`paths.diagnostics`, else the default). */
  diagnosticsDir: string;
  issues: ManifestIssue[];
}

const issue = (path: string, value: string, detail: string): ManifestIssue => ({ code: 'invalid-value', severity: 'error', path, value, detail });

/** A manifest is read from a file: a field that is not a list is none (core's `validateManifest` already reported it). */
const listOf = (value: unknown): readonly unknown[] | undefined => (Array.isArray(value) ? value : undefined);

/** The settings for the manifest `manifestText` (null: none) of the project at `root` (its real path). */
export async function readHostSettings(root: string, manifestText: string | null, overrides: HostSettingsOverrides = {}, ownPort?: number): Promise<HostSettings> {
  const manifest = manifestText === null ? null : parseManifest(manifestText).manifest;
  const issues: ManifestIssue[] = [];

  const proxies = resolveIngressProxies(overrides.ingress ?? (manifest ? ingressProxiesOf(manifest) : []), { allowedHosts: overrides.ingressAllowedHosts, ownPort });
  issues.push(...proxies.issues.map((found) => issue(found.path, found.value, found.detail)));

  const egress = validateManifestEgress(overrides.egress ?? listOf(manifest?.egress));
  issues.push(...egress.issues);

  let startPage: string | undefined;
  const wanted = overrides.startPage ?? manifest?.startPage;
  if (typeof wanted === 'string') {
    try {
      startPage = await validateLaunchPage(root, wanted);
    } catch (error) {
      if (!isLaunchPageError(error)) throw error;
      issues.push(issue('startPage', wanted, error.message));
    }
  }

  return {
    proxies: proxies.proxies,
    setup: [...(overrides.setup ?? listOf(manifest?.setup) ?? [])].filter((line): line is string => typeof line === 'string' && line.trim() !== ''),
    ...(startPage !== undefined ? { startPage } : {}),
    egress: egress.accepted,
    cdnPins: cdnPinsOf((overrides.cdnPins ?? listOf(manifest?.cdnPins)) as readonly string[] | undefined),
    diagnosticsDir: workspacePathOf(manifest?.paths, 'diagnostics'),
    issues,
  };
}
