/**
 * Which of a manifest's issues are about the environment being launched. A manifest composes several
 * (`local` on the browser, `prod` on Cloudflare); the validator reports each one's findings, but a launch of
 * `local` must not show `prod`'s warnings as its own: they belong to a deploy or promote. Pure.
 */
import { describeManifestIssue, type ManifestIssue } from '@seanhogg/builderforce-webcontainers-core/manifest';
import { formatLabel, type LauncherLabels } from '../labels.js';
import type { PlanMessage } from './launchPlan.js';

/**
 * The environment an issue's path is under (`environments.prod.services.web` → `prod`), matched against the
 * manifest's own names so a dotted name (`prod.eu`) is read whole; the longest matching name wins. Undefined when none.
 */
export function environmentOfIssue(issue: Pick<ManifestIssue, 'path'>, names: readonly string[]): string | undefined {
  const matches = names.filter((name) => issue.path === `environments.${name}` || issue.path.startsWith(`environments.${name}.`));
  return matches.sort((a, b) => b.length - a.length)[0];
}

/**
 * Splits `issues` into those that stay in the launch's Issues panel and the other environments' findings that move out.
 * Only non-blocking findings (warning, info) of ANOTHER known environment move; an error always stays, since it
 * means the manifest itself is broken.
 */
export function splitOtherEnvironmentIssues(issues: readonly ManifestIssue[], environment: string, names: readonly string[]): { own: ManifestIssue[]; others: ManifestIssue[] } {
  const own: ManifestIssue[] = [];
  const others: ManifestIssue[] = [];
  for (const issue of issues) {
    const about = environmentOfIssue(issue, names);
    (about !== undefined && about !== environment && issue.severity !== 'error' ? others : own).push(issue);
  }
  return { own, others };
}

/**
 * The ONE non-blocking line naming the environments the moved-out issues were about; none when there are none.
 * It carries each collapsed issue's full text as `details`, which the diagnostics report lists.
 */
export function promotionNotice(others: readonly ManifestIssue[], labels: LauncherLabels, names: readonly string[]): PlanMessage | undefined {
  if (others.length === 0) return undefined;
  const environments = [...new Set(others.map((issue) => environmentOfIssue(issue, names)!))];
  return {
    severity: 'info',
    kind: 'issue',
    text: formatLabel(labels.promotionNeeds, { environments: environments.join(', '), count: String(others.length) }),
    details: others.map(describeManifestIssue),
  };
}
