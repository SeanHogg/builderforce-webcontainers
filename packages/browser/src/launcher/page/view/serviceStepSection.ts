/**
 * The loading panel's centre after the files step: one row per service of the headline step with its state,
 * its time and its latest output line. Presentational: rows are keyed by service id and updated in place; they
 * are rebuilt only when the id list changes.
 */
import { formatLabel, type LauncherLabels } from '../../labels.js';
import { clockOf } from '../loadingMath.js';
import type { ServiceStepRow } from '../serviceStepRows.js';
import { el, replaceChildren } from './dom.js';
import { stateText } from './serviceText.js';

interface RowNodes {
  row: HTMLElement;
  state: HTMLElement;
  time: HTMLElement;
  output: HTMLElement;
}

/** How a row's outcome looks: the colour follows this, not the raw state. */
type Outcome = 'ok' | 'failed' | 'active' | 'waiting';

/**
 * The word and outcome of a row, from ONE place: the shared state text (`stateText`) except a one-shot that stopped
 * (exit 0 says finished, any other exit says failed).
 */
function stateViewOf(labels: LauncherLabels, row: ServiceStepRow): { word: string; outcome: Outcome } {
  let word = stateText(labels, row.state);
  let outcome: Outcome;
  if (row.state === 'failed') outcome = 'failed';
  else if (row.state === 'stopped' && row.oneShot) {
    const clean = (row.exitCode ?? 0) === 0;
    word = clean ? labels.serviceFinished : labels.stateFailed;
    outcome = clean ? 'ok' : 'failed';
  } else if (!row.oneShot && (row.state === 'running' || row.state === 'ready')) outcome = 'ok';
  else if (row.state === 'discovered' || row.state === 'stopped') outcome = 'waiting';
  else outcome = 'active';
  return { word: row.restarts > 0 ? `${word} · ${formatLabel(labels.serviceRestarted, { count: row.restarts })}` : word, outcome };
}

const setText = (node: HTMLElement, text: string) => {
  if (node.textContent !== text) node.textContent = text;
};

export function createServiceStepSection(labels: LauncherLabels) {
  const body = el('tbody');
  const root = el('table', { className: 'bf-step-services', attrs: { 'aria-label': labels.serviceStepTable, hidden: '' } }, [
    el('thead', {}, [
      el('tr', {}, [
        el('th', { text: labels.serviceColumn }),
        el('th', { text: labels.stateColumn }),
        el('th', { className: 'bf-step-time', text: labels.timeColumn }),
        el('th', { className: 'bf-step-output', text: labels.outputColumn }),
      ]),
    ]),
    body,
  ]);
  let key = '';
  let nodes = new Map<string, RowNodes>();

  function rowNodes(id: string): RowNodes {
    const state = el('td');
    const time = el('td', { className: 'bf-step-time' });
    const output = el('td', { className: 'bf-step-output bf-mono' });
    const row = el('tr', { attrs: { 'data-service': id } }, [el('td', { className: 'bf-mono', text: id }), state, time, output]);
    return { row, state, time, output };
  }

  return {
    root,
    update(rows: readonly ServiceStepRow[]): void {
      const next = rows.map((row) => row.id).join('\n');
      if (next !== key) {
        key = next;
        nodes = new Map(rows.map((row) => [row.id, rowNodes(row.id)]));
        replaceChildren(body, [...nodes.values()].map((entry) => entry.row));
      }
      root.hidden = rows.length === 0;
      for (const row of rows) {
        const entry = nodes.get(row.id)!;
        const { word, outcome } = stateViewOf(labels, row);
        setText(entry.state, word);
        entry.row.setAttribute('data-state', row.state);
        entry.row.setAttribute('data-outcome', outcome);
        setText(entry.time, row.elapsedMs === undefined ? '' : clockOf(row.elapsedMs));
        const line = row.lastLine ?? '';
        setText(entry.output, line);
        if (entry.output.title !== line) entry.output.title = line;
      }
    },
  };
}
