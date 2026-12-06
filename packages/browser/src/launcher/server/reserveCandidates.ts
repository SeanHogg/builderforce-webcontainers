/**
 * The decide phase of the project read, pure: given what the containment probe found for a
 * chunk of candidates (in order), say which are skipped, capped or selected, reserving each
 * selected file's slot and bytes. Exactly the rules a serial read applies, using probed sizes.
 */

/** What `containedFile` reports for one candidate. */
export type Probe = { real: string; size: number } | 'outside' | 'directory' | null;

/** The caps a read runs under. */
export type ReserveLimits = { maxFiles: number; maxFileBytes: number; maxTotalBytes: number };

/** Files and bytes already committed to the snapshot. */
export type ReserveState = { count: number; total: number };

/** A candidate chosen for reading: its index in the chunk, its probed file, and the most bytes it may read. */
export type SelectedCandidate = { index: number; file: { real: string; size: number }; maxBytes: number };

/**
 * Per candidate: `'none'` (nothing to send: a dangling link), `'skipped'` (outside, a directory or
 * oversize: consumes no slot), `'capped'` (over the file count or total), or the number of its
 * entry in `selected`.
 */
export type CandidateOutcome = 'none' | 'skipped' | 'capped' | number;

export function reserveCandidates(probes: readonly Probe[], limits: ReserveLimits, state: ReserveState): { outcomes: CandidateOutcome[]; selected: SelectedCandidate[] } {
  const outcomes: CandidateOutcome[] = [];
  const selected: SelectedCandidate[] = [];
  let reserved = state.total;
  let reservedCount = state.count;
  probes.forEach((file, index) => {
    if (file === null) outcomes.push('none');
    else if (file === 'outside' || file === 'directory' || file.size > limits.maxFileBytes) outcomes.push('skipped');
    else if (reservedCount >= limits.maxFiles || reserved + file.size > limits.maxTotalBytes) outcomes.push('capped');
    else {
      outcomes.push(selected.length);
      selected.push({ index, file, maxBytes: Math.min(limits.maxFileBytes, limits.maxTotalBytes - reserved) });
      reserved += file.size;
      reservedCount++;
    }
  });
  return { outcomes, selected };
}
