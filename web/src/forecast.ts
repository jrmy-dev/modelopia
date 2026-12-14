export interface Sample {
  at: number;
  usedPercent: number;
}

/** Under this span the burn rate is mostly noise from rounding to whole percents. */
const MIN_SPAN_MS = 10 * 60_000;
const KEEP_MS = 60 * 60_000;

/** Adds a reading; a drop in usage means the window was reset, so the old trend no longer applies. */
export function addSample(samples: Sample[], sample: Sample): Sample[] {
  const last = samples.at(-1);
  if (last && sample.usedPercent < last.usedPercent) return [sample];
  if (last && last.usedPercent === sample.usedPercent && last !== samples[0]) samples = samples.slice(0, -1);
  return [...samples.filter((kept) => sample.at - kept.at <= KEEP_MS), sample];
}

/**
 * When the window will be used up at the pace of the last hour, in epoch milliseconds, or undefined
 * when there is too little history, no usage growth, or it resets first.
 */
export function emptyAt(samples: Sample[], resetsAt?: number): number | undefined {
  const first = samples[0];
  const last = samples.at(-1);
  if (!first || !last || last.at - first.at < MIN_SPAN_MS) return undefined;
  const rate = (last.usedPercent - first.usedPercent) / (last.at - first.at);
  if (rate <= 0) return undefined;
  const at = last.at + (100 - last.usedPercent) / rate;
  return resetsAt !== undefined && at >= resetsAt ? undefined : at;
}
