import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clampPaneSize, paneBounds, parsePaneSize, createFrameScheduler } from '../utils/paneResize';

let activeResize: HTMLElement | null = null;
const RESIZE_COMPLETE = 'ccnexus:layout-resize-complete';

type Pane = 'left-sidebar' | 'right-sidebar' | 'recent-tasks' | 'composer' | 'settings-sidebar';

/** Resizes layout only; chat/session state never participates in pointer updates. */
export default function ResizeHandle({ pane, label }: { pane: Pane; label: string }) {
  const handle = useRef<HTMLDivElement>(null);
  const guide = useRef<HTMLDivElement>(null);
  const guideOrigin = useRef({ left: 0, top: 0, width: 0, height: 0 });
  const controls = useRef({ start: (_position: number) => {}, move: (_position: number) => {}, stop: () => {}, nudge: (_delta: number) => {}, reset: () => {} });
  const [dragging, setDragging] = useState(false);
  const [range, setRange] = useState({ min: 0, max: 0, value: 0 });
  const horizontal = !['recent-tasks', 'composer'].includes(pane);
  const reverse = pane === 'right-sidebar' || pane === 'composer';
  const edge = horizontal ? reverse ? 'left' : 'right' : reverse ? 'top' : 'bottom';

  useEffect(() => {
    const grip = handle.current;
    const host = grip?.parentElement;
    if (!grip || !host) return;
    const target = pane === 'composer' ? host.querySelector<HTMLElement>('.input-editable-wrapper') : host;
    const container = pane === 'composer' ? host.closest<HTMLElement>('.chat-pane') : host.parentElement;
    if (!target || !container) return;
    const property = `--${pane}-size`;
    const storageKey = `ccnexus:layout:${pane}:v1`;
    let preferred: number | null = null;
    try { preferred = parsePaneSize(localStorage.getItem(storageKey)); } catch { /* Use default layout. */ }
    let start: { position: number; size: number; limit: { min: number; max: number } } | null = null;
    let current = 0;
    const writeSize = (value: number) => {
      const cssValue = `${value}px`;
      if (target.style.getPropertyValue(property) !== cssValue) target.style.setProperty(property, cssValue);
    };
    const bounds = () => {
      const opposite = pane === 'left-sidebar' ? '.codex-right-sidebar'
        : pane === 'right-sidebar' ? '.codex-left-sidebar' : null;
      const sibling = opposite ? container.querySelector(opposite)?.getBoundingClientRect().width || 0 : 0;
      if (!horizontal) return paneBounds(pane, container.clientHeight, sibling);
      // The floating panes share their row with the shell gutters. Reserve
      // the same minimum chat width even when both sidebars are open.
      const style = getComputedStyle(container);
      const gutters = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
        + (parseFloat(style.columnGap) || 0) * (opposite ? 2 : 1);
      return paneBounds(pane, container.clientWidth - gutters, sibling);
    };
    const measure = () => horizontal ? target.getBoundingClientRect().width : target.getBoundingClientRect().height;
    const sync = (restore = false) => {
      if (activeResize) return;
      if (!container.clientWidth || !container.clientHeight || !host.getClientRects().length) return;
      const limit = bounds();
      current = clampPaneSize(restore ? preferred ?? measure() : measure(), limit);
      // Keep auto-height for the composer/task list until explicitly resized.
      if (preferred !== null || horizontal) writeSize(current);
      setRange(previous => previous.min === limit.min && previous.max === limit.max && previous.value === current
        ? previous : { ...limit, value: current });
    };
    const persist = () => {
      try {
        if (preferred === null) localStorage.removeItem(storageKey);
        else localStorage.setItem(storageKey, String(preferred));
      } catch { /* A storage failure must not interrupt resizing. */ }
    };
    const frames = createFrameScheduler((position: number) => {
      if (!start) return;
      const next = clampPaneSize(start.size + (position - start.position) * (reverse ? -1 : 1), start.limit);
      if (next === current) return;
      preferred = current = next;
      // Moving a compositor-only guide avoids reflowing long chats and live iframes.
      const offset = (next - start.size) * (reverse ? -1 : 1);
      if (guide.current) {
        guide.current.style.transform = horizontal ? `translate3d(${offset}px, 0, 0)` : `translate3d(0, ${offset}px, 0)`;
        guide.current.setAttribute('data-size', `${next} px`);
      }
    }, window.requestAnimationFrame.bind(window), window.cancelAnimationFrame.bind(window));
    const layoutFrames = createFrameScheduler(() => sync(), window.requestAnimationFrame.bind(window), window.cancelAnimationFrame.bind(window));
    const scheduleLayout = () => { if (!activeResize) layoutFrames.schedule(undefined); };
    const stop = () => {
      if (!start) return;
      frames.flush();
      const limit = start.limit;
      if (preferred !== null) writeSize(current);
      start = null;
      if (activeResize === host) activeResize = null;
      setRange({ ...limit, value: current });
      setDragging(false);
      persist();
      window.dispatchEvent(new Event(RESIZE_COMPLETE));
    };
    controls.current = {
      start(position) {
        layoutFrames.cancel();
        current = measure();
        start = { position, size: current, limit: bounds() };
        const rect = grip.getBoundingClientRect();
        guideOrigin.current = horizontal
          ? { left: rect.left + rect.width / 2 - 1, top: rect.top, width: 2, height: rect.height }
          : { left: rect.left, top: rect.top + rect.height / 2 - 1, width: rect.width, height: 2 };
        activeResize = host;
        setDragging(true);
      },
      move(position) { if (start) frames.schedule(position); },
      stop,
      nudge(delta) { preferred = clampPaneSize(measure() + delta * (reverse ? -1 : 1), bounds()); sync(true); persist(); },
      reset() { preferred = null; target.style.removeProperty(property); sync(); persist(); },
    };
    const move = (event: PointerEvent) => controls.current.move(horizontal ? event.clientX : event.clientY);
    const observer = new ResizeObserver(scheduleLayout);
    observer.observe(container);
    // Do not observe the conversation/content: every drag changes those sizes.
    const opposite = pane === 'left-sidebar' ? container.querySelector('.codex-right-sidebar')
      : pane === 'right-sidebar' ? container.querySelector('.codex-left-sidebar') : null;
    if (opposite) observer.observe(opposite);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
    window.addEventListener('resize', stop);
    window.addEventListener(RESIZE_COMPLETE, scheduleLayout);
    sync(true);
    return () => {
      stop();
      frames.cancel();
      layoutFrames.cancel();
      observer.disconnect();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('blur', stop);
      window.removeEventListener('resize', stop);
      window.removeEventListener(RESIZE_COMPLETE, scheduleLayout);
      target.style.removeProperty(property);
    };
  }, [pane, horizontal, reverse]);

  return <>
    <div
      ref={handle}
      className={`pane-resize-handle pane-resize-handle--${edge}${dragging ? ' is-dragging' : ''}`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={horizontal ? 'vertical' : 'horizontal'}
      aria-valuemin={range.min}
      aria-valuemax={range.max}
      aria-valuenow={range.value}
      aria-valuetext={`${range.value} 像素`}
      title={`${label}：拖动参考线，松手应用；方向键微调，双击恢复默认`}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        controls.current.start(horizontal ? event.clientX : event.clientY);
      }}
      onLostPointerCapture={() => controls.current.stop()}
      onClick={event => event.stopPropagation()}
      onDoubleClick={() => controls.current.reset()}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === 'Home') { event.preventDefault(); controls.current.reset(); return; }
        const negative = horizontal ? 'ArrowLeft' : 'ArrowUp';
        const positive = horizontal ? 'ArrowRight' : 'ArrowDown';
        if (event.key !== negative && event.key !== positive) return;
        event.preventDefault();
        event.stopPropagation();
        controls.current.nudge((event.key === positive ? 1 : -1) * (event.shiftKey ? 32 : 8));
      }}
    ><span /></div>
    {dragging && createPortal(
      <div className={`pane-resize-shield ${horizontal ? 'is-horizontal' : 'is-vertical'}`}>
        <div ref={guide} className="pane-resize-guide" style={guideOrigin.current} aria-hidden="true" />
      </div>, document.body)}
  </>;
}
