/**
 * The services list's order and the finished-task rule live in core's environment view (`orderServices`,
 * `isFinishedTask`): ONE implementation for every surface. Kept as a re-export so a deep import of this path still works.
 */
// This re-export exists only for tests/launcher/servicesOrder.test.ts, which imports from this path.
export { orderServices, isFinishedTask } from '@seanhogg/builderforce-webcontainers-core/app/view';
export type { Orderable } from '@seanhogg/builderforce-webcontainers-core/app/view';
