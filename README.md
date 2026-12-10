# YouTube剩余视频缓冲脚本

这是一个适用于Firefox和Tampermonkey的YouTube用户脚本。在普通YouTube视频页面按Option+Command+B后，脚本会暂停视频，逐段跳转到当前播放位置之后的未缓冲区间，等待YouTube加载这些媒体段，并在完成后尝试恢复原播放位置和原播放状态。运行中单按B或再按Option+Command+B会取消当前任务。每次新任务都需Option+Command+B启动。焦点位于输入框或可编辑区域时，快捷键不会触发。脚本加载或收到启动快捷键时会显示状态提示；如果安装后页面一直未重新载入，Tampermonkey不会在已打开的页面执行新脚本，请刷新YouTube视频页。

当前本地源码通过暂时包装整页SourceBuffer.remove来保护按键时播放位置之后的媒体段，结束、取消或失败后恢复原方法。这项保护目前没有区分所属播放器，存在兼容性风险，也无法阻止Firefox自身的媒体回收。脚本不拦截`fetch`或`XMLHttpRequest`，不改画质，也不替换YouTube播放器。扫描游标只向前移动；每次跳转后都要求从起始播放位置连续缓冲的范围继续扩展。如果缓冲范围没有前进，脚本会停止并报告未完成，避免在旧位置和目标位置之间循环跳转。单次目标等待最多60秒，整个任务最多运行10分钟或执行600次跳转，达到上限会报告未完成并恢复原播放状态。

脚本尝试检查Firefox报告的缓冲区间是否从按键时的播放位置连续覆盖到视频结尾。当前检查的内部和尾部容差、恢复后的最终复核存在缺陷，成功提示不能完整证明最终播放器状态；具体证据见下方2026年10月13日代码审查。直播和时长未知的视频不支持。较长或高码率视频可能超过浏览器媒体缓冲区限制；Firefox或YouTube也可能回收较早的媒体段或改变供流行为。遇到这种情况脚本会停止并报告未完成，恢复播放状态。脚本无法保证绕过YouTube或Firefox的媒体限制，也不能保证已加载内容会一直留在内存中。

2026年10月6日检查到Firefox的扩展列表包括YouTube Auto HD + FPS、SponsorBlock for YouTube、uBlock Origin和Youtube-shorts block。脚本不替换播放器、不改画质，也不接管网络请求；在缓冲任务运行期间通过整页SourceBuffer原型保护媒体段，结束时恢复原方法。其他扩展仍可能改变YouTube的画质选择、页面导航、网络请求或媒体缓冲行为。

## 当前快捷键修改版

可安装文件为[candidates/youtube-buffer-remaining-shortcut.user.js](./candidates/youtube-buffer-remaining-shortcut.user.js)，版本1.5.2。启动为Option+Command+B，运行中B取消；仅修改原版的快捷键和提示。原版文件和暂停中的优化草稿继续保留。当前状态入口为[实现进度](./docs/implementation-progress.md)。

## 优化预览版与git留存

2026年10月13日已创建git。main分支提交090bd8a保存优化前的完整项目，现用脚本保持原哈希；优化工作在improve-buffer-stability分支进行。独立候选为[`candidates/youtube-buffer-remaining-v2.user.js`](./candidates/youtube-buffer-remaining-v2.user.js)，版本2.0.0-preview.1。

候选实现了恢复后核对、连续进展等待、初始数据等待、媒体源变化停止、手动接管、全屏提示和当前SourceBuffer实例保护。完整候选38项模拟、保护模块34项模拟、语法及产物一致性检查通过。上述为10月13日模拟阶段结果，模拟本身不构成浏览器验收。使用说明见[优化预览版说明](./docs/preview-v2.md)，可恢复的最新进度见[实现进度](./docs/implementation-progress.md)。

