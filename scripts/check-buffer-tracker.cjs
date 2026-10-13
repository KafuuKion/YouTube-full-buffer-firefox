const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const source = fs.readFileSync(path.join(__dirname, '../src/buffer-tracker.js'), 'utf8');
const results = [];

function environment(options = {}) {
  const queue = [];
  class Target {
    constructor() { this.listeners = new Map(); }
    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(listener);
    }
    removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
    dispatch(type) { for (const listener of this.listeners.get(type) || []) listener({ type, target: this }); }
    listenerCount() { return [...this.listeners.values()].reduce((count, set) => count + set.size, 0); }
  }
  class List extends Target {
    constructor() { super(); this.items = []; }
    [Symbol.iterator]() { return this.items.values(); }
  }
  class SourceBuffer extends Target {
    constructor(parent) { super(); this.parent = parent; this.updating = false; this.calls = []; this.ranges = [[0, 100]]; }
    get buffered() {
      const ranges = this.ranges;
      return { length: ranges.length, start: (index) => ranges[index][0], end: (index) => ranges[index][1] };
    }
    remove(start, end) {
      if (!(this instanceof SourceBuffer)) throw new TypeError('Illegal invocation');
      if (arguments.length < 2) throw new TypeError('Missing arguments');
      start = +start;
      end = +end;
      if (!Number.isFinite(start)) throw new TypeError('Invalid start');
      if (!this.parent.sourceBuffers.items.includes(this) || this.updating) {
        const error = new Error('Invalid state'); error.name = 'InvalidStateError'; throw error;
      }
      if (Number.isNaN(this.parent.duration) || start < 0 || start > this.parent.duration
        || end <= start || Number.isNaN(end)) throw new TypeError('Invalid range');
      if (this.parent.readyState === 'ended') {
        this.parent.readyState = 'open'; queue.push(() => this.parent.dispatch('sourceopen'));
      }
      this.calls.push([start, end]);
      this.updating = true;
      queue.push(() => this.dispatch('updatestart'));
      queue.push(() => {
        this.ranges = this.ranges.flatMap(([from, to]) => {
          if (start >= to || end <= from) return [[from, to]];
          const retained = [];
          if (from < start) retained.push([from, start]);
          if (end < to) retained.push([end, to]);
          return retained;
        });
        this.updating = false; this.dispatch('update'); this.dispatch('updateend');
      });
    }
  }
  class MediaSource extends Target {
    constructor() { super(); this.sourceBuffers = new List(); this.duration = 100; this.readyState = 'open'; }
    addSourceBuffer() {
      const buffer = new SourceBuffer(this); this.sourceBuffers.items.push(buffer);
      queue.push(() => this.sourceBuffers.dispatch('addsourcebuffer')); return buffer;
    }
    removeSourceBuffer(buffer) {
      const index = this.sourceBuffers.items.indexOf(buffer);
      if (index < 0) throw new Error('Unknown buffer');
      this.sourceBuffers.items.splice(index, 1);
      queue.push(() => this.sourceBuffers.dispatch('removesourcebuffer'));
    }
  }
  let nextURL = 0;
  const URL = { createObjectURL: () => `blob:test-${++nextURL}`, revokeObjectURL() {} };
  const native = { add: MediaSource.prototype.addSourceBuffer, remove: SourceBuffer.prototype.remove, create: URL.createObjectURL };
  const context = vm.createContext({ window: { MediaSource, URL }, WeakMap, WeakRef: options.noWeakRef ? undefined : WeakRef, Map, Set, FinalizationRegistry, Reflect, Object, Array, Number, Error });
  vm.runInContext(`${source}\nthis.tracker = createBufferTracker();`, context);
  const tracker = context.tracker;
  function player() {
    const mediaSource = new MediaSource();
    const buffer = mediaSource.addSourceBuffer('video/mock');
    const video = new Target(); video.srcObject = null; video.src = URL.createObjectURL(mediaSource); video.currentSrc = video.src;
    return { mediaSource, buffer, video };
  }
  function flush() { while (queue.length) queue.shift()(); }
  return { tracker, player, flush, MediaSource, SourceBuffer, URL, native };
}

