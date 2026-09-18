export function paneBounds(kind: string, available: number, sibling?: number): { min: number; max: number };
export function clampPaneSize(value: number, bounds: { min: number; max: number }): number;
export function parsePaneSize(raw: string | null): number | null;
export function createFrameScheduler<T>(callback: (value: T) => void, requestFrame: (callback: () => void) => number, cancelFrame: (id: number) => void): { schedule(value: T): void; flush(): void; cancel(): void };
