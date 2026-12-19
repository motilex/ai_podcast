# B 站 AI 字幕导出

Chrome Manifest V3 扩展。打开弹窗时自动读取当前分 P 已有的 AI 字幕，可分别导出 UTF-8 JSON 和 TXT。无需构建、API 密钥或第三方依赖。只做信息获取，不下载音视频，不调用大模型。

## 安装和使用

1. 用 Chrome 106 或更高版本打开 `chrome://extensions/`，开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择含 `manifest.json` 的 [extension](./extension/) 目录。如果使用扩展 ZIP，请先解压。
3. 打开[示例访谈](https://www.bilibili.com/video/BV1A4iXBGEnM/)或其他普通视频，选定分 P，等待页面加载完成。点击工具栏里的「B 站 AI 字幕导出」。
4. 确认标题、BV 号、分 P、时长、条数与首条预览，点击「导出 JSON」或「导出 TXT」。文件名为 `BV号-P序号.json` 或 `.txt`。切换分 P 后重新打开弹窗即可。

如果提示登录，在同一浏览器正常登录 B 站并刷新视频页即可，无需复制 Cookie。若页面尚未加载完或站点访问受限，请待加载完成并确认扩展可访问当前页，再重新打开弹窗。

## 模块和数据

- [tab.js](./extension/tab.js) 用 [activeTab 和 scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting) 在当前页的隔离环境中请求数据。浏览器向 B 站 API 附带当前会话。字幕文件仅从 `aisubtitle.hdslb.com` 通过 HTTPS 获取，禁用凭据和重定向。扩展不读取或保存 Cookie，不导出临时签名地址，不上传到第三方。
- [bilibili.js](./extension/lib/bilibili.js) 从 `/video/BV…` 或 `/video/av…` 解析视频及 `?p=`（默认 P1）。用 `/x/web-interface/view` 获取标题、BV 号和分 P 列表，按 `page` 确定 `cid` 和当前分 P 时长。通过 `/x/v2/dm/view` 获取字幕列表，空列表才用 `/x/player/wbi/v2` 复核。接口要求登录或拒绝访问时停止。
- 依据 [B 站字幕类型字段](https://protodoc.io/10miaomiao/bilimiao2/bilibili.community.service.dm.v1)及语言标签排除人工、自动翻译和锁定轨。多个原语言 AI 轨可用时优先 `ai-zh`。核对返回的视频标识及可识别的字幕路径，下载前再检查当前标签页和分 P。
- [subtitles.js](./extension/lib/subtitles.js) 将 `body[].from/to/content` 转为 `start/end/text`，按开始时间稳定排序，从 1 编号。同起点保留原顺序，保留空白、换行和重复项。时间或文本损坏时报告原条目位置并停止，避免静默丢行。

JSON 顶层含 `title`、`bvid`、`url`、`duration`、`part`、`language` 和 `subtitles`。`url` 仅保留规范的视频地址和必要的分 P 参数。`part` 包含 `page`、`total`、`title` 和 `cid`。`duration`、`start`、`end` 都以秒计，JSON 保留原始数值。TXT 时间四舍五入到毫秒。下行为实测 3D 打印视频的首条字幕。

```text
[00:00:00.120 - 00:00:02.040] 3D打印是我们公司非常喜欢的一个品类
```

后续扩展可在弹窗模块中直接调用以下接口，无需依赖现有 UI。

```js
import { extractTab } from './tab.js';
import { toJson, toText } from './lib/subtitles.js';

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const video = await extractTab(tab);
const json = toJson(video);
const txt = toText(video);
```

在非 Chrome 环境可调用 `extractVideo(href, { request, onVideo })`。可选的 `request(url)` 返回 `{ json }`、`{ status }` 或 `{ failure }`，`onVideo` 在元数据就绪时触发。获取失败会抛出带 `code` 和中文提示的 `SubtitleError`。

## 实测与限制

2026-12-19，macOS、Chrome 159 临时未登录配置、Node.js 24。下表为单次实测，扩展耗时从打开弹窗到字幕就绪，命令行耗时含获取和写入两份文件。均不含启动浏览器和加载视频页。

| 真实视频 | 分 P | 时长 | 条数 | 扩展 | 命令行 |
| --- | --- | --- | ---: | ---: | ---: |
| [张小珺对话张鹏](https://www.bilibili.com/video/BV1A4iXBGEnM/) | 1/1 | 02:24:53 | 4,392 | 0.51 秒 | 0.449 秒 |
| [2026 年的 3D 打印](https://www.bilibili.com/video/BV1Y5UYzQErF/) | 1/1 | 00:12:44 | 389 | 0.26 秒 | 1.241 秒 |
| [初识 Python](https://www.bilibili.com/video/BV1qW4y1a7fU/?p=2) | 2/164 | 00:06:56 | 149 | 0.26 秒 | 0.351 秒 |

三组 Chrome 下载文件与命令行结果逐字节一致。另行获取原始字幕后，4,930 条的原文和起止时间均通过校验。[无字幕样例](https://www.bilibili.com/video/BV1MU411S7iJ/)返回空列表，弹窗显示原因并禁用两个按钮。真实文件在本机 `exports/`，已从版本管理和扩展安装包排除。

- 每次只读取公开普通视频当前选中的分 P。暂不处理番剧、直播、互动分支、付费或受限内容，也无法从画面中提取硬字幕。字幕列表为空、仅有人工或翻译轨、轨道锁定、需登录、限流和网络失败会分别提示。
- 登录会话由浏览器自动管理，本次未使用个人账号验证登录专属场景。命令行仅用于公开样例，不复用浏览器会话。
- B 站网页接口、字幕地址和跨域规则可能变化。单次请求超时 15 秒，实际耗时取决于网络、字幕大小和站点响应。实测视频后续可能增删或更新字幕。

## 复测

在项目根目录使用 Node.js 22+，无需安装依赖。命令行默认写到 `exports/`，不会覆盖同名文件。可在网址后指定新的输出目录。

```sh
node --test
node scripts/export.mjs "https://www.bilibili.com/video/BV1A4iXBGEnM/" exports-retest
node scripts/verify.mjs exports-retest/BV1A4iXBGEnM-P1.json
node scripts/chrome-smoke.mjs "https://www.bilibili.com/video/BV1A4iXBGEnM/" exports-retest
node scripts/chrome-smoke.mjs "https://www.bilibili.com/video/BV1MU411S7iJ/" --no-subtitles
```

第一条只跑离线单元测试。其余命令会访问 B 站。`verify.mjs` 将同名 JSON、TXT 与新获取的原始数据比较。[Chrome 端到端测试](https://developer.chrome.com/blog/debug-extensions-puppeteer-devtools-agents)要求支持 `Extensions.triggerAction` 的 Chrome 149+，使用独立临时配置，结束后清理。可用 `CHROME_BIN` 指定浏览器可执行文件。
