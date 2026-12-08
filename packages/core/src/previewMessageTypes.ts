/**
 * The message types and per-page limits of the preview's error and console reports. A leaf module (it imports
 * nothing), so the error bridge (`html.ts`) and the diagnostics script (`previewDiagnostics.ts`) share them
 * without importing each other.
 */
export const ERROR_MESSAGE_TYPE = 'bfwc:error';
export const CONSOLE_MESSAGE_TYPE = 'bfwc:console';
/** Console messages forwarded per page load; past this the bridge goes quiet (a log loop must not flood the host). */
export const CONSOLE_MESSAGE_LIMIT = 1000;
/** Error messages forwarded per page load, counted apart from console output; an error loop must not flood the host either. */
export const ERROR_MESSAGE_LIMIT = 100;
