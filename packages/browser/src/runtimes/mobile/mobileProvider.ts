/**
 * The mobile web runtimes (`expo`, `capacitor`) for `startApplicationRuntime`:
 * the WEB target of a mobile app (React Native Web through Expo, Capacitor's web
 * layer), run as a Node service (the Node provider's start is reused as is).
 * A native command (`expo run:android`, `cap run`, `eas build`, `flutter`) is
 * declined with a reason, so the host can send the application to the container
 * target — the browser never invents a native preview.
 */
import type { Acceptance, RuntimeProvider, ServiceSpec } from '@seanhogg/builderforce-webcontainers-core/app';
import { acceptsNodeService, basename, createNodeProvider, simpleCommands, type NodeProviderOptions } from '../../app/nodeProvider.js';
import type { NodeServiceHost } from '../../app/nodeReadiness.js';

export type MobileWebRuntime = 'expo' | 'capacitor';

/** One mobile runtime as data: what it declines, and how its dev server serves the web target. */
export interface MobileWebProfile {
  /** Native-only commands (`program` or `program subcommand`) → the reason. */
  declined: Readonly<Record<string, string>>;
  /** The dev command that takes {@link webArgs}, as `program subcommand`. */
  devCommand?: string;
  /** Args appended to {@link devCommand} when absent, so it serves the web target. */
  webArgs: readonly string[];
  /** Env that keeps the dev server non-interactive in a tab; the service's own env wins. */
  env: Readonly<Record<string, string>>;
}

const EAS_REASON = 'EAS builds run in the cloud, not in the browser runtime.';
const REACT_NATIVE_REASON = 'React Native native builds need a native toolchain, which cannot run in the browser runtime.';

/** Native toolchains neither mobile runtime can host. */
export const NATIVE_TOOLCHAIN_DECLINED: Readonly<Record<string, string>> = {
  'react-native run-android': REACT_NATIVE_REASON,
  'react-native run-ios': REACT_NATIVE_REASON,
  flutter: 'Flutter needs a native toolchain, which cannot run in the browser runtime.',
  eas: EAS_REASON,
  'eas-cli': EAS_REASON,
};

export const MOBILE_WEB_PROFILES: Readonly<Record<MobileWebRuntime, MobileWebProfile>> = {
  expo: {
    declined: {
      ...NATIVE_TOOLCHAIN_DECLINED,
      'expo run:android': 'Native Android builds need the Android SDK, which cannot run in the browser runtime.',
      'expo run:ios': 'Native iOS builds need Xcode, which cannot run in the browser runtime.',
      'expo prebuild': 'Native project generation cannot run in the browser runtime.',
    },
    devCommand: 'expo start',
    webArgs: ['--web'],
    env: { CI: '1', BROWSER: 'none', EXPO_NO_TELEMETRY: '1' },
  },
  capacitor: {
    declined: {
      ...NATIVE_TOOLCHAIN_DECLINED,
      cap: 'Capacitor native commands (cap run/open/sync) need a device toolchain; run the web dev server instead.',
    },
    webArgs: [],
    env: { BROWSER: 'none' },
  },
};

const PACKAGE_RUNNERS = new Set(['npx', 'bunx']);

/** A command as `program subcommand …`, the package runner and its own options (`npx --yes`) dropped. */
function invocation(words: readonly string[]): string[] {
  let at = 0;
  if (PACKAGE_RUNNERS.has(basename(words[0] ?? ''))) {
    at = 1;
    while (words[at]?.startsWith('-')) at++;
  }
  const [program, ...rest] = words.slice(at);
  return program === undefined ? [] : [basename(program), ...rest];
}

const runs = (words: readonly string[], command: string): boolean => command.split(' ').every((word, index) => words[index] === word);

export function acceptsMobileWebService(runtime: MobileWebRuntime, service: ServiceSpec): Acceptance {
  const node = acceptsNodeService(service);
  if (!node.ok) return node;
  const declined = MOBILE_WEB_PROFILES[runtime].declined;
  for (const words of simpleCommands(service.command ?? '', service.args ?? []).map(invocation)) {
    const [program, subcommand] = words;
    if (!program) continue;
    const command = subcommand ? program + ' ' + subcommand : program;
    const reason = Object.hasOwn(declined, program) ? declined[program] : Object.hasOwn(declined, command) ? declined[command] : undefined;
    if (reason) return { ok: false, reason: `Service "${service.id}": ${reason}` };
  }
  return { ok: true };
}

/**
 * The service as its web target runs: the profile's web args on a direct dev
 * command. A shell line or a package script (`npm run web`) is left as written.
 */
export function mobileWebService(runtime: MobileWebRuntime, service: ServiceSpec): ServiceSpec {
  const { devCommand, webArgs } = MOBILE_WEB_PROFILES[runtime];
  const args = service.args ?? [];
  if (!devCommand || !runs(invocation([service.command ?? '', ...args]), devCommand)) return service;
  const missing = webArgs.filter((arg) => !args.includes(arg));
  return missing.length === 0 ? service : { ...service, args: [...args, ...missing] };
}

/** `host` is the runtime (`startPreviewRuntime()`'s, or a `ProcessHost` adapted). */
export function createMobileWebProvider(host: NodeServiceHost, runtime: MobileWebRuntime, options: NodeProviderOptions = {}): RuntimeProvider {
  const { start } = createNodeProvider(host, options);
  return {
    id: runtime,
    accepts: (service) => acceptsMobileWebService(runtime, service),
    start: (service, context) => start(mobileWebService(runtime, service), { ...context, env: { ...MOBILE_WEB_PROFILES[runtime].env, ...context.env } }),
  };
}
