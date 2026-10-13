// Run the existing userscript in a small simulated page. No browser or network is used.
// These scenarios establish code behavior, not the frequency of corresponding YouTube behavior.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const sourcePath = path.join(root, 'youtube-buffer-remaining.user.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const sha256 = crypto.createHash('sha256').update(source).digest('hex');
const hook = `
  globalThis.__review = { bufferRemaining, findFirstGap, getContiguousBufferedEnd, readRanges, protectUnplayedBuffer, assertRunIsCurrent, waitForTarget, onKeyDown, setRun: value => { activeRun = value; }, getRun: () => activeRun };
})();`;
const instrumented = source.replace(/\n  announceReady\(\);\n\}\)\(\);\s*$/, hook);
if (instrumented === source) throw new Error('The source structure changed; review hook was not installed.');

function page(options = {}) {
  const state = { time: options.time ?? 10, duration: options.duration ?? 100, ranges: options.ranges ?? [[10, 30]], paused: options.paused ?? true, seeks: [], removes: [], notices: [], bufferedReads: 0, clock: 1000, timerId: 0, timers: new Map(), intervals: new Map() };
  const videoEvents = new Map();
  const nodes = new Map();
  class Element { closest() { return null; } }
  class SourceBuffer {
    constructor(id) { this.id = id; }
    remove(start, end) { state.removes.push({ id: this.id, start, end }); }
  }
  const video = {
    currentSrc: 'mock:main', srcObject: null, playbackRate: 1, error: null,
    get duration() { return state.duration; },
    get paused() { return state.paused; },
    get currentTime() { return state.time; },
    set currentTime(value) { state.seeks.push(value); options.onSeek?.(value, state); state.time = value; },
    get buffered() { state.bufferedReads++; const snapshot = state.ranges.map(pair => [...pair]); return { length: snapshot.length, start: i => snapshot[i][0], end: i => snapshot[i][1] }; },
    pause() { state.paused = true; },
    play() { if (options.play) return options.play(state); state.paused = false; return Promise.resolve(); },
    addEventListener(name, fn) { if (!videoEvents.has(name)) videoEvents.set(name, new Set()); videoEvents.get(name).add(fn); },
    removeEventListener(name, fn) { videoEvents.get(name)?.delete(fn); },
  };
  const player = { contains: value => value === video, getCurrentTime: () => video.currentTime, pauseVideo: () => video.pause(), classList: { contains: () => false }, querySelector: () => null };
  const context = {
    Element, SourceBuffer, URL, Symbol, Date: { now: () => state.clock },
    location: { href: 'https://www.youtube.com/watch?v=mock-video', pathname: '/watch' },
    document: {
      querySelector: selector => selector === '#movie_player' ? player : selector.includes('video') ? video : null,
      getElementById: id => nodes.get(id),
      createElement: () => { const node = { style: {}, setAttribute() {}, remove() { nodes.delete(this.id); } }; Object.defineProperty(node, 'textContent', { set(value) { this.text = value; state.notices.push(value); }, get() { return this.text; } }); return node; },
      documentElement: { appendChild: node => nodes.set(node.id, node) },
    },
    addEventListener() {},
    setTimeout(fn, delay) { const id = ++state.timerId; state.timers.set(id, { fn, delay }); return id; },
    clearTimeout(id) { state.timers.delete(id); },
    setInterval(fn, delay) { const id = ++state.timerId; state.intervals.set(id, { fn, delay }); return id; },
    clearInterval(id) { state.intervals.delete(id); },
  };
  context.window = context;
  vm.runInNewContext(instrumented, context, { filename: sourcePath, timeout: 1000 });
  return { api: context.__review, state, video, SourceBuffer, fire(name) { for (const fn of [...(videoEvents.get(name) || [])]) fn(); } };
}

function record(id, category, observed, expectedCondition) {
  if (!expectedCondition) throw new Error(`Scenario no longer reproduces: ${id}`);
  return { id, category, reproduced: true, observed };
}

