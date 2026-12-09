/**
 * What the launcher page decides before it boots anything — pure, so every
 * decision is tested without a browser:
 *
 * - an http launcher (`tls: false`) → blocked: applications run only on https preview origins;
 * - no manifest → blocked, "run /manifest init";
 * - an unversioned (legacy) `builderforce.json` → blocked, "an older format";
 * - a manifest with errors (or an unknown environment) → blocked, every issue listed;
 * - a service the browser cannot run here (.NET without its runtime bundle) → blocked
 *   as declined, with the reason — never a half-started application;
 * - otherwise ready: the `ApplicationSpec` for the environment, with every warning and
 *   every declined resource (the app runs without it) listed.
 */
import type { ApplicationSpec } from '@seanhogg/builderforce-webcontainers-core/app';
import {
  describeManifestIssue, environmentsOf, parseManifest, toApplicationSpec, type AppManifest, type EnvironmentTier, type ManifestIssue,
} from '@seanhogg/builderforce-webcontainers-core/manifest';
import { formatLabel, type LauncherLabels } from '../labels.js';
import type { LaunchInfo } from '../protocol.js';
import { promotionNotice, splitOtherEnvironmentIssues } from './environmentIssues.js';

export type PlanSeverity = 'error' | 'warning' | 'info';

export interface PlanMessage {
  severity: PlanSeverity;
  kind: 'issue' | 'declined' | 'skipped';
  /** What it is about: a manifest path, a resource or service id, a file. */
  subject?: string;
  text: string;
  /** Fuller lines behind `text` that the diagnostics report lists (the issues a summary line collapsed). */
  details?: readonly string[];
}

export interface LaunchHeader {
  name: string;
  environment: string | null;
  tier: EnvironmentTier | null;
  target: string | null;
  /** The builderforce-webcontainers version serving the launch (`LaunchInfo.runtimeVersion`). */
  runtimeVersion?: string;
}

export type BlockedReason = 'no-manifest' | 'outside' | 'unreadable' | 'legacy' | 'invalid' | 'declined' | 'insecure';

export type LaunchPlan =
  | { kind: 'blocked'; reason: BlockedReason; header: LaunchHeader; summary: string; messages: PlanMessage[] }
  | { kind: 'ready'; header: LaunchHeader; spec: ApplicationSpec; messages: PlanMessage[]; /** The validated manifest the spec came from (host plugins read it). */ manifest: AppManifest };

/** The project's name for the header: the manifest's, else the project directory's (never the manifest's own folder, `.builderforce`). */
function projectName(info: LaunchInfo, manifest: AppManifest | null): string {
  if (manifest && typeof manifest.name === 'string' && manifest.name.trim()) return manifest.name.trim();
  const segments = info.projectDir.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] ?? info.projectId;
}

/** The environment to run when none was asked for: the first one targeting the browser, else the first declared. */
export function defaultEnvironment(manifest: AppManifest): string {
  const environments = Object.entries(environmentsOf(manifest));
  return (environments.find(([, environment]) => environment?.target === 'browser') ?? environments[0])?.[0] ?? 'local';
}

function issueMessage(issue: ManifestIssue): PlanMessage {
  return { severity: issue.severity, kind: 'issue', ...(issue.path ? { subject: issue.path } : {}), text: describeManifestIssue(issue) };
}

/**
 * Where the manifest was found, when that needs saying: a root file from an older
 * version (read, with a notice to move it). Shown on every plan, above its other
 * messages. One that resolves outside the project blocks the launch with that summary.
 */
function locationNotices(info: LaunchInfo, labels: LauncherLabels): PlanMessage[] {
  const path = info.manifestPath;
  if (info.manifestSource === 'legacy') return [{ severity: 'warning', kind: 'issue', subject: path, text: formatLabel(labels.legacyManifestLocation, { path }) }];
  return [];
}

export function planLaunch(info: LaunchInfo, labels: LauncherLabels): LaunchPlan {
  const planned = planFromManifest(info, labels);
  // Every plan, blocked or ready, names the runtime version that served it.
  const plan: LaunchPlan = info.runtimeVersion ? { ...planned, header: { ...planned.header, runtimeVersion: info.runtimeVersion } } : planned;
  // The launcher's own findings (egress, ingress targets, start page) sit beside the manifest's.
  const notices = [...locationNotices(info, labels), ...(info.hostIssues ?? []).map(issueMessage)];
  return notices.length ? { ...plan, messages: [...notices, ...plan.messages] } : plan;
}

