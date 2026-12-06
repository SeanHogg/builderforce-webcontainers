/**
 * Who reads each folder of the files plan (filesPlan.ts): the services of the launch the page will plan from the
 * same manifest, through the same `planLaunch` (so the environment, disabled services and declined ones are the page's own),
 * each with its folders from `serviceFoldersOf` (its `root` and declared `reads`) plus the local packages those link
 * (`expandLinkedRoots`, as the read itself expands them). A service at the project root can open any file, so it reads every folder.
 * When the manifest does not make a ready plan the plan still goes out, with nobody named.
 */
import type { LauncherLabels } from '../labels.js';
import type { LaunchInfo } from '../protocol.js';
import { planLaunch, serviceFoldersOf } from '../page/launchPlan.js';
import { bareContext, skippedDirectoriesOf, type PlanContext } from './filesPlan.js';
import { expandLinkedRoots } from './linkedRoots.js';
import type { ProjectIgnore } from './projectIgnore.js';

export interface PlanContextInput {
  /** The project's real path. */
  root: string;
  /** The launch the page will plan from (`buildLaunchInfo`). */
  launchInfo(): Promise<LaunchInfo>;
  labels: LauncherLabels;
  excluded: ReadonlySet<string>;
  ignore: ProjectIgnore;
  /** The plan could not name its readers (the manifest or a package could not be read): reported, and the plan goes out without them. */
  onWarning(message: string): void;
}

/** The top-level folder of a project folder path (`packages/x` → `packages`). */
const topOf = (folder: string): string => folder.split('/')[0]!;

export async function planContextFor(input: PlanContextInput): Promise<PlanContext> {
  const bare = { ...bareContext(input.root), skipped: skippedDirectoriesOf(input.excluded) };
  try {
    const plan = planLaunch(await input.launchInfo(), input.labels);
    if (plan.kind !== 'ready') return bare;
    const readers: { id: string; all: boolean; tops: Set<string> }[] = [];
    // One service at a time: they share the project's ignore rules, which load on demand.
    for (const { id, folders } of serviceFoldersOf(plan.spec)) {
      const linked = await expandLinkedRoots(input.root, folders, { excluded: input.excluded, ignore: input.ignore });
      // No folder of its own: at the project root, it can open anything.
      readers.push({ id, all: folders.length === 0, tops: new Set(linked.map(topOf)) });
    }
    return {
      ...bare,
      usedBy: (folder) => readers.filter((reader) => reader.all || folder === '' || reader.tops.has(folder)).map((reader) => reader.id),
    };
  } catch (error) {
    input.onWarning(`The files plan could not name which services read each folder: ${error instanceof Error ? error.message : String(error)}`);
    return bare;
  }
}
