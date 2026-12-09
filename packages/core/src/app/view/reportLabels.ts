/**
 * The words of an environment report. Core holds none: the surface passes them in (the launcher's are fixed English on
 * purpose, since a report is read by whoever debugs the launch, whatever language the page speaks). `{name}` marks
 * a value filled in by `fillTemplate`.
 */
export interface EnvironmentReportLabels {
  /** Heading of the application's own section. */
  environmentTitle: string;
  /** Field names of that section: `Name: shop`. */
  name: string;
  environment: string;
  production: string;
  yes: string;
  no: string;
  /** A name or tier that is not known. */
  unknown: string;
  /** An environment, or a section, with nothing in it. */
  none: string;
  /** `Services ({count})`. */
  servicesTitle: string;
  /** Field names of a service's line: `- web runtime=node state=running`. */
  fields: { runtime: string; state: string; port: string; restarts: string; exit: string; url: string };
  /** `failure ({phase}{exit}{restart}): {message}`. */
  failure: string;
  /** `, exit {code}`. */
  failureExit: string;
  /** `, will restart`. */
  failureWillRestart: string;
  /** `Issues and declines ({count})`. */
  issuesTitle: string;
  /** The tag of a declined issue. */
  issueDeclined: string;
  /** The tag of a skipped file: `skipped {severity}`. */
  issueSkipped: string;
  /** `… {count} more not listed`. */
  issuesMore: string;
  /** `Errors ({count})`. */
  errorsTitle: string;
  /** `[{phase}] {serviceId}: {message}`. */
  errorLine: string;
  /** `Logs ({count} lines)`. */
  logsTitle: string;
  /** `Logs ({shown} of {total} lines; {omitted} earlier lines not included)`. */
  logsTitleCut: string;
  /** `Logs ({count} lines, {dropped} earlier lines dropped)`. */
  logsTitleDropped: string;
  /** Marks a line the runtime wrote about a service rather than the service itself. */
  logRuntimeMark: string;
  /** A logs section with no lines. */
  noOutput: string;
}

/** `template` with each `{key}` replaced by its value; a key with no value stays as written. */
export function fillTemplate(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (Object.hasOwn(values, key) ? String(values[key]) : whole));
}
