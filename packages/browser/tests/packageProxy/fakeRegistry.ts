import { gzipSync } from 'node:zlib';
import { tar, type FetchLike } from '@seanhogg/builderforce-webcontainers-core';

export const REGISTRY = 'https://registry.test';

export interface FakeVersion {
  /** Files by package-relative path (`package.json` is added when missing). */
  files: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

/** `{ name: { '1.0.0': {...} } }`. The highest version is `latest`. */
export type FakePackages = Record<string, Record<string, FakeVersion>>;

const compare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** An npm registry over `FetchLike`: packuments at `/<name>`, tarballs at `/-/<n>.tgz`. Every request is recorded. */
export function fakeRegistry(packages: FakePackages, options: { failWith?: Error } = {}) {
  const requests: string[] = [];
  const respond = (body: Uint8Array | string, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    arrayBuffer: async () => {
      const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
  });

  const fetch: FetchLike = async (url) => {
    requests.push(url);
    if (options.failWith) throw options.failWith;
    const path = decodeURIComponent(new URL(url).pathname.slice(1));
    const tarball = /^-\/(.+)@(\d[^@]*)\.tgz$/.exec(path);
    if (tarball) {
      const version = packages[tarball[1]!]?.[tarball[2]!];
      if (!version) return respond('not found', 404);
      const files = { 'package.json': JSON.stringify({ name: tarball[1], version: tarball[2] }), ...version.files };
      return respond(gzipSync(tar(Object.fromEntries(Object.entries(files).map(([file, contents]) => [`package/${file}`, contents])))));
    }
    const versions = packages[path];
    if (!versions) return respond('not found', 404);
    const names = Object.keys(versions).sort(compare);
    return respond(
      JSON.stringify({
        name: path,
        'dist-tags': { latest: names[names.length - 1] },
        versions: Object.fromEntries(
          names.map((version) => [
            version,
            {
              name: path,
              version,
              dependencies: versions[version]!.dependencies,
              peerDependencies: versions[version]!.peerDependencies,
              dist: { tarball: `${REGISTRY}/-/${encodeURIComponent(path)}@${version}.tgz` },
            },
          ]),
        ),
      }),
    );
  };

  return { fetch, requests, tarballs: () => requests.filter((url) => url.endsWith('.tgz')) };
}
