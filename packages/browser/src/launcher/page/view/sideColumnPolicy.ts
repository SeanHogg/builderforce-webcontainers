/**
 * What the launcher's side column shows, decided from the launch's services and the active main-column tab. Pure.
 *
 * - Services: only when the ready plan's spec has services to run (`plan.spec.services`: what the runtime will
 *   actually start, so a disabled service or a resource the host delivers never counts). When it does they show on
 *   EVERY tab, the Agents tab included. When it has none, the section is hidden rather than shown empty ("No services").
 * - Issues: on every tab, whenever there is something to act on (a warning, error or decline, or a blocked
 *   launch's summary), or a service to sit beside (its "No issues." state is part of that panel). Info-only
 *   messages never keep the column open; they reach the person through the diagnostics report.
 * - Nothing left: the column collapses so the main column takes the width.
 */

export interface SideColumnInput {
  /** How many services the launch's spec holds; 0 while there is no ready plan. */
  serviceCount: number;
  /**
   * The main column's active tab (`app`, or a plugin's `<plugin>:<id>`). Part of the contract on purpose: tab-specific
   * sections are coming for Agents. Every tab shows the same sections today, so the view does not re-run the policy on
   * a tab change until it matters.
   */
  activeTabId: string;
  /** Messages worth the column's room: everything but info lines, plus a blocked launch's summary. */
  issueCount: number;
}

export interface SideSections {
  services: boolean;
  issues: boolean;
  /** Neither section shows: the column is hidden. */
  collapsed: boolean;
}

export function sideSectionsOf({ serviceCount, issueCount }: SideColumnInput): SideSections {
  const services = serviceCount > 0;
  const issues = services || issueCount > 0;
  return { services, issues, collapsed: !services && !issues };
}
