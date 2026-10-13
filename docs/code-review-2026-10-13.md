# 当前代码的行为、稳定性与效率评估

更新时间：2026-10-13

## 评估范围

评估对象是[当前稳定脚本](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/youtube-buffer-remaining.user.js)，文件头版本为1.5.0，SHA256为`db96cc6df0759a5feab0016ac548eb4037c758b8659b0bac5d8e6972cadb192a`。哈希与此前留档一致，本轮没有修改脚本。README此前将当前版本称为1.5.1，与文件头不一致；本轮未核对Firefox已安装源码，历史安装版本与当前本地文件需要分别记录。

本轮初期打开了一个独立Firefox检查标签页；收到暂停使用浏览器的要求后关闭了该页，未执行按B缓冲测试。以下结论来自静态审查、直接运行现有代码的轻量模拟和官方标准。模拟证明的是指定条件下的代码行为，不能证明YouTube实际出现这些条件的频率。此前短视频尾段的成功记录属于历史证据，本轮未重新验收长视频、扩展组合或后台缓冲。

检查git时返回`fatal: not a git repository (or any of the parent directories): .git`。当前项目目录没有可审查、提交或改写的git历史，本轮通过项目文件留档。

## 用户使用过程

| 场景 | 当前行为 | 判断 |
|---|---|---|
| 页面加载与按B | 捕获阶段监听B，避开常见输入框，显示加载和按键提示 | 触发链路简单，没有Vue或外部依赖；加载通知不能证明媒体缓冲正常 |
| 开始缓冲 | 暂停视频，沿第一个缺口向前定位 | 符合当前单播放器实现；可见跳转是预期行为 |
| 刚打开或刚拖动 | 起点没有连续数据或数据≤0.25秒时立即失败 | 应先有界等待起点数据，减少刚打开就按B的失败 |
| 再按B取消 | 设置取消标记，由媒体事件或300毫秒轮询处理 | 有取消路径；恢复阶段缺少独占状态与最终核对 |
| 手动播放或拖动 | 没有明确接管规则，偏离目标后可能失败并恢复到最初位置 | 可能覆盖用户的新意图，应让明确的手动操作终止任务并接管 |
| 完成 | 使用恢复前的completed显示结果 | 实际位置、播放状态和缓冲区未经最终核对，提示可信度不足 |
| 广告或画质切换 | 仅检查URL、video对象和时长，广告只在入口检查 | 同一video元素切换媒体源时可能继续执行旧任务 |
| 全屏 | 通知放在documentElement，未处理fullscreenchange | 播放器进入全屏顶层时通知有被遮挡的风险；本轮没有屏幕验收 |

## 优先修正项

### 1. 最终状态与成功提示

[restorePlayback()](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/youtube-buffer-remaining.user.js:303)吞掉恢复定位异常，不等待定位完成或核对实际播放头。[结束流程](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/youtube-buffer-remaining.user.js:420)先撤销保护，再恢复位置，最终仍使用恢复前的completed。

模拟起点为10秒，缓冲时前进到30.5秒，再使恢复到10秒的操作抛错。脚本最终停在30.5秒，却显示「已恢复原播放位置」。另一模拟在恢复定位时把缓冲从[10,100]改为[10,20]，仍显示「连续缓冲到结尾」。这确认了检查缺失，具体YouTube定位失败或回收的频率尚未测量。

建议维持「恢复中」状态，等待定位完成后核对位置、播放状态、速率和剩余缓冲，再分别报告缓冲结果与恢复结果。模拟还确认：恢复播放的Promise未结束时，activeRun已清空，允许新任务与旧恢复流程交错。

### 2. 全页缓冲保护与扩展兼容

[protectUnplayedBuffer()](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/youtube-buffer-remaining.user.js:192)替换整页SourceBuffer.prototype.remove，不确认调用者所属播放器。模拟任务起点为10秒，另一个SourceBuffer的remove(20,90)也被吞掉。

