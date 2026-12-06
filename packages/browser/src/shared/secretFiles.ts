/**
 * ONE definition of the files that carry secrets by their name: `.env`, `.env.*`, `.dev.vars`,
 * `.dev.vars.*`, in any letter case. The launcher server ships them even when git ignores them
 * (`launcher/server/projectIgnore.ts`: services read them), so every page-side view that could
 * hand them across an application boundary (`node/linkedAccess.ts`) judges them by this same pattern.
 */
export const ENV_FILE_BASENAME = /^(\.env(\..*)?|\.dev\.vars(\..*)?)$/i;

/** Whether `name` (a basename) is an env file. */
export const isEnvFile = (name: string): boolean => ENV_FILE_BASENAME.test(name);
