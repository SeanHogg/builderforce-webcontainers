/**
 * The merged log view's filter: ONE framework-free function over the lines `ApplicationRuntime.logs()` yields
 * (`serviceId`, `source`, `text`), so the launcher page and a web frontend filter identically.
 */

/** The fields the filter reads; a `ServiceLogEntry` (and anything wider) satisfies it. */
export interface FilterableLogLine {
  serviceId: string;
  source: string;
  text: string;
}

export interface LogFilter {
  /** Only this service's lines; `null`, `undefined` or `''` is every service. */
  service?: string | null;
  /** Only lines from this source (`'output'`, `'runtime'`, …); `null`, `undefined` or `''` is every source. */
  source?: string | null;
  /** Case-insensitive substring of the line's text; blank is no search. */
  text?: string | null;
}

export interface LogFilterFacets {
  /** Distinct service ids, in the order first seen. */
  services: string[];
  /** Distinct sources, in the order first seen. */
  sources: string[];
}

/** The lines matching every given criterion, in their original order. No criteria returns `lines` itself. */
export function filterLogLines<T extends FilterableLogLine>(lines: readonly T[], filter: LogFilter = {}): readonly T[] {
  const service = filter.service || undefined;
  const source = filter.source || undefined;
  const needle = filter.text?.trim().toLowerCase() || undefined;
  if (service === undefined && source === undefined && needle === undefined) return lines;
  return lines.filter(
    (line) =>
      (service === undefined || line.serviceId === service) &&
      (source === undefined || line.source === source) &&
      (needle === undefined || line.text.toLowerCase().includes(needle)),
  );
}

/** The services and sources present in `lines`, for building the filter controls. */
export function logFilterFacets(lines: readonly FilterableLogLine[]): LogFilterFacets {
  const services = new Set<string>();
  const sources = new Set<string>();
  for (const line of lines) {
    services.add(line.serviceId);
    sources.add(line.source);
  }
  return { services: [...services], sources: [...sources] };
}
