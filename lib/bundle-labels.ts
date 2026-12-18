import type { BundleRef } from "@/lib/validation/labels";

/** Compare per-row label checkbox state (same length arrays). */
export function labelledArraysEqual(a: boolean[], b: boolean[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((flag, i) => flag === b[i]);
}

/**
 * Whether a route's standing bundle rows are the open issue's bundles one for one,
 * so the tick on row 2 can stand for the issue's bundle 2. They part ways once
 * either split is edited, as when a route's standing 50 becomes 25 + 25 after the
 * issue was created with one 50.
 */
export function rowsMatchIssueBundles(
  rows: number[],
  issueBundles: ReadonlyArray<{ papers: number }> | undefined,
): boolean {
  return (
    issueBundles !== undefined &&
    issueBundles.length === rows.length &&
    issueBundles.every((b, i) => b.papers === rows[i])
  );
}

/** Baseline labelled flags for `rowCount` bundles on a route in the label sheet. */
export function baselineLabelledForRoute(
  rowCount: number,
  bundles: ReadonlyArray<{ labelled: boolean }> | undefined,
): boolean[] {
  return Array.from({ length: rowCount }, (_, i) => bundles?.[i]?.labelled ?? false);
}

/** Bundles whose labelled flag changed between baseline and the current edit. */
export function diffLabelMarks(
  deliveryId: string,
  baseline: boolean[],
  current: boolean[],
): { mark: BundleRef[]; unmark: BundleRef[] } {
  const mark: BundleRef[] = [];
  const unmark: BundleRef[] = [];
  const len = Math.max(baseline.length, current.length);
  for (let i = 0; i < len; i++) {
    const was = baseline[i] ?? false;
    const now = current[i] ?? false;
    if (now && !was) mark.push({ deliveryId, bundleIndex: i });
    if (!now && was) unmark.push({ deliveryId, bundleIndex: i });
  }
  return { mark, unmark };
}
