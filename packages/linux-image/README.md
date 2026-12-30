# @seanhogg/builderforce-linux-image

A small 32-bit Linux system for [v86](https://github.com/copy/v86), the PC emulator that runs in a browser tab.
[BuilderForce Runtime](https://github.com/SeanHogg/builderforce-webcontainers#containers) starts each container from it.

| File | What it is |
|---|---|
| `image/vmlinuz` | Alpine's `linux-virt` kernel |
| `image/initramfs.gz` | BusyBox, the network and file-share modules, and the two scripts in `guest/` that run a container |
| `image/seabios.bin`, `image/vgabios.bin`, `image/v86.wasm` | The BIOS files and the emulator's core |
| `image/manifest.json` | Each file's size and SHA-256 |
| `image/legal/` | Licence texts, and the exact Alpine packages with their source addresses |

## Build

`pnpm build:image` needs only Node, not Docker or a compiler. It downloads pinned Alpine packages and BIOS files and
checks each against a pinned SHA-256 (`scripts/imagePins.mjs`). `image/` is not in git. `pnpm check:image` checks a
finished build, and publishing runs it first. `pnpm test:boot` starts the image in Node and runs a small container in it.

## Licences and source

The scripts are MIT (`LICENSE`). Linux and BusyBox are GPL-2.0, the BIOS files are LGPL and v86 is BSD-2-Clause.
If you use our scripts, attribution is required; if you build on their ideas, please credit them.
[NOTICE.md](./NOTICE.md) has the wording.

Each release on GitHub carries the matching source files. `node scripts/build-image.mjs --sources` downloads the same
files to `sources/`. This option needs Git. It archives only each package’s build directory from the pinned
commit of Alpine’s GitHub mirror. The Linux sources, patch and BusyBox tarball must match their pinned SHA-256.
