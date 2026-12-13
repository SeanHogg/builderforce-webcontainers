/**
 * The manifest's workforce IN THE RUNTIME: one per application, whatever hosts it (a browser tab, the VS Code
 * launcher page, a cloud container). It owns the lifecycle every host used to restate — launch from the accepted
 * manifest (idempotent, one launch at a time), kickoff only after a person accepted the grants, stop with the run,
 * checkpoint — the scheduler's agent fires (`fireAgentTrigger`), and the `runtime.workforce_*` tools, so every host
 * routes those to ONE handler.
 *
 * What the agents ARE (their model loop, gates, spend, event bus) is the host's {@link WorkforceEngine}: this runtime
 * never depends on it, and it never depends on this runtime's internals. The host's services reach the engine through
 * ONE port, {@link WorkforceHostServices} (model relay, files, the `env.*` port per agent, Shield, state policy,
 * diagnostics) — built by {@link workforceHostServices} from what every host already has.
 */
import type { HostRelay } from '../app/hostRelay.js';
import type { ApplicationRuntime } from '../app/types.js';
import type { ShieldReporter } from '../security/shieldTelemetry.js';
import type { ScheduledTrigger } from '../app/jobScheduler.js';
import type { EnvironmentAgent, EnvironmentToolPort } from './environmentToolPort.js';
import { transcriptPortFor, type TranscriptPort, type TranscriptTurn } from './transcripts.js';
import type { SnapshotStore } from '../snapshotStore.js';

export const RUNTIME_WORKFORCE_LAUNCH = 'runtime.workforce_launch';
export const RUNTIME_WORKFORCE_STATUS = 'runtime.workforce_status';
export const RUNTIME_WORKFORCE_ASSIGN = 'runtime.workforce_assign';
export const RUNTIME_WORKFORCE_STOP = 'runtime.workforce_stop';

/** The `runtime.workforce_*` tool keys. */
export const RUNTIME_WORKFORCE_TOOL_KEYS = [RUNTIME_WORKFORCE_LAUNCH, RUNTIME_WORKFORCE_STATUS, RUNTIME_WORKFORCE_ASSIGN, RUNTIME_WORKFORCE_STOP] as const;
export type RuntimeWorkforceToolKey = (typeof RUNTIME_WORKFORCE_TOOL_KEYS)[number];

/** Whether `tool` is a `runtime.workforce_*` key: what a host routes to `call`. */
export const isRuntimeWorkforceTool = (tool: string): tool is RuntimeWorkforceToolKey => (RUNTIME_WORKFORCE_TOOL_KEYS as readonly string[]).includes(tool);

/** Whether each `runtime.workforce_*` tool changes state. */
export const RUNTIME_WORKFORCE_MUTATES: Readonly<Record<RuntimeWorkforceToolKey, boolean>> = {
  [RUNTIME_WORKFORCE_LAUNCH]: true,
  [RUNTIME_WORKFORCE_STATUS]: false,
  [RUNTIME_WORKFORCE_ASSIGN]: true,
  [RUNTIME_WORKFORCE_STOP]: true,
};

/** The longest agent id and task `assign` takes. */
export const WORKFORCE_AGENT_ID_MAX = 64;
export const WORKFORCE_TASK_MAX = 8_000;

/** An agent of the manifest as the engine hands it to the `env.*` port. */
export type WorkforceAgentRef = EnvironmentAgent;

/**
 * The ONE port through which a host's services reach the workforce engine. Structurally the
 * `BrowserWorkforceHost` the Builderforce engine takes: a host builds it once ({@link workforceHostServices}).
 */
