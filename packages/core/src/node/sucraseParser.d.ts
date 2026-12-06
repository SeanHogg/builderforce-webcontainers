/**
 * Types for the two sucrase parser modules syncTransform.ts imports by path. Sucrase ships their types under `dist/types`, beside
 * the JavaScript rather than with it, so the paths are mapped to those declarations here.
 */
declare module 'sucrase/dist/parser/index.js' {
  export { parse, File } from 'sucrase/dist/types/parser/index';
}

declare module 'sucrase/dist/parser/tokenizer/index.js' {
  export { IdentifierRole, Token } from 'sucrase/dist/types/parser/tokenizer/index';
}
