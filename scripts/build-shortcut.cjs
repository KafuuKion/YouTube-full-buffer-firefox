// Derive the shortcut update from the preserved original without changing buffering.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const baselinePath = path.join(root, 'youtube-buffer-remaining.user.js');
const baseline = fs.readFileSync(baselinePath, 'utf8');
let source = baseline;
function replaceOnce(before, after) {
  if (source.split(before).length !== 2) throw new Error(`Expected one source match: ${before}`);
  source = source.replace(before, () => after);
}
replaceOnce('// @version      1.5.0', '// @version      1.5.2');
replaceOnce('// @description  按B缓冲当前播放位置到视频结尾，并显示快捷键和缓冲状态。', '// @description  按Option+Command+B缓冲当前播放位置到视频结尾，缓冲期间按B取消。');
replaceOnce('B键脚本已加载。按B开始缓冲剩余视频。', '缓冲脚本已加载。按Option+Command+B开始，缓冲期间按B取消。');
replaceOnce('B键脚本已加载，但当前还没有找到视频播放器。', '缓冲脚本已加载，启动快捷键为Option+Command+B；当前还没有找到视频播放器。');
replaceOnce(
  "    if (event.code !== 'KeyB' || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;\n    if (event.isComposing || isEditableTarget(event.target)) return;\n\n    event.preventDefault();",
  "    if (event.code !== 'KeyB' || event.repeat || event.ctrlKey || event.shiftKey) return;\n    if (event.isComposing || isEditableTarget(event.target)) return;\n\n    const isStartShortcut = event.altKey && event.metaKey;\n    const isCancelShortcut = activeRun && !event.altKey && !event.metaKey;\n    if (!isStartShortcut && !isCancelShortcut) return;\n\n    event.preventDefault();"
);
replaceOnce('已收到B键。请打开YouTube视频页面后再开始缓冲。', '已收到Option+Command+B。请打开YouTube视频页面后再开始缓冲。');
replaceOnce('已收到B键，但没有找到视频播放器。请刷新YouTube页面后重试。', '已收到Option+Command+B，但没有找到视频播放器。请刷新YouTube页面后重试。');
replaceOnce('已收到B键，正在检查播放器和缓冲区。', '已收到Option+Command+B，正在检查播放器和缓冲区。');
const outputPath = path.join(root, 'candidates/youtube-buffer-remaining-shortcut.user.js');
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, source);
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
process.stdout.write(`${JSON.stringify({ outputPath, version: '1.5.2', bytes: Buffer.byteLength(source), sha256: sha256(source), baselineSha256: sha256(baseline) })}\n`);
