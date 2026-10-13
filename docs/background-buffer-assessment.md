# 后台缓冲可行性评估

更新时间：2026-10-07

## 本次Firefox观测

保留现有userscript文件，没有修改快捷键实现或版本。当前Firefox页为YouTube视频「The Real Reason Airliners CAN’T Have This!」，时长约22:21。页面已加载脚本标记，按B后显示「正在缓冲剩余部分：15%，目标位置3:26」，随后推进到「16%，目标位置3:44」。用户再次按B取消，播放位置恢复至0:00。取消前观察到的目标位置持续向前，没有看到往返循环；本次运行已取消，不能据此认定整段视频缓冲完成。按B前页面实际缓冲区间为[0,205.72]秒。

## 2026-10-07后台方案Firefox实验

稳定脚本文件未修改，后台实验只在当前YouTube标签的开发者控制台临时执行，结束后清理了所有实验节点和定时器。

| 探索路径 | Firefox实测 | 结论 |
|---|---|---|
| 注入官方YouTube IFrame API脚本，再创建隐藏播放器 | 给`<script>.src`设置API地址时被页面CSP/Trusted Types拦截，控制台报`Sink type mismatch violation blocked by CSP`。这次是控制台注入测试，没有验证Tampermonkey不同sandbox是否会有不同结果。 | 现有实验脚本增加了拦截提示和回调清理，但这条加载路径尚未在Tampermonkey中确认可用。 |
| 直接创建200×200隐藏YouTube iframe，并通过`postMessage`控制 | iframe加载后收到`onReady`，也确认了静音和2倍速命令；随后播放器返回`onError 152`，页面显示「错误代码：152-4」。改成`autoplay=0`重试仍然相同。没有得到该副播放器的视频缓冲比例。 | 当前视频无法通过这条隐藏嵌入路径播放，具体触发152-4的原因未知。即使其他视频可以播放，该iframe的缓冲也独立于可见播放器。 |
| 把可见播放器的`blob:`媒体源复制到第二个`video`元素 | Firefox的`play()`返回`NotSupportedError`；克隆元素`readyState=0`、`networkState=3`、媒体错误码4、缓冲区为空。 | 当前YouTube的MSE媒体源不能这样复制成可用的第二播放器。 |
| 暂停时依赖`preload="auto"`自行继续补齐 | 保持可见播放器在3:15暂停25.6秒，`preload`为`auto`，缓冲区前后均为[193.20,532.56]秒。 | 这段观测中缓冲没有扩大，`preload="auto"`不能作为补齐整段视频的办法。 |
| 在另一个普通YouTube标签页播放同一视频 | 第二个标签页静音并以2倍速播放。一次约52.4秒的观测中，它从约7:29推进到10:45，自己的缓冲区为[430,583.7]和[603.4,682.9]秒，`getVideoLoadedFraction()`约0.5089；两个缓冲区间之间有约19.7秒缺口。原标签页始终暂停在3:15，`video.buffered`仍为[193.2,532.56]秒。结束后关闭第二标签页，浏览器恢复为单个YouTube标签页。 | 普通watch页面能在后台独立播放和取流，并且不改变原播放器播放位置；它只扩展自己的缓冲区，缓冲不连续，也不能补入原播放器。会额外消耗带宽和解码资源。 |
| 调用页面播放器的`preloadVideoById(videoId, currentTime)` | 在原播放器暂停于195秒时调用，返回`undefined`且没有抛错。等待8秒后，原播放器仍暂停于195秒，缓冲区仍为[193.2,532.56]秒，googlevideo请求数仍为14。 | 这次调用没有观察到取流或缓冲变化。该方法是YouTube页面播放器的未公开方法，本次检查没有找到可确认的参数语义，不能据此断言所有调用方式均无效。 |

## 页面播放器与流信息

只读检查了当前播放器的`getPlayerResponse().streamingData`，其中包含`formats`、`adaptiveFormats`和`serverAbrStreamingUrl`。本视频的31个格式描述中，只有1个带有直接媒体URL；其余30个自适应格式描述没有直接URL或cipher URL。当前页面的googlevideo请求带有`sabr=1`。这些信号表明本次视频正在使用YouTube的SABR交付路径；这是针对本视频本次运行时数据的判断，不能推广到所有视频。

官方IFrame Player API文档列出的相关方法包括`cueVideoById`、`loadVideoById`和`getVideoLoadedFraction`。文档说明`cueVideoById`会准备视频，但通常要到播放或跳转时才请求媒体；它没有提供让当前播放器缓冲全部剩余视频的公开控制方法。MSE规范由播放器所属的`MediaSource`管理`SourceBuffer`，媒体数据要追加到对应缓冲区。结合当前视频的SABR数据、本次未公开预加载方法调用无变化、以及独立播放器缓冲无法并入主播放器的实测，要让原播放器无跳转地补齐剩余视频，脚本需要跟踪并复用YouTube内部流请求和MSE追加流程。这属于工程推断，相关的YouTube内部实现没有在本次检查中确认。

