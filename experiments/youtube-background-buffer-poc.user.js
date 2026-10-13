// ==UserScript==
// @name         YouTube Background Buffer Experiment
// @namespace    local.youtube-buffer-background-experiment
// @version      0.1.1
// @description  Experimental independent YouTube player. Its buffer is separate from the visible player; Alt+Shift+B starts or stops it.
// @match        https://www.youtube.com/watch*
// @run-at       document-idle
// @sandbox      raw
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  const SLOT = Symbol.for('youtube-buffer-background-experiment.v0.1.0');
  const TOAST_ID = 'yt-background-buffer-experiment-status';
  if (window[SLOT]) return;

  let run = null;
  let toastTimer = 0;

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
        top: '68px',
        transform: 'translateX(-50%)',
        maxWidth: 'min(90vw, 680px)',
        padding: '10px 16px',
        borderRadius: '8px',
        background: 'rgba(20, 20, 20, 0.94)',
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
    if (!persistent) toastTimer = window.setTimeout(() => node.remove(), 6_000);
  }

  function stopRun(message) {
    if (!run) return;
    const oldRun = run;
    run = null;
    clearInterval(oldRun.timer);
    oldRun.restoreReadyCallback?.();
    try {
      oldRun.player?.stopVideo?.();
      oldRun.player?.destroy?.();
    } catch (_) {
      // The iframe may already have been removed by navigation.
    }
    oldRun.host.remove();
    if (message) showStatus(message);
  }

  function formatTime(seconds) {
    const value = Math.max(0, Math.floor(seconds || 0));
    return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
  }

  function updateStatus(activeRun) {
    if (run !== activeRun) return;
    if (!document.documentElement.contains(activeRun.mainVideo)
      || new URL(location.href).searchParams.get('v') !== activeRun.videoId) {
      stopRun('后台实验已停止：页面视频已切换。');
      return;
    }

    let backgroundTime = 0;
    let duration = 0;
    let fraction = 0;
    let state = -1;
    try {
      backgroundTime = activeRun.player.getCurrentTime();
      duration = activeRun.player.getDuration();
      fraction = activeRun.player.getVideoLoadedFraction();
      state = activeRun.player.getPlayerState();
    } catch (_) {
      return;
    }

    const mainTime = activeRun.mainVideo.currentTime;
    showStatus(
      `实验副播放器状态${state}，自身已缓冲约${Math.floor(fraction * 100)}%，` +
      `后台位置${formatTime(backgroundTime)}/${formatTime(duration)}；` +
      `当前播放器位置${formatTime(mainTime)}。两者缓冲区相互独立。按Alt+Shift+B停止。`,
      true
    );

    if (state === window.YT.PlayerState.ENDED) {
      stopRun(
        `实验副播放器已播放到结尾，接口报告自身缓冲${Math.floor(fraction * 100)}%。` +
        '这不代表当前播放器已缓冲完成。'
      );
    }
  }

  function startPlayer(activeRun) {
    if (run !== activeRun) return;
    try {
      activeRun.player = new window.YT.Player(activeRun.host, {
        width: '200',
        height: '200',
        videoId: activeRun.videoId,
        playerVars: {
          autoplay: 1,
          controls: 0,
          disablekb: 1,
          fs: 0,
          playsinline: 1,
          rel: 0,
          start: Math.floor(activeRun.startTime),
        },
        events: {
          onReady(event) {
            if (run !== activeRun) return;
            event.target.mute();
            const rates = event.target.getAvailablePlaybackRates?.() || [1];
            const rate = rates.filter(value => value <= 2).pop() || 1;
            event.target.setPlaybackRate(rate);
            event.target.playVideo();
            activeRun.timer = window.setInterval(() => updateStatus(activeRun), 1_000);
            updateStatus(activeRun);
          },
          onStateChange() {
            updateStatus(activeRun);
          },
          onError(event) {
            stopRun(`后台播放器启动失败，YouTube错误码${event.data}。`);
          },
        },
      });
    } catch (error) {
      stopRun(`后台播放器创建失败：${error?.message || '未知错误'}。`);
    }
  }

  function loadPlayerAPI(activeRun) {
    if (window.YT?.Player) {
      startPlayer(activeRun);
      return;
    }

    const oldCallback = window.onYouTubeIframeAPIReady;
    const readyCallback = () => {
      activeRun.restoreReadyCallback?.();
      try {
        oldCallback?.();
      } finally {
        startPlayer(activeRun);
      }
    };
    activeRun.restoreReadyCallback = () => {
      if (window.onYouTubeIframeAPIReady === readyCallback) {
        window.onYouTubeIframeAPIReady = oldCallback;
      }
    };
    window.onYouTubeIframeAPIReady = readyCallback;

    let script = document.querySelector('script[data-yt-background-buffer-api]');
    if (!script) {
      try {
        script = document.createElement('script');
        script.async = true;
        script.dataset.ytBackgroundBufferApi = 'true';
        script.onerror = () => stopRun('后台播放器API加载失败。');
        script.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(script);
      } catch (error) {
        stopRun('页面安全策略阻止了YouTube后台播放器API，实验无法启动。');
        return;
      }
    }
    showStatus('正在加载YouTube后台播放器实验……', true);
  }

  function startRun() {
    const mainVideo = document.querySelector('#movie_player video.html5-main-video');
    const videoId = new URL(location.href).searchParams.get('v');
    if (!mainVideo || !videoId || !Number.isFinite(mainVideo.duration)) {
      showStatus('当前没有可用的YouTube普通视频，无法启动后台实验。');
      return;
    }

    const host = document.createElement('div');
    host.id = 'yt-background-buffer-experiment-player';
    host.setAttribute('aria-hidden', 'true');
    Object.assign(host.style, {
      position: 'fixed',
      left: '-220px',
      bottom: '0',
      width: '200px',
      height: '200px',
      opacity: '0.01',
      overflow: 'hidden',
      pointerEvents: 'none',
      zIndex: '-1',
    });
    document.documentElement.appendChild(host);

    run = {
      videoId,
      mainVideo,
      startTime: mainVideo.currentTime,
      host,
      player: null,
      timer: 0,
    };
    loadPlayerAPI(run);
  }

  function onKeyDown(event) {
    if (event.code !== 'KeyB' || !event.altKey || !event.shiftKey
      || event.ctrlKey || event.metaKey || event.repeat || event.isComposing) return;
    if (event.target instanceof Element
      && event.target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return;

    event.preventDefault();
    if (run) stopRun('后台播放器实验已停止。');
    else startRun();
  }

  window[SLOT] = { stop: () => stopRun('后台播放器实验已停止。') };
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('yt-navigate-start', () => stopRun('后台实验已停止：YouTube正在切换页面。'), true);
  showStatus('后台播放器实验已加载。按Alt+Shift+B启动或停止。');
})();