被完全拦截时只返回undefined，不执行原生remove的updating变化与updatestart、update、updateend事件。若播放器或扩展等待删除完成事件再继续加载，可能停止；代码与标准的差异可确认，实际发生率未测量。[MSE范围删除标准](https://www.w3.org/TR/media-source-1/#sourcebuffer-range-removal)

remove(start,originalTime)也不能保证精确保留originalTime之后的数据，删除可能延伸到后续可独立解码的关键帧。即使无需保留已播放部分，恢复起点仍可能需要少量前置数据。应准确识别所属MediaSource/SourceBuffer并保护解码依赖，无法确认时明确报告限制。补发合成updateend不能恢复完整原生语义。[MSE媒体帧删除标准](https://www.w3.org/TR/media-source-1/#sourcebuffer-coded-frame-removal)

### 3. 等待目标数据时过早结束

[waitForTarget()](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/youtube-buffer-remaining.user.js:260)发现目标点有数据即结束等待，[后续检查](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/youtube-buffer-remaining.user.js:404)发现连续范围未前进便立即失败。

模拟初始[0,10]，目标10.5秒，新数据先出现为[10.3,40]。目标已缓冲，前方仍有0.3秒缺口，代码立即终止，即便缺口可能稍后补齐。建议在同一目标继续等待连续末端推进，并随有效进展重置停滞计时。新数据仍在到达时暂缓下一次定位，继续保留只向前扫描的约束。实际YouTube追加次序与提速幅度尚待之后验证。

### 4. 容差重复且起点处理不一致

[目标结尾](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/youtube-buffer-remaining.user.js:345)先减0.25秒，[缺口判断](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/youtube-buffer-remaining.user.js:153)再允许差0.25秒。100秒视频只缓冲到99.5秒会判完成。模拟还确认中间0.2秒缺口被当作连续，起点已有0.2秒数据却被当作没有缓冲。

建议拆开尾部容差、内部缺口容差和有效进展阈值，尾部容差只应用一次。通知应对应实际检查精度。起点数据为空或很短时先有界等待，再判定是否可开始。

### 5. 同一元素换媒体源仍通过检查

[assertRunIsCurrent()](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/youtube-buffer-remaining.user.js:220)不检查currentSrc、srcObject或源重置事件。模拟在同一video对象换媒体源，并把时长100秒改为30秒，检查仍通过。

建议结合媒体源标识、emptied/loadstart等事件和任务期间广告状态识别变化，切源后停止旧任务，避免将旧位置写入新媒体。直播判断也不能仅依赖/live/路径，需要区分普通点播、直播与结束后可回放的直播。

## 效率与替代实现

当前定位到「连续缓冲末端之后最多0.5秒」，不表示每轮只下载0.5秒。YouTube可能一次追加较长媒体段，任意放大定位步长可能留下更多缺口。最值得试的提速方式是让一次定位后的取流继续扩展，依据连续范围增长和停滞决定下一次定位。它可能减少重复定位和请求中断，静态审查不能承诺快多少。

小幅优化可一次读取video.buffered快照，去掉对已经排序TimeRanges的重复排序，并以媒体事件为主、较低频轮询为兜底。模拟中读取2个区间时，当前代码访问buffered属性7次；保存一次快照可减少对象创建，避免混用不同时刻的快照。300毫秒轮询约每秒3.3次，降低频率主要减少唤醒，不会直接提高网络速度。本轮没有CPU、内存和吞吐测量。[buffered快照说明](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/buffered)

10分钟总上限会终止仍有进展的慢网或长视频任务，可优先使用「多久没有有效进展」判断停滞，总时间和容量保留可配置保护。资源紧张时，保留全部剩余媒体本身仍有容量成本；不保留已播放部分只能减少一部分。拦截网页的remove调用也阻止不了浏览器自身回收。[MSE媒体回收标准](https://www.w3.org/TR/media-source-1/#sourcebuffer-coded-frame-eviction)

| 实现方式 | 判断 |
|---|---|
| 完善当前扫描、等待、恢复与保护范围 | 最有依据的下一版方向，保留已有触发链路与向前扫描 |
| 保存buffered快照并降低轮询 | 改动较小，主要改善对象创建、状态一致性与唤醒次数 |
| 增大定位步长 | 尚未证明提速，可能增加缺口与补齐动作 |
| 第二播放器提前播放 | 此前实测只扩展副播放器自身缓冲，不能直接填入主播放器 |
| 并行下载并直接追加媒体 | 理论上存在研究空间，但需处理YouTube流、音视频轨、时间戳和MSE队列，未证明更快、更稳或更兼容 |

其他体验优化包括：通知随fullscreenchange迁移到适合容纳它的全屏元素；编辑状态使用isContentEditable及composedPath，覆盖plaintext-only和部分Shadow DOM输入；加载通知在活动任务期间不覆盖进度；用户操作后避免强制写回旧位置。[Fullscreen标准](https://fullscreen.spec.whatwg.org/#rendering)、[isContentEditable说明](https://developer.mozilla.org/en-US/docs/Web/API/HTMLElement/isContentEditable)

## 留档与后续验证

建议下一版先完善最终状态判定，再修正等待、起点与切源条件，单独研究缓冲保护兼容性，最后做轻量资源优化。本轮只产出审查记录与模拟证据，稳定脚本保持原哈希。

模拟直接加载当前源码，只在内存中暴露内部函数，没有复制算法作为被测对象，没有浏览器或网络依赖。运行`node scripts/review-current.cjs`复现10项边界，执行前后源码哈希一致。

- [复核脚本](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/scripts/review-current.cjs)
- [原始模拟结果](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/data/review-2026-10-13.json)
- [此前后台缓冲评估](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/docs/background-buffer-assessment.md)

后续Firefox验收仍需覆盖完整剩余片段、取消与恢复、全屏提示、手动接管、页面或媒体源切换及现有扩展组合。模拟结果不构成这些场景的浏览器验收。