实验期间可见播放器曾正常从3:15继续播放至约7:31，没有被后台实验跳转。随后已恢复到3:15、暂停、未静音；隐藏iframe和克隆video均已移除。结束时可见播放器的缓冲范围为[193.20,532.56]秒，未覆盖视频结尾。

## 后台缓冲结论

当前版本会暂停视频，并通过修改同一个video元素的currentTime跳到尚未缓冲的位置，触发YouTube请求后续媒体段，再恢复原播放位置。因此当前实现会暂时影响播放进度，不能一边保持播放头不动、一边强制补齐整段视频。

理论上可以让媒体段在后台下载并追加到当前播放器使用的MediaSource/SourceBuffer，而不移动播放头。MSE规范把媒体获取和SourceBuffer追加作为网页播放器可管理的流程。对YouTube页面而言，网页播放器拥有这条流式取数和追加流程；YouTube公开IFrame Player API能读取已缓冲比例和当前播放时间，但文档没有提供「缓冲全部剩余视频」的控制方法。本次普通第二标签页实测也确认，独立页面的缓冲区不会进入原播放器。结合当前视频的SABR流数据，要实现当前播放器内的真正无跳转补齐，脚本很可能需要介入YouTube内部流和SourceBuffer管理。这是基于公开接口和当前脚本运行时数据的工程判断，YouTube未公开其页面播放器的全部内部实现。

| 做法 | 播放头保持不动 | 能保证缓冲到视频结尾 | 评估 |
|---|---|---|---|
| 继续正常播放，让YouTube按需向前缓冲 | 可以 | 不可以 | 风险最低，但缓冲范围由YouTube和浏览器决定 |
| 调整video的preload为auto | 可以 | 不可以 | preload是给浏览器的提示，不是强制下载命令；YouTube使用自有播放器时不能依赖它补齐整段 |
| 在普通的第二个YouTube标签页静音加速播放 | 可以保持可见播放器的位置 | 只能保证第二个标签页自己的缓冲，不能保证可见播放器的缓冲 | 本次第二标签页确实播放并取流，但缓冲范围有缺口且只围绕播放位置扩展；会重复消耗带宽和解码资源 |
| 用隐藏的第二个YouTube播放器提前播放 | 可以保持可见播放器的位置 | 只能保证第二个播放器自己的缓冲，不能保证可见播放器的缓冲 | 本次目标视频的嵌入播放器返回152-4；其他视频是否可行未验证 |
| 克隆可见video并复用当前blob URL | 可以保持可见播放器的位置 | 当前Firefox实测不可用 | 克隆video返回NotSupportedError，未能读取媒体或缓冲数据 |
| 直接向可见播放器的MSE缓冲区追加剩余媒体段 | 理论上可以 | 理论上可以，仍受配额、流和浏览器限制 | 当前视频使用SABR交付；需要复用YouTube的请求、音视频轨、时间戳和媒体段处理。对现有userscript来说改动大且容易随YouTube更新失效 |

## 建议

保留当前稳定脚本，不把后台缓冲实验写入或覆盖该文件。新增的普通第二标签页实验确认了一个有限做法：让另一个普通watch页面在后台静音并加速播放，可以独立下载媒体，同时不改变当前播放器播放位置；但它不能填充当前播放器缓冲，而且观察到的缓冲区不连续。隐藏播放器、克隆blob媒体源和修改`preload`均没有形成可用方案；本次对未公开`preloadVideoById`方法的调用也没有引起可观察变化。在本次Firefox页面和视频上，没有发现可通过公开接口让可见播放器在播放头不动时补齐全片的方法。真正给可见播放器补齐仍需直接控制YouTube内部SABR和MSE流程，改动面大，也容易随播放器更新失效。因此当前可行结论是：后台独立取流可行，后台补齐同一播放器缓冲尚未找到可靠实现。稳定脚本继续保留为单播放器方案。

## 参考资料

- W3C《Media Source Extensions》：定义MediaSource与SourceBuffer及媒体缓冲管理模型。https://www.w3.org/TR/media-source-1/
- Google《YouTube IFrame Player API》：公开接口提供getVideoLoadedFraction和getCurrentTime等读取方法，并要求嵌入播放器至少200×200像素。https://developers.google.com/youtube/iframe_api_reference?hl=zh-CN
- MDN《SourceBuffer.appendBuffer()》：说明媒体段追加到SourceBuffer的行为。https://developer.mozilla.org/en-US/docs/Web/API/SourceBuffer/appendBuffer
- YouTube帮助《嵌入视频和播放列表》：嵌入播放器需要可用的HTTP Referer；此页没有说明本次观察到的152-4错误。https://support.google.com/youtube/answer/171780?hl=zh-CN
- MDN《HTMLMediaElement.preload》：preload值描述浏览器预加载提示，auto表示可以下载整个媒体文件。https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/preload
