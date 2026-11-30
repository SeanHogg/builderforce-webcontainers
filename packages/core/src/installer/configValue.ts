/**
 * What `npm config get <key>` prints, for the keys this runtime owns. One owner
 * for the async `npm config` command (shell/npm.ts) and the synchronous answer
 * (node/syncAnswers.ts), so the two can never disagree.
 */
import { DEFAULT_REGISTRY } from './registry.js';

/** What `npm config get registry` prints by default: the one registry default, slash-terminated as npm prints it. */
export const DEFAULT_CONFIG_REGISTRY = `${DEFAULT_REGISTRY}/`;

export interface ConfigSources {
  env: Record<string, string | undefined>;
  /** The system's configured registry, if any. */
  registry?: string;
}

/** The value of a config key, or undefined for a key this runtime does not answer. */
export function configValue(key: string, sources: ConfigSources): string | undefined {
  if (key !== 'registry') return undefined;
  const registry = sources.env.npm_config_registry ?? sources.registry ?? DEFAULT_CONFIG_REGISTRY;
  return registry.endsWith('/') ? registry : `${registry}/`;
}
