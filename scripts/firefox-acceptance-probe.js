// Paste into the test video's Firefox console. Passive observations only.
// No signed media URL, token, media bytes or additional network requests are recorded.
(() => {
  window.__ytBufferAcceptanceProbe?.stop?.();
  const video = document.querySelector('#movie_player video.html5-main-video');
  if (!video) throw new Error('No test video is available.');
  const startedAt = performance.now();
  const originalSource = video.currentSrc || video.src;
  const originalObject = video.srcObject;
  const events = [];
  const notices = [];
  const marks = [];
  let observer = null;
  let observedNode = null;
  const elapsed = () => Math.round(performance.now() - startedAt);
  const append = (list, value, limit) => { list.push(value); if (list.length > limit) list.shift(); };
  function snapshot() {
    const ranges = video.buffered;
    let quality = null;
    try { quality = document.querySelector('#movie_player')?.getPlaybackQuality?.() || null; } catch (_) {}
    return { atMs: elapsed(), time: video.currentTime, duration: video.duration, paused: video.paused, seeking: video.seeking, rate: video.playbackRate, muted: video.muted, volume: video.volume, quality, buffered: Array.from({ length: ranges.length }, (_, i) => [ranges.start(i), ranges.end(i)]), sameElement: document.querySelector('#movie_player video.html5-main-video') === video, sameSource: (video.currentSrc || video.src) === originalSource && video.srcObject === originalObject, previewLoaded: window[Symbol.for('youtube-buffer-remaining.preview.v2')] === true, legacyLoaded: window[Symbol.for('youtube-buffer-remaining.hotkey.v6')] === true, status: document.getElementById('yt-buffer-remaining-preview-status')?.textContent || null };
  }
  function recordNotice() {
    const text = observedNode?.textContent;
    if (text && notices.at(-1)?.text !== text) append(notices, { atMs: elapsed(), text }, 60);
  }
  function observeNotice() {
    const node = document.getElementById('yt-buffer-remaining-preview-status');
    if (!node || node === observedNode) return;
    observer?.disconnect();
    observedNode = node;
    observer = new MutationObserver(recordNotice);
    observer.observe(node, { childList: true, characterData: true, subtree: true });
    recordNotice();
  }
  function recordEvent(event) {
    const state = snapshot();
    append(events, { event: event.type, atMs: state.atMs, time: state.time, paused: state.paused, seeking: state.seeking, rate: state.rate, muted: state.muted, buffered: state.buffered, sameSource: state.sameSource }, 80);
    observeNotice();
  }
  function recordKey(event) { if (event.code === 'KeyB' && !event.repeat) { observeNotice(); recordEvent({ type: 'KeyB' }); } }
  const names = ['seeking', 'seeked', 'play', 'pause', 'ratechange', 'durationchange', 'emptied', 'loadstart', 'error', 'ended'];
  names.forEach(name => video.addEventListener(name, recordEvent));
  window.addEventListener('keydown', recordKey, true);
  const report = () => ({ current: snapshot(), marks: [...marks], events: [...events], notices: [...notices] });
  window.__ytBufferAcceptanceProbe = {
    mark(label) { const value = { label, ...snapshot() }; append(marks, value, 10); return value; },
    report,
    stop() { names.forEach(name => video.removeEventListener(name, recordEvent)); window.removeEventListener('keydown', recordKey, true); observer?.disconnect(); const result = report(); delete window.__ytBufferAcceptanceProbe; return result; },
  };
  window.__ytBufferAcceptanceProbe.mark('probe-start');
  observeNotice();
  return 'Passive buffer acceptance probe ready.';
})();
