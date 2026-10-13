function createBufferTracker() {
  const mediaSourceType = window.MediaSource;
  const urlType = window.URL;
  const records = new WeakMap();
  const owners = new WeakMap();
  const urls = new Map();
  const patches = [];
  const protections = new Set();
  let enabled = true;
  let trackerError = '';
  const finalizer = typeof FinalizationRegistry === 'function'
    ? new FinalizationRegistry((url) => urls.delete(url))
    : null;

  function bufferList(mediaSource) {
    return Array.from(mediaSource.sourceBuffers);
  }

  function syncRecord(mediaSource) {
    const buffers = bufferList(mediaSource);
    let record = records.get(mediaSource);
    if (!record) {
      record = { generation: 0, buffers: [] };
      records.set(mediaSource, record);
    }
    const changed = buffers.length !== record.buffers.length
      || buffers.some((buffer, index) => record.buffers[index]?.deref() !== buffer);
    if (changed) {
      record.generation += 1;
      record.buffers = buffers.map((buffer) => new WeakRef(buffer));
    }
    for (const buffer of buffers) owners.set(buffer, new WeakRef(mediaSource));
    if (changed) {
      for (const protection of Array.from(protections)) {
        if (protection.mediaSource === mediaSource) {
          protection.fault('播放器的媒体轨道已改变，缓冲保护已解除。', true);
        }
      }
    }
    return record;
  }

  function pruneURLs() {
    for (const [url, entry] of urls) {
      if (!entry.ref.deref()) urls.delete(url);
    }
  }

  function install(target, key, makeWrapper) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor || typeof descriptor.value !== 'function'
      || (!descriptor.writable && !descriptor.configurable)) {
      throw new Error(`无法安全记录${key}。`);
    }
    const wrapper = makeWrapper(descriptor.value);
    Object.defineProperty(target, key, { ...descriptor, value: wrapper });
    patches.push({ target, key, descriptor, wrapper });
  }

  function restorePatches() {
    for (const patch of patches.reverse()) {
      const current = Object.getOwnPropertyDescriptor(patch.target, patch.key);
      if (current?.value === patch.wrapper
        && current.configurable === patch.descriptor.configurable
        && current.writable === patch.descriptor.writable
        && current.enumerable === patch.descriptor.enumerable) {
        Object.defineProperty(patch.target, patch.key, patch.descriptor);
      }
    }
    patches.length = 0;
  }

  function observeSourceChange(mediaSource) {
    if (!enabled) return;
    try {
      syncRecord(mediaSource);
    } catch (_) {
      for (const protection of Array.from(protections)) {
        if (protection.mediaSource === mediaSource) {
          protection.fault('无法读取播放器的媒体轨道，缓冲保护已解除。', true);
        }
      }
    }
  }

  try {
    if (typeof mediaSourceType !== 'function' || !urlType || typeof WeakRef !== 'function') {
      throw new Error('浏览器缺少MediaSource或WeakRef，无法识别当前播放器的缓冲区。');
    }
    install(mediaSourceType.prototype, 'addSourceBuffer', (previous) => function (...args) {
      const result = Reflect.apply(previous, this, args);
      observeSourceChange(this);
      return result;
    });
    install(mediaSourceType.prototype, 'removeSourceBuffer', (previous) => function (...args) {
      const result = Reflect.apply(previous, this, args);
      observeSourceChange(this);
      return result;
    });
    install(urlType, 'createObjectURL', (previous) => function (...args) {
      const result = Reflect.apply(previous, this, args);
      if (enabled && args[0] instanceof mediaSourceType) {
        observeSourceChange(args[0]);
        pruneURLs();
        urls.set(result, { ref: new WeakRef(args[0]), revoked: false });
        finalizer?.register(args[0], result);
      }
      return result;
    });
    install(urlType, 'revokeObjectURL', (previous) => function (...args) {
      const result = Reflect.apply(previous, this, args);
      // Revocation does not detach a source that a video has already attached.
      // Keep only its weak association until the MediaSource can be collected.
      if (enabled && typeof args[0] === 'string') {
        const entry = urls.get(args[0]);
        if (entry) entry.revoked = true;
        pruneURLs();
      }
      return result;
    });
  } catch (error) {
    trackerError = error.message;
    enabled = false;
    restorePatches();
  }

  function identify(video) {
    if (!enabled || !video) return null;
    let mediaSource = null;
    if (video.srcObject != null) {
      if (video.srcObject instanceof mediaSourceType) mediaSource = video.srcObject;
      else return null; // Dedicated-worker MediaSourceHandle has no accessible SourceBuffers.
    } else {
      const currentURL = video.currentSrc || video.src;
      if (!currentURL || (video.currentSrc && video.src && video.currentSrc !== video.src)) {
        return null;
      }
      mediaSource = urls.get(currentURL)?.ref.deref() || null;
    }
    if (!mediaSource) return null;
    try {
      const record = syncRecord(mediaSource);
      return { mediaSource, generation: record.generation };
    } catch (_) {
      return null;
    }
  }

  function protect(video, options = {}) {
    if (!enabled) throw new Error(trackerError || '缓冲区跟踪已停止。');
    if (typeof options.isCurrent !== 'function') throw new Error('缺少当前缓冲任务的身份检查。');
    const identity = identify(video);
    if (!identity) throw new Error('无法识别当前播放器的MediaSource；需要在页面加载前启用候选脚本并刷新。');
    const mediaSource = identity.mediaSource;
    const buffers = bufferList(mediaSource);
    if (!buffers.length) throw new Error('当前播放器尚未建立媒体缓冲区。');
    if (!Number.isFinite(mediaSource.duration) || mediaSource.duration < 0) {
      throw new Error('媒体时长尚未确定，无法使用原生尾端删除保护缓冲区。');
    }
    if (mediaSource.readyState !== 'open' && mediaSource.readyState !== 'ended') {
      throw new Error('当前媒体源未连接播放器。');
    }
    for (const protection of protections) {
      if (protection.mediaSource === mediaSource) throw new Error('此播放器已有缓冲保护任务。');
    }

    let released = false;
    let faulted = false;
    const instancePatches = [];
    const listeners = [];
    const protection = { mediaSource, fault, release };

    function release() {
      if (released) return;
      released = true;
      protections.delete(protection);
      for (const [target, event, listener] of listeners) target.removeEventListener(event, listener);
      listeners.length = 0;
      for (const patch of instancePatches) {
        const current = Object.getOwnPropertyDescriptor(patch.buffer, 'remove');
        if (current?.value !== patch.wrapper || !current.configurable
          || !current.writable || current.enumerable !== (patch.descriptor?.enumerable ?? false)) continue;
        if (patch.descriptor) Object.defineProperty(patch.buffer, 'remove', patch.descriptor);
        else delete patch.buffer.remove;
      }
      instancePatches.length = 0;
    }

    function fault(message, unsafeSource = false) {
      if (released || faulted) return;
      faulted = true;
      release();
      try {
        options.onFault?.(message, unsafeSource);
      } catch (_) {
        // A client callback must not change the page's native remove semantics.
      }
    }

    function isStillCurrent() {
      if (released) return false;
      try {
        if (!options.isCurrent()) {
          release();
          return false;
        }
        const current = identify(video);
        if (!current || current.mediaSource !== mediaSource || current.generation !== identity.generation) {
          fault('播放器的媒体源已改变，缓冲保护已解除。', true);
          return false;
        }
        return !released;
      } catch (_) {
        fault('无法确认缓冲任务仍属于当前播放器，缓冲保护已解除。');
        return false;
      }
    }

    function addListener(target, event, listener) {
      target.addEventListener(event, listener);
      listeners.push([target, event, listener]);
    }

    try {
      for (const buffer of buffers) {
        const descriptor = Object.getOwnPropertyDescriptor(buffer, 'remove');
        const previous = buffer.remove;
        if (typeof previous !== 'function' || (descriptor && !descriptor.configurable)) {
          throw new Error('当前播放器的删除方法已被固定，无法安全保护缓冲区。');
        }
        const inheritedRemove = !descriptor ? Object.getPrototypeOf(buffer).remove : null;
        function removeWhileProtected(receiver, args) {
          // Borrowed methods, missing arguments and invalid primitive values are
          // passed unchanged so the underlying implementation throws its own error.
          if (receiver !== buffer || released || args.length < 2) return Reflect.apply(previous, receiver, args);
          if (!isStillCurrent()) return Reflect.apply(previous, receiver, args);
          const currentDescriptor = Object.getOwnPropertyDescriptor(buffer, 'remove');
          if (currentDescriptor?.value !== guardedRemove) {
            fault('其他扩展已修改此播放器的删除方法，缓冲保护已解除。');
            return Reflect.apply(previous, receiver, args);
          }
          if (!descriptor && Object.getPrototypeOf(buffer).remove !== inheritedRemove) {
            fault('其他扩展已修改媒体删除接口，缓冲保护已解除。');
            return Reflect.apply(buffer.remove, receiver, args);
          }
          // Do not coerce caller objects twice or alter a previous extension's
          // argument contract. Stop protection before forwarding unusual calls.
          if (typeof args[0] !== 'number' || typeof args[1] !== 'number') {
            fault('播放器使用了非数值删除参数，缓冲保护已解除以保留原生调用行为。');
            return Reflect.apply(previous, receiver, args);
          }
          const [start, end] = args;
          const duration = mediaSource.duration;
          if (!Number.isFinite(start) || Number.isNaN(end)
            || Number.isNaN(duration) || start < 0 || start > duration || end <= start
            || buffer.updating || owners.get(buffer)?.deref() !== mediaSource
            || !bufferList(mediaSource).includes(buffer)) {
            return Reflect.apply(previous, receiver, args);
          }
          if (!Number.isFinite(duration) || duration < 0
            || (mediaSource.readyState !== 'open' && mediaSource.readyState !== 'ended')) {
            fault('媒体时长或连接状态已改变，无法继续安全保护缓冲区。', true);
            return Reflect.apply(previous, receiver, args);
          }
          const ranges = buffer.buffered;
          for (let index = 0; index < ranges.length; index += 1) {
            if (!Number.isFinite(ranges.end(index)) || ranges.end(index) > duration) {
              fault('媒体数据超出当前时长，无法确认尾端删除安全。', true);
              return Reflect.apply(previous, receiver, args);
            }
          }
          return Reflect.apply(previous, receiver, [duration, Infinity]);
        }
        function guardedRemove(...args) {
          try {
            return removeWhileProtected(this, args);
          } catch (error) {
            fault('播放器的媒体删除调用失败，缓冲保护已解除。');
            throw error;
          }
        }
        Object.defineProperty(buffer, 'remove', {
          configurable: true,
          writable: true,
          enumerable: descriptor?.enumerable ?? false,
          value: guardedRemove,
        });
        instancePatches.push({ buffer, descriptor, wrapper: guardedRemove });
      }
      protections.add(protection);
      addListener(mediaSource.sourceBuffers, 'addsourcebuffer', () => observeSourceChange(mediaSource));
      addListener(mediaSource.sourceBuffers, 'removesourcebuffer', () => observeSourceChange(mediaSource));
      addListener(mediaSource, 'sourceclose', () => fault('播放器的媒体源已断开，缓冲保护已解除。', true));
      addListener(video, 'emptied', isStillCurrent);
      addListener(video, 'loadstart', isStillCurrent);
      if (!isStillCurrent()) throw new Error('播放器已切换，未建立缓冲保护。');
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  function dispose() {
    if (!enabled && !patches.length) return;
    enabled = false;
    for (const protection of Array.from(protections)) protection.release();
    restorePatches();
    urls.clear();
  }

  return { get available() { return enabled; }, get error() { return trackerError; }, identify, protect, dispose };
}
