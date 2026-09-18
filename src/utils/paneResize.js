export function paneBounds(kind, available, sibling = 0) {
  const horizontal = ['left-sidebar', 'right-sidebar', 'settings-sidebar'].includes(kind);
  const minimum = kind === 'right-sidebar' ? 260 : horizontal ? 180 : 96;
  const cap = kind === 'right-sidebar' ? 900 : horizontal ? 520 : 520;
  const room = horizontal ? available - sibling - 320
    : kind === 'recent-tasks' ? available - 310 : available * 0.55;
  const max = Math.max(minimum, Math.min(cap, Math.floor(room)));
  return { min: minimum, max };
}

export function clampPaneSize(value, bounds) {
  return Math.max(bounds.min, Math.min(bounds.max, Math.round(value)));
}

export function parsePaneSize(raw) {
  if (raw === null || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

// Keep only the latest pointer position and synchronously commit it on release.
export function createFrameScheduler(callback, requestFrame, cancelFrame) {
  let frame = null;
  let pending = false;
  let latest;
  const commit = () => {
    frame = null;
    if (!pending) return;
    pending = false;
    callback(latest);
  };
  return {
    schedule(value) {
      latest = value;
      pending = true;
      if (frame === null) frame = requestFrame(commit);
    },
    flush() {
      if (frame !== null) cancelFrame(frame);
      commit();
    },
    cancel() {
      if (frame !== null) cancelFrame(frame);
      frame = null;
      pending = false;
    },
  };
}
