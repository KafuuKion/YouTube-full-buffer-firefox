// ==UserScript==
// @name         YouTube Buffer Remaining Video Preview (B)
// @namespace    local.youtube-buffer-remaining-preview
// @version      2.0.0-preview.2
// @description  按B缓冲剩余视频，再按B取消；完成后核对位置和实际缓冲区。
// @match        https://www.youtube.com/*
// @match        https://youtube.com/*
// @match        https://m.youtube.com/*
// @run-at       document-start
// @sandbox      raw
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  'use strict';
  const INSTANCE = Symbol.for('youtube-buffer-remaining.preview.v2');
  const LEGACY_INSTANCE = Symbol.for('youtube-buffer-remaining.hotkey.v6');
  if (window[INSTANCE]) return;
  window[INSTANCE] = true;

  /*__BUFFER_TRACKER__*/

  const GAP_EPSILON = 1e-6;
  const TAIL_TOLERANCE = 0.05;
  const DURATION_ADJUSTMENT_LIMIT = 0.01;
  const PROGRESS_THRESHOLD = 0.02;
  const POSITION_TOLERANCE = 0.25;
  const POLL_MS = 1000;
  const QUIET_MS = 1500;
  const STALL_MS = 60_000;
  const RESTORE_MS = 8000;
  const PLAY_TIMEOUT_MS = 5000;
  const MAX_RUN_MS = 30 * 60_000;
  const MAX_STEPS = 600;
  const TOAST_ID = 'yt-buffer-remaining-preview-status';
  let activeRun = null;
  let toastTimer = 0;
  let readyTimer = 0;
  let tracker;
  try {
    tracker = createBufferTracker();
  } catch (error) {
    tracker = { available: false, error: error.message, identify: () => null, protect() { throw error; }, dispose() {} };
  }
  const now = () => window.performance?.now?.() ?? Date.now();

  function getVideo() {
    return document.querySelector('#movie_player video.html5-main-video') || document.querySelector('ytd-player video') || document.querySelector('video.html5-main-video');
  }

  function getPlayer(video) {
    const player = document.querySelector('#movie_player');
    return player?.contains(video) ? player : null;
  }

  function getVideoIdentity() {
    const url = new URL(location.href);
    return url.searchParams.get('v') || url.pathname;
  }

  function isVideoRoute() {
    return location.pathname === '/watch' || ['/shorts/', '/live/', '/embed/'].some(path => location.pathname.startsWith(path));
  }

  function isEditableTarget(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    return path.some(node => node instanceof Element && (node.isContentEditable || node.closest('input, textarea, select, [role="textbox"]')));
  }

  function isAdPlaying(video) {
    const player = getPlayer(video);
    return Boolean(player?.classList.contains('ad-showing') || player?.classList.contains('ytp-ad-player-active') || player?.querySelector('.ad-showing, .ytp-ad-player-active'));
  }

  function isLive(video) {
    if (!Number.isFinite(video.duration)) return true;
    try {
      const response = getPlayer(video)?.getPlayerResponse?.();
      return Boolean(response?.videoDetails?.isLive || response?.playabilityStatus?.liveStreamability);
    } catch (_) {
      return false;
    }
  }

  function pauseVideo(video) {
    try { getPlayer(video)?.pauseVideo?.(); } catch (_) { /* Native pause remains available. */ }
    video.pause();
  }

  function formatTime(seconds) {
    const value = Math.max(0, Math.floor(seconds));
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const remainder = String(value % 60).padStart(2, '0');
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${remainder}` : `${minutes}:${remainder}`;
  }

  function moveStatus(node) {
    const fullscreen = document.fullscreenElement;
    const parent = fullscreen && !['VIDEO', 'AUDIO', 'IFRAME'].includes(fullscreen.tagName) ? fullscreen : document.documentElement;
    if (parent && node.parentNode !== parent) parent.appendChild(node);
  }

  function showStatus(message, persistent = false) {
    let node = document.getElementById(TOAST_ID);
    if (!node) {
      node = document.createElement('div');
      node.id = TOAST_ID;
      node.setAttribute('role', 'status');
      node.setAttribute('aria-live', 'polite');
      Object.assign(node.style, { position: 'fixed', zIndex: '2147483647', left: '50%', top: '24px', transform: 'translateX(-50%)', maxWidth: 'min(90vw, 620px)', padding: '10px 16px', borderRadius: '8px', background: 'rgba(20,20,20,0.92)', color: '#fff', font: '14px/1.45 system-ui,sans-serif', textAlign: 'center', pointerEvents: 'none' });
    }
    moveStatus(node);
    if (node.textContent !== message) node.textContent = message;
    window.clearTimeout(toastTimer);
    if (!persistent) toastTimer = window.setTimeout(() => node.remove(), 5000);
  }

  function announceReady() {
    window.clearTimeout(readyTimer);
    readyTimer = window.setTimeout(() => {
      if (activeRun || !isVideoRoute()) return;
      if (window[LEGACY_INSTANCE]) {
        showStatus('检测到原版B键脚本。使用优化预览版前，请停用原版并刷新页面。');
      } else {
        showStatus(getVideo() ? 'B键优化预览版已加载。按B开始，缓冲期间再按B取消。' : 'B键优化预览版已加载，正在等待视频播放器。');
      }
    }, 350);
  }

  function readRanges(video) {
    const buffered = video.buffered;
    const ranges = [];
    for (let index = 0; index < buffered.length; index++) ranges.push([buffered.start(index), buffered.end(index)]);
    return ranges;
  }

  function findFirstGap(ranges, from, to) {
    let cursor = from;
    for (const [start, end] of ranges) {
      if (cursor >= to - GAP_EPSILON) return null;
      if (end <= cursor + GAP_EPSILON) continue;
      if (start >= to) break;
      if (start > cursor + GAP_EPSILON) return { start: cursor, end: Math.min(start, to) };
      cursor = Math.max(cursor, end);
    }
    return cursor >= to - TAIL_TOLERANCE ? null : { start: cursor, end: to };
  }

  function getContiguousBufferedEnd(ranges, from) {
    let edge = from;
    let found = false;
    for (const [start, end] of ranges) {
      if (end <= edge + GAP_EPSILON) continue;
      if (start > edge + GAP_EPSILON) break;
      edge = Math.max(edge, end);
      found = true;
    }
    return found ? edge : null;
  }

  function bufferedPercent(ranges, from, to) {
    if (to <= from) return 100;
    const covered = ranges.reduce((sum, [start, end]) => sum + Math.max(0, Math.min(end, to) - Math.max(start, from)), 0);
    return Math.min(99, Math.floor(covered / (to - from) * 100));
  }

  function captureSource(video) {
    const owner = tracker.identify(video);
    let quality = null;
    let playerId = null;
    try {
      const player = getPlayer(video);
      quality = player?.getPlaybackQuality?.() || null;
      playerId = player?.getVideoData?.()?.video_id || null;
    } catch (_) { /* Native source identity still applies. */ }
    return { src: video.currentSrc || video.src || '', srcObject: video.srcObject || null, duration: video.duration, mediaSource: owner?.mediaSource || null, generation: owner?.generation ?? null, quality, playerId };
  }

  function sourceMatches(run) {
    if (getVideo() !== run.video || run.video.isConnected === false || getVideoIdentity() !== run.identity || isAdPlaying(run.video)) return false;
    const current = captureSource(run.video);
    const original = run.sourceSnapshot;
    const sameTrackedSource = Boolean(original.mediaSource && current.mediaSource === original.mediaSource && current.generation === original.generation);
    if (current.src !== original.src || current.srcObject !== original.srcObject || (original.mediaSource && !sameTrackedSource) || (original.quality && current.quality && current.quality !== original.quality) || (original.playerId && current.playerId && current.playerId !== original.playerId)) return false;
    // Final media timestamps can slightly correct the initial declared duration.
    // Keep the initial snapshot as the fixed anchor so small changes cannot drift.
    if (!Number.isFinite(current.duration) || current.duration <= 0 || Math.abs(current.duration - original.duration) > DURATION_ADJUSTMENT_LIMIT || (current.duration !== original.duration && !sameTrackedSource)) return false;
    run.end = current.duration;
    return true;
  }

  function stopRun(run, reason, message, restoreAllowed = true) {
    if (activeRun !== run) return;
    if (!run.stopReason || !restoreAllowed) {
      run.stopReason = reason;
      run.stopMessage = message;
    }
    if (!restoreAllowed) run.restoreAllowed = false;
    run.wake?.();
  }

  function assertRunIsCurrent(run, { allowStopped = false, checkBudget = true } = {}) {
    if (activeRun !== run) throw new Error('缓冲任务已停止。');
    if (!sourceMatches(run)) {
      run.stopReason = 'source';
      run.stopMessage = '视频、画质或媒体源已变化，旧缓冲任务已停止。';
      run.restoreAllowed = false;
      throw new Error(run.stopMessage);
    }
    if (run.video.error) {
      run.restoreAllowed = false;
      throw new Error('播放器出现媒体错误，缓冲任务已停止。');
    }
    if (!run.restoreAllowed) throw new Error(run.stopMessage || '已停止恢复，由当前播放器继续控制播放。');
    if (!allowStopped && run.stopReason) throw new Error(run.stopMessage);
    if (checkBudget && now() - run.startedAt >= MAX_RUN_MS) throw new Error('已达到30分钟运行上限，缓冲未完成。');
  }

  function waitForCondition(run, inspect, { timeoutMs = 0, allowStopped = false, checkBudget = true, timeoutMessage = '等待播放器状态超时。' } = {}) {
    const deadline = timeoutMs ? now() + timeoutMs : Infinity;
    const events = ['progress', 'canplay', 'loadeddata', 'seeked', 'timeupdate', 'durationchange', 'error', 'stalled', 'waiting'];
    return new Promise((resolve, reject) => {
      let finished = false;
      let pollTimer = 0;
      const cleanup = () => {
        window.clearInterval(pollTimer);
        events.forEach(name => run.video.removeEventListener(name, check));
        if (run.wake === check) run.wake = null;
      };
      const finish = error => {
        if (finished) return;
        finished = true;
        cleanup();
        if (error) reject(error); else resolve();
      };
      const check = () => {
        if (finished) return;
        try {
          assertRunIsCurrent(run, { allowStopped, checkBudget });
          if (inspect()) return finish();
          if (now() >= deadline) throw new Error(timeoutMessage);
        } catch (error) { finish(error); }
      };
      run.wake = check;
      pollTimer = window.setInterval(check, POLL_MS);
      events.forEach(name => run.video.addEventListener(name, check));
      check();
    });
  }

  function seekVideo(video, target, run) {
    run.expectedTarget = target;
    video.currentTime = target;
  }

  async function waitForInitialData(run) {
    if (getContiguousBufferedEnd(readRanges(run.video), run.from) !== null) return;
    showStatus('正在等待当前位置的数据。再次按B可取消。', true);
    seekVideo(run.video, run.from, run);
    await waitForCondition(run, () => getContiguousBufferedEnd(readRanges(run.video), run.from) !== null, { timeoutMs: STALL_MS, timeoutMessage: '当前位置的数据未能加载，缓冲未完成。' });
  }

  async function waitForProgress(run, target, baseline) {
    let highWater = baseline;
    let observedEdge = baseline;
    let lastProgress = now();
    let lastGrowth = now();
    let nextNotice = now();
    const seekDeadline = now() + RESTORE_MS;
    await waitForCondition(run, () => {
      const ranges = readRanges(run.video);
      const edge = getContiguousBufferedEnd(ranges, run.from);
      if (edge === null || edge < baseline - GAP_EPSILON) throw new Error('浏览器或播放器已回收前方数据，无法保持连续缓冲。');
      if (edge > observedEdge + GAP_EPSILON) { observedEdge = edge; lastGrowth = now(); }
      if (edge > highWater + PROGRESS_THRESHOLD) { highWater = edge; lastProgress = now(); }
      const atTarget = Math.abs(run.video.currentTime - target) <= POSITION_TOLERANCE;
      if (now() >= seekDeadline && !atTarget) throw new Error('播放器没有停在目标位置，已停止以避免重复跳转。');
      if (atTarget && !run.video.seeking && !findFirstGap(ranges, run.from, run.end)) return true;
      if (atTarget && !run.video.seeking && edge > baseline + GAP_EPSILON && now() - lastGrowth >= QUIET_MS) return true;
      if (now() - lastProgress >= STALL_MS) throw new Error('连续缓冲长时间没有进展，网络、播放器或缓存容量可能限制了加载。');
      if (now() >= nextNotice) {
        showStatus(`剩余部分已缓冲${bufferedPercent(ranges, run.from, run.end)}%，正在加载${formatTime(target)}附近的数据。再次按B可取消。`, true);
        nextNotice = now() + 4000;
      }
      return false;
    });
  }

  async function restorePlayback(video, run) {
    if (!run.restoreAllowed || !sourceMatches(run)) return { restored: false, skipped: true, message: run.stopMessage || '当前媒体已变化，保留播放器当前状态。' };
    run.phase = 'restoring';
    showStatus('正在恢复原播放位置和播放状态，请稍候。', true);
    try {
      if (Math.abs(video.currentTime - run.from) > POSITION_TOLERANCE || video.seeking) seekVideo(video, run.from, run);
      else run.expectedTarget = run.from;
      await waitForCondition(run, () => !video.seeking && Math.abs(video.currentTime - run.from) <= POSITION_TOLERANCE, { timeoutMs: RESTORE_MS, allowStopped: true, checkBudget: false, timeoutMessage: '未能恢复原播放位置，请手动定位。' });
      assertRunIsCurrent(run, { allowStopped: true, checkBudget: false });
      video.playbackRate = run.playbackRate;
      if (run.wasPaused) {
        pauseVideo(video);
      } else if (video.paused) {
        let settled = false;
        let playError = null;
        try {
          Promise.resolve(video.play()).then(() => { settled = true; run.wake?.(); }, error => { settled = true; playError = error; run.wake?.(); });
        } catch (error) { settled = true; playError = error; }
        try {
          await waitForCondition(run, () => {
            if (playError || (settled && video.paused)) throw new Error('未能自动恢复播放，请手动按播放键。');
            return settled && !video.paused;
          }, { timeoutMs: PLAY_TIMEOUT_MS, allowStopped: true, checkBudget: false, timeoutMessage: '自动恢复播放超时，请手动按播放键。' });
        } catch (error) {
          if (run.restoreAllowed && sourceMatches(run)) pauseVideo(video);
          throw error;
        }
      }
      assertRunIsCurrent(run, { allowStopped: true, checkBudget: false });
      if (!sourceMatches(run) || Math.abs(video.currentTime - run.from) > POSITION_TOLERANCE || video.paused !== run.wasPaused || Math.abs(video.playbackRate - run.playbackRate) > GAP_EPSILON) throw new Error('播放器没有恢复到原状态，请手动确认播放位置。');
      return { restored: true, skipped: false, message: '已恢复原播放位置和播放状态。' };
    } catch (error) {
      return { restored: false, skipped: !run.restoreAllowed, message: error.message || '恢复播放状态失败，请手动确认。' };
    }
  }

  function watchRun(run) {
    const listeners = [];
    const listen = (target, name, handler, options) => { target.addEventListener(name, handler, options); listeners.push(() => target.removeEventListener(name, handler, options)); };
    const sourceReset = () => stopRun(run, 'source', '媒体源已重新加载，旧缓冲任务已停止。', false);
    listen(run.video, 'emptied', sourceReset);
    listen(run.video, 'loadstart', sourceReset);
    listen(run.video, 'play', () => { if (run.phase === 'buffering' && !run.stopReason) pauseVideo(run.video); });
    listen(run.video, 'seeking', () => {
      if (run.expectedTarget !== null && Math.abs(run.video.currentTime - run.expectedTarget) <= POSITION_TOLERANCE) return;
      stopRun(run, 'user', '已停止缓冲，保留当前播放位置。', false);
    });
    listen(run.video, 'ratechange', () => {
      if (Math.abs(run.video.playbackRate - run.playbackRate) > GAP_EPSILON) stopRun(run, 'user', '播放速度已改变，已停止缓冲。', false);
    });
    const userControl = event => {
      if (!event.isTrusted || isEditableTarget(event)) return;
      if (event.type === 'keydown' && ['Space', 'KeyK', 'KeyJ', 'KeyL', 'ArrowLeft', 'ArrowRight', 'Home', 'End', ...Array.from({ length: 10 }, (_, i) => `Digit${i}`)].includes(event.code)) stopRun(run, 'user', '已停止缓冲，由你继续控制播放。', false);
      if (event.type === 'keydown' && event.code === 'Enter' && event.target instanceof Element && getPlayer(run.video)?.contains(event.target) && event.target.closest('.ytp-play-button, .ytp-large-play-button')) stopRun(run, 'user', '已停止缓冲，由你继续控制播放。', false);
      if (event.type === 'pointerdown' && event.target instanceof Element && getPlayer(run.video)?.contains(event.target) && event.target.closest('video, .ytp-progress-bar, .ytp-progress-bar-container, .ytp-play-button, .ytp-large-play-button')) stopRun(run, 'user', '已停止缓冲，由你继续控制播放。', false);
    };
    listen(window, 'keydown', userControl, true);
    listen(window, 'pointerdown', userControl, true);
    return () => {
      let error = null;
      for (const remove of listeners) { try { remove(); } catch (failure) { error ||= failure; } }
      if (error) throw error;
    };
  }

  async function bufferRemaining(video) {
    if (activeRun) return;
    if (!Number.isFinite(video.duration) || video.duration <= 0 || isLive(video)) { showStatus('直播和时长未知的视频暂不支持。'); return; }
    if (isAdPlaying(video)) { showStatus('广告播放期间暂不可缓冲。'); return; }
    const from = video.currentTime;
    const end = video.duration;
    if (!findFirstGap(readRanges(video), from, end)) { showStatus('剩余视频已经连续缓冲到结尾。'); return; }
    const run = { video, from, end, identity: getVideoIdentity(), sourceSnapshot: captureSource(video), wasPaused: video.paused, playbackRate: video.playbackRate, startedAt: now(), phase: 'buffering', restoreAllowed: true, stopReason: null, stopMessage: '', expectedTarget: null, wake: null };
    activeRun = run;
    let release = null;
    let unwatch = null;
    let outcome = '';
    let completed = false;
    let restoration = { restored: false, message: '恢复状态尚未确认。' };
    try {
      if (!tracker.available) throw new Error(tracker.error || '当前页面无法识别媒体缓冲区，请刷新后重试。');
      release = tracker.protect(video, { isCurrent: () => activeRun === run && run.restoreAllowed, onFault: (message, unsafeSource = false) => stopRun(run, unsafeSource ? 'source' : 'guard', message, !unsafeSource) });
      unwatch = watchRun(run);
      pauseVideo(video);
      await waitForInitialData(run);
      let lastTarget = from;
      for (let step = 0; step < MAX_STEPS; step++) {
        assertRunIsCurrent(run);
        const ranges = readRanges(video);
        const edge = getContiguousBufferedEnd(ranges, from);
        if (edge === null) throw new Error('起点数据已被回收，无法保持连续缓冲。');
        const gap = findFirstGap(ranges, from, run.end);
        if (!gap) { completed = true; break; }
        const target = Math.min(run.end - GAP_EPSILON, gap.start + Math.min(0.5, (gap.end - gap.start) / 2));
        if (target <= lastTarget + GAP_EPSILON) throw new Error('下一个目标没有向前移动，已停止以避免重复跳转。');
        showStatus(`正在缓冲剩余部分：${bufferedPercent(ranges, from, run.end)}%，目标位置${formatTime(target)}。再次按B可取消。`, true);
        seekVideo(video, target, run);
        await waitForProgress(run, target, edge);
        lastTarget = target;
      }
      if (!completed) { assertRunIsCurrent(run); completed = !findFirstGap(readRanges(video), from, run.end); }
      if (!completed) throw new Error('已达到定位次数上限，缓冲未完成。');
    } catch (error) { outcome = error.message || '缓冲发生未知错误。'; }
    finally {
      try {
        restoration = await restorePlayback(video, run);
      } catch (error) {
        restoration = { restored: false, skipped: !run.restoreAllowed, message: `未能确认播放恢复：${error.message || '播放器状态不可用。'}` };
      } finally {
        try { unwatch?.(); } catch (error) { outcome ||= `状态监听清理失败：${error.message}`; }
        try { release?.(); } catch (error) { outcome ||= `缓冲保护恢复失败：${error.message}`; }
        try {
          if (completed && sourceMatches(run) && findFirstGap(readRanges(video), from, run.end)) { completed = false; outcome = '恢复播放后缓冲范围已改变，剩余数据没有连续覆盖到结尾。'; }
        } catch (error) {
          completed = false;
          outcome = `无法确认最终缓冲范围：${error.message || '播放器状态不可用。'}`;
        } finally {
          run.phase = 'finished';
          run.wake = null;
          if (activeRun === run) activeRun = null;
        }
      }
    }
    if (getVideo() !== video || getVideoIdentity() !== run.identity) return;
    if (run.stopReason === 'user') { showStatus(run.stopMessage); return; }
    if (!run.restoreAllowed || !sourceMatches(run)) { showStatus(run.stopMessage || '媒体已变化，旧缓冲任务停止，保留当前播放状态。'); return; }
    if (run.stopReason === 'cancel') { showStatus(`已取消缓冲。${restoration.message}`); return; }
    if (completed && !outcome && restoration.restored) { showStatus('剩余视频已连续缓冲到结尾，已恢复原播放位置和播放状态。'); return; }
    if (completed && !outcome) { showStatus(`剩余部分已缓冲。${restoration.message}`); return; }
    showStatus(`缓冲未完成：${outcome || run.stopMessage || '缓冲范围未连续覆盖到结尾。'}${restoration.message}`);
  }

  function onKeyDown(event) {
    if (event.code !== 'KeyB' || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || isEditableTarget(event)) return;
    if (window[LEGACY_INSTANCE]) { showStatus('原版B键脚本仍在运行。请停用原版并刷新后使用预览版。'); return; }
    if (activeRun) {
      event.preventDefault();
      if (activeRun.phase === 'restoring') { showStatus('正在恢复播放状态，请稍候。', true); return; }
      const run = activeRun;
      showStatus('正在停止缓冲并恢复原播放位置。', true);
      stopRun(run, 'cancel', '已取消缓冲。');
      return;
    }
    if (!isVideoRoute()) { showStatus('请打开YouTube视频页面后按B。'); return; }
    const video = getVideo();
    if (!video) { showStatus('已收到B键，但还没有找到视频播放器。'); return; }
    event.preventDefault();
    showStatus('已收到B键，正在检查播放器和缓冲区。', true);
    void bufferRemaining(video).catch(error => showStatus(`缓冲任务停止：${error.message || '播放器状态不可用。'}`));
  }

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('yt-navigate-start', () => { if (activeRun) stopRun(activeRun, 'source', '页面正在切换，旧缓冲任务已停止。', false); }, true);
  window.addEventListener('yt-navigate-finish', announceReady, true);
  window.addEventListener('popstate', announceReady);
  window.addEventListener('DOMContentLoaded', announceReady, { once: true });
  window.addEventListener('pagehide', event => { if (activeRun) stopRun(activeRun, 'source', '页面已离开，旧缓冲任务停止。', false); if (!event.persisted) tracker.dispose(); });
  document.addEventListener('fullscreenchange', () => { const node = document.getElementById(TOAST_ID); if (node) moveStatus(node); });
  announceReady();
})();
