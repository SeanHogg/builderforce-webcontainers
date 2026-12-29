/** The project files a Dockerfile's `COPY` may read: what `.dockerignore` leaves, and never a secret file. */
import type { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { globToRegExp } from '@seanhogg/builderforce-webcontainers-core/containers';
import { isEnvFile } from '../shared/secretFiles.js';

const IGNORE_FILE = '.dockerignore';
const NEVER_INCLUDED: ReadonlySet<string> = new Set(['.git', '.bfwc']);

interface IgnoreRule {
  pattern: RegExp;
  ignored: boolean;
}

function ignoreRules(text: string): IgnoreRule[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => {
      const ignored = !line.startsWith('!');
      const glob = (ignored ? line : line.slice(1)).replace(/^\.?\//, '').replace(/\/+$/, '');
      return { ignored, pattern: globToRegExp(glob) };
    });
}

/** The last rule that names the path or a directory above it decides, as in Docker. */
function isIgnored(path: string, rules: readonly IgnoreRule[]): boolean {
  const segments = path.split('/');
  const prefixes = segments.map((_, index) => segments.slice(0, index + 1).join('/'));
  return rules.reduce((ignored, rule) => (prefixes.some((prefix) => rule.pattern.test(prefix)) ? rule.ignored : ignored), false);
}

export type ContextFiles = Pick<VirtualFileSystem, 'list' | 'readFile' | 'readText'>;

/** Files below `directory` (absolute) by path relative to it. */
export function buildContext(fs: ContextFiles, directory: string): Record<string, Uint8Array> {
  const base = directory === '/' ? '/' : `${directory.replace(/\/+$/, '')}/`;
  const rules = ignoreRules(fs.readText(`${base}${IGNORE_FILE}`) ?? '');
  const encoder = new TextEncoder();
  const files: Record<string, Uint8Array> = {};
  for (const path of fs.list()) {
    if (!path.startsWith(base)) continue;
    const relative = path.slice(base.length);
    const segments = relative.split('/');
    if (segments.some((segment) => NEVER_INCLUDED.has(segment) || isEnvFile(segment)) || isIgnored(relative, rules)) continue;
    const content = fs.readFile(path);
    if (content !== undefined) files[relative] = typeof content === 'string' ? encoder.encode(content) : content;
  }
  return files;
}
