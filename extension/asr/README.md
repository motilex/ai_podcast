# Chrome 扩展本地英文 ASR · v1.0 接口

## 调用

在插件后台管理的扩展页面中加载 ES Module，例如用 [Offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen) 创建的离屏文档，理由选 `WORKERS`。该文档应在任务期间存活，播放器和侧边栏均可关闭。Service Worker 负责调度，在离屏文档内创建和取消 `AbortController`。

```js
import { transcribeVideo } from './asr/index.js'; // 从扩展根目录的模块调用

const controller = new AbortController();
const task = transcribeVideo({
  bvid: 'BV1S9UBz8EFj', cid: 44572610554, title: '孙宇晨访谈',
  duration: 4541, url: 'https://www.bilibili.com/video/BV1S9UBz8EFj/',
}, {
  onProgress: ({ stage, progress, message }) => console.log(stage, progress, message),
  signal: controller.signal,
});
// 取消消息到达时执行 controller.abort()
const { source, language, segments } = await task;
```

- 用当前分 P 的 `bvid` 和 `cid` 查询并核对公开 DASH AAC 音轨。无需播放、捕获标签页或读取字幕，不携带登录凭据。暂不支持受限视频或其他编码。
- 进度包含 `downloading`、`decoding`、`loading_model`、`transcribing`、`completed`。每阶段的 `progress` 为 0～1，下载总量未知时为 `null`。ClipNotes 在下载和解码期间优先报告音频进度。音频就绪后再报告模型的当前进度，已就绪或复用时直接报告 1。
- 成功返回 `{ source: 'whisper', language: 'en', segments: [{ id, start, end, text }] }`。ID 从 1 开始，时间为相对当前分 P 开头的秒数。取消抛出 `AbortError`，其他错误读取 `error.message`。插件方保管任务状态和文字稿缓存。

## 插件方需要合并的配置

将以下增量与原有权限和 [MV3 CSP](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy) 合并。仅后台使用离屏文档时需要 `offscreen`。不需要 `web_accessible_resources`、外部脚本或额外的本机程序。若插件限制了 `connect-src`，须允许自身和这些 HTTPS 来源。

```json
{
  "permissions": ["offscreen", "declarativeNetRequestWithHostAccess"],
  "host_permissions": [
    "https://api.bilibili.com/*",
    "https://*.bilivideo.com/*",
    "https://huggingface.co/*",
    "https://*.hf.co/*"
  ],
  "content_security_policy": {
    "extension_pages": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';"
  }
}
```

本次实测还启用了以下两个可选字段，以便使用最多 4 个 WASM 线程。未开启跨源隔离时，模块选择单线程。

```json
{
  "cross_origin_opener_policy": { "value": "same-origin" },
  "cross_origin_embedder_policy": { "value": "require-corp" }
}
```

### 后台音轨请求规则

部分 CDN 节点缺少 B 站来源时会返回 HTTP 403。离屏文档无法调用 [declarativeNetRequest](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest)，请在插件 Service Worker 每次浏览器会话首次调度 ASR 前执行并等待以下配置。规则 ID 122 需留给 ASR，如已占用请分配其他空闲 ID。规则只匹配本扩展发往音频域的请求。

```js
const id = 122;
await chrome.declarativeNetRequest.updateSessionRules({
  removeRuleIds: [id],
  addRules: [{
    id, priority: 1,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [{ header: 'referer', operation: 'set', value: 'https://www.bilibili.com/' }],
    },
    condition: {
      initiatorDomains: [chrome.runtime.id],
      requestDomains: ['bilivideo.com'],
      resourceTypes: ['xmlhttprequest'],
    },
  }],
});
```

## 运行与验证

`vendor/` 随扩展分发 [Transformers.js 3.8.1](https://registry.npmjs.org/@huggingface/transformers/-/transformers-3.8.1.tgz) 中的浏览器版 JS、ONNX Runtime Web 引导脚本和 WASM。首次加载从 Hugging Face 下载固定版本的 [Whisper Base.en Q8](https://huggingface.co/Xenova/whisper-base.en/tree/95bf40a508535962c6483ead40270b2e32267508)，含配置约 79 MB。后续任务通过扩展的 Cache Storage 复用模型。缓存不可用、被清理或更换扩展 ID 时可能需要重新下载。

整条压缩音轨下载后，按 MP4 分片边界分批解码为 16 kHz 单声道，PCM 全部就绪后转交独立 Worker。沿用 PoC 的安静点切分、短结果重试和时间戳校正。音频仅用于本地计算，不上传、不加入模型缓存。正在执行的单个 Web Audio 解码操作会在该分片完成后响应取消。

**ClipNotes（main）** 在公开音轨校验通过且 CDN 返回可读响应后，并行准备音频和模型。每个任务独占一个 Worker。成功后，同一离屏文档最多保留一个空闲 Worker，60 秒内可复用已初始化的模型。关闭离屏文档也会释放它。失败或取消时直接终止对应 Worker 并中止请求。旧标签 v1.2.0 依次下载音轨、加载模型、解码和识别，每次任务结束即终止 Worker。

在 macOS、Chrome 159 临时 MV3 离屏文档中，以真实音轨前 6 个分片作为测试输入（测试端限制为 30.08 秒），返回 13 条英文字幕，五个进度阶段均通过。另在禁止访问模型站点、已预置模型缓存的情况下，完整下载和解码该访谈，在第一个识别窗口后取消。下载中取消和识别中取消均返回 `AbortError`。未重新执行全片识别。

## 第三方许可

仓库根目录的 [MIT 许可证](../../LICENSE) 适用于项目自有代码。随扩展分发的第三方组件保留各自的许可与版权声明。

- Transformers.js 3.8.1 使用 [Apache-2.0](./vendor/LICENSE.transformers.txt)，内嵌的 @huggingface/jinja 使用 [MIT](./vendor/LICENSE.jinja.txt)。
- ONNX Runtime Web 使用 [MIT](./vendor/LICENSE.onnxruntime.txt)，另见[第三方声明](./vendor/ThirdPartyNotices.onnxruntime.txt)。

Whisper 模型权重由扩展按需下载。模型、外部桌面应用及服务适用各自的许可或使用条款。
