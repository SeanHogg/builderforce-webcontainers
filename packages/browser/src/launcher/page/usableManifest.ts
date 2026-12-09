/**
 * The ONE decision on whether manifest text would launch, shared by the launch plan (`launchPlan.ts`) and the manifest
 * watch (`manifestWatch.ts`): `ok` exactly when startup would go on past the manifest, which is when the text is not an
 * older format, parses to a manifest, `toApplicationSpec` yields a spec for the launch's environment (it yields none
 * when the manifest has any error issue or the environment cannot be resolved), and no .NET service lacks its bundle.
 * The environment is chosen as startup chooses it: the launch's own (`LaunchInfo.environment`), else the manifest's default.
 *
 * Separating one environment's findings from another's (`environmentIssues.ts`) moves only warnings and infos, never an
 * error: an error anywhere stops the launch, so it refuses an edit as well. The launch plan reads `result` for its
 * header and messages and formats the `declined` services itself; the watch needs only `kind`.
 */
import { environmentsOf, describeManifestIssue, parseManifest, toApplicationSpec, type AppManifest, type ManifestIssue, type ManifestSpecResult } from '@seanhogg/builderforce-webcontainers-core/manifest';
import type { LaunchInfo } from '../protocol.js';

/** The environment to run when none was asked for: the first one targeting the browser, else the first declared. */
export function defaultEnvironment(manifest: AppManifest): string {
  const environments = Object.entries(environmentsOf(manifest));
  return (environments.find(([, environment]) => environment?.target === 'browser') ?? environments[0])?.[0] ?? 'local';
}

export interface UsableManifestOptions {
  /** `LaunchInfo.environment`: the environment asked for; null: the manifest's default. */
  environment: string | null;
  projectId: string;
  /** `LaunchInfo.dotnet`: .NET services are declined without a runtime bundle. */
  dotnet: LaunchInfo['dotnet'];
}

type ServiceSpecs = NonNullable<ManifestSpecResult['spec']>['services'];

/** An older-format manifest. */
export interface LegacyManifest {
  kind: 'legacy';
  issues: ManifestIssue[];
}

/** Text that is not a manifest. */
export interface UnparsedManifest {
  kind: 'unparsed';
  issues: ManifestIssue[];
}

/** A manifest that parsed and was resolved for an environment. */
export interface ResolvedManifest {
  manifest: AppManifest;
  environmentName: string;
  result: ManifestSpecResult;
  issues: ManifestIssue[];
}

/** Startup goes on. */
export interface OkManifest extends ResolvedManifest {
  kind: 'ok';
}

/** The manifest parsed but no spec results (`result.issues` say why). */
export interface ErrorManifest extends ResolvedManifest {
  kind: 'errors';
}

/** The spec holds `.NET` services and there is no bundle: `declined` are those services, `reason` the server's. */
export interface DeclinedManifest extends ResolvedManifest {
  kind: 'declined';
  declined: ServiceSpecs;
  reason: string;
}

/** One variant per `kind` (a single literal each), so a `kind` check narrows the union. */
export type UsableManifest = LegacyManifest | UnparsedManifest | OkManifest | ErrorManifest | DeclinedManifest;

export function usableManifest(text: string, options: UsableManifestOptions): UsableManifest {
  const parsed = parseManifest(text);
  if (parsed.legacy) return { kind: 'legacy', issues: parsed.issues };
  if (!parsed.manifest) return { kind: 'unparsed', issues: parsed.issues };
  const environmentName = options.environment ?? defaultEnvironment(parsed.manifest);
  const result = toApplicationSpec(parsed.manifest, environmentName, { projectId: options.projectId });
  const base: ResolvedManifest = { manifest: parsed.manifest, environmentName, result, issues: result.issues };
  if (!result.spec) return { kind: 'errors', ...base };
  if (options.dotnet.bundleUrl === null) {
    const declined: ServiceSpecs = result.spec.services.filter((service) => service.runtime === 'dotnet');
    if (declined.length > 0) return { kind: 'declined', ...base, declined, reason: options.dotnet.reason };
  }
  return { kind: 'ok', ...base };
}

/** The issues as one line of text. */
export const describeIssues = (issues: readonly ManifestIssue[]): string => issues.map((issue) => describeManifestIssue(issue)).join('; ');
