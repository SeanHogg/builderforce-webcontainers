/** Puts a root file system into a booted machine and starts a program in it; shared by a running container and a build. */
import { mountTable, resolveInRootfs, rootfsArchive, rootfsBytes, type RootFs } from '@seanhogg/builderforce-webcontainers-core/containers';
import { GUEST_ADDRESS, HOST_ADDRESS } from './guestNetwork.js';
import type { Machine } from './machine.js';

/** What the kernel and the guest's own tools need beside the files, measured on the pinned image. */
const SYSTEM_MB = 56;
const MEMORY_STEP_MB = 64;
const MB = 1024 * 1024;

/** Why `rootfs` does not fit in `memoryMb`, with a value that would do; undefined when it fits. */
export function memoryProblem(rootfs: RootFs, memoryMb: number): string | undefined {
  const files = Math.ceil(rootfsBytes(rootfs) / MB);
  if (files + SYSTEM_MB <= memoryMb) return undefined;
  const suggested = Math.ceil((files * 1.25 + SYSTEM_MB) / MEMORY_STEP_MB) * MEMORY_STEP_MB;
  return `The image unpacks to ${files} MB, which does not fit in ${memoryMb} MB with the Linux system. Set "limits": { "memoryMb": ${suggested} } or more.`;
}

const APK_REPOSITORIES = 'etc/apk/repositories';

/**
 * Package managers download over plain http: that reaches the page's download relay, which fetches it with https, and each
 * checks its packages' signatures itself. Alpine lists its mirrors as https, which a container cannot speak.
 */
function withPackageDownloads(rootfs: RootFs): RootFs {
  const mirrors = rootfs.get(APK_REPOSITORIES);
  if (mirrors?.type !== 'file') return rootfs;
  const plain = new TextDecoder().decode(mirrors.data).replaceAll('https://dl-cdn.alpinelinux.org/', 'http://dl-cdn.alpinelinux.org/');
  return new Map(rootfs).set(APK_REPOSITORIES, { ...mirrors, data: new TextEncoder().encode(plain) });
}

export interface GuestProgram {
  name: string;
  rootfs: RootFs;
  /** The start script (`guestScript`). */
  script: string;
  hostNames?: readonly string[];
  mounts?: Readonly<Record<string, string>>;
  volumes?: Readonly<Record<string, Uint8Array>>;
}

export async function startProgram(machine: Machine, { name, rootfs, script, hostNames = [], mounts = {}, volumes = {} }: GuestProgram): Promise<void> {
  // The guest mounts from outside the container's root, where an image's absolute link (`/var/run`) would lead out of it.
  const targets = Object.fromEntries(Object.entries(mounts).map(([volume, path]) => [volume, `/${resolveInRootfs(rootfs, path)}`]));
  const files: Record<string, string | Uint8Array> = {
    'rootfs.tar': rootfsArchive(withPackageDownloads(rootfs)),
    'start.sh': script,
    mounts: mountTable(targets),
    hosts: `127.0.0.1 localhost\n${GUEST_ADDRESS} ${name}\n${HOST_ADDRESS} ${['host.containers.internal', ...hostNames].join(' ')}\n`,
    'resolv.conf': `nameserver ${HOST_ADDRESS}\n`,
    hostname: `${name}\n`,
    ...Object.fromEntries(Object.entries(volumes).map(([volume, archive]) => [`volume-${volume}.tar`, archive])),
  };
  await Promise.all(Object.entries(files).map(([file, content]) => machine.writeFile(file, content)));
  const started = machine.next('started');
  machine.send('start');
  await started;
}
