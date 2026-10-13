# 剩余视频缓冲优化预览版

更新时间：2026-10-13

当前候选版本为2.0.0-preview.1，文件位于[candidates/youtube-buffer-remaining-v2.user.js](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/candidates/youtube-buffer-remaining-v2.user.js)。它是一个独立可安装的Tampermonkey脚本，尚未安装或进行Firefox验收。现用youtube-buffer-remaining.user.js保持原内容，main分支提交090bd8a保存实现前的完整项目。优化工作在improve-buffer-stability分支推进。

## 当前已实现的变化

| 使用行为 | 优化预览版 |
|---|---|
| 数据刚开始加载 | 等待起点数据，短缓冲不会立即被当成完全没有数据 |
| 目标附近先出现数据，前方缺口稍后补齐 | 继续等待连续范围推进，避免过早失败 |
| 当前请求仍在取得数据 | 等待增长静止1.5秒后才安排下一次定位；完成时立即结束等待 |
| 缓冲已经完整 | 直接提示，不暂停、不定位、不安装临时删除保护 |
| 恢复位置或自动播放失败 | 单独报告恢复失败，不显示完整成功提示 |
| 恢复后数据被回收 | 再检查实际缓冲范围，报告未完成 |
| 恢复仍在进行 | 保持任务状态，B不会开启第二个交错任务 |
| 手动播放、拖动或更改速度 | 结束旧任务并让用户继续控制播放器，不写回旧位置 |
| 页面、广告、媒体源、画质或媒体轨道变化 | 停止旧任务，不对新媒体恢复旧时间 |
| 全屏与输入 | 通知随全屏元素迁移；键盘识别覆盖编辑状态和composedPath |

内部区间使用1e-6秒容差，末段结尾容差仅应用一次，为0.05秒。结尾附近的内部缺口仍然检查。TimeRanges每次使用单个快照，不重复排序。媒体事件驱动检查，1秒轮询兜底。连续缓冲停滞60秒会停止，任务总上限30分钟、定位次数上限600次；原位置恢复最多等待8秒，自动播放最多等待5秒。这些是有界等待，不会在模拟中真实耗时。

## 缓冲保护与兼容边界

候选在document-start记录MediaSource、SourceBuffer和媒体对象URL的关系，不缓存媒体字节或发起额外网络请求。保护只包装当前媒体源所属的SourceBuffer实例remove，不替换整页SourceBuffer.prototype.remove。

保护期间有效删除调用转为原生remove(duration,Infinity)。这段尾端操作没有当前媒体数据可删除，仍保留原生updating及updatestart、update和updateend。非法调用保留原异常，其他扩展后续修改删除方法时解除保护并保留其改动。为避免切断恢复起点的解码依赖，任务期间不主动回收已播放前缀；不另存一份媒体数据。

无法识别已经创建的媒体源、使用worker MediaSourceHandle、时长不确定或缓冲数据超出媒体时长等情况，会明确停止。浏览器自行回收媒体、播放器缓存原生删除函数绕过包装，以及YouTube内部供流变化仍可能限制完整缓冲。[MSE删除流程](https://www.w3.org/TR/media-source-1/#sourcebuffer-range-removal)、[MSE媒体回收](https://www.w3.org/TR/media-source-1/#sourcebuffer-coded-frame-eviction)

原生remove在ended媒体源上可使其重新open；播放器可能对sourceopen执行自己的操作。因此该保护方案仍需要后续小范围浏览器验收，不应把模拟结果等同于现有扩展组合兼容或长视频成功。

## 验证与生成

缓冲保护模块34项模拟通过，完整候选38项模拟通过，语法检查通过。所有模拟使用小型VM和虚拟时间，没有调用Firefox、下载视频或访问网络。验证范围包括缺口精度、持续进展、取消、恢复超时、用户接管、媒体源和轨道变化、扩展替换、原生删除事件及任务清理。

源码为src/preview-core.js和src/buffer-tracker.js。修改源码后运行node scripts/build-preview.cjs生成独立候选文件，再执行node --check candidates/youtube-buffer-remaining-v2.user.js、node scripts/check-buffer-tracker.cjs、node scripts/check-preview.cjs与node scripts/check-delivery.cjs。生成文件由源码拼接产生，不手工修改生成文件。

- [缓冲保护验证结果](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/data/buffer-tracker-2026-10-13.json)
- [完整候选验证结果](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/data/preview-check-2026-10-13.json)
- [产物与基线核对记录](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/data/implementation-delivery-2026-10-13.json)
- [最新实现进度与恢复入口](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/docs/implementation-progress.md)

## 后续安装与验收

当前阶段不安装、不调用Firefox。资源允许并安排浏览器测试时，在Tampermonkey单独安装候选，停用原版后刷新YouTube页面，使document-start跟踪生效。两个版本不能同时处理B键；候选识别到现用原版标记时会提示冲突并避免开启自己的任务。保留原版安装，测试结束可以停用候选、重新启用原版并刷新页面。

后续先检查加载与实际B键触发，再以短剩余片段检查连续缓冲、取消与恢复，然后检查全屏、用户接管及现有扩展。长视频和实际提速幅度需要另行观测，不在本轮模拟验收范围内。
