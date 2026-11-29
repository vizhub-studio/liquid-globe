/** Generator checkpoints are cooperative, not hard real-time deadlines. */
export interface CooperativeOptions {
  signal?: AbortSignal;
  sliceMs?: number;
  yieldTurn?: () => Promise<void>;
  /** Observed compute slice duration, excluding task-yield wait time. */
  onSlice?: (elapsedMs: number) => void;
  onProgress?: (progress: {
    stage: string;
    completed?: number;
    total?: number;
  }) => void;
}
export type WorkProgress = {
  stage: string;
  completed?: number;
  total?: number;
};
export type Work<T> = Generator<WorkProgress | undefined, T, void>;
export function runSync<T>(work: Work<T>): T {
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}
export async function runCooperative<T>(
  work: Work<T>,
  {
    signal,
    sliceMs = 4,
    yieldTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
    onProgress,
    onSlice,
  }: CooperativeOptions = {},
): Promise<T> {
  if (!Number.isFinite(sliceMs) || sliceMs < 0)
    throw new RangeError("Invalid slice budget");
  let start = performance.now(),
    count = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const step = work.next();
      if (step.done) {
        onSlice?.(performance.now() - start);
        signal?.throwIfAborted();
        return step.value;
      }
      if (step.value) onProgress?.(step.value);
      if (++count >= 1024 || performance.now() - start >= sliceMs) {
        onSlice?.(performance.now() - start);
        await yieldTurn();
        start = performance.now();
        count = 0;
      }
    }
  } finally {
    work.return(undefined as never);
  }
}
