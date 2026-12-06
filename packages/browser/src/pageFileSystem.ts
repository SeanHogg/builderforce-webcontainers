/**
 * The page's file system: the one store every process mirrors and every install writes into. It holds every installed
 * package's text, so text is kept as UTF-8 bytes, off the JS heap (core vfs/textBytes.ts); reads return the strings.
 */
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';

export function createPageFileSystem(): VirtualFileSystem {
  return new VirtualFileSystem({ textAsBytes: true });
}
