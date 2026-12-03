# CryptPad for Dopame OS

当前主分支可在 Linux x86-64 上安装、离线启动和重启上游 CryptPad 2026.5.1 服务。2026 年 12 月 3 日，官方 acdev 2.0.7 构建及检查通过，在生成的包内先后启动两次实际服务，原生窗口也收到了配置。CI 另用两个独立 Netflux 客户端互传了上游签名密文。注册、登录、云盘、富文本、表格和看板六个原版 HTTP 页面可加载。原生编辑器和五项交互仍在验收中。[Linux 原生验证记录](https://github.com/0x00-Migration/app-cryptpad-sunjx3316-cell/actions/runs/47039291832)

上轮原生窗口收到配置后跳回启动页，日志显示重复开启服务。本版改为显示已连接状态，并检查一次启动只建立一个工作进程。随包的浏览器视口在单独分支验证，以保留编辑器与账户之间的独立来源和内容安全策略。[编辑器实验分支](https://github.com/0x00-Migration/app-cryptpad-sunjx3316-cell/tree/codex/secure-renderer)

## 上游和许可证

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
node --test tests/*.test.mjs
acdev check --platform linux --web-root web
acdev build --web-root web --out .acde
acdev check .acde
```

包生成后，可在安装相同版本 acdev 的 Linux 开发机上运行 `acdev runtime app "$PWD/.acde"`。也可在通过验证的工作流页面下载以 `package-` 开头的制品。解开 GitHub 外层 ZIP 后，将内层 `cryptpad-linux-x64.tar.gz` 解至空目录，并将该目录的绝对路径传给同一命令。tar 保留随包 Node 的可执行权限。首次启动会核验 ZIP 分卷的 SHA-256 并在应用私有目录安装服务，后续启动复用已经安装的版本。

要用普通浏览器单独验证原版服务，运行 `node tools/preview.mjs`，访问终端输出的第一个本机网址。普通浏览器测试使用两个独立的回环源，数据默认保存在项目的 `.test-data`。

## 代码改动与工具

私有 IPC 补丁只改变上游服务器监听的位置。[补丁](patches/01-private-service-sockets.patch) · [Dopame 后端](server.mjs) · [上游实例配置](adapter/config.cjs) · [构建脚本和固定摘要](tools/prepare.py)

迁移开发与测试使用了 OpenAI Codex。当前仍需逐一核验 Dopame 中的账号重登、富文本格式保存、双窗口实时编辑、表格公式重开及跨窗口拖动卡片。
