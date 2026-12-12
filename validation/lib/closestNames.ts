// "Did you mean" for a mistyped scenario name: prefix and substring matches first, then names within a small edit distance.

/** Levenshtein distance between two strings. */
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = row;
  }
  return previous[b.length]!;
}

/** Up to `max` names that look like `input`: prefix matches, then substring matches, then edit distance <= 3 (or a third of the input's length when longer; nearest first). Case-insensitive. */
export function closestNames(input: string, names: readonly string[], max = 3): string[] {
  const needle = input.toLowerCase();
  if (!needle) return [];
  const rank = (name: string): number | null => {
    const hay = name.toLowerCase();
    // The reverse rules (the input contains the name) only for a name of 2+ characters: "a" is inside almost everything.
    const reverse = hay.length >= 2;
    if (hay.startsWith(needle) || (reverse && needle.startsWith(hay))) return 0;
    if (hay.includes(needle) || (reverse && needle.includes(hay))) return 1;
    const distance = editDistance(needle, hay);
    // 3 edits for a short name; a long one (growth-workers vs growth-workforce is 4) gets a third of its length.
    // Never as far as the shorter name is long: "api" and "web" are 3 apart but share nothing.
    const limit = Math.min(Math.max(3, Math.floor(needle.length / 3)), Math.min(needle.length, hay.length) - 1);
    return distance <= limit ? 2 + distance : null;
  };
  return names
    .map((name) => ({ name, score: rank(name) }))
    .filter((entry): entry is { name: string; score: number } => entry.score !== null)
    .sort((x, y) => x.score - y.score || x.name.localeCompare(y.name))
    .slice(0, max)
    .map((entry) => entry.name);
}
