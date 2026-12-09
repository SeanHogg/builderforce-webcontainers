/**
 * The page's wiring for manifest changes: the manifest watch (`manifestWatch.ts`), the tap on the ONE change stream
 * that feeds it (`liveSync.ts` `observed`), the re-read that closes the window before the stream opened, and the
 * watch's disposal on `pagehide`. Only a launch with plugins and a manifest FILE follows anything: otherwise nothing is
 * created, `context.manifest` stays the static value and `onManifestChange` is a no-op (the plugin host's no-feed path).
 */
import type { AppManifest } from '@seanhogg/builderforce-webcontainers-core/manifest';
import { messageOf } from '../../app/asyncHelpers.js';
import { sameProjectPath } from '../../shared/projectPath.js';
import type { LauncherReport, LaunchInfo, ProjectChange } from '../protocol.js';
import type { LaunchClient } from './launchConfig.js';
import { createManifestWatch, type ManifestWatch } from './manifestWatch.js';

export interface ManifestFollowDeps {
  client: Pick<LaunchClient, 'launch'>;
  report(entry: LauncherReport): void;
  /** `window`-like: told when the page goes away. */
  page: { addEventListener(type: 'pagehide', listener: () => void): void };
  /** The RUNNING environment (`plan.header.environment ?? defaultEnvironment(plan.manifest)`, resolved once at startup): every edit is judged against it. */
  environment: string;
}

export interface ManifestFollow {
  watch: ManifestWatch;
  /** The tap for `followLiveSync`'s `observed`. */
  observed(change: ProjectChange): void;
  /** Read `launch.json` once more (the stream is open) and observe the manifest it carries; a failure is reported. */
  reread(): Promise<void>;
}

export function followManifest(info: LaunchInfo, manifest: AppManifest, deps: ManifestFollowDeps): ManifestFollow | undefined {
  if (!info.plugins || info.plugins.length === 0 || info.manifestSource === 'override') return undefined;
  const say = (text: string) => deps.report({ kind: 'diagnostics', subject: 'manifest', text });
  const watch = createManifestWatch({
    initial: manifest,
    environment: deps.environment,
    projectId: info.projectId,
    dotnet: info.dotnet,
    manifestRel: info.manifestRel,
    fromFile: true,
    report: say,
  });
  deps.page.addEventListener('pagehide', () => watch.dispose());
  return {
    watch,
    observed: (change) => watch.observe(change),
    async reread() {
      const before = watch.manifestSeq();
      try {
        const fresh = await deps.client.launch();
        // A change streamed while `launch.json` was read is newer than this answer.
        if (watch.manifestSeq() !== before) return;
        if (!sameProjectPath(fresh.manifestRel, info.manifestRel)) {
          say(`The manifest is now at ${fresh.manifestRel}, not ${info.manifestRel}; the change was not followed.`);
          return;
        }
        // Null text is a deletion only when the file is simply gone; an unreadable or out-of-project manifest is reported as what it is.
        if (fresh.manifestOutside) return say('The manifest now resolves outside the project and is not read; the last valid manifest stays in use.');
        if (fresh.manifestUnreadable !== undefined) return say(`The manifest can no longer be read (${fresh.manifestUnreadable}); the last valid manifest stays in use.`);
        watch.observe(fresh.manifestText === null ? { path: info.manifestRel, deleted: true } : { path: info.manifestRel, content: fresh.manifestText });
      } catch (error) {
        say(`Re-reading the manifest after the change stream opened failed: ${messageOf(error)}`);
      }
    },
  };
}
