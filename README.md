# BAS 音频可视化生成器 (bas-visualizer)

纯前端零依赖的 Bilibili BAS（Bilibili Animation Script）音频可视化生成器与无缝分段弹幕预览台。

- **在线使用 (GitHub Pages)**：https://kvxin.github.io/bas-visualizer/
- **离线单文件使用**：直接下载或双击仓库根目录的 [index.html](./index.html) 即可在浏览器中运行，无需启动本地服务器。

## 核心特性

- **多种音频可视化特效**：柱状频谱（伸缩倍增 / 3D 压扁 / 分段 LED + Peak Hold）、极坐标频谱（放射伸缩柱 / 粒子 + 中心低频脉冲环）、鼓点描边生长（圆弧倍增环 + 贝塞尔波浪，可独立使用或叠加）。
- **实时预览**：内置真实 `bas.js` 运行时与 128 BPM 演示电音，支持上传本地音频文件实时预览。
- **无缝弹幕分割**：支持按单条字符上限自动二分或固定时长切片，交界处状态严格连续并带线性重叠延拓防闪断，所有分段使用全局唯一标识符且无重复命名。
- **多格式一键导出**：
  - 一键打包导出纯净全曲 BAS（`.txt`，无注释、无重名）
  - 一键导出分段压缩包（`.zip`，每段独立 `.txt`，首行 `// 开始时间: <ms>ms`）
  - 毫秒级时间戳分段 JSON（`.json`）

## 本地开发与构建

修改 `src/`、`styles.css` 或 `src/template.html` 后，运行以下命令重新生成单文件 `index.html` 并执行校验：

```bash
node scripts/build-single-html.mjs
node test/verify.mjs
```
