// ==UserScript==
// @name         YouTube Buffer Remaining Video (B)
// @namespace    local.youtube-buffer-remaining
// @version      1.5.2
// @description  按Option+Command+B缓冲当前播放位置到视频结尾，缓冲期间按B取消。
// @match        https://www.youtube.com/*
// @match        https://youtube.com/*
// @match        https://m.youtube.com/*
// @run-at       document-idle
// @sandbox      raw
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  const INSTANCE = Symbol.for('youtube-buffer-remaining.hotkey.v6');
  if (window[INSTANCE]) return;
  window[INSTANCE] = true;

  const EPSILON = 0.25;
  const MAX_WAIT_MS = 60_000;
  const MAX_RUN_MS = 10 * 60_000;
  const MAX_STEPS = 600;
  const TOAST_ID = 'yt-buffer-remaining-status';

  let activeRun = null;
  let toastTimer = 0;

  function getVideo() {
    return document.querySelector('#movie_player video.html5-main-video')
      || document.querySelector('ytd-player video')
      || document.querySelector('video.html5-main-video');
  }

  function getPlayer(video) {
    const player = document.querySelector('#movie_player');
    return player && player.contains(video) ? player : null;
  }

  function getPlayhead(video) {
    const player = getPlayer(video);
    try {
      const time = player?.getCurrentTime?.();
      if (Number.isFinite(time)) return time;
    } catch (_) {
      // Fall back to the media element when the YouTube player API is unavailable.
    }
    return video.currentTime;
  }

  function pauseVideo(video) {
    const player = getPlayer(video);
    try {
      player?.pauseVideo?.();
    } catch (_) {
      // Keep the native video pause as a fallback.
    }
    video.pause();
  }

  function seekVideo(video, target) {
    video.currentTime = target;
  }

  function isEditableTarget(target) {
    if (!(target instanceof Element)) return false;
    return Boolean(target.closest(
      'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"]'
    ));
  }

  function getVideoIdentity() {
    const url = new URL(location.href);
    return url.searchParams.get('v') || url.pathname;
  }

  function isVideoRoute() {
    const path = location.pathname;
    return path === '/watch'
      || path.startsWith('/shorts/')
      || path.startsWith('/live/')
      || path.startsWith('/embed/');
  }

  function showStatus(message, persistent = false) {
    let node = document.getElementById(TOAST_ID);
    if (!node) {
      node = document.createElement('div');
      node.id = TOAST_ID;
      node.setAttribute('role', 'status');
      node.setAttribute('aria-live', 'polite');
      Object.assign(node.style, {
        position: 'fixed',
        zIndex: '2147483647',
        left: '50%',
        top: '24px',
        transform: 'translateX(-50%)',
        maxWidth: 'min(90vw, 620px)',
        padding: '10px 16px',
        borderRadius: '8px',
        background: 'rgba(20, 20, 20, 0.92)',
        color: '#fff',
        font: '14px/1.45 system-ui, sans-serif',
        textAlign: 'center',
        boxShadow: '0 3px 14px rgba(0, 0, 0, 0.35)',
        pointerEvents: 'none',
      });
      document.documentElement.appendChild(node);
    }

    node.textContent = message;
    clearTimeout(toastTimer);
    if (!persistent) {
      toastTimer = window.setTimeout(() => node.remove(), 5_000);
    }
  }

  function announceReady() {
    window.setTimeout(() => {
      if (!isVideoRoute()) return;
      if (getVideo()) {
        showStatus('缓冲脚本已加载。按Option+Command+B开始，缓冲期间按B取消。');
      } else {
        showStatus('缓冲脚本已加载，启动快捷键为Option+Command+B；当前还没有找到视频播放器。');
      }
    }, 350);
  }

  function formatTime(seconds) {
    const value = Math.max(0, Math.floor(seconds));
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const remainder = value % 60;
    return hours > 0
      ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
      : `${minutes}:${String(remainder).padStart(2, '0')}`;
  }

  function readRanges(video) {
    const ranges = [];
    try {
      for (let index = 0; index < video.buffered.length; index += 1) {
        ranges.push([video.buffered.start(index), video.buffered.end(index)]);
      }
    } catch (_) {
      // The player can replace its media source while a quality change is applied.
    }
    return ranges.sort((left, right) => left[0] - right[0]);
  }

  function findFirstGap(ranges, from, to) {
    let cursor = from;
    for (const [rangeStart, rangeEnd] of ranges) {
      if (rangeEnd <= cursor + EPSILON) continue;
      if (rangeStart > cursor + EPSILON) {
        return { start: cursor, end: Math.min(rangeStart, to) };
      }
      cursor = Math.max(cursor, rangeEnd);
      if (cursor >= to - EPSILON) return null;
    }
    return cursor >= to - EPSILON ? null : { start: cursor, end: to };
  }

  function getContiguousBufferedEnd(ranges, from) {
    let edge = from;
    let found = false;
    for (const [rangeStart, rangeEnd] of ranges) {
      if (rangeEnd <= edge + EPSILON) continue;
      if (rangeStart > edge + EPSILON) break;
      edge = Math.max(edge, rangeEnd);
      found = true;
    }
    return found ? edge : null;
  }

  function isBufferedAt(ranges, time) {
    return ranges.some(([start, end]) => start <= time && end >= time);
  }

  function bufferedPercent(ranges, from, to) {
    const total = to - from;
    if (total <= 0) return 100;
    let buffered = 0;
    for (const [start, end] of ranges) {
      buffered += Math.max(0, Math.min(end, to) - Math.max(start, from));
    }
    return Math.min(100, Math.floor((buffered / total) * 100));
  }

  function protectUnplayedBuffer(from, run) {
    const prototype = window.SourceBuffer && window.SourceBuffer.prototype;
    if (!prototype) throw new Error('Firefox没有提供SourceBuffer接口。');

    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'remove');
    if (!descriptor || typeof descriptor.value !== 'function' || !descriptor.writable) {
      throw new Error('无法安全地暂时保护已缓冲的媒体段。');
    }

    const originalRemove = descriptor.value;
    function guardedRemove(start, end) {
      if (activeRun !== run || !Number.isFinite(from) || end <= from) {
        return originalRemove.call(this, start, end);
      }
      if (start < from) {
        return originalRemove.call(this, start, from);
      }
      return undefined;
    }

    Object.defineProperty(prototype, 'remove', { ...descriptor, value: guardedRemove });
    return () => {
      if (prototype.remove === guardedRemove) {
        Object.defineProperty(prototype, 'remove', descriptor);
      }
    };
  }

  function assertRunIsCurrent(run) {
    if (run.cancelled) throw new Error('已取消缓冲。');
    if (activeRun !== run) throw new Error('缓冲任务已停止。');
    if (run.identity !== getVideoIdentity() || getVideo() !== run.video) {
      throw new Error('视频已切换，缓冲任务已停止。');
    }
    if (!Number.isFinite(run.video.duration) || run.video.duration <= 0) {
      throw new Error('视频时长不可用，缓冲任务已停止。');
    }
  }

  function waitForTarget(video, target, run, from, end) {
    const deadline = Date.now() + MAX_WAIT_MS;
    const seekDeadline = Date.now() + 8_000;
    const events = ['progress', 'canplay', 'canplaythrough', 'loadeddata', 'seeked', 'timeupdate'];

    return new Promise((resolve, reject) => {
      let finished = false;
      let nextNotice = Date.now() + 4_000;
      const cleanup = () => {
        window.clearInterval(pollTimer);
        for (const eventName of events) video.removeEventListener(eventName, check);
      };
      const finish = error => {
        if (finished) return;
        finished = true;
        cleanup();
        if (error) reject(error);
        else resolve();
      };
      const check = () => {
        try {
          assertRunIsCurrent(run);
          if (Date.now() - run.startedAt >= MAX_RUN_MS) {
            throw new Error('已达到10分钟运行上限，缓冲未完成。');
          }
          const ranges = readRanges(video);
          const now = Date.now();
          const playhead = getPlayhead(video);
          const targetBuffered = isBufferedAt(ranges, target);
          if (targetBuffered && Math.abs(playhead - target) <= 3) {
            pauseVideo(video);
            finish();
            return;
          }
          if (now >= seekDeadline && (targetBuffered || Math.abs(playhead - target) > 3)) {
            throw new Error(
              `播放器没有停在目标位置${formatTime(target)}（当前${formatTime(playhead)}），` +
              '已停止以避免反复跳转。'
            );
          }
          if (now >= deadline) {
            throw new Error(`等待${formatTime(target)}的数据超时。网络、YouTube取流或浏览器缓冲区可能限制了继续加载。`);
          }
          if (now >= nextNotice) {
            showStatus(
              `仍在等待媒体数据：剩余部分已缓冲${bufferedPercent(ranges, from, end)}%，` +
              `目标位置${formatTime(target)}，播放器位置${formatTime(playhead)}。再次按B可取消。`,
              true
            );
            nextNotice = now + 4_000;
          }
        } catch (error) {
          finish(error);
        }
      };
      const pollTimer = window.setInterval(check, 300);
      for (const eventName of events) video.addEventListener(eventName, check);
      check();
    });
  }

  async function seek(video, target, run, from, end) {
    assertRunIsCurrent(run);
    try {
      pauseVideo(video);
      seekVideo(video, target);
    } catch (_) {
      throw new Error(`无法跳转到${formatTime(target)}。`);
    }
    await waitForTarget(video, target, run, from, end);
  }

  async function restorePlayback(video, run, originalTime, wasPaused, playbackRate) {
    if (getVideo() !== video || run.identity !== getVideoIdentity()) return null;

    const restoreTime = Math.min(originalTime, Math.max(0, video.duration - 0.05));
    try {
      seekVideo(video, restoreTime);
    } catch (_) {
      // The video may have ended or changed quality while the task was stopping.
    }

    video.playbackRate = playbackRate;
    if (wasPaused) {
      pauseVideo(video);
      return null;
    }

    try {
      await video.play();
      return null;
    } catch (_) {
      pauseVideo(video);
      return 'Firefox未能自动恢复播放，请手动按播放键。';
    }
  }

  async function bufferRemaining(video) {
    if (!Number.isFinite(video.duration) || video.duration <= 0 || location.pathname.startsWith('/live/')) {
      showStatus('当前视频时长不可用，直播和时长未知的视频不支持。');
      return;
    }
    const player = document.querySelector('#movie_player');
    if (player?.classList.contains('ad-showing')
      || player?.classList.contains('ytp-ad-player-active')
      || player?.querySelector('.ad-showing, .ytp-ad-player-active')) {
      showStatus('广告播放期间暂不可缓冲。');
      return;
    }

    const originalTime = video.currentTime;
    const wasPaused = video.paused;
    const playbackRate = video.playbackRate;
    const identity = getVideoIdentity();
    const end = Math.max(originalTime, video.duration - EPSILON);
    const run = { video, identity, cancelled: false, startedAt: Date.now() };
    activeRun = run;
    let restoreRemove = null;
    let outcome = '';
    let completed = false;

    try {
      pauseVideo(video);
      restoreRemove = protectUnplayedBuffer(originalTime, run);

      let cursor = originalTime;
      let lastTarget = originalTime;

      for (let step = 0; step < MAX_STEPS; step += 1) {
        assertRunIsCurrent(run);
        if (Date.now() - run.startedAt >= MAX_RUN_MS) {
          throw new Error('已达到10分钟运行上限，缓冲未完成。');
        }
        const ranges = readRanges(video);
        const contiguousEnd = getContiguousBufferedEnd(ranges, originalTime);
        if (contiguousEnd === null) {
          throw new Error('当前播放位置之后没有连续缓冲数据，无法安全开始补齐。');
        }
        if (contiguousEnd < cursor - EPSILON) {
          throw new Error('Firefox或YouTube已回收前方媒体数据，无法继续保持从起点到结尾的连续缓冲。');
        }
        cursor = Math.max(cursor, contiguousEnd);

        const gap = findFirstGap(ranges, cursor, end);
        if (!gap) {
          if (!findFirstGap(ranges, originalTime, end)) {
            completed = true;
            break;
          }
          throw new Error('缓冲区间不再从原播放位置连续覆盖，无法确认完整缓冲。');
        }

        const gapLength = gap.end - gap.start;
        if (gapLength <= EPSILON) continue;

        // Move only forward. A small step inside the first missing interval asks
        // YouTube for nearby media without revisiting already scanned ranges.
        const safeTarget = Math.min(end, gap.start + Math.min(0.5, gapLength / 2));
        if (safeTarget <= lastTarget + 0.05) {
          throw new Error('下一个缓冲目标没有向前移动，已停止以避免反复跳转。');
        }
        if (isBufferedAt(ranges, safeTarget)) {
          throw new Error('检测到无法缩小的缓冲空隙，当前视频流或浏览器缓冲行为可能不支持继续补齐。');
        }

        showStatus(
          `正在缓冲剩余部分：${bufferedPercent(ranges, originalTime, end)}%，` +
          `目标位置${formatTime(safeTarget)}。再次按B可取消。`,
          true
        );
        await seek(video, safeTarget, run, originalTime, end);
        lastTarget = safeTarget;

        const updatedRanges = readRanges(video);
        const updatedEnd = getContiguousBufferedEnd(updatedRanges, originalTime);
        if (updatedEnd === null || updatedEnd <= cursor + 0.05) {
          throw new Error('目标位置已有媒体数据，但从起点连续覆盖的范围没有向前扩展，已停止以避免循环跳转。');
        }
        cursor = updatedEnd;
      }

      if (!completed && !findFirstGap(readRanges(video), originalTime, end)) {
        completed = true;
      }
      if (!completed) {
        throw new Error('缓冲步骤过多，已停止以避免页面长时间占用。');
      }
    } catch (error) {
      outcome = error instanceof Error ? error.message : '发生未知错误。';
    } finally {
      if (restoreRemove) restoreRemove();
      if (activeRun === run) activeRun = null;
      const restoreError = await restorePlayback(video, run, originalTime, wasPaused, playbackRate);
      if (restoreError) outcome = outcome ? `${outcome} ${restoreError}` : restoreError;
    }

    if (getVideo() !== video || run.identity !== getVideoIdentity()) return;

    if (completed && !outcome) {
      showStatus('剩余视频已连续缓冲到结尾，已恢复原播放位置。');
    } else if (outcome === '已取消缓冲。') {
      showStatus('已取消缓冲，已恢复原播放位置。');
    } else {
      showStatus(`缓冲未完成：${outcome || '视频缓冲区没有连续覆盖到结尾。'} 已恢复原播放状态。`);
    }
  }

  function onKeyDown(event) {
    if (event.code !== 'KeyB' || event.repeat || event.ctrlKey || event.shiftKey) return;
    if (event.isComposing || isEditableTarget(event.target)) return;

    const isStartShortcut = event.altKey && event.metaKey;
    const isCancelShortcut = activeRun && !event.altKey && !event.metaKey;
    if (!isStartShortcut && !isCancelShortcut) return;

    event.preventDefault();
    if (activeRun) {
      activeRun.cancelled = true;
      showStatus('正在停止缓冲并恢复原播放位置。', true);
      return;
    }
    if (!isVideoRoute()) {
      showStatus('已收到Option+Command+B。请打开YouTube视频页面后再开始缓冲。');
      return;
    }

    const video = getVideo();
    if (!video) {
      showStatus('已收到Option+Command+B，但没有找到视频播放器。请刷新YouTube页面后重试。');
      return;
    }
    showStatus('已收到Option+Command+B，正在检查播放器和缓冲区。', true);
    void bufferRemaining(video);
  }

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('yt-navigate-finish', announceReady, true);
  window.addEventListener('popstate', announceReady);
  window.addEventListener('yt-navigate-start', () => {
    if (activeRun) activeRun.cancelled = true;
  });
  announceReady();
})();
