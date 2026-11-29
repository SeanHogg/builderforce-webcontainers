/**
 * The `<script setup>` compiler macros as ambient-looking declarations, appended
 * to a component's virtual module. They are `declare function`s in module scope,
 * so they shadow (never conflict with) the globals `vue/macros-global` declares.
 * The type-argument forms return the type; the runtime forms return `any`.
 */
export const VUE_MACROS: ReadonlyArray<readonly [name: string, declaration: string]> = [
  ['defineProps', 'declare function defineProps<T>(): Readonly<T>;\ndeclare function defineProps(props: any): any;'],
  ['defineEmits', 'declare function defineEmits<T>(): T;\ndeclare function defineEmits(emits: any): (...args: any[]) => void;'],
  ['defineExpose', 'declare function defineExpose(exposed?: any): void;'],
  ['defineOptions', 'declare function defineOptions(options: any): void;'],
  ['defineSlots', 'declare function defineSlots<T = any>(): T;'],
  ['defineModel', 'declare function defineModel<T = any>(...args: any[]): { value: T };'],
  ['withDefaults', 'declare function withDefaults<T>(props: T, defaults: any): T;'],
];
