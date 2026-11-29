/**
 * `@seanhogg/builderforce-webcontainers-core/check` — type-checking a project in
 * memory. A separate entry point because it is typed against the `typescript`
 * package (an optional peer dependency), which the rest of the core never needs.
 */
export { typecheckProject } from './typecheck.js';
export type { TypecheckOptions, TypecheckResult } from './typecheck.js';
export { toCheckDiagnostic, formatDiagnostic, sortDiagnostics, diagnosticCode } from './diagnostics.js';
export type { CheckDiagnostic, DiagnosticCategory, DiagnosticSource } from './diagnostics.js';
export { lintProject, toLintDiagnostic } from './lint/lint.js';
export { loadFlatConfig, findFlatConfig, CONFIG_FILES } from './lint/config.js';
export type { LintOptions, LintResult, LintMessage, LinterLike } from './lint/types.js';
export { buildComponentSources, relocateDiagnostic, COMPONENT_SHIM_DIR } from './components/index.js';
export type { ComponentScriptProviders, ComponentSources, SvelteTsx, VirtualComponent, VueScriptParser } from './components/index.js';
export { decodeMappings, createLocator } from './sourceMap.js';
export { angularDiagnostics, ANGULAR_DIAGNOSTIC } from './angular.js';
export { acquireTypes, acquireExtendedConfigs } from './acquire.js';
export type { FetchLike, FetchResponseLike, AcquireRequest, AcquireOptions } from './acquire.js';
export { resolveCheckProjects, defaultCompilerOptions, createParseConfigHost } from './projects.js';
export type { CheckProject } from './projects.js';
export { createVirtualHost } from './compilerHost.js';
export type { VirtualHostOptions } from './compilerHost.js';
export { ambientShim, declaresModule, AMBIENT_SHIM_PATH, SHIMMED_TYPE_REFERENCES } from './shims.js';
export {
  TypeStore,
  libBaseUrlFor,
  typesPackageName,
  dtsCandidates,
  packageRequestUrl,
  DEFAULT_TYPES_ORIGIN,
  DEFAULT_NPM_BASE_URL,
  TYPES_DIR,
  LIB_DIR,
} from './typeStore.js';
export type { TypeSources } from './typeStore.js';
