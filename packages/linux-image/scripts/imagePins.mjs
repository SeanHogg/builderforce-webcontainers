/** What the image is built from. Change a version and its checksum together. */
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
export const IMAGE_DIR = fileURLToPath(new URL('../image', import.meta.url));

/** Prebuilt Alpine packages. Alpine deletes a version when a newer one replaces it, so a 404 means these need updating. */
export const ALPINE = {
  branch: 'v3.23',
  arch: 'x86',
  packages: [
    {
      name: 'linux-virt',
      version: '6.18.71-r0',
      sha256: 'd37d6563bb96dd03ae0228b179e2b1fc0a8bdc14ecd4424a0d2e0c574df2306c',
      origin: 'linux-lts',
      buildFilesCommit: '58ecc27a083ca0d6a1ee0cef234bc965f56dbb9a',
      sources: [
        { url: 'https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-6.18.tar.xz', sha256: '9106a4605da9e31ff17659d958782b815f9591ab308d03b0ee21aad6c7dced4b' },
        { url: 'https://cdn.kernel.org/pub/linux/kernel/v6.x/patch-6.18.71.xz', sha256: '60e6e4de75f61a06a1d41f095af1b250527e9648332f6b68134c1479905329a4' },
      ],
    },
    {
      name: 'busybox-static',
      version: '1.37.0-r34',
      sha256: 'c2e3ba4055b234aa52665efb19a4c5fdae6c639fa9a61d6d6b25a44279cefeeb',
      origin: 'busybox',
      buildFilesCommit: 'f6af83adcb64af9bf1f0cdb7f6955f17775e38d1',
      sources: [{ url: 'https://busybox.net/downloads/busybox-1.37.0.tar.bz2', sha256: '3311dff32e746499f4df0d5df04d7eb396382d7e108bb9250e7b519b837043a4' }],
    },
  ],
};

/** The kernel modules the guest loads; the builder adds the modules these depend on. */
export const KERNEL_MODULES = ['9p', '9pnet_virtio', 'virtio_net'];

const V86_COMMIT = 'd7a5364d4c760cd9f758a3b5fe6654180f3c1e80';
const V86_BIOS_URL = `https://raw.githubusercontent.com/copy/v86/${V86_COMMIT}/bios/`;
/** The BIOS files from the v86 repository (its npm package has none), and the licence texts of what the image contains. */
export const PINNED_DOWNLOADS = [
  { url: `${V86_BIOS_URL}seabios.bin`, to: 'seabios.bin', sha256: 'abbce549d75a0cfe9c2b920002c03a08ffa4de3a9cb76b8cd7704d29700b489b' },
  { url: `${V86_BIOS_URL}vgabios.bin`, to: 'vgabios.bin', sha256: '0294200cc57bea6bcf6e5592394952561598205d726b70173c2d55c503fdaa30' },
  { url: `${V86_BIOS_URL}COPYING.LESSER`, to: 'legal/BIOS-COPYING.LESSER', sha256: 'a853c2ffec17057872340eee242ae4d96cbf2b520ae27d903e1b2fef1a5f9d1c' },
  {
    url: 'https://raw.githubusercontent.com/spdx/license-list-data/v3.27.0/text/GPL-2.0-only.txt',
    to: 'legal/GPL-2.0-only.txt',
    sha256: 'aaf135472f81c5b4a0dca9367e5bb5e9750032b5bebe5442b36e4c0a47430df3',
  },
];

/** The files the emulator loads; `manifest.json` lists each one's size and SHA-256. */
export const BOOT_FILES = ['vmlinuz', 'initramfs.gz', 'seabios.bin', 'vgabios.bin', 'v86.wasm'];
export const LEGAL_FILES = ['legal/BIOS-COPYING.LESSER', 'legal/GPL-2.0-only.txt', 'legal/v86-LICENSE', 'legal/packages.json'];

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