2026年10月15日在Firefox完成候选安装和源码哈希核对，静音测试中真实B启动/取消通过。完整剩余视频已实际连续缓冲到结尾，但末端约0.003秒时长修正被误判为媒体变化，未恢复原位置，完成场景未通过。preview.2修复草稿已留存，尚未构建或复验。用户要求暂停后已关闭测试视频和临时服务，恢复原版启用、候选停用。恢复步骤见[本次Firefox记录](./docs/firefox-acceptance-2026-10-15.md)和[实现进度](./docs/implementation-progress.md)。

## 安装或更新

1. 在Firefox打开Tampermonkey的「创建新脚本」页面。
2. 将[candidates/youtube-buffer-remaining-shortcut.user.js](./candidates/youtube-buffer-remaining-shortcut.user.js)的全部内容粘贴到编辑器并保存，版本为1.5.2。
3. 重新载入YouTube视频页面，按Option+Command+B开始缓冲，运行中按B取消。

已有安装的情况下，在Tampermonkey仪表盘编辑对应脚本，替换为文件中的全部内容并保存。保存后需要刷新已打开的YouTube页面，让Tampermonkey重新注入脚本。

## 当前验证状态

2026年10月7日在Firefox中确认Tampermonkey启用了1.5.1。初次运行日志显示Tampermonkey确实调度并尝试注入脚本，但页面紧接着报`SyntaxError: illegal character U+0012`，编辑器中的`showStatus()`样式代码也出现不可见控制字符，因此脚本解析中止，加载提示和B键监听都没有初始化。保存编辑器中恢复后的干净1.5.1源码并刷新YouTube后，脚本初始化标记为`true`，实际按B出现「正在缓冲剩余部分：54%，目标位置16:16」提示。

在「The Hidden Engineering of Pressure Regulators」视频上，从15:55（`currentTime=955`）开始，视频时长为16:33.500833（`duration=993.500833`）。缓冲期间播放器向前定位到16:16；结束后播放位置恢复到原来的15:55，并按触发时的播放状态继续播放。开发者控制台读取到`video.buffered`单一区间`[950.95, 993.500833]`，从起始播放位置连续覆盖到视频结尾。随后在16:14.623暂停并复核，缓冲区间仍完整，播放速率为1。观察到的是一次向前定位和一次原位置恢复，没有出现0:00与15:10之间的反复跳转。

本次验收同时保留Firefox中已安装的其他扩展开启状态。旧版1.4.0此前曾在长视频上出现回到0:00的异常；本次短片尾场景已通过，不代表长视频和所有YouTube流都不受浏览器媒体缓冲上限影响。脚本遇到区间无法连续扩展时会停止并提示未完成。

## 后台缓冲探索

2026年10月7日在Firefox中探索了YouTube隐藏播放器、复制当前`blob:`媒体源、暂停时`preload="auto"`、页面播放器的`preloadVideoById()`以及普通第二个YouTube标签页。第二个普通标签页可以静音加速播放并独立取流，原标签的播放位置和缓冲区保持不变；但缓冲只属于第二个播放器，观测到的缓冲区也有缺口，不能补入当前播放器。当前视频的运行时流信息显示其使用SABR交付，未公开预加载方法的本次调用也没有带来缓冲变化。没有找到能在播放头不动时补齐当前播放器剩余视频的可靠方法。稳定脚本未修改，完整记录见[后台缓冲可行性评估](./docs/background-buffer-assessment.md)，单独的未验证实验脚本位于[`experiments/youtube-background-buffer-poc.user.js`](./experiments/youtube-background-buffer-poc.user.js)。

## 2026年10月13日代码审查

本轮在暂停浏览器测试后，通过静态审查和轻量模拟复现10项边界行为。优先问题是：恢复位置失败或恢复后缓冲区改变时仍可能显示成功；目标点刚缓冲就结束等待可能过早失败；尾部容差重复应用；同一video换媒体源未被识别；缓冲保护影响整页SourceBuffer。详细影响、优化顺序和证据见[代码审查报告](./docs/code-review-2026-10-13.md)、[原始模拟结果](./data/review-2026-10-13.json)。

