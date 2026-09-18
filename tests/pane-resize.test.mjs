import assert from 'node:assert/strict';
import test from 'node:test';
import { paneBounds, clampPaneSize, parsePaneSize, createFrameScheduler } from '../src/utils/paneResize.js';

test('sidebars reserve conversation space and clamp restored oversized widths', () => {
  const bounds = paneBounds('right-sidebar', 1280, 292);
  assert.equal(bounds.max, 668);
  assert.equal(clampPaneSize(850, bounds), 668);
  assert.equal(clampPaneSize(100, bounds), 260);
  assert.equal(paneBounds('left-sidebar', 960, 400).max, 240);
});

test('vertical resizing leaves project and conversation space', () => {
  assert.deepEqual(paneBounds('recent-tasks', 600), { min: 96, max: 290 });
  assert.equal(paneBounds('composer', 600).max, 330);
  assert.equal(paneBounds('composer', 1400).max, 520);
});

test('invalid layout storage falls back to defaults', () => {
  for (const raw of [null, '', ' ', 'null', '{}', '-10', '0', 'Infinity', 'NaN']) {
    assert.equal(parsePaneSize(raw), null);
  }
  assert.equal(parsePaneSize('380'), 380);
});

test('a burst of pointer moves commits only the latest position once per frame', () => {
  const queued = new Map();
  const updates = [];
  let id = 0;
  const scheduler = createFrameScheduler(value => updates.push(value), callback => {
    queued.set(++id, callback);
    return id;
  }, frame => queued.delete(frame));
  for (let position = 0; position < 1000; position++) scheduler.schedule(position);
  assert.equal(queued.size, 1);
  assert.deepEqual(updates, []);
  const callback = [...queued.values()][0];
  queued.clear();
  callback();
  assert.deepEqual(updates, [999]);
  scheduler.schedule(1100);
  scheduler.schedule(1200);
  scheduler.flush();
  assert.deepEqual(updates, [999, 1200]);
  assert.equal(queued.size, 0);
  scheduler.flush();
  assert.deepEqual(updates, [999, 1200]);
  scheduler.schedule(1300);
  scheduler.cancel();
  scheduler.flush();
  assert.equal(queued.size, 0);
  assert.deepEqual(updates, [999, 1200]);
});