function check(name, body) {
  try { body(); results.push({ name, pass: true }); }
  catch (error) { results.push({ name, pass: false, error: error.stack }); }
}

check('URL识别与SourceBuffer原型保持原样', () => {
  const env = environment(); const p = env.player();
  const identity = env.tracker.identify(p.video);
  assert.equal(identity.mediaSource, p.mediaSource); assert.equal(identity.generation, 1);
  env.tracker.protect(p.video, { isCurrent: () => true });
  assert.equal(env.SourceBuffer.prototype.remove, env.native.remove);
});
check('保护调用保留原生updating与完成事件', () => {
  const env = environment(); const p = env.player(); const events = [];
  env.flush(); env.tracker.protect(p.video, { isCurrent: () => true });
  for (const event of ['updatestart', 'update', 'updateend']) p.buffer.addEventListener(event, () => events.push(event));
  p.buffer.remove(0, 80);
  assert.deepEqual(p.buffer.calls, [[100, Infinity]]); assert.equal(p.buffer.updating, true); assert.deepEqual(events, []);
  env.flush(); assert.equal(p.buffer.updating, false); assert.deepEqual(events, ['updatestart', 'update', 'updateend']); assert.deepEqual(p.buffer.ranges, [[0, 100]]);
});
check('合法duration起点及Infinity终点', () => {
  const env = environment(); const p = env.player(); env.tracker.protect(p.video, { isCurrent: () => true });
  p.buffer.remove(100, Infinity); env.flush(); assert.deepEqual(p.buffer.ranges, [[0, 100]]);
});
check('其他播放器照常删除', () => {
  const env = environment(); const first = env.player(); const second = env.player();
  env.tracker.protect(first.video, { isCurrent: () => true }); second.buffer.remove(0, 20); env.flush();
  assert.deepEqual(second.buffer.ranges, [[20, 100]]); assert.deepEqual(first.buffer.ranges, [[0, 100]]);
});
for (const [name, args, errorName] of [
  ['负起点', [-1, 20], 'TypeError'], ['超时长起点', [101, 102], 'TypeError'], ['NaN起点', [NaN, 20], 'TypeError'],
  ['无限起点', [Infinity, Infinity], 'TypeError'], ['反向终点', [20, 10], 'TypeError'], ['NaN终点', [20, NaN], 'TypeError'],
  ['缺少终点', [10], 'TypeError'], ['BigInt参数', [1n, 20], 'TypeError'],
]) check(`保留${name}原生异常并解除保护`, () => {
  const env = environment(); const p = env.player(); const faults = [];
  env.tracker.protect(p.video, { isCurrent: () => true, onFault: (...args) => faults.push(args) });
  assert.throws(() => p.buffer.remove(...args), { name: errorName }); assert.equal(Object.hasOwn(p.buffer, 'remove'), false); assert.equal(faults.length, 1); assert.equal(p.video.listenerCount(), 0);
});
check('updating的InvalidStateError不被掩盖', () => {
  const env = environment(); const p = env.player(); env.tracker.protect(p.video, { isCurrent: () => true }); p.buffer.updating = true;
  assert.throws(() => p.buffer.remove(0, 20), { name: 'InvalidStateError' }); assert.equal(Object.hasOwn(p.buffer, 'remove'), false);
});
check('数字字符串保留原生转换且明确停止保护', () => {
  const env = environment(); const p = env.player(); const faults = [];
  env.tracker.protect(p.video, { isCurrent: () => true, onFault: (...args) => faults.push(args) });
  p.buffer.remove('0', '10'); env.flush(); assert.deepEqual(p.buffer.ranges, [[10, 100]]); assert.equal(faults.length, 1); assert.equal(faults[0][1], false);
});
check('对象参数只转换一次', () => {
  const env = environment(); const p = env.player(); let count = 0; env.tracker.protect(p.video, { isCurrent: () => true });
  p.buffer.remove({ valueOf() { count += 1; return 0; } }, 10); env.flush(); assert.equal(count, 1);
});
for (const operation of ['add', 'remove']) check(`${operation}媒体轨道立即增加generation并报告unsafeSource`, () => {
  const env = environment(); const p = env.player(); const faults = []; const before = env.tracker.identify(p.video).generation; env.flush();
  env.tracker.protect(p.video, { isCurrent: () => true, onFault: (...args) => faults.push(args) });
  if (operation === 'add') p.mediaSource.addSourceBuffer('audio/mock'); else p.mediaSource.removeSourceBuffer(p.buffer);
  assert.equal(env.tracker.identify(p.video).generation, before + 1); assert.equal(faults.length, 1); assert.equal(faults[0][1], true); env.flush(); assert.equal(faults.length, 1);
});
check('来源切换立即解除旧保护', () => {
  const env = environment(); const p = env.player(); const next = env.player(); const faults = [];
  env.tracker.protect(p.video, { isCurrent: () => true, onFault: (...args) => faults.push(args) });
  p.video.src = next.video.src; p.video.currentSrc = next.video.src; p.video.dispatch('loadstart');
  assert.equal(Object.hasOwn(p.buffer, 'remove'), false); assert.equal(faults.length, 1); assert.equal(faults[0][1], true);
});
check('媒体断开立即解除且不留下监听器', () => {
  const env = environment(); const p = env.player(); const faults = [];
  env.tracker.protect(p.video, { isCurrent: () => true, onFault: (...args) => faults.push(args) });
  p.mediaSource.readyState = 'closed'; p.mediaSource.dispatch('sourceclose'); assert.equal(faults[0][1], true); assert.equal(p.mediaSource.listenerCount(), 0); assert.equal(p.mediaSource.sourceBuffers.listenerCount(), 0); assert.equal(p.video.listenerCount(), 0);
});
check('撤销URL后已连接播放器仍可识别', () => {
  const env = environment(); const p = env.player(); env.URL.revokeObjectURL(p.video.src); assert.equal(env.tracker.identify(p.video).mediaSource, p.mediaSource);
});
check('后安装的实例包装不被release覆盖', () => {
  const env = environment(); const p = env.player(); const release = env.tracker.protect(p.video, { isCurrent: () => true }); const guarded = p.buffer.remove; let calls = 0;
  function extension(...args) { calls += 1; return Reflect.apply(guarded, this, args); } p.buffer.remove = extension;
  release(); assert.equal(p.buffer.remove, extension); p.buffer.remove(0, 10); env.flush(); assert.equal(calls, 1); assert.deepEqual(p.buffer.ranges, [[10, 100]]);
});
check('后安装的原型包装可接手且停止旧保护', () => {
  const env = environment(); const p = env.player(); const faults = []; env.tracker.protect(p.video, { isCurrent: () => true, onFault: (...args) => faults.push(args) }); let calls = 0;
  const previous = env.SourceBuffer.prototype.remove; env.SourceBuffer.prototype.remove = function (...args) { calls += 1; return Reflect.apply(previous, this, args); };
  p.buffer.remove(0, 10); env.flush(); assert.equal(calls, 1); assert.equal(faults.length, 1); assert.deepEqual(p.buffer.ranges, [[10, 100]]);
});
check('后安装全局钩子不会被dispose覆盖', () => {
  const env = environment(); const previous = env.MediaSource.prototype.addSourceBuffer;
  function extension(...args) { return Reflect.apply(previous, this, args); } env.MediaSource.prototype.addSourceBuffer = extension;
  env.tracker.dispose(); assert.equal(env.MediaSource.prototype.addSourceBuffer, extension); assert.equal(env.URL.createObjectURL, env.native.create);
});
check('扩展冻结实例包装后release仍可安全停用', () => {
  const env = environment(); const p = env.player(); const release = env.tracker.protect(p.video, { isCurrent: () => true });
  Object.defineProperty(p.buffer, 'remove', { configurable: false, writable: false });
  release(); p.buffer.remove(0, 10); env.flush(); assert.deepEqual(p.buffer.ranges, [[10, 100]]); assert.equal(p.video.listenerCount(), 0);
});
check('扩展冻结全局钩子后dispose仍可安全停用', () => {
  const env = environment(); Object.defineProperty(env.MediaSource.prototype, 'addSourceBuffer', { configurable: false, writable: false });
  env.tracker.dispose(); assert.equal(env.tracker.available, false); const p = env.player(); assert.equal(p.mediaSource.sourceBuffers.items.length, 1);
});
check('重复release幂等并释放全部监听器', () => {
  const env = environment(); const p = env.player(); const release = env.tracker.protect(p.video, { isCurrent: () => true }); release(); release();
  assert.equal(p.video.listenerCount(), 0); assert.equal(p.mediaSource.sourceBuffers.listenerCount(), 0); assert.equal(p.mediaSource.listenerCount(), 0); assert.equal(p.buffer.remove, env.native.remove);
});
check('dispose主动解除保护且不调用旧任务fault', () => {
  const env = environment(); const p = env.player(); const faults = []; env.tracker.protect(p.video, { isCurrent: () => true, onFault: (...args) => faults.push(args) }); env.tracker.dispose();
  assert.equal(env.tracker.available, false); assert.equal(faults.length, 0); assert.equal(p.buffer.remove, env.native.remove); assert.equal(p.video.listenerCount(), 0); assert.equal(env.tracker.identify(p.video), null);
});
check('部分安装失败会完整回滚', () => {
  const env = environment({ noWeakRef: true }); assert.equal(env.tracker.available, false); assert.ok(env.tracker.error); assert.equal(env.MediaSource.prototype.addSourceBuffer, env.native.add); assert.equal(env.URL.createObjectURL, env.native.create);
});
for (const duration of [Infinity, NaN]) check(`${String(duration)}媒体时长拒绝保护`, () => {
  const env = environment(); const p = env.player(); p.mediaSource.duration = duration; assert.throws(() => env.tracker.protect(p.video, { isCurrent: () => true })); assert.equal(Object.hasOwn(p.buffer, 'remove'), false);
});
check('缓冲末端越过时长时报告限制并停止保护', () => {
  const env = environment(); const p = env.player(); const faults = []; env.tracker.protect(p.video, { isCurrent: () => true, onFault: (...args) => faults.push(args) }); p.buffer.ranges = [[0, 100.01]];
  p.buffer.remove(0, 10); assert.equal(faults[0][1], true); assert.equal(Object.hasOwn(p.buffer, 'remove'), false);
});
check('旧任务失效后不影响新任务回调', () => {
  const env = environment(); const p = env.player(); const faults = []; let current = true;
  const release = env.tracker.protect(p.video, { isCurrent: () => current, onFault: (...args) => faults.push(args) }); const oldGuard = p.buffer.remove; current = false;
  oldGuard.call(p.buffer, 0, 10); env.flush(); release(); env.tracker.protect(p.video, { isCurrent: () => true, onFault: (...args) => faults.push(args) });
  oldGuard.call(p.buffer, 0, 10); env.flush(); assert.equal(faults.length, 0);
});
check('同源已有任务拒绝第二次保护', () => {
  const env = environment(); const p = env.player(); env.tracker.protect(p.video, { isCurrent: () => true }); assert.throws(() => env.tracker.protect(p.video, { isCurrent: () => true }));
});
check('无法映射的已有blob来源明确拒绝', () => {
  const env = environment(); const p = env.player(); p.video.src = p.video.currentSrc = 'blob:untracked'; assert.equal(env.tracker.identify(p.video), null); assert.throws(() => env.tracker.protect(p.video, { isCurrent: () => true }));
});

const report = { date: '2026-10-13', method: 'Node VM中的无依赖MSE行为模拟，未调用浏览器、下载媒体或测量真实取流', sourceSha256: crypto.createHash('sha256').update(source).digest('hex'), count: results.length, passed: results.filter((item) => item.pass).length, results };
fs.writeFileSync(path.join(__dirname, '../data/buffer-tracker-2026-10-13.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ count: report.count, passed: report.passed, failures: results.filter((item) => !item.pass) }, null, 2));
process.exitCode = report.count === report.passed ? 0 : 1;