(async () => {
  const results = [];
  let p = page();
  const gap = p.api.findFirstGap([[10, 99.5]], 10, 100 - 0.25);
  results.push(record('tail_tolerance_applied_twice', 'range_logic', { duration: 100, buffered: [[10, 99.5]], gap, missingTailSeconds: 0.5 }, gap === null));
  const internalGap = p.api.findFirstGap([[0, 40], [40.2, 100]], 0, 99.75);
  results.push(record('internal_gap_ignored', 'range_logic', { buffered: [[0, 40], [40.2, 100]], gap: internalGap, missingSeconds: 0.2 }, internalGap === null));
  const shortSeed = p.api.getContiguousBufferedEnd([[0, 0.2]], 0);
  results.push(record('short_initial_buffer_rejected', 'range_logic', { buffered: [[0, 0.2]], contiguousEnd: shortSeed }, shortSeed === null));

  const run = { video: p.video, identity: 'mock-video', cancelled: false, startedAt: p.state.clock };
  p.api.setRun(run);
  const originalRemove = p.SourceBuffer.prototype.remove;
  const restore = p.api.protectUnplayedBuffer(10, run);
  new p.SourceBuffer('other-player').remove(20, 90);
  new p.SourceBuffer('main-player').remove(0, 80);
  restore();
  results.push(record('buffer_guard_affects_other_players', 'mse_guard', { nativeCalls: p.state.removes, restoredMethod: p.SourceBuffer.prototype.remove === originalRemove }, p.state.removes.length === 1 && p.state.removes[0].id === 'main-player' && p.state.removes[0].end === 10));

  p.video.currentSrc = 'mock:advertisement';
  p.state.duration = 30;
  let sourceChangeAccepted = true;
  try { p.api.assertRunIsCurrent(run); } catch { sourceChangeAccepted = false; }
  results.push(record('same_element_source_change_accepted', 'run_identity', { currentSrc: p.video.currentSrc, duration: p.video.duration, sourceChangeAccepted }, sourceChangeAccepted));

  p = page({ time: 0, ranges: [[0, 10]], onSeek(value, state) { if (value > 10) state.ranges = [[0, 10], [10.3, 40]]; } });
  await p.api.bufferRemaining(p.video);
  results.push(record('target_buffered_before_gap_closes', 'waiting', { seeks: p.state.seeks, buffered: p.state.ranges, notice: p.state.notices.at(-1) }, p.state.notices.at(-1).includes('连续覆盖的范围没有向前扩展')));

  p = page({ ranges: [[10, 100]], onSeek(value, state) { state.ranges = [[10, 20]]; } });
  await p.api.bufferRemaining(p.video);
  results.push(record('success_not_rechecked_after_restore', 'restore', { finalTime: p.video.currentTime, finalBuffered: p.state.ranges, notice: p.state.notices.at(-1) }, p.state.notices.at(-1).includes('连续缓冲到结尾') && p.state.ranges[0][1] === 20));

  p = page({ onSeek(value, state) { if (value === 10) throw new Error('simulated restore seek failure'); state.ranges = [[10, 100]]; } });
  await p.api.bufferRemaining(p.video);
  results.push(record('restore_seek_failure_reported_as_success', 'restore', { finalTime: p.video.currentTime, expectedTime: 10, notice: p.state.notices.at(-1) }, p.video.currentTime !== 10 && p.state.notices.at(-1).includes('已恢复原播放位置')));

  p = page({ ranges: [[10, 30], [40, 60]] });
  p.api.readRanges(p.video);
  results.push(record('buffer_snapshot_read_repeatedly', 'efficiency', { rangeCount: 2, bufferedGetterReads: p.state.bufferedReads }, p.state.bufferedReads > 1));

  let resolvePlay;
  p = page({ paused: false, ranges: [[10, 100]], play: () => new Promise(resolve => { resolvePlay = resolve; }) });
  const restoring = p.api.bufferRemaining(p.video);
  const unlockedDuringRestore = p.api.getRun() === null && typeof resolvePlay === 'function';
  resolvePlay();
  await restoring;
  results.push(record('run_unlocked_before_restore_finishes', 'run_lifecycle', { unlockedDuringRestore }, unlockedDuringRestore));

  const afterSha256 = crypto.createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
  if (afterSha256 !== sha256) throw new Error('The source changed while running the review.');
  const output = { date: '2026-10-13', method: 'Existing source executed with in-memory review hooks in a simulated page; no browser or network. Mock media changes do not establish actual YouTube occurrence rates.', source: sourcePath, sourceVersion: source.match(/@version\s+(\S+)/)[1], sourceSha256: sha256, sourceUnchanged: true, scenarios: results };
  const outputPath = path.join(root, 'data', 'review-2026-10-13.json');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ outputPath, sourceVersion: output.sourceVersion, sourceUnchanged: true, scenariosReproduced: results.length })}\n`);
})().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