export interface WorkforceHostServices {
  /** The environment's resolved manifest (its `agents`, `capabilities`, `resources`). */
  manifest: { agents?: Record<string, unknown>; capabilities?: Record<string, unknown>; resources?: Record<string, unknown>; name?: string };
  /** The launch's model relay; absent when the host has none. */
  relay?: Pick<HostRelay, 'forwardAi'> | undefined;
  environment: string;
  applicationId: string;
  /** The `env.*` tool port for one agent (allowlist, idempotency, Shield). */
  environmentPort(agent: WorkforceAgentRef): EnvironmentToolPort;
  /** A project file as text; absent or unreadable is `undefined`. */
  readText(path: string): string | null | undefined;
  /** Whether the state policy keeps checkpoints (`capabilities.state.checkpoints: durable`). */
  durable: boolean;
  /** Something the person should hear: why the workforce cannot run, a run that failed, a store that cannot open. */
  report(kind: 'error' | 'diagnostics', subject: string, text: string): void;
  /** A gate blocked an agent's call: policy telemetry for the Shield. */
  blocked?(detail: { agentId: string; tool?: string; gateId?: string }): void;
  /** How a live source is fetched through the host (the page's CSP blocks third parties); absent: unavailable. */
  fetchSource?: unknown;
  /**
   * The signed-in host's client to the platform's agent-scoped memory (recall/remember/forget by agent); the engine passes it
   * to the workforce as its `memory`. Untyped here (the engine owns the shape); absent: each agent's memory is the host store's.
   */
  memory?: unknown;
  /**
   * The PLATFORM project/session id the agents' platform memory is qualified by (never the application id: that changes per
   * host and per cloud run). Absent with `memory` present means no platform memory (the engine reports it, the host store serves).
   */
  memoryScope?: string;
  /**
   * The canvas board the agents' granted `canvas.*` tools run on (the engine's canvas port: schemas + call). Untyped here (the
   * engine owns the shape); absent: those tools answer `unavailable`.
   */
  canvas?: unknown;
  /** Nothing runs until a person accepts what the workforce asks for (grant review). */
  awaitGrantAcceptance?: boolean;
  /** Present when `capabilities.state.transcripts` is `durable`: the engine appends each conversation turn here. Absent: transcripts stay in memory. */
  transcripts?: TranscriptPort;
  /** The saved turns per agent, read back at launch from `transcripts`; the engine restores each agent's conversation from them. */
  restoredTranscripts?: Record<string, TranscriptTurn[]>;
}

export type WorkforceGrantState = 'pending' | 'accepted' | 'declined' | 'failed';

export type WorkforceAssignResult = { ok: true; assignmentId: string } | { ok: false; error: string };

/**
 * One started workforce, as the engine gives it back. Its extra members (the organisation, the event bus a world
 * renders) are the host's: the runtime hands the session back typed as the engine made it.
 */
export interface WorkforceSession {
  assign(agentId: string, task: string, by: string): WorkforceAssignResult;
  /** Start the workforce on its objectives (its lead's first assignment). Refused with the reason while grants wait. */
  kickoff(): WorkforceAssignResult;
  /** Whether anything was ever assigned (a kickoff is only for an idle workforce). */
  hasAssignments(): boolean;
  /** What `runtime.workforce_status` reports (plain data). */
  status(): Record<string, unknown>;
  checkpoint(): Promise<void>;
  stop(reason?: string): Promise<void>;
  /** The grant review, when the launch waits for a person's Accept. */
  grants?: { state(): WorkforceGrantState; active(): boolean; activated(): Promise<boolean> };
}

export type WorkforceEngineStart<S extends WorkforceSession> = { ok: true; session: S } | { ok: false; code: 'no-agents' | 'no-model' };

/** The host's workforce implementation: provisions the agents with the services and returns the session (nothing runs yet). */
export type WorkforceEngine<S extends WorkforceSession> = (services: WorkforceHostServices) => Promise<WorkforceEngineStart<S>>;

export interface WorkforceRuntimeDeps<S extends WorkforceSession> {
  engine: WorkforceEngine<S>;
  /** The services port; read at launch (a host may build it lazily). */
  services(): WorkforceHostServices | Promise<WorkforceHostServices>;
  /** The task a scheduled agent fire is assigned. Default: names the trigger and the instant. */
  scheduledTask?(trigger: ScheduledTrigger, at: Date): string;
}

