/**
 * A runtime's services as the environment view reads them (`projectEnvironment`'s `ServiceStateInput`): the ONE
 * mapping from `ServiceSnapshot`, so the launcher page and any host that projects a running application agree.
 */
import type { ServiceStateInput } from '@seanhogg/builderforce-webcontainers-core/app/view';
import type { ServiceSnapshot } from './types.js';

export function serviceStateOf(snapshot: ServiceSnapshot): ServiceStateInput {
  const { error } = snapshot;
  return {
    id: snapshot.id,
    state: snapshot.state,
    restarts: snapshot.restarts,
    runtime: snapshot.runtime,
    ...(snapshot.port !== undefined ? { port: snapshot.port } : {}),
    ...(snapshot.url !== undefined ? { url: snapshot.url } : {}),
    ...(snapshot.exitCode !== undefined ? { exitCode: snapshot.exitCode } : {}),
    ...(snapshot.resources ? { resources: snapshot.resources } : {}),
    ...(error ? { lastError: { phase: error.phase, message: error.message, willRestart: error.willRestart, ...(error.exitCode !== undefined ? { exitCode: error.exitCode } : {}) } } : {}),
  };
}