function planFromManifest(info: LaunchInfo, labels: LauncherLabels): LaunchPlan {
  const blank: LaunchHeader = { name: projectName(info, null), environment: info.environment, tier: null, target: null };
  // The runtime runs applications only on https preview origins (no http exception): an http launcher (`tls: false`) boots nothing.
  if (!info.relayUrl.startsWith('https:') || !info.previewOriginTemplate.startsWith('https:')) {
    return { kind: 'blocked', reason: 'insecure', header: blank, summary: labels.insecureLauncher, messages: [] };
  }
  // A manifest outside the project is not "no manifest": `/manifest init` would write through the same link.
  if (info.manifestOutside) return { kind: 'blocked', reason: 'outside', header: blank, summary: formatLabel(labels.manifestOutsideProject, { path: info.manifestPath }), messages: [] };
  if (info.manifestUnreadable !== undefined) {
    return { kind: 'blocked', reason: 'unreadable', header: blank, summary: formatLabel(labels.manifestUnreadable, { path: info.manifestPath, reason: info.manifestUnreadable }), messages: [] };
  }
  if (info.manifestText === null) return { kind: 'blocked', reason: 'no-manifest', header: blank, summary: labels.noManifest, messages: [] };

  const parsed = parseManifest(info.manifestText);
  if (parsed.legacy) return { kind: 'blocked', reason: 'legacy', header: blank, summary: labels.legacyManifest, messages: parsed.issues.map(issueMessage) };
  const manifest = parsed.manifest;
  if (!manifest) return { kind: 'blocked', reason: 'invalid', header: blank, summary: labels.invalidManifest, messages: parsed.issues.map(issueMessage) };

  const environmentName = info.environment ?? defaultEnvironment(manifest);
  const result = toApplicationSpec(manifest, environmentName, { projectId: info.projectId });
  const header: LaunchHeader = {
    name: projectName(info, manifest),
    environment: result.environment?.name ?? environmentName,
    tier: result.environment?.tier ?? null,
    target: result.environment?.target ?? null,
  };
  // Only the launched environment's findings are its own; another environment's become one info line (a promote's concern).
  const environmentNames = Object.keys(environmentsOf(manifest));
  const { own, others } = splitOtherEnvironmentIssues(result.issues, header.environment ?? environmentName, environmentNames);
  const promotion = promotionNotice(others, labels, environmentNames);
  const messages: PlanMessage[] = [
    ...own.map(issueMessage),
    ...(promotion ? [promotion] : []),
    ...result.declined.map((declined): PlanMessage => ({ severity: 'warning', kind: 'declined', subject: declined.id, text: declined.reason })),
  ];
  if (!result.spec) return { kind: 'blocked', reason: 'invalid', header, summary: labels.invalidManifest, messages };

  // .NET services need the runtime bundle; without it they are declined here, with the server's reason.
  if (info.dotnet.bundleUrl === null) {
    const reason = formatLabel(labels.dotnetDeclined, { reason: info.dotnet.reason });
    const dotnet = result.spec.services.filter((service) => service.runtime === 'dotnet');
    if (dotnet.length > 0) {
      const declined = dotnet.map((service): PlanMessage => ({ severity: 'error', kind: 'declined', subject: service.id, text: reason }));
      return { kind: 'blocked', reason: 'declined', header, summary: labels.declinedServices, messages: [...declined, ...messages] };
    }
  }
  return { kind: 'ready', header, spec: result.spec, messages, manifest };
}

/** How many services the plan runs: what the side column's Services section is decided from (0 for a blocked plan). */
export function plannedServiceCount(plan: LaunchPlan): number {
  return plan.kind === 'ready' ? plan.spec.services.length : 0;
}

/** The service folders the launcher reads before the rest of the project, so its caps never cut a service's own files. */
export function serviceRootsOf(spec: ApplicationSpec): string[] {
  return [...new Set(spec.services.flatMap((s) => (s.root && s.root !== '/' ? [s.root] : [])))];
}

/**
 * What the launcher reads of the project for `spec`: the service folders and the folders services declare in `reads`
 * (the launcher adds each one's linked packages), and whether that is ALL it reads (`only`). It is when every service
 * that runs processes has a folder of its own (a database runs none) and there are no `setup` steps: their views
 * (node/fsScope.ts) then reach nothing else, so nothing else is read. A service at the workspace root, or a setup step
 * (run unscoped there), can open any file, so the whole project is read.
 */
export function projectReadOf(spec: ApplicationSpec, setupSteps: number): { first: string[]; only: boolean } {
  const reads = spec.services.flatMap((s) => (s.reads ?? []).filter((path) => path && path !== '/'));
  const scoped = setupSteps === 0 && spec.services.every((s) => s.type === 'database' || (!!s.root && s.root !== '/'));
  return { first: [...new Set([...serviceRootsOf(spec), ...reads])], only: scoped };
}

/**
 * The folders each service reads, per service in manifest order: its own `root` and its declared `reads` (never the project root `/`).
 * The same list `projectReadOf` and `serviceRootsOf` unite; the launcher's files plan names who reads each folder from it.
 * A service with no folder of its own (`folders` empty) is at the project root and can open any file.
 * A database is not listed: it runs no process over the project's files, so it reads none (as `projectReadOf` already counts it).
 */
export function serviceFoldersOf(spec: ApplicationSpec): { id: string; folders: string[] }[] {
  const named = (path: string | undefined): path is string => !!path && path !== '/';
  return spec.services.filter((service) => service.type !== 'database').map((service) => ({ id: service.id, folders: [...new Set([service.root, ...(service.reads ?? [])].filter(named))] }));
}

/** A service as the preview chooses among them. */
export interface PreviewCandidate {
  id: string;
  role?: string;
  url?: string;
  /** The manifest's `"preview": true` (`ServiceSnapshot.preview`). */
  preview?: boolean;
}

/**
 * The service the preview frame shows by default: the one marked `preview: true`, else the first `frontend` with a URL
 * (the website), else the first service with one, in manifest order. The user's choice during a launch is not decided
 * here and is never remembered (`previewTarget.ts`).
 */
export function primaryServiceOf<T extends PreviewCandidate>(services: readonly T[]): T | undefined {
  const withUrl = services.filter((service) => service.url);
  return preferredSiteOf(withUrl) ?? withUrl[0];
}

/**
 * The ONE preference rule for which service is the website, in manifest order: the one marked `preview: true`, else the
 * first `frontend` or `site`. Both `primaryServiceOf` (among the ones with a URL) and `intendedPreviewOf` (among all) use it.
 */
export function preferredSiteOf<T extends Pick<PreviewCandidate, 'role' | 'preview'>>(services: readonly T[]): T | undefined {
  return services.find((service) => service.preview) ?? services.find((service) => service.role === 'frontend' || service.role === 'site');
}
