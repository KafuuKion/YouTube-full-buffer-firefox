// Execute the generated candidate with the original algorithms in a small VM page.
// No browser, media download, network request or real-time wait is used.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const sourcePath = path.join(root, 'candidates', 'youtube-buffer-remaining-v2.user.js');
const outputPath = path.join(root, 'data', 'preview-check-2026-10-15.json');
if (!fs.existsSync(sourcePath)) {
  process.stderr.write('Candidate not generated yet; run scripts/build-preview.cjs first.\n');
  process.exit(2);
}
const source = fs.readFileSync(sourcePath, 'utf8');
const sha256 = crypto.createHash('sha256').update(source).digest('hex');
const hook = `
  globalThis.__preview = { readRanges, findFirstGap, getContiguousBufferedEnd, bufferRemaining, onKeyDown, showStatus, assertRunIsCurrent, restorePlayback, tracker, getRun: () => activeRun, setRun: value => { activeRun = value; } };
})();`;
const instrumented = source.replace(/\n  announceReady\(\);\n\}\)\(\);\s*$/, hook);
if (instrumented === source) throw new Error('Candidate structure changed; VM exposure hook was not installed.');

async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve(); }

function page(options = {}) {
  const state = {
    clock: 1000, timerId: 0, timers: new Map(), notices: [], seeks: [], nativeRemoves: [], bufferedReads: 0,
    time: options.time ?? 10, duration: options.duration ?? 100, ranges: (options.ranges ?? [[10, 30]]).map(r => [...r]),
    paused: options.paused ?? true, seeking: false, rate: options.rate ?? 1, source: 'blob:mock-1', sourceObject: null,
    ad: false, connected: true, playCalls: 0, pauseCalls: 0, statusParents: [],
  };
  function schedule(fn, delay, interval = 0) {
    const id = ++state.timerId;
    state.timers.set(id, { fn, due: state.clock + Math.max(0, Number(delay) || 0), interval });
    return id;
  }
  class EventTarget {
    constructor() { this.listeners = new Map(); }
    addEventListener(name, fn, config) {
      if (!this.listeners.has(name)) this.listeners.set(name, new Map());
      this.listeners.get(name).set(fn, { once: typeof config === 'object' && config.once });
    }
    removeEventListener(name, fn) { this.listeners.get(name)?.delete(fn); }
    dispatchEvent(event) {
      if (typeof event === 'string') event = { type: event };
      if (!event.target) event.target = this;
      for (const [fn, config] of [...(this.listeners.get(event.type) || [])]) {
        if (config.once) this.removeEventListener(event.type, fn);
        fn.call(this, event);
      }
      return true;
    }
    listenerCount() { return [...this.listeners.values()].reduce((count, group) => count + group.size, 0); }
  }
  const nodes = new Map();
  class Element extends EventTarget {
    constructor(tag = 'div') {
      super(); this.tagName = tag.toUpperCase(); this.style = {}; this.children = []; this.parentNode = null;
      this.isContentEditable = false; this.attrs = new Map();
      this.classList = { contains: name => this.classes?.has(name) || false };
    }
    closest(selector) {
      for (let node = this; node; node = node.parentNode) {
        if (node.editable && /input|textarea|select|textbox/.test(selector)) return node;
        for (const part of selector.split(',').map(value => value.trim())) {
          if (/^[A-Za-z]+$/.test(part) && node.tagName === part.toUpperCase()) return node;
          if (part.startsWith('.') && node.classes?.has(part.slice(1))) return node;
          if (part === '[role="textbox"]' && node.getAttribute?.('role') === 'textbox') return node;
        }
      }
      return null;
    }
    setAttribute(name, value) { this.attrs.set(name, value); }
    getAttribute(name) { return this.attrs.get(name) ?? null; }
    appendChild(node) {
      if (node.parentNode) node.parentNode.children = node.parentNode.children.filter(child => child !== node);
      node.parentNode = this; this.children.push(node);
      if (node.id) { nodes.set(node.id, node); state.statusParents.push(this.tagName); }
      return node;
    }
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this);
      this.parentNode = null; nodes.delete(this.id);
    }
    contains(node) { return this === node || this.children.some(child => child.contains?.(node)); }
    set textContent(value) { this.text = value; state.notices.push(value); }
    get textContent() { return this.text; }
  }
  class SourceBuffer extends EventTarget {
    constructor(owner, type) { super(); this.owner = owner; this.type = type; this.updating = false; this.connected = true; this.ranges = []; }
    get buffered() { return snapshot(this.ranges); }
    remove(start, end) {
      if (!this.connected || this.updating) throw new Error('InvalidStateError');
      if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start > this.owner.duration || end <= start) throw new TypeError('Invalid remove range');
      state.nativeRemoves.push({ type: this.type, start, end: Number.isFinite(end) ? end : 'Infinity' });
      if (this.owner.readyState === 'ended') { this.owner.readyState = 'open'; schedule(() => this.owner.dispatchEvent({ type: 'sourceopen' }), 0); }
      this.updating = true;
      schedule(() => this.dispatchEvent({ type: 'updatestart' }), 0);
      schedule(() => {
        this.ranges = this.ranges.flatMap(([left, right]) => {
          if (right <= start || left >= end) return [[left, right]];
          return [...(left < start ? [[left, start]] : []), ...(right > end ? [[end, right]] : [])];
        });
        this.updating = false; this.dispatchEvent({ type: 'update' }); this.dispatchEvent({ type: 'updateend' });
      }, 1);
    }
    appendBuffer() { if (this.updating) throw new Error('InvalidStateError'); }
    abort() { this.updating = false; }
  }
  class MediaSource extends EventTarget {
    constructor() {
      super(); this.duration = state.duration; this.readyState = 'open'; this.sourceBuffers = [];
      const events = new EventTarget();
      this.sourceBuffers.addEventListener = events.addEventListener.bind(events);
      this.sourceBuffers.removeEventListener = events.removeEventListener.bind(events);
      this.sourceBuffers.dispatchEvent = events.dispatchEvent.bind(events);
      this.sourceBuffers.listenerCount = events.listenerCount.bind(events);
    }
    addSourceBuffer(type) {
      const sb = new SourceBuffer(this, type); this.sourceBuffers.push(sb);
      this.sourceBuffers.dispatchEvent({ type: 'addsourcebuffer' }); return sb;
    }
    removeSourceBuffer(sb) {
      sb.connected = false; this.sourceBuffers.splice(this.sourceBuffers.indexOf(sb), 1);
      this.sourceBuffers.dispatchEvent({ type: 'removesourcebuffer' });
    }
    endOfStream() { this.readyState = 'ended'; }
  }
  const mediaUrls = new Map();
  class PageURL extends URL {
    static createObjectURL(value) { const url = `blob:mock-${mediaUrls.size + 1}`; mediaUrls.set(url, value); return url; }
    static revokeObjectURL(url) { mediaUrls.delete(url); }
  }
  function snapshot(ranges) { const list = ranges.map(r => [...r]); return { length: list.length, start: i => list[i][0], end: i => list[i][1] }; }
  class Video extends Element {
    constructor() { super('video'); this.error = null; this.readyState = 4; this.networkState = 2; }
    get duration() { return state.duration; }
    get paused() { return state.paused; }
    get seeking() { return state.seeking; }
    get ended() { return state.time >= state.duration; }
    get isConnected() { return state.connected; }
    get currentSrc() { return state.source; }
    set currentSrc(value) { state.source = value; }
    get src() { return state.source; }
    set src(value) { state.source = value; }
    get srcObject() { return state.sourceObject; }
    set srcObject(value) { state.sourceObject = value; }
    get playbackRate() { return state.rate; }
    set playbackRate(value) { state.rate = value; this.dispatchEvent({ type: 'ratechange' }); }
    get currentTime() { return state.time; }
    set currentTime(value) {
      if (options.throwSeek?.(value, state)) throw new Error('Simulated seek assignment failure');
      state.seeks.push(value); state.time = value; state.seeking = true; this.dispatchEvent({ type: 'seeking' });
      options.onSeek?.(value, state, video, schedule);
      schedule(() => { state.seeking = false; this.dispatchEvent({ type: 'seeked' }); }, options.seekDelay ?? 1);
    }
    get buffered() {
      state.bufferedReads++;
      if (options.bufferedThrows?.(state)) throw new Error('Simulated buffered snapshot failure');
      return snapshot(state.ranges);
    }
    pause() { state.pauseCalls++; const changed = !state.paused; state.paused = true; if (changed) this.dispatchEvent({ type: 'pause' }); }
    play() {
      state.playCalls++;
      if (options.play) return options.play(state, video, schedule);
      state.paused = false; this.dispatchEvent({ type: 'play' }); return Promise.resolve();
    }
  }
  const video = new Video();
  const player = new Element('player');
  player.appendChild(video);
  player.getCurrentTime = () => video.currentTime;
  player.pauseVideo = () => video.pause();
  player.classList = { contains: name => state.ad && ['ad-showing', 'ytp-ad-player-active'].includes(name) };
  player.querySelector = selector => selector.includes('ad-showing') ? state.ad ? new Element() : null : selector.includes('video') ? video : null;
  const doc = new EventTarget();
  doc.documentElement = new Element('html'); doc.body = new Element('body'); doc.readyState = 'complete';
  doc.fullscreenElement = options.fullscreen ? player : null; doc.activeElement = doc.body;
  doc.querySelector = selector => selector === '#movie_player' ? player : selector.includes('video') ? video : null;
  doc.getElementById = id => nodes.get(id) || null;
  doc.createElement = tag => new Element(tag);
  const win = new EventTarget();
  Object.assign(win, {
    Element, HTMLElement: Element, HTMLVideoElement: Video, EventTarget, SourceBuffer, MediaSource, URL: PageURL, Symbol,
    Date: class extends Date { static now() { return state.clock; } }, performance: { now: () => state.clock },
    location: { href: 'https://www.youtube.com/watch?v=mock-video', pathname: '/watch' }, document: doc,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout: (fn, delay) => schedule(fn, delay), clearTimeout: id => state.timers.delete(id),
    setInterval: (fn, delay) => schedule(fn, delay, Math.max(1, Number(delay) || 0)), clearInterval: id => state.timers.delete(id),
  });
  win.window = win; win.globalThis = win;
  vm.runInNewContext(instrumented, win, { filename: sourcePath, timeout: 1000 });
  // Creation happens after the document-start hooks, as on a freshly navigated page.
  const mediaSource = new win.MediaSource();
  state.source = win.URL.createObjectURL(mediaSource);
  const mainBuffer = mediaSource.addSourceBuffer('main-video');
  mainBuffer.ranges = state.ranges.map(r => [...r]);
  state.windowListenerBaseline = win.listenerCount();
  state.documentListenerBaseline = doc.listenerCount();
  async function advance(milliseconds) {
    const end = state.clock + milliseconds; let iterations = 0;
    await flush();
    while (true) {
      const selected = [...state.timers.entries()].filter(([, timer]) => timer.due <= end).sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0];
      if (!selected) break;
      if (++iterations > 20000) throw new Error('Virtual timer loop exceeded limit');
      const [id, timer] = selected; state.clock = timer.due;
      if (timer.interval) timer.due += timer.interval; else state.timers.delete(id);
      timer.fn(); await flush();
    }
    state.clock = end; await flush();
  }
  async function settle(promise, limit = 70000) {
    let done = false, failure;
    Promise.resolve(promise).then(() => { done = true; }, error => { done = true; failure = error; });
    await flush();
    const deadline = state.clock + limit;
    while (!done && state.clock < deadline) await advance(Math.min(250, deadline - state.clock));
    if (!done) throw new Error(`Promise not settled after ${limit}ms virtual time`);
    if (failure) throw failure;
  }
  function fire(type, extra = {}) { video.dispatchEvent({ type, ...extra }); }
  function ranges(value) { state.ranges = value.map(r => [...r]); mainBuffer.ranges = value.map(r => [...r]); fire('progress'); }
  function key(extra = {}) {
    let prevented = 0, stopped = 0;
    const event = { key: 'b', code: 'KeyB', keyCode: 66, repeat: false, isComposing: false, target: doc.body, preventDefault() { prevented++; }, stopPropagation() { stopped++; }, stopImmediatePropagation() { stopped++; }, composedPath() { return [this.target, doc.body, doc]; }, ...extra };
    win.__preview.onKeyDown(event);
    return { event, get prevented() { return prevented; }, get stopped() { return stopped; } };
  }
  return { api: win.__preview, state, video, player, doc, win, nodes, mediaSource, mainBuffer, advance, settle, schedule, fire, ranges, key,
    observed() { return { time: video.currentTime, paused: video.paused, rate: video.playbackRate, buffered: state.ranges, seeks: state.seeks, notices: state.notices, activeRun: Boolean(win.__preview.getRun()), videoListeners: video.listenerCount(), timers: [...state.timers.values()].map(timer => ({ interval: timer.interval, delay: timer.due - state.clock })) }; } };
}

