# 当前项目状态

更新时间：2026-12-10

## 快捷键修改版

可安装文件：candidates/youtube-buffer-remaining-shortcut.user.js，版本1.5.2。基于保留的原版生成，修改范围为版本说明、按键判断和页面提示。缓冲与恢复逻辑沿用原版。

| 状态 | Option+Command+B | 单按B |
|---|---|---|
| 空闲、上次任务已结束或已取消 | 启动新缓冲任务 | 不启动任务 |
| 正在缓冲 | 取消当前任务 | 取消当前任务 |

长按重复事件、输入法组合输入、输入框或可编辑区域继续忽略；额外按住Control或Shift也不触发。新文件保留原脚本名称与namespace，用于更新Tampermonkey中的现有脚本。保存后刷新YouTube页面。

- 生成入口：scripts/build-shortcut.cjs。
- 修改说明：docs/shortcut-2026-12-10.md。
- 文件指纹与修改范围：data/shortcut-2026-12-10.json。
- 原版youtube-buffer-remaining.user.js保持原内容，SHA256为`db96cc6df0759a5feab0016ac548eb4037c758b8659b0bac5d8e6972cadb192a`。

## 暂停中的缓冲优化

优化候选的时长微调修复仍暂停。src/preview-core.js为2.0.0-preview.2草稿，candidates/youtube-buffer-remaining-v2.user.js仍为2.0.0-preview.1。本次快捷键修改单独交付，未修改这组源文件和候选产物。

10月15日停止浏览器操作时，原版1.5.1启用、优化候选停用，视频测试标签和临时服务均已关闭。此次仅生成本地快捷键修改版，Firefox安装状态仍需更新。

## 下一步

将快捷键修改版替换到Tampermonkey现有原版脚本中并刷新视频页。完整缓冲优化恢复入口和检查项保存在docs/checkpoints/implementation-progress-2026-10-15.md；Firefox原始验收记录位于docs/firefox-acceptance-2026-10-15.md和data/firefox-acceptance-2026-10-15.json。
