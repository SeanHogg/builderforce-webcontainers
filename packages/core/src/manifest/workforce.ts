/**
 * `capabilities.workforce` against the rest of the manifest. Its own shape is
 * the capability's (`validateCapabilities` reports it); this checks what the
 * capability cannot see on its own: every agent it names — a department's
 * members and lead, the executive — is declared in `agents`, an agent belongs
 * to at most one department, and a lead is a member of the department it leads.
 */
import { WORKFORCE_CAPABILITY, WORKFORCE_CAPABILITY_ID, type WorkforcePolicy } from '../capabilities/workforce.js';
import type { Issues } from './checks.js';
import { manifestIssue } from './issues.js';
import { hasOwnKey, isRecord } from './overrides.js';
import type { AppManifest } from './types.js';

/** `capabilities.workforce` when it is enabled and its shape is valid, otherwise undefined (its issues are `validateCapabilities`'). */
export function workforcePolicy(manifest: Pick<AppManifest, 'capabilities'>): WorkforcePolicy | undefined {
  const enabled = isRecord(manifest.capabilities) ? manifest.capabilities : {};
  if (!hasOwnKey(enabled, WORKFORCE_CAPABILITY_ID)) return undefined;
  const config = enabled[WORKFORCE_CAPABILITY_ID];
  return isRecord(config) && (WORKFORCE_CAPABILITY.validateConfig?.(config) ?? []).length === 0 ? (config as WorkforcePolicy) : undefined;
}

export function validateWorkforce(manifest: AppManifest, issues: Issues): void {
  const policy = workforcePolicy(manifest);
  if (!policy) return;
  const agents = isRecord(manifest.agents) ? manifest.agents : {};
  const base = `capabilities.${WORKFORCE_CAPABILITY_ID}`;
  const declared = (id: string, path: string) => {
    if (hasOwnKey(agents, id)) return true;
    issues.push(manifestIssue('unknown-agent', path, { value: id }));
    return false;
  };

  if (policy.executive !== undefined) declared(policy.executive, `${base}.executive`);

  const memberOf = new Map<string, string>();
  for (const [departmentId, department] of Object.entries(policy.departments ?? {})) {
    const path = `${base}.departments.${departmentId}`;
    department.agents.forEach((agentId, index) => {
      if (!declared(agentId, `${path}.agents.${index}`)) return;
      const other = memberOf.get(agentId);
      if (other !== undefined && other !== departmentId) {
        issues.push(manifestIssue('invalid-value', `${path}.agents.${index}`, { value: agentId, detail: `An agent belongs to one department; "${agentId}" is already in "${other}".` }));
      } else {
        memberOf.set(agentId, departmentId);
      }
    });
    if (department.lead !== undefined && declared(department.lead, `${path}.lead`) && !department.agents.includes(department.lead)) {
      issues.push(manifestIssue('invalid-value', `${path}.lead`, { value: department.lead, detail: 'A lead is one of the department\'s own agents; add it to "agents".' }));
    }
  }
}
