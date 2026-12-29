/** Where containers get their images, their Linux system and their downloads: a host's port, and the launcher's. */
import { CONTAINER_BOOT_FILES, CONTAINER_PATHS, type ContainerEgressRequest, type ResolvedImage } from '../launcher/protocol.js';
import { mapLimit } from '../shared/mapLimit.js';
import type { BootFiles, EgressAnswer, PulledImage } from './protocol.js';

const PARALLEL_LAYERS = 3;

export interface ImageSource {
  /** The virtual machine's files. */
  boot(): Promise<BootFiles>;
  pull(image: string): Promise<PulledImage>;
  /** One `GET` a container makes on port 80; the source decides which hosts it may reach. */
  egress(request: ContainerEgressRequest): Promise<EgressAnswer>;
}

/** The launcher's container API; `request` adds the launch token. */
export function launcherImageSource(request: (path: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<Response>): ImageSource {
  const get = async (path: string, query: Record<string, string>): Promise<Response> => {
    const response = await request(`${path}?${new URLSearchParams(query)}`);
    if (!response.ok) throw new Error(await response.text());
    return response;
  };
  const bytes = async (path: string, query: Record<string, string>) => new Uint8Array(await (await get(path, query)).arrayBuffer());
  let files: Promise<BootFiles> | undefined;
  return {
    boot() {
      if (!files) {
        const loading = Promise.all(CONTAINER_BOOT_FILES.map(async (file) => [file, await bytes(CONTAINER_PATHS.boot, { file })] as const)).then((entries) => Object.fromEntries(entries) as BootFiles);
        files = loading;
        // error-logging: the caller gets the failure; this only lets the next start try again.
        loading.catch(() => (files = undefined));
      }
      return files;
    },
    async pull(image) {
      const { digest, config, layers } = (await (await get(CONTAINER_PATHS.resolve, { ref: image })).json()) as ResolvedImage;
      return { digest, config, layers: await mapLimit(layers, PARALLEL_LAYERS, async (layer) => ({ digest: layer.digest, bytes: await bytes(CONTAINER_PATHS.layer, { ref: image, digest: layer.digest }) })) };
    },
    async egress(body) {
      const response = await request(CONTAINER_PATHS.egress, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: response.status, headers: Object.fromEntries(response.headers), body: new Uint8Array(await response.arrayBuffer()) };
    },
  };
}