const scenarios = [];
async function check(id, category, body) {
  try { const observed = await body(); scenarios.push({ id, category, passed: true, observed }); }
  catch (error) { scenarios.push({ id, category, passed: false, error: error.stack }); }
}
function noRunResources(p, baseline) {
  assert.equal(p.api.getRun(), null, 'Run lock must be released after final restoration');
  assert.equal(p.video.listenerCount(), baseline, 'Run listeners must be removed');
  assert.equal([...p.state.timers.values()].filter(timer => timer.interval).length, 0, 'Run poll timers must be removed');
  assert.equal(p.win.listenerCount(), p.state.windowListenerBaseline, 'Run-owned window listeners must be removed');
  assert.equal(p.doc.listenerCount(), p.state.documentListenerBaseline, 'Run-owned document listeners must be removed');
  assert.equal(p.mediaSource.listenerCount(), 0, 'MediaSource protection listeners must be removed');
  assert.equal(p.mediaSource.sourceBuffers.listenerCount(), 0, 'SourceBufferList protection listeners must be removed');
  assert.equal(Object.hasOwn(p.mainBuffer, 'remove'), false, 'Own removal guard must be removed');
}
function successNotice(p) { return p.state.notices.at(-1)?.includes('连续缓冲到结尾'); }

async function main() {
  await check('complete_buffer_fast_path_does_not_move_or_pause', 'fast_path', async () => {
    const p = page({ paused: false, rate: 1.5, ranges: [[10, 100]] }); const baseline = p.video.listenerCount();
    await p.settle(p.api.bufferRemaining(p.video)); noRunResources(p, baseline);
    assert.deepEqual(p.state.seeks, []); assert.equal(p.state.pauseCalls, 0); assert.equal(p.state.playCalls, 0);
    assert.equal(p.video.currentTime, 10); assert.equal(p.video.paused, false); assert.equal(p.video.playbackRate, 1.5);
    assert.ok(successNotice(p)); return p.observed();
  });
  await check('untracked_existing_source_fails_without_player_changes', 'source_ownership', async () => {
    const p = page({ paused: false, rate: 1.5 }); const baseline = p.video.listenerCount(); p.video.currentSrc = 'blob:preexisting-untracked';
    await p.settle(p.api.bufferRemaining(p.video)); noRunResources(p, baseline);
    assert.deepEqual(p.state.seeks, []); assert.equal(p.state.pauseCalls, 0); assert.equal(p.state.playCalls, 0);
    assert.equal(p.video.currentTime, 10); assert.equal(p.video.paused, false); assert.equal(p.video.playbackRate, 1.5);
    assert.ok(!successNotice(p)); assert.ok(p.state.notices.at(-1).includes('无法识别'));
    return p.observed();
  });
  await check('scoped_guard_keeps_native_completion_events', 'mse_guard', async () => {
    const p = page({ ranges: [[10, 100]] }); const baseline = p.video.listenerCount();
    const otherSource = new p.win.MediaSource(); const otherBuffer = otherSource.addSourceBuffer('other-video'); otherBuffer.ranges = [[0, 100]];
    const faults = []; const release = p.api.tracker.protect(p.video, { isCurrent: () => true, onFault: message => faults.push(message) });
    const events = [];
    for (const type of ['updatestart', 'update', 'updateend']) p.mainBuffer.addEventListener(type, () => events.push(type));
    p.mainBuffer.remove(20, 90); assert.equal(p.mainBuffer.updating, true);
    otherBuffer.remove(20, 90); await p.advance(2);
    assert.deepEqual(p.mainBuffer.ranges, [[10, 100]], 'Protected buffer remains intact');
    assert.deepEqual(otherBuffer.ranges, [[0, 20], [90, 100]], 'Other player retains normal native removal');
    assert.deepEqual(events, ['updatestart', 'update', 'updateend']); assert.equal(p.mainBuffer.updating, false);
    release(); assert.equal(Object.hasOwn(p.mainBuffer, 'remove'), false); assert.equal(p.video.listenerCount(), baseline); assert.equal(p.mediaSource.listenerCount(), 0); assert.equal(p.mediaSource.sourceBuffers.listenerCount(), 0); assert.deepEqual(faults, []);
    return { nativeCalls: p.state.nativeRemoves, mainBuffered: p.mainBuffer.ranges, otherBuffered: otherBuffer.ranges, events, protectionReleased: true };
  });
  await check('guard_preserves_invalid_state_and_extension_replacement', 'mse_guard', async () => {
    const p = page(); const baseline = p.video.listenerCount(); const faults = [];
    const release = p.api.tracker.protect(p.video, { isCurrent: () => true, onFault: message => faults.push(message) });
    p.mainBuffer.updating = true; assert.throws(() => p.mainBuffer.remove(20, 90), /InvalidStateError/); p.mainBuffer.updating = false;
    assert.throws(() => p.mainBuffer.remove(30, 20), /Invalid remove range/);
    assert.equal(Object.hasOwn(p.mainBuffer, 'remove'), false, 'A failed native call releases protection');
    const release2 = p.api.tracker.protect(p.video, { isCurrent: () => true, onFault: message => faults.push(message) });
    const calls = []; const previous = p.win.SourceBuffer.prototype.remove;
    p.win.SourceBuffer.prototype.remove = function (...args) { calls.push(args); return previous.apply(this, args); };
    p.mainBuffer.remove(20, 25); await p.advance(2);
    assert.deepEqual(calls, [[20, 25]], 'A later extension prototype replacement receives original arguments');
    assert.equal(Object.hasOwn(p.mainBuffer, 'remove'), false, 'Protection releases when another extension changes the prototype');
    assert.equal(faults.length, 2); release(); release2(); assert.equal(p.video.listenerCount(), baseline);
    return { nativeCalls: p.state.nativeRemoves, extensionCalls: calls, faults, guardReleased: true };
  });
  await check('guard_releases_on_track_changes_and_preserves_own_replacements', 'mse_guard', async () => {
    const p = page(); const baseline = p.video.listenerCount(); const faults = [];
    const release = p.api.tracker.protect(p.video, { isCurrent: () => true, onFault: (message, unsafe) => faults.push({ message, unsafe }) });
    const audio = p.mediaSource.addSourceBuffer('audio');
    assert.equal(Object.hasOwn(p.mainBuffer, 'remove'), false); assert.ok(faults.some(fault => fault.unsafe)); release();
    const release2 = p.api.tracker.protect(p.video, { isCurrent: () => true });
    const replacement = () => {};
    Object.defineProperty(p.mainBuffer, 'remove', { configurable: true, writable: true, value: replacement }); release2();
    assert.equal(p.mainBuffer.remove, replacement, 'Release must not overwrite a later own-method replacement');
    assert.equal(Object.hasOwn(audio, 'remove'), false); assert.equal(p.video.listenerCount(), baseline); assert.equal(p.mediaSource.sourceBuffers.listenerCount(), 0);
    return { faults, replacementPreserved: true, mediaSourceListeners: p.mediaSource.listenerCount(), videoListeners: p.video.listenerCount() };
  });
  await check('precise_range_logic_and_single_snapshot', 'range_logic', async () => {
    const p = page();
    assert.notEqual(p.api.findFirstGap([[10, 99.5]], 10, 100), null, 'Half-second tail remains missing');
    assert.equal(p.api.findFirstGap([[10, 99.96]], 10, 100), null, 'Only configured tail tolerance is accepted');
    assert.notEqual(p.api.findFirstGap([[0, 40], [40.2, 100]], 0, 100), null, 'Internal 0.2-second gap must not be ignored');
    assert.notEqual(p.api.findFirstGap([[0, 99.96], [99.98, 100]], 0, 100), null, 'Internal 20ms near-tail gap must not be mistaken for tail tolerance');
    assert.equal(p.api.getContiguousBufferedEnd([[0, 0.2]], 0), 0.2, 'Short initial seed remains usable');
    p.state.bufferedReads = 0; p.api.readRanges(p.video); assert.equal(p.state.bufferedReads, 1);
    return { tailGap: p.api.findFirstGap([[10, 99.5]], 10, 100), internalGap: p.api.findFirstGap([[0, 40], [40.2, 100]], 0, 100), bufferedReads: p.state.bufferedReads };
  });
  await check('initial_empty_buffer_waits_for_data', 'waiting', async () => {
    const p = page({ ranges: [] }); const baseline = p.video.listenerCount();
    const run = p.api.bufferRemaining(p.video); await p.advance(2000);
    assert.ok(p.api.getRun(), 'Empty initial buffer should wait rather than finish immediately');
    p.ranges([[10, 100]]); await p.settle(run); noRunResources(p, baseline);
    assert.ok(successNotice(p), 'Complete buffer after delayed initial data should report success');
    return p.observed();
  });
  await check('buffered_target_does_not_hide_gap', 'waiting', async () => {
    const p = page({ time: 0, ranges: [[0, 10]], onSeek(target, state, video, schedule) {
      if (target > 10) {
        state.ranges = [[0, 10], [10.3, 40]];
        schedule(() => { state.ranges = [[0, 100]]; video.dispatchEvent({ type: 'progress' }); }, 4000);
      }
    } }); const baseline = p.video.listenerCount();
    const run = p.api.bufferRemaining(p.video); await p.advance(3000);
    assert.ok(p.api.getRun(), 'Task must continue while contiguous gap has not closed');
    await p.settle(run); noRunResources(p, baseline); assert.ok(successNotice(p));
    return p.observed();
  });
  await check('stall_restores_once_without_repeated_seek_loop', 'waiting', async () => {
    const p = page(); const baseline = p.video.listenerCount(); await p.settle(p.api.bufferRemaining(p.video), 70000);
    noRunResources(p, baseline); assert.ok(!successNotice(p)); assert.equal(p.video.currentTime, 10);
    assert.deepEqual(p.state.seeks, [30.5, 10]); return p.observed();
  });
  await check('near_tail_internal_gap_seeks_inside_actual_gap', 'range_logic', async () => {
    const p = page({ ranges: [[10, 99.96], [99.98, 100]], onSeek(target, state) { if (target > 99.96 && target < 99.98) state.ranges = [[10, 100]]; } });
    const baseline = p.video.listenerCount(); await p.settle(p.api.bufferRemaining(p.video), 70000); noRunResources(p, baseline);
    assert.ok(successNotice(p), 'Seek must enter the internal near-tail gap to load its missing data');
    assert.ok(p.state.seeks.some(time => time > 99.96 && time < 99.98)); return p.observed();
  });
  await check('tiny_continuous_growth_waits_until_quiet_then_advances', 'efficiency', async () => {
    let forwards = 0;
    const p = page({ onSeek(target, state, video, schedule) {
      if (target <= 10) return;
      forwards++;
      if (forwards === 1) {
        for (const [delay, edge] of [[0, 30.005], [500, 30.01], [1000, 30.015]]) schedule(() => { state.ranges = [[10, edge]]; video.dispatchEvent({ type: 'progress' }); }, delay);
      } else state.ranges = [[10, 100]];
    } });
    const baseline = p.video.listenerCount(); const start = p.state.clock; const run = p.api.bufferRemaining(p.video);
    await p.advance(2000); assert.equal(forwards, 1, 'Data still arriving in tiny increments should not cause another seek');
    await p.settle(run, 10000); noRunResources(p, baseline); assert.equal(forwards, 2); assert.ok(successNotice(p));
    return { ...p.observed(), elapsedMilliseconds: p.state.clock - start };
  });
  await check('ongoing_download_avoids_repeated_seeking', 'efficiency', async () => {
    const p = page({ ranges: [[10, 30]] }); const baseline = p.video.listenerCount();
    const run = p.api.bufferRemaining(p.video);
    p.schedule(() => p.ranges([[10, 45]]), 1000);
    p.schedule(() => p.ranges([[10, 60]]), 2000);
    p.schedule(() => p.ranges([[10, 80]]), 3000);
    p.schedule(() => p.ranges([[10, 100]]), 4000);
    await p.settle(run); noRunResources(p, baseline); assert.ok(successNotice(p));
    assert.ok(p.state.seeks.filter(time => time !== 10).length <= 1, 'Steady download should not create repeated seeks');
    return p.observed();
  });
  await check('restore_seek_failure_is_not_success', 'restore', async () => {
    const p = page({ throwSeek: value => value === 10, onSeek(target, state) { if (target > 10) state.ranges = [[10, 100]]; } });
    const baseline = p.video.listenerCount(); await p.settle(p.api.bufferRemaining(p.video)); noRunResources(p, baseline);
    assert.notEqual(p.video.currentTime, 10); assert.ok(!successNotice(p));
    return p.observed();
  });
  await check('buffer_eviction_during_restore_is_not_success', 'restore', async () => {
    const p = page({ onSeek(target, state) { state.ranges = target === 10 ? [[10, 20]] : [[10, 100]]; } });
    const baseline = p.video.listenerCount(); await p.settle(p.api.bufferRemaining(p.video)); noRunResources(p, baseline);
    assert.ok(!successNotice(p)); assert.deepEqual(p.state.ranges, [[10, 20]]);
    return p.observed();
  });
  await check('lock_kept_until_play_restoration_finishes', 'lifecycle', async () => {
    let finishPlay;
    const p = page({ paused: false, rate: 1.5, onSeek(target, state) { if (target > 10) state.ranges = [[10, 100]]; }, play(state) { return new Promise(resolve => { finishPlay = () => { state.paused = false; resolve(); }; }); } });
    const baseline = p.video.listenerCount(); const run = p.api.bufferRemaining(p.video); await p.advance(4000);
    assert.equal(typeof finishPlay, 'function'); assert.ok(p.api.getRun(), 'Run lock must remain held while play promise is pending');
    finishPlay(); await p.settle(run); noRunResources(p, baseline);
    assert.equal(p.video.paused, false); assert.equal(p.video.playbackRate, 1.5); assert.ok(successNotice(p));
    return p.observed();
  });
  await check('play_restoration_timeout_releases_resources', 'restore', async () => {
    const p = page({ paused: false, onSeek(target, state) { if (target > 10) state.ranges = [[10, 100]]; }, play() { return new Promise(() => {}); } });
    const baseline = p.video.listenerCount(); await p.settle(p.api.bufferRemaining(p.video), 12000); noRunResources(p, baseline);
    assert.ok(!successNotice(p)); assert.ok(p.video.paused);
    return p.observed();
  });
  await check('b_key_during_restoration_does_not_unlock_or_restart', 'hotkey', async () => {
    let finishPlay;
    const p = page({ paused: false, onSeek(target, state) { if (target > 10) state.ranges = [[10, 100]]; }, play(state) { return new Promise(resolve => { finishPlay = () => { state.paused = false; resolve(); }; }); } });
    const baseline = p.video.listenerCount(); const run = p.api.bufferRemaining(p.video); await p.advance(100);
    assert.equal(typeof finishPlay, 'function'); const originalRun = p.api.getRun(); const seeksBefore = p.state.seeks.length;
    p.key(); assert.equal(p.api.getRun(), originalRun); assert.equal(p.state.seeks.length, seeksBefore);
    assert.ok(p.state.notices.at(-1).includes('恢复'));
    finishPlay(); await p.settle(run); noRunResources(p, baseline); assert.ok(successNotice(p)); return p.observed();
  });
  await check('manual_user_seek_takes_over_without_old_position_restore', 'user_control', async () => {
    const p = page(); const baseline = p.video.listenerCount(); const run = p.api.bufferRemaining(p.video); await p.advance(100);
    assert.ok(p.api.getRun()); p.video.currentTime = 50; const userSeekCount = p.state.seeks.length;
    await p.settle(run, 1000); noRunResources(p, baseline); assert.equal(p.state.seeks.length, userSeekCount);
    assert.equal(p.video.currentTime, 50); assert.ok(!successNotice(p)); return p.observed();
  });
  await check('user_takeover_during_restore_immediately_releases_wait', 'user_control', async () => {
    const p = page({ paused: false, onSeek(target, state) { if (target > 10) state.ranges = [[10, 100]]; }, play() { return new Promise(() => {}); } });
    const baseline = p.video.listenerCount(); const run = p.api.bufferRemaining(p.video); await p.advance(100);
    assert.equal(p.api.getRun()?.phase, 'restoring'); const start = p.state.clock;
    p.win.dispatchEvent({ type: 'keydown', code: 'Space', isTrusted: true, target: p.doc.body, composedPath: () => [p.doc.body, p.doc] });
    await p.settle(run, 100); noRunResources(p, baseline);
    assert.ok(!successNotice(p)); return { ...p.observed(), takeoverMilliseconds: p.state.clock - start };
  });
  await check('user_seek_during_restore_keeps_manual_position', 'user_control', async () => {
    const p = page({ seekDelay: 500, onSeek(target, state) { if (target > 10) state.ranges = [[10, 100]]; } });
    const baseline = p.video.listenerCount(); const run = p.api.bufferRemaining(p.video); await p.advance(650);
    assert.equal(p.api.getRun()?.phase, 'restoring'); assert.equal(p.video.seeking, true);
    p.video.currentTime = 50; const manualSeekCount = p.state.seeks.length;
    await p.settle(run, 100); noRunResources(p, baseline);
    assert.equal(p.video.currentTime, 50); assert.equal(p.state.seeks.length, manualSeekCount); assert.ok(!successNotice(p)); return p.observed();
  });
  await check('user_rate_change_during_restore_keeps_manual_rate', 'user_control', async () => {
    const p = page({ paused: false, onSeek(target, state) { if (target > 10) state.ranges = [[10, 100]]; }, play() { return new Promise(() => {}); } });
    const baseline = p.video.listenerCount(); const run = p.api.bufferRemaining(p.video); await p.advance(100);
    assert.equal(p.api.getRun()?.phase, 'restoring'); p.video.playbackRate = 2;
    await p.settle(run, 100); noRunResources(p, baseline);
    assert.equal(p.video.playbackRate, 2); assert.ok(!successNotice(p)); return p.observed();
  });
  await check('final_buffer_read_failure_still_releases_lock_and_resources', 'cleanup', async () => {
    const p = page({ onSeek(target, state) { if (target > 10) state.ranges = [[10, 100]]; else state.bufferedThrows = true; }, bufferedThrows: state => state.bufferedThrows });
    const baseline = p.video.listenerCount(); let rejection = null;
    try { await p.settle(p.api.bufferRemaining(p.video)); } catch (error) { rejection = error.message; }
    noRunResources(p, baseline); assert.ok(!successNotice(p)); return { ...p.observed(), rejection };
  });
  await check('automatic_unpause_is_contained_during_buffering', 'playback_control', async () => {
    const p = page(); const baseline = p.video.listenerCount(); const run = p.api.bufferRemaining(p.video); await p.advance(100);
    await p.video.play(); assert.equal(p.video.paused, true, 'Automatic player play event must pause the buffering scanner again');
    p.key(); await p.settle(run, 1000); noRunResources(p, baseline); assert.ok(!successNotice(p)); return p.observed();
  });
  for (const [type, classes, code] of [['pointerdown', ['ytp-large-play-button'], undefined], ['keydown', ['ytp-play-button'], 'Enter']]) await check(`manual_${type}_${classes[0]}_takes_over`, 'user_control', async () => {
    const p = page(); const baseline = p.video.listenerCount(); const button = new p.win.Element('button'); button.classes = new Set(classes); p.player.appendChild(button);
    const run = p.api.bufferRemaining(p.video); await p.advance(100); const seeksBefore = p.state.seeks.length;
    p.win.dispatchEvent({ type, code, isTrusted: true, target: button, composedPath: () => [button, p.player, p.doc] });
    await p.settle(run, 100); noRunResources(p, baseline); assert.equal(p.state.seeks.length, seeksBefore); assert.ok(!successNotice(p)); return p.observed();
  });
  await check('native_remove_sourceopen_track_rebuild_stops_safely', 'mse_guard', async () => {
    const p = page(); const baseline = p.video.listenerCount(); const run = p.api.bufferRemaining(p.video); await p.advance(100);
    p.mediaSource.readyState = 'ended'; const rebuild = () => p.mediaSource.addSourceBuffer('rebuilt-audio');
    p.mediaSource.addEventListener('sourceopen', rebuild, { once: true }); const seeksBefore = p.state.seeks.length;
    p.mainBuffer.remove(0, 10); await p.settle(run, 100); noRunResources(p, baseline);
    assert.equal(p.state.seeks.length, seeksBefore); assert.ok(!successNotice(p)); return { ...p.observed(), nativeCalls: p.state.nativeRemoves, sourceBufferCount: p.mediaSource.sourceBuffers.length };
  });
  await check('observed_final_timestamp_shrink_updates_target_and_restores', 'duration_adjustment', async () => {
    const initialDuration = 1341.941, finalDuration = 1341.938167, originalTime = 957.888931;
    let p, acceptedTarget, anchoredDuration;
    p = page({ duration: initialDuration, time: originalTime, ranges: [[930.001, 1000]], onSeek(target, state, video) {
      if (target <= originalTime) return;
      state.duration = finalDuration; p.mediaSource.duration = finalDuration;
      state.ranges = [[930.001, finalDuration]]; p.mainBuffer.ranges = state.ranges.map(range => [...range]);
      video.dispatchEvent({ type: 'durationchange' });
      p.api.assertRunIsCurrent(p.api.getRun());
      acceptedTarget = p.api.getRun().end; anchoredDuration = p.api.getRun().sourceSnapshot.duration;
      p.mainBuffer.remove(0, target);
    } });
    const baseline = p.video.listenerCount(); await p.settle(p.api.bufferRemaining(p.video)); noRunResources(p, baseline);
    assert.ok(successNotice(p)); assert.equal(p.video.currentTime, originalTime); assert.equal(p.video.paused, true);
    assert.equal(acceptedTarget, finalDuration); assert.equal(anchoredDuration, initialDuration);
    assert.equal(p.state.nativeRemoves[0].start, finalDuration, 'Guard must use the corrected current MediaSource duration');
    assert.equal(p.api.findFirstGap(p.state.ranges, originalTime, finalDuration), null);
    return { ...p.observed(), initialDuration, finalDuration, anchoredDuration, acceptedTarget, nativeCalls: p.state.nativeRemoves };
  });
  await check('small_duration_growth_uses_corrected_end_without_loosening_coverage', 'duration_adjustment', async () => {
    let p, acceptedTarget;
    p = page({ onSeek(target, state) {
      if (target <= 10) return;
      state.duration = 100.006; p.mediaSource.duration = state.duration;
      state.ranges = [[10, state.duration]]; p.mainBuffer.ranges = state.ranges.map(range => [...range]);
      p.api.assertRunIsCurrent(p.api.getRun()); acceptedTarget = p.api.getRun().end;
    } });
    const baseline = p.video.listenerCount(); await p.settle(p.api.bufferRemaining(p.video)); noRunResources(p, baseline);
    assert.ok(successNotice(p)); assert.equal(acceptedTarget, 100.006); assert.equal(p.video.currentTime, 10);
    assert.notEqual(p.api.findFirstGap([[10, 99.96], [99.98, 100.006]], 10, 100.006), null, 'Internal gaps remain strict after a duration correction');
    assert.notEqual(p.api.findFirstGap([[10, 99.95]], 10, 100.006), null, 'Corrected endpoint still enforces the original 50ms tail tolerance');
    return { ...p.observed(), acceptedTarget };
  });
  await check('small_duration_correction_during_restore_keeps_original_position', 'duration_adjustment', async () => {
    let p;
    p = page({ onSeek(target, state) {
      if (target > 10) state.ranges = [[10, 100]];
      else { state.duration = 99.995; p.mediaSource.duration = state.duration; state.ranges = [[10, state.duration]]; }
    } });
    const baseline = p.video.listenerCount(); await p.settle(p.api.bufferRemaining(p.video)); noRunResources(p, baseline);
    assert.ok(successNotice(p)); assert.equal(p.video.currentTime, 10); assert.equal(p.video.paused, true);
    return p.observed();
  });
  await check('duration_corrections_are_bounded_to_initial_snapshot', 'duration_adjustment', async () => {
    const p = page(); const baseline = p.video.listenerCount(); const task = p.api.bufferRemaining(p.video); await p.advance(100);
    const run = p.api.getRun(); assert.ok(run);
    for (const duration of [99.996, 99.992]) {
      p.state.duration = duration; p.mediaSource.duration = duration; p.fire('durationchange'); await p.advance(10);
      assert.equal(p.api.getRun(), run); assert.equal(run.end, duration); assert.equal(run.sourceSnapshot.duration, 100);
    }
    const seeksBefore = p.state.seeks.length;
    p.state.duration = 99.988; p.mediaSource.duration = 99.988; p.fire('durationchange');
    await p.settle(task, 100); noRunResources(p, baseline);
    assert.equal(p.state.seeks.length, seeksBefore, 'Cumulative change beyond 10ms must not restore an old position');
    assert.ok(!successNotice(p)); return { ...p.observed(), initialSnapshotDuration: run.sourceSnapshot.duration, lastAcceptedEnd: run.end };
  });
  await check('restore_status_throw_still_releases_lock_and_resources', 'cleanup', async () => {
    const p = page({ onSeek(target, state) { if (target > 10) state.ranges = [[10, 100]]; } }); const baseline = p.video.listenerCount();
    const getter = p.doc.getElementById; let threw = false;
    p.doc.getElementById = id => { if (!threw && p.api.getRun()?.phase === 'restoring') { threw = true; throw new Error('Simulated status lookup failure'); } return getter(id); };
    let rejection = null; try { await p.settle(p.api.bufferRemaining(p.video)); } catch (error) { rejection = error.message; }
    assert.equal(threw, true); noRunResources(p, baseline); assert.ok(!successNotice(p)); return { ...p.observed(), rejection };
  });
  for (const [id, mutate] of [
    ['source_url', p => { p.video.currentSrc = 'blob:other'; }],
    ['source_object', p => { p.video.srcObject = {}; }],
    ['duration', p => { p.state.duration = 30; }],
    ['advertisement', p => { p.state.ad = true; }],
    ['page_identity', p => { p.win.location.href = 'https://www.youtube.com/watch?v=other-video'; }],
    ['quality', p => { p.player.getPlaybackQuality = () => 'hd720'; }],
    ['track_generation', p => { p.mediaSource.addSourceBuffer('new-audio'); }],
  ]) await check(`media_change_${id}_stops_without_old_restore`, 'run_identity', async () => {
    const p = page(); if (id === 'quality') p.player.getPlaybackQuality = () => 'hd1080';
    const baseline = p.video.listenerCount(); const run = p.api.bufferRemaining(p.video); await p.advance(2500);
    assert.ok(p.api.getRun()); const seeksBeforeChange = p.state.seeks.length; mutate(p); p.fire('durationchange');
    await p.settle(run); noRunResources(p, baseline); assert.equal(p.state.seeks.length, seeksBeforeChange, 'Changed media must not receive original-time restore seek'); assert.ok(!successNotice(p));
    return p.observed();
  });
  await check('b_key_cancel_immediately_wakes_wait', 'hotkey', async () => {
    const p = page(); const baseline = p.video.listenerCount(); p.key(); await p.advance(2500);
    assert.ok(p.api.getRun()); const start = p.state.clock; p.key(); await p.advance(50);
    noRunResources(p, baseline); assert.ok(!successNotice(p)); assert.equal(p.video.currentTime, 10);
    return { ...p.observed(), cancellationMilliseconds: p.state.clock - start };
  });
  await check('editable_repeat_composition_and_modifier_keys_ignored', 'hotkey', async () => {
    const p = page(); const input = new p.win.Element('input'); input.editable = true;
    for (const overrides of [{ target: input }, { composedPath: () => [input, p.doc.body, p.doc] }, { repeat: true }, { isComposing: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }]) {
      const event = p.key(overrides); assert.equal(p.api.getRun(), null); assert.equal(event.prevented, 0);
    }
    return { activeRun: Boolean(p.api.getRun()), noticeCount: p.state.notices.length };
  });
  await check('legacy_loaded_marker_prevents_competing_b_handlers', 'compatibility', async () => {
    const p = page(); p.win[Symbol.for('youtube-buffer-remaining.hotkey.v6')] = true; const event = p.key();
    assert.equal(p.api.getRun(), null); assert.equal(event.prevented, 0); assert.equal(event.stopped, 0);
    assert.deepEqual(p.state.seeks, []); assert.equal(p.state.pauseCalls, 0); assert.ok(p.state.notices.at(-1).includes('原版'));
    return { ...p.observed(), prevented: event.prevented, stopped: event.stopped };
  });
  await check('fullscreen_notice_uses_visible_parent', 'status', async () => {
    const p = page({ fullscreen: true }); p.api.showStatus('Fullscreen status', true);
    const node = [...p.nodes.values()].find(value => value.textContent === 'Fullscreen status');
    assert.ok(node); assert.equal(node.parentNode, p.player);
    p.doc.fullscreenElement = null; p.api.showStatus('Normal status', true); assert.equal(node.parentNode, p.doc.documentElement);
    return { statusParents: p.state.statusParents, finalText: node.textContent };
  });

  const afterSha256 = crypto.createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
  assert.equal(afterSha256, sha256, 'Candidate must not be changed by the simulation');
  const output = {
    date: '2026-10-15', method: 'Generated candidate executed with temporary in-memory VM hooks. Virtual media, native asynchronous removal events and virtual timers are modeled; no browser, network, media download or real-time wait.',
    limitation: 'Passing simulations establish code behavior for modeled inputs, not Firefox/YouTube acceptance or real media throughput. MSE browser eviction remains outside script control.',
    source: sourcePath, sourceVersion: source.match(/@version\s+(\S+)/)?.[1], sourceSha256: sha256, sourceUnchanged: true,
    passed: scenarios.filter(result => result.passed).length, failed: scenarios.filter(result => !result.passed).length, scenarios,
  };
  fs.mkdirSync(path.dirname(outputPath), { recursive: true }); fs.writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ outputPath, sourceVersion: output.sourceVersion, passed: output.passed, failed: output.failed })}\n`);
  if (output.failed) process.exitCode = 1;
}
main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
