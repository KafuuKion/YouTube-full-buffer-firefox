# 优化版本实现进度

更新时间：2026-10-13

## 当前状态

已创建git。main分支提交090bd8a保存实现前的完整项目，包括稳定脚本、历史实验与审查证据。当前实现分支为improve-buffer-stability。稳定脚本文件头版本1.5.0，SHA256为`db96cc6df0759a5feab0016ac548eb4037c758b8659b0bac5d8e6972cadb192a`。

新实现已单独产出为candidates/youtube-buffer-remaining-v2.user.js，版本2.0.0-preview.1。完整候选38项模拟、缓冲保护模块34项模拟和语法检查均通过；生成文件与源码及验证结果的哈希已核对。当前阶段仅运行静态检查与轻量模拟，不控制Firefox，不下载媒体，不进行长时间或高并发操作。候选版本的模拟验证不代表Firefox验收。

## 实现步骤

1. 已完成：创建基线提交，保存现用脚本。
2. 已完成并模拟核验：任务保持到恢复结束，恢复后核对位置、播放状态及实际缓冲；识别媒体源和画质变化；拆分内部与结尾容差。
3. 已完成并模拟核验：等待起点数据；同一目标等待连续范围增长，增长静止1.5秒后再决定下一次定位；1秒轮询兜底。
4. 已完成并模拟核验：document-start追踪媒体源，对当前SourceBuffer实例使用原生尾端空删除，模块34项模拟通过，完整候选也验证其集成与清理。
5. 已完成并模拟核验：全屏通知迁移、composedPath与编辑状态识别、手动接管停止及单次buffered快照。
6. 已完成本轮低资源验证：完整候选38项、模块34项、语法与产物一致性检查均通过；独立复核发现的问题均已修正。Firefox验收仍未执行。

## 当前检查点与继续入口

候选源码src/preview-core.js及src/buffer-tracker.js已落盘。scripts/build-preview.cjs生成candidates/youtube-buffer-remaining-v2.user.js，最终文件36602字节，SHA256为`4d2483e5c60fac132a3f06a6b0725589594ec672cda93cf6981b944ca746182d`。现用脚本未修改。候选尚未安装，不能据此宣称候选已经Firefox验收通过。

已保存的源码检查点：cd28582为候选初版，48c44d5保存独立复核后的恢复与清理修订。最终修订还使末尾内部缺口的定位点落在真实缺口内。尾部容差仅用于扫描后的剩余尾段，持续增长的静止计时与20毫秒有效进展阈值分开。最终验证与说明通过后续提交保存，最新提交可读取git log确认。

继续工作时先查看git status与本文件。修改src文件后运行node scripts/build-preview.cjs，再运行node --check candidates/youtube-buffer-remaining-v2.user.js、node scripts/check-buffer-tracker.cjs、node scripts/check-preview.cjs和node scripts/check-delivery.cjs。所有验证只在小型模拟中前进虚拟时间，不真实等待或下载媒体。检查data/preview-check-2026-10-13.json中的失败项，再修正src文件并重新生成候选。

## 后续待办与边界

本轮实现和低资源验证已完成，下一阶段在用户允许且本机资源充足时进行Firefox小范围验收。首先验证document-start跟踪、实际B键、短剩余片段、取消与恢复，再核对全屏和现有扩展组合。不要同时启用原版与候选。长视频、真实资源用量和提速幅度仍需单独观测。

重点观察原生尾端remove使ended媒体源重新open时，YouTube是否会重新创建轨道；缓存原生函数绕过包装、worker MediaSourceHandle和浏览器自动回收也是当前能力边界。详见docs/preview-v2.md及docs/buffer-tracker-notes.md。若用户继续要求不用浏览器，可继续静态审查与轻量模拟，不自行启动浏览器或下载媒体。

## 设计决定

保留原脚本的B键捕获阶段监听和只向前扫描。新版本使用独立名称与namespace；未来测试时须确保两个版本不会同时处理B键。当前不安装候选版本。

成功必须在恢复播放位置之后再次核对实际位置、播放状态与剩余缓冲区。恢复过程中任务仍占有状态，旧任务不得覆盖新任务提示。媒体源、广告或页面身份变化时结束旧任务，避免恢复到新媒体上的旧时间。

缓冲范围使用一次TimeRanges快照。内部缺口与尾端容差分开定义，尾端容差只应用一次。新数据仍在到达时等待连续范围扩展，停滞后再定位，不通过重复来回跳转重试。

缓冲保护须绑定已确认属于当前MediaSource的SourceBuffer实例。研究通过当前媒体时长之后的原生空删除操作保留updating与完成事件，避免吞掉事件；必须先以规范和轻量模拟确认参数与调用范围。浏览器自动回收仍不受这种保护控制。

## 文件地图与恢复方法

- youtube-buffer-remaining.user.js：现用版本，保持基线内容。
- src/：候选实现源文件。
- scripts/：生成候选文件和轻量验证。
- candidates/：可独立安装的生成文件。
- data/：模拟结果及审计证据。
- docs/code-review-2026-10-13.md：问题与证据边界。
- docs/implementation-progress.md：最新进度、决定和后续步骤。

接手时先读取本文，再检查git status与最近提交。不要将旧版本的历史Firefox成功记录当成候选版本验收。若用户要求提前收口，先保留当前文件与模拟结果，更新本文未完成项并提交检查点。不要安装脚本或启动浏览器测试。
