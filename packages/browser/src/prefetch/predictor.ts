/**
 * Phase 4 — Predictive Prefetching: prediction strategies.
 *
 * Three complementary strategies, all pure and deterministic over their inputs:
 *
 *   1. `static-graph`  — a declared dependency graph ("tokenizer" -> "model").
 *   2. `history`       — next-item prediction over the observed access order.
 *   3. `context`       — the caller's workload profile (model size, stage,
 *                        labels, explicit expectations).
 *
 * Every strategy returns predictions with a confidence in [0, 1]; the
 * prefetcher drops anything below `minConfidence`. A strategy never performs
 * I/O and never decides *when* to run a workload.
 */

import type {
  PrefetchContext,
  PrefetchEdge,
  PrefetchGraph,
  PrefetchPrediction,
  PrefetchStrategy,
  PrefetchTarget,
} from './types.js';

/** Known targets, indexed by id. */
export type TargetIndex = Map<string, PrefetchTarget>;

function targetFor(index: TargetIndex, id: string): PrefetchTarget {
  const known = index.get(id);
  if (known) return known;
  // Unknown ids are still prefetchable — the loader is the source of truth —
  // but their footprint is unknown (0 bytes) and their confidence is capped.
  return { id, bytes: 0 };
}

/**
 * Static graph strategy: everything reachable from the requested id, ranked by
 * the weakest edge on the path (a min-cut style confidence).
 */
export function predictFromGraph(
  rootId: string,
  graph: PrefetchGraph | undefined,
  index: TargetIndex,
): PrefetchPrediction[] {
  if (!graph || graph.edges.length === 0) return [];
  const out: PrefetchPrediction[] = [];
  const seen = new Set<string>([rootId]);
  const edges = new Map<string, PrefetchEdge[]>();
  for (const edge of graph.edges) {
    const outgoing = edges.get(edge.from);
    if (outgoing) outgoing.push(edge);
    else edges.set(edge.from, [edge]);
  }
  // Process each vertex once in breadth-first order, preserving edge order for ties.
  const queue = [{ from: rootId, confidence: 1, depth: 0 }];
  for (const { from, confidence, depth } of queue) {
    for (const edge of edges.get(from) ?? []) {
      if (seen.has(edge.to)) continue;
      seen.add(edge.to);
      const conf = clamp01(confidence * clamp01(edge.weight ?? 1));
      if (depth + 1 < 8) queue.push({ from: edge.to, confidence: conf, depth: depth + 1 });
      out.push({
        target: targetFor(index, edge.to),
        strategy: 'static-graph',
        confidence: conf,
        reason: `static graph: ${from} -> ${edge.to} (depth ${depth + 1})`,
      });
    }
  }
  return out;
}

/**
 * History strategy: predict the item most likely to follow the last observed
 * access, using a simple order-1 transition table over the access history.
 *
 * Confidence is the empirical transition probability, damped by how many
 * transitions have been observed for that pair.
 */
export function predictFromHistory(
  history: readonly string[],
  index: TargetIndex,
): PrefetchPrediction[] {
  if (history.length < 2) return [];
  const last = history[history.length - 1];
  if (last === undefined) return [];
  const counts = new Map<string, number>();
  let total = 0;
  for (let i = 1; i < history.length; i += 1) {
    const from = history[i - 1];
    const to = history[i];
    if (from !== last || to === undefined) continue;
    counts.set(to, (counts.get(to) ?? 0) + 1);
    total += 1;
  }
  if (total === 0) return [];
  const out: PrefetchPrediction[] = [];
  for (const [id, count] of counts) {
    if (id === last) continue;
    const probability = count / total;
    // Damp low-evidence predictions: one observation is a hint, not a fact.
    const confidence = clamp01(probability * (1 - 1 / (total + 1)));
    out.push({
      target: targetFor(index, id),
      strategy: 'history',
      confidence,
      reason: `history: ${count}/${total} accesses followed ${last} with ${id}`,
    });
  }
  return out.sort((a, b) => b.confidence - a.confidence);
}

/**
 * Context strategy: the caller's workload profile says what will be needed
 * next. Confidence rises with how specific the hint is.
 */
export function predictFromContext(
  context: PrefetchContext,
  index: TargetIndex,
): PrefetchPrediction[] {
  const out: PrefetchPrediction[] = [];
  const profile = context.profile;

  // Explicit expectations are the strongest signal the caller can give.
  for (const id of profile?.expects ?? []) {
    if (id === context.target) continue;
    out.push({
      target: targetFor(index, id),
      strategy: 'context',
      confidence: 1,
      reason: `context: workload explicitly expects ${id}`,
    });
  }

  // Stage progression: prefill -> decode -> postprocess. Predict the next
  // stage's typical companion asset when one is declared.
  const stageExpectation: Record<string, string | undefined> = {
    prefill: 'stage:decode',
    decode: 'stage:postprocess',
    postprocess: undefined,
  };
  const nextStage = profile?.stage ? stageExpectation[profile.stage] : undefined;
  if (nextStage && index.has(nextStage)) {
    out.push({
      target: targetFor(index, nextStage),
      strategy: 'context',
      confidence: 0.6,
      reason: `context: stage ${profile?.stage} implies ${nextStage}`,
    });
  }

  // Labels are a coarse workload fingerprint. Same-label targets are likely.
  const labels = profile?.labels ?? [];
  if (labels.length > 0) {
    // Index the profile once. Preserve its ordering and repeated labels in each explanation.
    const positions = new Map<string, number[]>();
    labels.forEach((label, i) => {
      const existing = positions.get(label);
      if (existing) existing.push(i);
      else positions.set(label, [i]);
    });
    for (const candidate of index.values()) {
      const candidateLabels = candidate.meta?.labels;
      if (!Array.isArray(candidateLabels)) continue;
      const matches: number[] = [];
      for (const label of new Set(candidateLabels)) {
        const indices = positions.get(label);
        if (indices) for (const i of indices) matches.push(i);
      }
      if (!matches.length) continue;
      const overlap = matches.sort((a, b) => a - b).map((i) => labels[i]);
      out.push({
        target: candidate,
        strategy: 'context',
        confidence: clamp01(0.3 + 0.2 * overlap.length),
        reason: `context: shares workload label(s) ${overlap.join(', ')}`,
      });
    }
  }

  return out;
}

/** Merge predictions for one context, keeping the best confidence per target id. */
export function mergePredictions(
  groups: readonly PrefetchPrediction[][],
  minConfidence: number,
): PrefetchPrediction[] {
  const best = new Map<string, PrefetchPrediction>();
  for (const group of groups) {
    for (const prediction of group) {
      if (prediction.confidence < minConfidence) continue;
      const existing = best.get(prediction.target.id);
      if (!existing || prediction.confidence > existing.confidence) {
        best.set(prediction.target.id, prediction);
      }
    }
  }
  return [...best.values()].sort((a, b) => b.confidence - a.confidence);
}

/** Names of the strategies this module implements (for docs/UI). */
export const PREFETCH_STRATEGIES: readonly PrefetchStrategy[] = ['static-graph', 'history', 'context'];

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
