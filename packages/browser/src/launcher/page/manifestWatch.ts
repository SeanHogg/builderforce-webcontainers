/**
 * Manifest changes for the page's plugins. There is no watcher of its own: the launcher's ONE project watch already
 * streams every changed file (`/__bf/changes`, followed by `liveSync.ts`), so each change is observed here and the
 * ones that are the manifest file (`LaunchInfo.manifestRel`, which the server always streams) are re-parsed after a
 * quiet period with `usableManifest`, the decision `launchPlan.ts` makes at startup, for the launch's environment.
 *
 * - A manifest that would not launch (not a manifest, an older format, with error issues, no longer holding the running
 *   environment, or a .NET service without its bundle), was deleted (its file, or the folder holding it), is not UTF-8
 *   text, or was not sent (too large or outside the project) is reported through `report` and never delivered;
 *   the last valid manifest stays current.
 * - A rewrite that parses to the same manifest (key order and whitespace aside) is not delivered.
 * - The current and every delivered manifest is deep-frozen: it is the one value every listener and `context.manifest` share.
 * - Listeners hear a manifest once per real change; a listener that throws is reported and the others still hear.
 * - `observe` never throws: a failure is reported.
 * - Window: edits made before the change stream opened are not streamed; `manifestFollow.ts` closes it by re-reading
 *   `launch.json` once the stream is open and observing its manifest text here, unless `manifestSeq` shows a streamed
 *   change since (the re-read is then older).
 * - Paths compare exactly (`shared/projectPath.ts`), in the disk's case.
 */
import type { AppManifest } from '@seanhogg/builderforce-webcontainers-core/manifest';
import { messageOf } from '../../app/asyncHelpers.js';
import { isProjectAncestor, sameProjectPath } from '../../shared/projectPath.js';
import type { LaunchInfo, ProjectChange } from '../protocol.js';
import { describeIssues, usableManifest } from './usableManifest.js';

/** How long the manifest file must be quiet before it is re-read: an editor's save arrives as a burst of events. */
export const MANIFEST_DEBOUNCE_MS = 250;

export interface ManifestWatch {
  /** Feed every change the project watch streams; those that are not the manifest are ignored. Never throws. */
  observe(change: ProjectChange): void;
  /** The latest valid manifest (the one the launch started from until a valid edit), always frozen. */
  current(): AppManifest;
  /** Counts every change observed to the manifest file (or its folder): a read taken before and finished after a bump is stale. */
  manifestSeq(): number;
  /** `listener(next)` hears each later valid, different manifest; returns the function that stops it. */
  subscribe(listener: (next: AppManifest) => void): () => void;
  /** Stop: clears the pending re-read and drops every listener. */
  dispose(): void;
}

export interface ManifestWatchOptions {
  /** The manifest the launch started from. */
  initial: AppManifest;
  /** The manifest file's project-relative path, `/`-separated (`LaunchInfo.manifestRel`): what a change's `path` is compared with. */
  manifestRel: string;
  /** The RUNNING environment (the plan's, resolved once at startup), never the edited manifest's default; and the project id. An edit is accepted exactly when it would launch there. */
  environment: string;
  projectId: string;
  /** `LaunchInfo.dotnet`: an edit that adds a .NET service without a runtime bundle would not launch. */
  dotnet: LaunchInfo['dotnet'];
  /** False when the manifest was handed in as text (`manifestText`): there is no file to follow. */
  fromFile: boolean;
  /** Each failure, as a line for the launch's diagnostics. */
  report(text: string): void;
  debounceMs?: number;
}

/** JSON with object keys sorted, so two manifests that differ only in key order compare equal. */
export function stableJson(value: unknown): string {
  const sorted = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(sorted);
    if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => [key, sorted(item)]));
    return input;
  };
  return JSON.stringify(sorted(value));
}

/** Freeze `value` and everything under it. */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item);
  }
  return value;
}

export function createManifestWatch(options: ManifestWatchOptions): ManifestWatch {
  const debounceMs = options.debounceMs ?? MANIFEST_DEBOUNCE_MS;
  const manifestRel = options.manifestRel;
  const listeners = new Set<(next: AppManifest) => void>();
  // A frozen copy: `current()` is always frozen, and the planner keeps its own, unfrozen manifest.
  let latest = deepFreeze(JSON.parse(JSON.stringify(options.initial)) as AppManifest);
  let latestKey = stableJson(latest);
  let seq = 0;
  let pending: { text: string | null } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending = undefined;
  };

  const settle = () => {
    timer = undefined;
    const read = pending;
    pending = undefined;
    if (!read || disposed) return;
    if (read.text === null) {
      options.report('The manifest was removed; the last valid manifest stays in use.');
      return;
    }
    const usable = usableManifest(read.text, { environment: options.environment, projectId: options.projectId, dotnet: options.dotnet });
    if (usable.kind !== 'ok') {
      const issues = describeIssues(usable.issues);
      // `toApplicationSpec` already reports a running environment the edit removed or renamed (`unknown-environment`).
      const gone = usable.issues.some((issue) => issue.code === 'unknown-environment');
      options.report(
        gone
          ? `The running environment ${options.environment} is no longer in the manifest, so the edit was ignored${issues ? `: ${issues}` : '.'}`
          : `The edited manifest would not launch and was ignored${issues ? `: ${issues}` : '.'}`,
      );
      return;
    }
    const key = stableJson(usable.manifest);
    if (key === latestKey) return;
    latest = deepFreeze(usable.manifest);
    latestKey = key;
    for (const listener of [...listeners]) {
      try {
        listener(latest);
      } catch (error) {
        options.report(`A manifest change listener failed: ${messageOf(error)}`);
      }
    }
  };

  const schedule = (text: string | null) => {
    if (timer !== undefined) clearTimeout(timer);
    pending = { text };
    timer = setTimeout(settle, debounceMs);
  };

  const apply = (change: ProjectChange) => {
    // The folder holding the manifest was removed (`.builderforce`): the manifest went with it.
    if (!sameProjectPath(change.path, manifestRel)) {
      if (change.deleted && isProjectAncestor(change.path, manifestRel)) {
        seq += 1;
        schedule(null);
      }
      return;
    }
    seq += 1;
    if (change.skipped) {
      cancel();
      options.report('The edited manifest was not sent (too large or outside the project); the last valid manifest stays in use.');
    } else if (change.deleted) schedule(null);
    else if (typeof change.content === 'string') schedule(change.content);
    else if (typeof change.base64 === 'string') {
      cancel();
      options.report('The edited manifest is not UTF-8 text and was ignored.');
    }
  };

  return {
    observe(change) {
      if (disposed || !options.fromFile) return;
      try {
        apply(change);
      } catch (error) {
        options.report(`Following manifest changes failed: ${messageOf(error)}`);
      }
    },
    current: () => latest,
    manifestSeq: () => seq,
    subscribe(listener) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      cancel();
      listeners.clear();
    },
  };
}
