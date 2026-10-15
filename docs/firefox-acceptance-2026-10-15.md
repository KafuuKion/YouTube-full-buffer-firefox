# Firefox安装与验收记录

更新时间：2026-10-15

## 当前结果

用户已授权安装和测试优化候选，并要求测试标签或播放器静音。已打开Tampermonkey安装页，页面显示YouTube Buffer Remaining Video Preview (B)、版本2.0.0-preview.1、document-start和raw sandbox。来源是仅本机可访问的候选文件服务，安装源与项目生成文件一致。

点击安装时，Computer Use工具返回「The Mac is locked and automatic unlock could not unlock it. Ask the user to unlock the Mac manually before continuing.」之后只读复查仍返回相同结果。已请用户手动解锁。无法确认点击是否执行，不能据此记录为安装成功。

本次尚未打开测试视频、按B、播放媒体或验证静音，也未检查已安装原版和候选的启用状态。不能据此宣称任何缓冲场景已通过Firefox验收。现用脚本和候选文件均未修改。

## 已留存的准备工作

初始Firefox只有一个新标签页。为安装打开的本机脚本页和Tampermonkey安装相关页由本任务创建；安装页曾出现两个标签。恢复后先确认当前页再操作，避免重复安装。

临时服务仅绑定127.0.0.1:8765，仅提供candidates目录，已通过中断执行关闭。服务日志确认候选文件请求成功，不代表Tampermonkey安装已完成。若安装页需要重新取得文件，先重新启动同一仅本机服务，安装结束后关闭。

已准备[scripts/firefox-acceptance-probe.js](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/scripts/firefox-acceptance-probe.js)，语法检查通过。此脚本仅用于测试页的被动观测，不修改播放器状态、不包装删除方法、不请求网络，不归档媒体URL或令牌。记录上限为80个媒体事件、60条状态文本和10个阶段标记。测试结束调用stop清理监听和观察器。

## 恢复后按顺序执行

1. 读取Firefox当前状态，确认已解锁及安装页是否仍在；完成安装并从Tampermonkey核对版本和源码哈希。
2. 在Tampermonkey保留原版安装，测试时仅停用原版；候选开启，其他扩展保持原状态。核对两个页面标记，不能把加载标记当成完整缓冲成功。
3. 新建测试标签，先通过标签菜单设为静音，再加载视频；在控制台确认video.muted=true后才进行播放和缓冲测试。
4. 记录按B前的位置、时长、暂停、速率、缓冲区、画质和静音。首次测试确保确有未缓冲部分，通过真实B键开始，再按B取消；检查只恢复一次，且之后没有继续扫描。
5. 以短剩余片段测试完成路径，确认实际buffered从按键位置连续覆盖到时长末端0.05秒内；核对恢复后的原位置、暂停和速率，以及seeking/seeked序列。已全缓冲的快速返回不构成保护路径验收。
6. 若遇到无法识别媒体源、轨道重建或扩展改写，记录实际提示及原生状态后小范围诊断，保留原扩展开启；不得用大范围关闭扩展代替兼容性验收。
7. 清理被动观测、关闭临时服务和重复安装页，更新本记录、data证据、实现进度并提交git。

原始状态归档见[data/firefox-acceptance-2026-10-15.json](/Users/kion_ct/Documents/Dev/YouTube-full-buffer-firefox/data/firefox-acceptance-2026-10-15.json)。
