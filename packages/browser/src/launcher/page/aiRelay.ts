/**
 * The launcher page's {@link HostRelay} (contract §6): `forwardAi` posts the
 * gateway's request to the launcher's token-gated `/__bf/ai` and yields the
 * answer as it arrives. The host callback behind that route attaches the
 * signed-in session; nothing here ever holds or returns a model credential.
 */
import { bodyChunks, connectionSecretsUnfilled, type AiForwardRequest, type HostRelay, type PlatformFetchRequest, type PlatformFetchResponse, type SourceFetchRequest, type SourceFetchResponse } from '../../app/hostRelay.js';
import { LAUNCH_PATHS, LAUNCH_TOKEN_HEADER, type AiRelayEnvelope } from '../protocol.js';
import { encodeBase64 } from './bootApplication.js';

/**
 * `sourceRelay: false` (the launch says the host has no live-source handler) leaves `fetchSource` off the relay, so a live
 * source reads as unavailable instead of failing on a 404. Default: present.
 */
export function launcherHostRelay(token: string, fetchImpl: typeof fetch = (input, init) => fetch(input, init), options: { sourceRelay?: boolean; platformRelay?: boolean } = {}): HostRelay {
  async function* forwardAi(request: AiForwardRequest): AsyncGenerator<Uint8Array> {
    const envelope: AiRelayEnvelope = {
      resourceId: request.resourceId,
      ...(request.models ? { models: [...request.models] } : {}),
      stream: request.stream,
      body: encodeBase64(request.body),
    };
    const response = await fetchImpl(LAUNCH_PATHS.ai, {
      method: 'POST',
      headers: { [LAUNCH_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify(envelope),
    });
    if (!response.ok) throw new Error(`AI relay answered ${response.status}`);
    if (!response.body) return;
    yield* bodyChunks(response.body);
  }
  /** Same channel as `forwardAi`: the token-gated `/__bf` API; the host's handler (404 when it has none) does the network read. */
  async function fetchSource(request: SourceFetchRequest): Promise<SourceFetchResponse> {
    const response = await fetchImpl(LAUNCH_PATHS.source, {
      method: 'POST',
      headers: { [LAUNCH_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (!response.ok) throw new Error(`Source relay answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    return (await response.json()) as SourceFetchResponse;
  }
  /** Same channel: the host's handler (404 when it has none) calls the platform API with the signed-in session. */
  async function platformFetch(request: PlatformFetchRequest): Promise<PlatformFetchResponse> {
    const response = await fetchImpl(LAUNCH_PATHS.platform, {
      method: 'POST',
      headers: { [LAUNCH_TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (!response.ok) throw new Error(`Platform relay answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    return (await response.json()) as PlatformFetchResponse;
  }
  return {
    forwardAi,
    connectionSecrets: connectionSecretsUnfilled,
    ...(options.sourceRelay === false ? {} : { fetchSource }),
    // Unlike the source read, a host with no platform handler is the default: the relay has none unless the launch says so.
    ...(options.platformRelay === true ? { platformFetch } : {}),
  };
}
