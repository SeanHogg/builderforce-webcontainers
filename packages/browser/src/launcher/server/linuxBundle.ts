/** The Linux system containers boot (kernel, root file system, BIOS files, emulator): the package's `image/` directory. */
import { join } from 'node:path';
import { CONTAINER_BOOT_FILES, type ContainerBootFile } from '../protocol.js';
import { findPackageDir, readBundleFile } from './packageBundle.js';

export const LINUX_IMAGE_PACKAGE = '@seanhogg/builderforce-linux-image';

export type LinuxBundleSource = { dir: string } | { dir: null; reason: string };

export async function resolveLinuxBundle(projectDir: string): Promise<LinuxBundleSource> {
  const dir = await findPackageDir(LINUX_IMAGE_PACKAGE, projectDir, 'image/manifest.json');
  return dir ? { dir: join(dir, 'image') } : { dir: null, reason: `${LINUX_IMAGE_PACKAGE} is not installed, or its image was not built.` };
}

export const isBootFile = (name: string | null): name is ContainerBootFile => CONTAINER_BOOT_FILES.some((file) => file === name);

export const readBootFile = async (dir: string, name: ContainerBootFile): Promise<Buffer | null> => (await readBundleFile(dir, name))?.body ?? null;
