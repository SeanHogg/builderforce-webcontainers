/**
 * `@seanhogg/builderforce-webcontainers/agents` — the Agent Environment (W12 phases 3 and 6):
 * the `env.*` tool port, the `runtime.agents.*` tools, the `agents` and `workforce` capability hooks (the workforce runtime and
 * its `runtime.workforce_*` tools) and child runtimes. Re-exports the
 * pure contracts from core. Kept off the package root so preview-only consumers never load it.
 */
export { allowedTools, ENV_TOOL_KEYS, ENV_TOOL_MUTATES, ENV_TOOL_PREFIX, PERSISTED_FORMAT_VERSION, idempotencyKeyString, isEnvToolKey } from '@seanhogg/builderforce-webcontainers-core';
export type { AgentHostEvent, AgentHostPort, AgentRunState, EnvCorrelation, EnvToolKey, EnvToolRefusal, IdempotencyKey } from '@seanhogg/builderforce-webcontainers-core';
export {
  createEnvironmentToolPort,
  ENV_FETCH_METHODS,
  ENV_FS_WRITE_LIMIT_BYTES,
  ENV_OUTPUT_LIMIT_BYTES,
  ENV_RUN_DEFAULT_TIMEOUT_MS,
} from './agents/environmentToolPort.js';
export type { EnvironmentAgent, EnvironmentToolPort, EnvironmentToolPortDeps, EnvToolResult } from './agents/environmentToolPort.js';
export {
  createRuntimeAgents,
  RUNTIME_AGENTS_CANCEL,
  RUNTIME_AGENTS_LIST,
  RUNTIME_AGENTS_MUTATES,
  RUNTIME_AGENTS_START,
  RUNTIME_AGENTS_STATUS,
  RUNTIME_AGENTS_STEER,
  RUNTIME_AGENTS_TOOL_KEYS,
} from './agents/runtimeAgents.js';
export type { RuntimeAgentRun, RuntimeAgents, RuntimeAgentsDeps, RuntimeAgentsRefusal, RuntimeAgentsResult, RuntimeAgentSummary, RuntimeAgentsToolKey } from './agents/runtimeAgents.js';
export { createTranscriptPort, createTranscriptStore, transcriptPortFor, transcriptsDurable, TRANSCRIPT_MAX_TURNS, TRANSCRIPT_STORE_ENTRIES } from './agents/transcripts.js';
export type { TranscriptPort, TranscriptPortOptions, TranscriptTurn } from './agents/transcripts.js';
export { createAgentsCapability, createAgentsCapabilityHooks, parseAgentsCheckpoint } from './agents/agentsCapability.js';
// The manifest's workforce in the runtime: lifecycle, scheduled agent fires and the `runtime.workforce_*` tools, over the host's engine.
export {
  createWorkforceRuntime,
  isRuntimeWorkforceTool,
  RUNTIME_WORKFORCE_ASSIGN,
  RUNTIME_WORKFORCE_LAUNCH,
  RUNTIME_WORKFORCE_MUTATES,
  RUNTIME_WORKFORCE_STATUS,
  RUNTIME_WORKFORCE_STOP,
  RUNTIME_WORKFORCE_TOOL_KEYS,
  WORKFORCE_AGENT_ID_MAX,
  WORKFORCE_TASK_MAX,
  workforceHostServices,
} from './agents/workforceRuntime.js';
export type {
  RuntimeWorkforceToolKey,
  WorkforceAgentRef,
  WorkforceAssignResult,
  WorkforceEngine,
  WorkforceEngineStart,
  WorkforceGrantState,
  WorkforceHostParts,
  WorkforceHostServices,
  WorkforceKickoff,
  WorkforceLaunch,
  WorkforceRefusal,
  WorkforceRefusalCode,
  WorkforceRuntime,
  WorkforceRuntimeDeps,
  WorkforceSession,
  WorkforceToolResult,
} from './agents/workforceRuntime.js';
export { createWorkforceCapability, createWorkforceCapabilityHooks, parseWorkforceCheckpoint } from './agents/workforceCapability.js';
export type { WorkforceCapability, WorkforceCapabilityCheckpoint, WorkforceCapabilityOptions } from './agents/workforceCapability.js';
// Registering the hooked capabilities in place of core's data-only built-ins, and driving their hooks in dependency order.
export { browserCapabilityRegistry, loadCapabilities } from './agents/capabilityLifecycle.js';
export type { CapabilityLifecycle } from './agents/capabilityLifecycle.js';
export type { AgentsCapabilityCheckpoint, AgentsCapabilityDeps } from './agents/agentsCapability.js';
export { childRuntimeKeys, ChildHierarchyStorageError, createChildRuntimes, indexedDbChildHierarchyStore, memoryChildHierarchyStore, parseChildHierarchyRecord } from './agents/childRuntimes.js';
export type {
  ChildBoot,
  ChildFailed,
  ChildFailure,
  ChildFailurePhase,
  ChildHierarchyIssue,
  ChildHierarchyIssueCode,
  ChildHierarchyRecord,
  ChildHierarchyStore,
  ChildOwnedElsewhere,
  ChildRefused,
  ChildRuntime,
  ChildRuntimeContext,
  ChildRuntimeEvent,
  ChildRuntimeHandle,
  ChildRuntimeKeys,
  ChildRuntimes,
  ChildRuntimesDeps,
  ChildRuntimeState,
  Rediscovered,
} from './agents/childRuntimes.js';
