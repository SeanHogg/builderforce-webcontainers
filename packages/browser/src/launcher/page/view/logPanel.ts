/**
 * The log viewer: ONE merged view across every service, from a bounded {@link LogBuffer}, filtered by service,
 * source and a text search through core's `filterLogLines`. Repaints at most once a frame, however fast lines arrive.
 */
import { filterLogLines, logFilterFacets } from '@seanhogg/builderforce-webcontainers-core/app/view';
import { formatLabel, type LauncherLabels } from '../../labels.js';
import { LogBuffer, type LogLine } from '../logBuffer.js';
import { el, replaceChildren } from './dom.js';

const ALL = '';

/** `tools` sit beside the filters in the panel's head (the page's "Copy diagnostics"). */
export function createLogPanel(labels: LauncherLabels, tools: readonly Node[] = []) {
  const buffer = new LogBuffer();
  const service = el('select', { className: 'bf-select', attrs: { 'aria-label': labels.logsServiceLabel } });
  const source = el('select', { className: 'bf-select', attrs: { 'aria-label': labels.logsSourceLabel } });
  const search = el('input', { className: 'bf-input', attrs: { type: 'search', 'aria-label': labels.logsSearch, placeholder: labels.logsSearch, autocomplete: 'off' } });
  const dropped = el('p', { className: 'bf-note' });
  /** A polite live region: the filter hiding every line is announced, line output never is. */
  const noMatch = el('p', { className: 'bf-note', attrs: { role: 'status', 'aria-live': 'polite' } });
  const output = el('pre', { className: 'bf-log', attrs: { tabindex: '0' } });
  const root = el('section', { className: 'bf-panel bf-logs', attrs: { 'aria-label': labels.logs } }, [
    el('div', { className: 'bf-panel-head' }, [el('h2', { text: labels.logs }), el('div', { className: 'bf-panel-tools' }, [service, source, search, ...tools])]),
    dropped,
    noMatch,
    output,
  ]);
  let serviceIds: string[] = [];
  let sourceIds: string[] = [];
  let scheduled = false;

  const sourceText = (id: string) => (id === 'output' ? labels.logsSourceOutput : id === 'runtime' ? labels.logsSourceRuntime : id);

  /** The source select lists the sources seen so far (core's facets); it follows the buffer, keeping the choice. */
  function syncSources(lines: readonly LogLine[]): void {
    const seen = logFilterFacets(lines).sources;
    if (seen.length === sourceIds.length && seen.every((id, i) => id === sourceIds[i])) return;
    const current = source.value;
    sourceIds = seen;
    replaceChildren(source, [el('option', { attrs: { value: ALL }, text: labels.logsAllSources }), ...sourceIds.map((id) => el('option', { attrs: { value: id }, text: sourceText(id) }))]);
    source.value = sourceIds.includes(current) ? current : ALL;
  }

  function paint(): void {
    scheduled = false;
    const view = buffer.view();
    syncSources(view.lines);
    const lines = filterLogLines(view.lines, { service: service.value, source: source.value, text: search.value });
    const byService = service.value === ALL;
    const stick = output.scrollTop + output.clientHeight >= output.scrollHeight - 4;
    const filteredOut = lines.length === 0 && view.lines.length > 0;
    output.textContent = lines.length > 0 ? lines.map((line) => (byService ? `[${line.serviceId}] ${line.text}` : line.text)).join('\n') : filteredOut ? '' : labels.noLogs;
    noMatch.textContent = filteredOut ? labels.logsNoMatch : '';
    output.dataset.empty = String(lines.length === 0);
    dropped.textContent = view.dropped > 0 ? formatLabel(labels.logsDropped, { count: view.dropped }) : '';
    if (stick) output.scrollTop = output.scrollHeight;
  }

  function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(paint);
  }

  service.addEventListener('change', schedule);
  source.addEventListener('change', schedule);
  search.addEventListener('input', schedule);
  syncSources([]);
  schedule();

  return {
    root,
    setServices(ids: readonly string[]): void {
      if (ids.length === serviceIds.length && ids.every((id, i) => id === serviceIds[i])) return;
      const current = service.value;
      serviceIds = [...ids];
      replaceChildren(service, [
        el('option', { attrs: { value: ALL }, text: labels.logsAll }),
        ...serviceIds.map((id) => el('option', { attrs: { value: id }, text: id })),
      ]);
      service.value = serviceIds.includes(current) ? current : ALL;
    },
    /** Show one service's lines (clearing the source and search, so they are all visible). */
    show(serviceId: string): void {
      service.value = serviceIds.includes(serviceId) ? serviceId : ALL;
      source.value = ALL;
      search.value = '';
      schedule();
      root.scrollIntoView({ block: 'nearest' });
    },
    /** Every buffered line of every service, whatever the filter shows. */
    allLines(): { lines: readonly LogLine[]; dropped: number } {
      return buffer.view();
    },
    append(line: LogLine): void {
      buffer.push(line);
      schedule();
    },
  };
}

export type LogPanel = ReturnType<typeof createLogPanel>;
