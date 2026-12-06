/**
 * Who reads each folder of the files plan (filesPlan.ts), and the order the read takes: both from ONE expansion of the
 * folders a files request names. The services of the launch the page will plan from the same manifest, through the same
 * `planLaunch` (so the environment, disabled services and declined ones are the page's own), each with its folders from
 * `serviceFoldersOf` (its `root` and declared `reads`; a database reads none) plus the local packages those link
 * (`expandLinkedRoots`, as the read itself expands them). A service at the project root can open any file, so it reads every
 * folder. When the manifest does not make a ready plan the plan still goes out, with nobody named.
 *
 * Each folder is expanded once per request ({@link createRootExpander}): the read order and each service's folders are both
 * built from those chains, so a linked package is looked for once however many services link it.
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
  /** The project directory as the user gave it: what the plan says the project is (default: `root`). */
  projectDir?: string;
  /** The launch the page will plan from (`buildLaunchInfo`); called once per request. */
  launchInfo(): Promise<LaunchInfo>;
  labels: LauncherLabels;
  excluded: ReadonlySet<string>;
  ignore: ProjectIgnore;
  /** The plan could not name its readers, or a linked package could not be followed (the manifest or a package could not be read): reported; the plan goes out regardless. */
  onWarning(message: string): void;
}

/** The top-level folder of a project folder path (`packages/x` → `packages`). */
const topOf = (folder: string): string => folder.split('/')[0]!;

/** A root and, after it, the packages it links; each folder expanded once, however many times it is asked for. */
function createRootExpander(input: PlanContextInput): (folders: readonly string[]) => Promise<string[]> {
  const chains = new Map<string, Promise<string[]>>();
  const chainOf = (folder: string): Promise<string[]> => {
    let chain = chains.get(folder);
    if (!chain) {
      chain = expandLinkedRoots(input.root, [folder], { excluded: input.excluded, ignore: input.ignore, onWarning: input.onWarning });
      chains.set(folder, chain);
    }
    return chain;
  };
  return async (folders) => {
    const all = new Set<string>();
    for (const folder of folders) for (const root of await chainOf(folder)) all.add(root);
    return [...all];
  };
}

/** The folders a files request reads, in read order (`roots`: `first` with each one's linked packages after it), and who reads each. */
export async function filesRequestFor(input: PlanContextInput, first: readonly string[]): Promise<{ roots: string[]; plan: PlanContext }> {
  const expand = createRootExpander(input);
  const roots = await expand(first);
  const bare = { ...bareContext(input.projectDir ?? input.root), skipped: skippedDirectoriesOf(input.excluded) };
  try {
    const plan = planLaunch(await input.launchInfo(), input.labels);
    if (plan.kind !== 'ready') return { roots, plan: bare };
    const readers: { id: string; all: boolean; tops: Set<string> }[] = [];
    // One service at a time: they share the project's ignore rules, which load on demand.
    for (const { id, folders } of serviceFoldersOf(plan.spec)) {
      const linked = await expand(folders);
      // No folder of its own: at the project root, it can open anything.
      readers.push({ id, all: folders.length === 0, tops: new Set(linked.map(topOf)) });
    }
    return {
      roots,
      plan: { ...bare, usedBy: (folder) => readers.filter((reader) => reader.all || folder === '' || reader.tops.has(folder)).map((reader) => reader.id) },
    };
  } catch (error) {
    input.onWarning(`The files plan could not name which services read each folder: ${error instanceof Error ? error.message : String(error)}`);
    return { roots, plan: bare };
  }
}

/** The plan context alone (who reads each folder), for a request that names no folders of its own. */
export async function planContextFor(input: PlanContextInput): Promise<PlanContext> {
  return (await filesRequestFor(input, [])).plan;
}