当前本地文件头实际为1.5.0，哈希与此前留档一致；下方1.5.1指历史Firefox验收记录，本轮未核对已安装源码。稳定脚本没有修改。本轮模拟不构成新的Firefox验收。审查时目录尚无git仓库，随后已创建仓库并提交当前版本，详见上方优化预览版与git留存。

## 版本触发路径对比

会话初版1.0.0、首次验证成功的1.1.0和当前本地源码都用`window.addEventListener('keydown', onKeyDown, true)`在捕获阶段监听键盘，并以`event.code === 'KeyB'`识别B键。没有发现后续版本把快捷键改成其他按键、改到播放器焦点专用监听，或改成冒泡阶段监听。1.0.0没有加载提示和即时按键确认；1.1.0增加加载提示、收到按键提示及未找到播放器时的说明。当前本地源码保留这些提示。此次故障由Firefox控制台中的`U+0012`语法错误和Tampermonkey编辑器里的损坏字符确认，修复保存源码后，按B提示、初始化标记和缓冲结果均通过验证。

用户提供的[HTML5 Video Playing Tools源码](https://raw.githubusercontent.com/LanikSJ/userscripts/main/html5-video-playing-tools.js)采用不同触发链路：`@run-at document-start`后会先加载Vue依赖，调用`new Vue()`并执行脚本初始化；随后每300毫秒查找视频元素，找到视频后才在`document.body`上注册`keydown`。只有初始化到达`bindEvent()`，快捷键才会生效。源码默认缓存键是M（keyCode 77）；改成B需要将动作映射改为keyCode 66。源码没有页面加载提示，成功绑定时会写`bind event`控制台日志，B触发缓存时会弹出确认框。此前排查记录显示该脚本虽然在Tampermonkey中标记「运行一次」，却未观察到`bind event`或快捷键日志、也没有缓存确认框；这符合初始化尚未到达绑定步骤的表现，但具体异常仍需从该次Tampermonkey运行日志确认。

此前在2026年10月6日对1.1.0做过一次有限的Firefox验证：视频「The Hidden Engineering of Pressure Regulators」时长16:33，从15:55开始测试，剩余38秒；页面显示缓冲进度54%（目标16:24），随后显示「剩余视频已连续缓冲到结尾，已恢复原播放位置」。测试时没有关闭Firefox中已安装的其他扩展。这是1.1.0的历史记录；此前标为1.5.1的Firefox安装版本另有上方所述的验证，长视频仍需单独验证。

脚本直接设置页面video元素的`currentTime`来触发跳转，并通过`video.buffered`核对实际缓冲区间。YouTube的公开IFrame Player API说明，跳转到未缓冲位置并允许前置请求时会请求对应媒体段；这是理解页面取流行为的参考，脚本本身不调用该IFrame API，实际结果仍取决于YouTube当前播放器实现。

## 参考资料

- [YouTube IFrame Player API](https://developers.google.com/youtube/iframe_api_reference#seekto)：说明跳转到未缓冲位置时可请求新的媒体段。
- [HTML5 Video Playing Tools源码](https://raw.githubusercontent.com/LanikSJ/userscripts/main/html5-video-playing-tools.js)：该脚本的帮助文本把视频缓存快捷键列为M，不是B。
- [MDN：SourceBuffer.appendBuffer()](https://developer.mozilla.org/en-US/docs/Web/API/SourceBuffer/appendBuffer)：说明媒体数据追加可能遇到`QuotaExceededError`。
- [MDN：SourceBuffer.remove()](https://developer.mozilla.org/en-US/docs/Web/API/SourceBuffer/remove)：说明该方法会删除SourceBuffer中的指定媒体时间范围。
- [W3C：Media Source Extensions](https://w3c.github.io/media-source/)：定义SourceBuffer数据追加、删除和媒体帧回收行为。
- [Tampermonkey FAQ](https://www.tampermonkey.net/faq.php?ext=dhdg#Q404)：说明`@sandbox raw`在页面上下文中运行。
