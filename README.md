# CryptPad for Dopame OS

此仓库将上游 CryptPad 服务和编辑器打成 Dopame 应用。当前已在 Windows 的普通浏览器服务测试中验证本项目生成的运行目录：注册、登录、云盘、富文本、表格和看板页面可加载；主站与沙箱配置为两个源，Netflux WebSocket 完成真实连接握手。上述检查尚不足以证明五项交互在 Dopame 窗口内通过。此前对独立上游安装进行的浏览器验收不计入本移植的成绩。

## 上游和许可证

此实验分支还在验证随包 Chromium 的本地工作区。Windows 的渲染原型已通过 Chromium 的进程管道，接受真实的中文注册输入并打开原版云盘。Dopame 原生静态 iframe 的内容安全策略检查与上游要求不兼容，因此工作区使用独立的 Chromium 进程和两个仅本机可达的来源。原生窗口中的编辑器显示、键鼠、输入法、辅助功能以及跨窗口操作都需要单独验收。

随包 Linux Chromium 固定为上游快照位置 `1761093`，源提交 `73859eb3073cb22e02974474a1e5153882180404`。构建核验浏览器 ZIP 的 SHA-256，保留 Chromium 的许可证和内置第三方鸣谢。本地浏览器以当前用户权限和默认安全沙箱启动。渲染数据与输入只在安装包后端和浏览器进程之间传递。[Chromium 源提交](https://chromium.googlesource.com/chromium/src/+/73859eb3073cb22e02974474a1e5153882180404)

上游为 CryptPad 2026.5.1，固定提交 `3b3bb6b28d570f747e03920d720fef152b8d26d4`，以 Git 子模块保存。适配层和上游 CryptPad 使用 AGPL-3.0-or-later。上游许可证全文见 [LICENSE](LICENSE)，各组件的原始许可证随包保留。[上游发行版](https://github.com/cryptpad/cryptpad/releases/tag/2026.5.1)

## 服务与数据

- 后端启动随包的 Node.js 24.19.0 和 CryptPad 2026.5.1。登录块、用户固定列表、加密文档、附件和实例数据位于应用的数据目录。启动时使用单个 HTTP 工作进程，两个内部服务在私有 Unix 域套接字间通信，Windows 开发环境使用独立命名管道。
- 上游客户端仍负责加密与解密。生产启动配置拒绝主站和编辑器使用同一来源。工作进程标准输出用于宿主通信，不向宿主日志输出上游可能含有的安装令牌。
- 编辑器使用上游指定的 OnlyOffice `v9.2.0.119+5` 和 x2t `v7.3+1`，构建阶段核验 SHA-512。Node.js 发行包核验 SHA-256。运行时不下载这些组件，无需现场安装数据库、Node 或 Office。

## 构建与验证

Linux x86-64 为目标平台。构建机需要 Git、curl、Python 3.12、Node.js 24、npm、Bun 和 acdev 2.0.7。构建包含完整的上游 Office 资源，请预留数 GB 空间。

```sh
git submodule update --init --depth 1
bun install --frozen-lockfile
python3 tools/prepare.py --target linux
python3 tools/pack-runtime.py
python3 tools/prepare-renderer.py
node --test tests/*.test.mjs
acdev check --platform linux --web-root web
acdev build --web-root web --out .acde
acdev check .acde
```

包生成后，可在安装相同版本 acdev 的 Linux 开发机上运行 `acdev runtime app "$PWD/.acde"`。要单独验证原版服务，使用 `node tools/preview.mjs`，访问终端输出的第一个本机网址。普通浏览器测试使用两个独立的回环源；其数据默认保存在项目的 `.test-data`。

## 代码改动与工具

私有 IPC 补丁只改变上游服务器监听的位置。[补丁](patches/01-private-service-sockets.patch) · [Dopame 后端](server.mjs) · [上游实例配置](adapter/config.cjs) · [构建脚本和固定摘要](tools/prepare.py)

迁移开发与测试使用了 OpenAI Codex。当前仍需逐一核验 Dopame 中的账号重登、富文本格式保存、双窗口实时编辑、表格公式重开及跨窗口拖动卡片。
