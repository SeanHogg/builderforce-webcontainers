import type { ComponentRequest } from './components.js';
import type { ProjectConfig } from './projectConfig.js';
import type { Transformer } from './transformer.js';

/**
 * The {@link ComponentRequest.stripTypes} the dev server and the build both hand
 * to a component compiler: the project's own TS transform (the {@link Transformer}
 * it already applies to `.ts`) with nothing else done to the source. The target is
 * `esnext` so class fields and other syntax survive for the compiler that follows.
 */
export function typeStripper(
  transformer: Transformer,
  config: Pick<ProjectConfig, 'typescript' | 'jsx'>,
  path: string,
): NonNullable<ComponentRequest['stripTypes']> {
  return async (source) =>
    (await transformer.transform(source, {
      loader: 'ts',
      sourcefile: path,
      define: {},
      jsx: config.jsx,
      typescript: { ...config.typescript, target: 'esnext' },
    })).code;
}