export type WorkforceRefusalCode = 'not-declared' | 'no-model' | 'not-launched' | 'invalid-argument' | 'refused' | 'unknown-tool';

export interface WorkforceRefusal {
  code: WorkforceRefusalCode;
  detail: string;
  /** The grant review's state, when the refusal is the gate's. */
  grants?: WorkforceGrantState;
}

export type WorkforceToolResult = { ok: true; result: Record<string, unknown> } | { ok: false; refusal: WorkforceRefusal };

/** What a kickoff did: the assignment, the reason it was refused, or the grant review it waits for. */
export type WorkforceKickoff = { assignmentId: string } | { error: string } | { waiting: string };

export type WorkforceLaunch<S extends WorkforceSession> =
  | { ok: true; session: S; already: boolean; kickoff?: WorkforceKickoff }
  | { ok: false; code: 'not-declared' | 'no-model' };

export interface WorkforceRuntime<S extends WorkforceSession> {
  /** Launch the workforce (or answer the one launched: `already`); `start` kicks it off, after the grants are accepted. */
  launch(options?: { start?: boolean }): Promise<WorkforceLaunch<S>>;
  /** The launched workforce, if any. */
  current(): S | undefined;
  /** Stop it (cancel its work, close a waiting review) and forget it. False when none ran. */
  stop(reason: string): Promise<boolean>;
  /** Assign `task` to `agentId`, checked like the tool's arguments. */
  assign(agentId: unknown, task: unknown, by: string): WorkforceToolResult;
  /** A scheduler target (`ScheduleTargets.agent`): assigns the trigger's agent its scheduled task; refused while nothing runs. */
  fireAgentTrigger(trigger: ScheduledTrigger, at: Date, signal?: AbortSignal): Promise<void>;
  /** Answer a `runtime.workforce_*` tool call. */
  call(tool: string, args?: unknown): Promise<WorkforceToolResult>;
  /** Save the launched workforce's state. */
  checkpoint(): Promise<boolean>;
  /** Hear launches and stops; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  readonly mutates: typeof RUNTIME_WORKFORCE_MUTATES;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Trimmed text within `max` characters, else undefined. */
const textArg = (value: unknown, max: number): string | undefined => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed && trimmed.length <= max ? trimmed : undefined;
};

const defaultScheduledTask = (trigger: ScheduledTrigger, at: Date) => `Scheduled run (${trigger.cron}${trigger.timeZone ? ` ${trigger.timeZone}` : ''}) for ${at.toISOString()}.`;

