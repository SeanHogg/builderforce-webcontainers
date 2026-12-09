/**
 * `@seanhogg/builderforce-webcontainers-core/app/view` — the environment view: ONE projection of an application's
 * environment (`projectEnvironment`), its topology (`topologyLayout`) and its diagnostics (`environmentReport`,
 * `renderDiagnosticsText`). Pure functions over plain data, so every surface — the launcher page, a web
 * frontend, a container target — draws the same picture.
 */
export { projectEnvironment } from './projectEnvironment.js';
export type { ProjectOptions } from './projectEnvironment.js';
export { topologyLayout } from './topologyLayout.js';
export type { TopologyLayout, TopologyNode } from './topologyLayout.js';
export { environmentReport, REPORT_MAX_ISSUES, REPORT_MAX_LOG_LINES } from './environmentReport.js';
export type { EnvironmentReportInput, ReportError, ReportLogLine } from './environmentReport.js';
export { renderDiagnosticsText, sectionLines, diagnosticsSection } from './renderDiagnostics.js';
export type { DiagnosticsSection, RenderOptions } from './renderDiagnostics.js';
export { fillTemplate } from './reportLabels.js';
export type { EnvironmentReportLabels } from './reportLabels.js';
export { orderServices, isFinishedTask } from './serviceOrder.js';
export type { Orderable } from './serviceOrder.js';
export { filterLogLines, logFilterFacets } from './logFilter.js';
export type { FilterableLogLine, LogFilter, LogFilterFacets } from './logFilter.js';
export type {
  EnvironmentEdge,
  EnvironmentIssue,
  EnvironmentSnapshot,
  EnvironmentView,
  EnvironmentViewSpec,
  ServiceErrorView,
  ServiceStateInput,
  ServiceView,
} from './types.js';
