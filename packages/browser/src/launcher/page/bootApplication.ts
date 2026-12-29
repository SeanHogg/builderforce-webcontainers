/**
 * Boot a ready launch plan: the preview runtime in RELAY mode (the relay on the
 * shared loopback origin, one `{key}.localhost` origin per application, database
 * Workers on the host page's origin), the project's files written into it, and
 * the application runtime over every provider — the way Builderforce's browser
 * run target does (`frontend/src/lib/runTarget/browserRunTarget.ts`).
 *
 * The runtime modules come in through {@link BootDeps} (`runtimeDeps.ts` in the
 * page), so this file holds only the wiring and is tested with them mocked.
 */
import type { RuntimeProvider } from '@seanhogg/builderforce-webcontainers-core/app';
import type { FileTree, PackageCdnFactory } from '@seanhogg/builderforce-webcontainers-core';
import type { ApplicationRuntime, ApplicationRuntimeOptions, PhpHostOptions } from '../../app.js';
import type { ImageSource } from '../../containers/imageSource.js';
import type { HostRelay } from '../../app/hostRelay.js';
import type { PreviewOriginOption } from '../../previewOrigin.js';
import type { PreviewRuntime, PreviewRuntimeOptions } from '../../runtimeOptions.js';
import { LAUNCH_PROJECT_ROOT, type LaunchInfo, type ProjectSnapshot } from '../protocol.js';
import { requestPersistentStorage, type StoragePersistence } from '../../shared/storagePersistence.js';
import type { LaunchPlan } from './launchPlan.js';

/** What the providers need of this launch beside the runtime. */
export interface ProviderLaunch {
  info: Pick<LaunchInfo, 'projectId' | 'containers'>;
  /** Where containers get their images, over the launch's token; absent: containers are declined. */
  images?: ImageSource;
}

export interface BootDeps {
  startPreviewRuntime(options: PreviewRuntimeOptions): Promise<PreviewRuntime>;
  previewOriginTemplate(template: string): PreviewOriginOption;
  startApplicationRuntime(spec: Extract<LaunchPlan, { kind: 'ready' }>['spec'], options: ApplicationRuntimeOptions): ApplicationRuntime;
  /** Every provider, over the booted runtime. */
  providers(runtime: PreviewRuntime, launch: ProviderLaunch): RuntimeProvider[];
  /** The ONE PHP options object: given to the runtime and to the `php` provider, so both judge the same PHP. */
  phpOptions: PhpHostOptions;
  /** The host's model relay (`LaunchClient.hostRelay`); used only when the launch says the host supplies one. */
  hostRelay?: HostRelay;
  images?: ImageSource;
  /** The package CDN with `pins` (`name -> range`) laid over the project's ranges (`withPinnedDependencies`); absent: pins are not applied. */
  pinnedCdn?(pins: Record<string, string>): PackageCdnFactory;
  /** Asks the browser to keep durable data; default `requestPersistentStorage`. Injected for tests. */
  requestPersistentStorage?(): Promise<StoragePersistence>;
}

export interface BootedApplication {
  runtime: PreviewRuntime;
  application: ApplicationRuntime;
}

/** Base64 to bytes (the page has `atob`; so does Node ≥ 16). */
export function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Bytes to base64, in slices so a large body cannot overflow the argument limit. */
export function encodeBase64(bytes: Uint8Array): string {
  const SLICE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += SLICE) binary += String.fromCharCode(...bytes.subarray(i, i + SLICE));
  return btoa(binary);
}

/** The snapshot as a flat file tree (text as strings, the rest as bytes). */
export function snapshotTree(snapshot: ProjectSnapshot): FileTree {
  const tree: FileTree = { ...snapshot.files };
  for (const [path, base64] of Object.entries(snapshot.binary)) tree[path] = decodeBase64(base64);
  return tree;
}

/** The runtime's options for this launch. */
export function runtimeOptionsFor(info: LaunchInfo, deps: Pick<BootDeps, 'previewOriginTemplate' | 'phpOptions' | 'pinnedCdn'>): PreviewRuntimeOptions {
  const pins = info.cdnPins ?? {};
  return {
    // The launcher validated these (`manifestEgress.ts`) and allows exactly them in `sw.js`'s egress; the CDN's origins are added by the runtime.
    ...(info.egress && info.egress.length > 0 ? { previewEgress: info.egress } : {}),
    ...(deps.pinnedCdn && Object.keys(pins).length > 0 ? { cdn: deps.pinnedCdn(pins) } : {}),
    relayUrl: info.relayUrl,
    previewOrigin: deps.previewOriginTemplate(info.previewOriginTemplate),
    id: info.projectId,
    root: LAUNCH_PROJECT_ROOT,
    ...(info.page !== undefined ? { page: info.page } : {}),
    node: { workerUrl: info.hostWorkerUrl },
    // Exactly what the launcher's sw.js gate vouches for (nested hosts, e.g. a webview, are in it).
    ...(info.frameAncestors && info.frameAncestors.length > 0 ? { previewFrameAncestors: info.frameAncestors } : {}),
    php: deps.phpOptions,
    ...(info.dotnet.bundleUrl ? { dotnet: { bundleUrl: info.dotnet.bundleUrl } } : {}),
  };
}

/** Boot the runtime, write the files and create the application (not started: the caller starts it and shows progress). */
export async function bootApplication(
  plan: Extract<LaunchPlan, { kind: 'ready' }>,
  info: LaunchInfo,
  snapshot: ProjectSnapshot,
  deps: BootDeps,
): Promise<BootedApplication> {
  const runtime = await deps.startPreviewRuntime(runtimeOptionsFor(info, deps));
  try {
    runtime.writeTree(snapshotTree(snapshot));
    // Durable data (the default; `capabilities.state.durability`) lives in IndexedDB: ask the browser not to evict it.
    if (plan.spec.services.some((service) => service.database?.persistent || service.container?.volumes)) void (deps.requestPersistentStorage ?? requestPersistentStorage)();
    const application = deps.startApplicationRuntime(plan.spec, {
      runtime,
      providers: deps.providers(runtime, { info, images: deps.images }),
      ...(info.aiRelay && deps.hostRelay ? { hostRelay: deps.hostRelay } : {}),
    });
    return { runtime, application };
  } catch (error) {
    runtime.dispose();
    throw error;
  }
}