export function createWorkforceRuntime<S extends WorkforceSession>(deps: WorkforceRuntimeDeps<S>): WorkforceRuntime<S> {
  let session: S | undefined;
  let launching: Promise<WorkforceLaunch<S>> | undefined;
  /** Bumped by every stop: a launch that finishes after a stop is stopped, not kept. */
  let epoch = 0;
  const listeners = new Set<() => void>();
  const notify = () => [...listeners].forEach((listener) => listener());

  /** Kick an idle workforce off; behind a pending review, once it is accepted. */
  function kickoff(held: S): WorkforceKickoff | undefined {
    const gate = held.grants;
    if (gate && !gate.active()) {
      const refused = held.kickoff();
      if (refused.ok) return { assignmentId: refused.assignmentId };
      if (gate.state() !== 'pending') return { error: refused.error };
      void gate.activated().then((accepted) => {
        if (accepted && session === held && !held.hasAssignments()) held.kickoff();
      });
      return { waiting: refused.error };
    }
    if (held.hasAssignments()) return undefined;
    const started = held.kickoff();
    return started.ok ? { assignmentId: started.assignmentId } : { error: started.error };
  }

  async function launchOnce(): Promise<WorkforceLaunch<S>> {
    const at = epoch;
    const services = await deps.services();
    const restoredTranscripts = await services.transcripts?.loadAll(); // saved conversations come back with the launch
    const started = await deps.engine(restoredTranscripts ? { ...services, restoredTranscripts } : services);
    if (!started.ok) return { ok: false, code: started.code === 'no-model' ? 'no-model' : 'not-declared' };
    if (at !== epoch) {
      await started.session.stop('Stopped while it launched.');
      return { ok: false, code: 'not-declared' };
    }
    session = started.session;
    notify();
    return { ok: true, session: started.session, already: false };
  }

  async function launch(options: { start?: boolean } = {}): Promise<WorkforceLaunch<S>> {
    let launched: WorkforceLaunch<S>;
    if (session) launched = { ok: true, session, already: true };
    else {
      launching ??= launchOnce().finally(() => (launching = undefined));
      launched = await launching;
    }
    if (!launched.ok || !options.start) return launched;
    const kicked = kickoff(launched.session);
    return kicked ? { ...launched, kickoff: kicked } : launched;
  }

  const grantsOf = (held: S): { grants?: WorkforceGrantState } => {
    const state = held.grants?.state();
    return state ? { grants: state } : {};
  };

  const notLaunched = (): WorkforceToolResult => ({ ok: false, refusal: { code: 'not-launched', detail: 'No workforce is launched for this app.' } });

  function assign(agentId: unknown, task: unknown, by: string): WorkforceToolResult {
    const held = session;
    if (!held) return notLaunched();
    const id = textArg(agentId, WORKFORCE_AGENT_ID_MAX);
    const text = textArg(task, WORKFORCE_TASK_MAX);
    if (!id || !text) return { ok: false, refusal: { code: 'invalid-argument', detail: `Pass "agentId" (at most ${WORKFORCE_AGENT_ID_MAX} characters) and "task" (at most ${WORKFORCE_TASK_MAX}).` } };
    const assigned = held.assign(id, text, by);
    return assigned.ok
      ? { ok: true, result: { agentId: id, assignmentId: assigned.assignmentId } }
      : { ok: false, refusal: { code: 'refused', detail: assigned.error, ...grantsOf(held) } };
  }

  async function stop(reason: string): Promise<boolean> {
    epoch++;
    const held = session;
    if (!held) return false;
    session = undefined;
    notify();
    await held.stop(reason);
    return true;
  }

  const handlers: Record<RuntimeWorkforceToolKey, (args: Record<string, unknown>) => Promise<WorkforceToolResult>> = {
    async [RUNTIME_WORKFORCE_LAUNCH](args) {
      const launched = await launch({ start: args.start === true });
      if (!launched.ok) {
        return {
          ok: false,
          refusal: launched.code === 'no-model'
            ? { code: 'no-model', detail: 'The manifest declares agents but no `ai` resource for them to think with.' }
            : { code: 'not-declared', detail: "The running app's manifest declares no agents." },
        };
      }
      return { ok: true, result: { ...launched.session.status(), ...grantsOf(launched.session), launched: !launched.already, ...(launched.kickoff ? { kickoff: launched.kickoff } : {}) } };
    },
    async [RUNTIME_WORKFORCE_STATUS]() {
      return session ? { ok: true, result: { ...session.status(), ...grantsOf(session) } } : notLaunched();
    },
    async [RUNTIME_WORKFORCE_ASSIGN](args) {
      return assign(args.agentId, args.task, 'agent');
    },
    async [RUNTIME_WORKFORCE_STOP]() {
      return (await stop('Stopped by an agent.')) ? { ok: true, result: { stopped: true } } : notLaunched();
    },
  };

  return {
    mutates: RUNTIME_WORKFORCE_MUTATES,
    launch,
    current: () => session,
    stop,
    assign,
    async fireAgentTrigger(trigger, at, signal) {
      if (signal?.aborted) return;
      if (trigger.source !== 'agent') throw new Error(`Trigger ${trigger.id} is not an agent trigger.`);
      const assigned = assign(trigger.target, (deps.scheduledTask ?? defaultScheduledTask)(trigger, at), 'schedule');
      if (!assigned.ok) throw new Error(`${trigger.id}: ${assigned.refusal.detail}`);
    },
    async call(tool, args) {
      if (!isRuntimeWorkforceTool(tool)) return { ok: false, refusal: { code: 'unknown-tool', detail: `"${tool}" is not a runtime.workforce tool.` } };
      if (args !== undefined && !isRecord(args)) return { ok: false, refusal: { code: 'invalid-argument', detail: 'Arguments must be an object.' } };
      return handlers[tool](args ?? {});
    },
    async checkpoint() {
      if (!session) return false;
      await session.checkpoint();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** What every host already has for an application: the parts {@link workforceHostServices} assembles into the port. */
export interface WorkforceHostParts {
  manifest: WorkforceHostServices['manifest'];
  environment: string;
  /** `capabilities.state.checkpoints === 'durable'`. */
  durable: boolean;
  runtime: { fs: { readText(path: string): string | null | undefined } };
  application: Pick<ApplicationRuntime, 'applicationId'>;
  relay?: Pick<HostRelay, 'forwardAi'> | undefined;
  shield: ShieldReporter;
  environmentPort(agent: WorkforceAgentRef): EnvironmentToolPort;
  report: WorkforceHostServices['report'];
  fetchSource?: unknown;
  /** The connected agent-memory client (see {@link WorkforceHostServices.memory}); absent when signed out. */
  memory?: unknown;
  /** The platform project/session id qualifying the agents' platform memory (see {@link WorkforceHostServices.memoryScope}). */
  memoryScope?: string;
  /** The agents' canvas port (see {@link WorkforceHostServices.canvas}); absent: the canvas tools answer `unavailable`. */
  canvas?: unknown;
  /** Default true: nothing runs until a person accepts the grants. */
  awaitGrantAcceptance?: boolean;
  /** Override the transcript port. Default: built from the manifest's state policy (`transcriptPortFor`), so a host passes nothing. */
  transcripts?: TranscriptPort | undefined;
  /** Where durable transcripts are kept. Default: the runtime's own transcript store (`createTranscriptStore`). */
  transcriptStore?: SnapshotStore | undefined;
}

/** The ONE services port, from a host's application parts: the same in a tab, the launcher page and a cloud container. */
export function workforceHostServices(parts: WorkforceHostParts): WorkforceHostServices {
  const transcripts =
    parts.transcripts ??
    transcriptPortFor(parts.manifest, {
      store: parts.transcriptStore,
      applicationId: parts.application.applicationId,
      report: (subject, text) => parts.report('error', subject, text),
    });
  return {
    manifest: parts.manifest,
    environment: parts.environment,
    applicationId: parts.application.applicationId,
    relay: parts.relay,
    durable: parts.durable,
    awaitGrantAcceptance: parts.awaitGrantAcceptance ?? true,
    environmentPort: (agent) => parts.environmentPort(agent),
    readText: (path) => parts.runtime.fs.readText(path),
    report: parts.report,
    // A gate that blocked a call is policy telemetry: the Shield hears it beside the environment's own refusals.
    blocked: (detail) => parts.shield.report('agent.tool_not_allowed', undefined, { applicationId: parts.application.applicationId, ...detail }),
    ...(parts.fetchSource ? { fetchSource: parts.fetchSource } : {}),
    ...(parts.memory ? { memory: parts.memory } : {}),
    ...(parts.memoryScope ? { memoryScope: parts.memoryScope } : {}),
    ...(parts.canvas ? { canvas: parts.canvas } : {}),
    ...(transcripts ? { transcripts } : {}),
  };
}
