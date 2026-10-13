# 当前播放器缓冲保护实现进度

2026-10-13开始实现独立模块`src/buffer-tracker.js`。现用userscript保持原样，未操作Firefox。模块计划在document-start记录MediaSource、SourceBuffer和对象URL之间的关系，只保护当前播放器的SourceBuffer实例。

已核对[W3C MSE规范的SourceBuffer.remove](https://www.w3.org/TR/media-source-1/#dom-sourcebuffer-remove)：起点大于duration才非法，因此起点等于有限duration合法；终点类型是unrestricted double，Infinity合法。有效删除请求转为`remove(duration, Infinity)`，保留浏览器自己的updating状态和删除完成事件。调用前仍需确认实际缓冲末端不超过duration，避免把媒体误当成空尾端。

独立模块已实现，2026-10-13完成34项无依赖Node VM模拟，全部通过。[检查脚本](../scripts/check-buffer-tracker.cjs)和[原始结果](../data/buffer-tracker-2026-10-13.json)已留存。未调用Firefox、下载媒体或验证真实取流速度。模拟只验证模块调用、状态、清理和兼容性分支，实际浏览器对尾端删除的行为仍需后续小范围验收。

## 接口和集成

`createBufferTracker()`返回`{available,error,identify(video),protect(video,{isCurrent,onFault}),dispose()}`。available和error是只读getter。identify成功返回`{mediaSource,generation}`，无法明确映射时返回null。protect失败抛出明确错误，成功返回幂等release函数；release解绑任务监听器并恢复本次实例包装。dispose解除所有本模块保护、清理对象URL索引，并恢复仍属于本模块的全局记录钩子。

候选userscript需在document-start创建跟踪器，使URL.createObjectURL和MediaSource.addSourceBuffer尚未调用时即可记录关系。任务存储identify返回的MediaSource对象和generation，后续身份检查需同时比较两者。isCurrent必须保证任务仍为activeRun且媒体源未换；用户取消后，在恢复播放位置完成前继续返回true，使恢复期间仍保留缓冲。完成恢复后调用release并解除activeRun。

onFault(message,unsafeSource=false)仅对本次仍有效的保护调用一次。出现SourceBuffer新增、移除、MediaSource关闭或来源切换时，unsafeSource为true，主任务应停止并避免把旧时间恢复到新媒体源。所有fault均先解除保护，再回调主任务；旧任务缓存的guard和已解除的监听器不再触发任务回调。

## 已实现行为

| 行为 | 实现和模拟结果 |
|---|---|
| 识别当前播放器 | 对象URL映射使用WeakRef，SourceBuffer归属使用WeakMap；其他播放器继续原生删除 |
| 保护数据 | 只包装当前MediaSource所属SourceBuffer实例的remove；有效数值参数改为原生remove(duration,Infinity)；暂时保留已播放数据，避免截断依赖帧 |
| 原生异步流程 | 仍由原生方法维护updating并产生updatestart、update、updateend；不伪造事件 |
| 非法调用 | 负数、超时长、NaN、Infinity起点、反向区间、缺参数、BigInt及updating异常均保留原生异常，并解除本次保护 |
| 媒体变化 | generation随SourceBuffer列表改变而增长；当前保护立即解除并报告unsafeSource |
| 其他扩展 | 包装串接已有方法；后来设置的实例/原型包装不会被恢复操作覆盖；扩展固定属性时保留其属性并停用本模块逻辑 |
| 退出和重复释放 | release和dispose幂等；当前任务的video、MediaSource和SourceBufferList监听器全部解绑 |
| 撤销对象URL | 撤销不会立即断开已连接播放器，弱映射保留到MediaSource可回收；不长期强引用MediaSource或媒体字节 |

## 明确限制

模块不缓存任何媒体字节；保留全部当前MediaSource数据仍可能增加浏览器的原生媒体内存。浏览器自身的coded-frame eviction不经过JavaScript remove，本模块无法阻止。对剩余全部数据是否仍在video.buffered中的检查必须由主任务负责。

已有但在跟踪器安装之前创建的对象URL、从worker经MediaSourceHandle连接的来源、已被其他扩展缓存且绕过记录钩子的原生方法，均不能可靠映射。此时拒绝保护并提示需要刷新或来源不受支持。非数值删除参数可能有自定义转换和扩展约定；模块不重复强制转换，解除保护后保留原始调用，并通过onFault说明限制。

尾端删除仅用于有限非负duration，且当前SourceBuffer的所有buffered.end不超过duration。超出时长、无法读取范围、原生删除拒绝或方法被后安装扩展替换时，解除保护并通知主任务。MediaSource处于ended时，原生remove会按规范重新进入open，属于必须后续浏览器观察的行为。

后续从本文件和现有原始结果可恢复模块工作；主任务的集成和真实播放器验收由项目总体进度文档记录。
