# 文件预览插件

ForkSelf 默认启用内置预览。站点管理员可在「配置 → 插件」查找支持的格式和标注方式。普通用户登录后即可安装个人插件，仅对自己的账号生效。

## 试用和安装

1. 打开「账户 → 我的预览插件 → 从 ZIP 安装」，或在会话交付的 `*.fsplugin.zip` 附件上点击「试用插件」。
2. 工作台将插件包发给服务端检查。核对名称、ID、版本、扩展名和「查看包摘要」中的 SHA-256。**插件能读取交给它的完整文件**，请只试用可信来源的插件。
3. 可点击「选择样例试用」，选取不含敏感信息的本地文件。样例只在当前浏览器中读取。试用后可以直接关闭，点击「确认安装」才会安装并启用。

个人插件按文件名最后一个扩展名匹配，忽略大小写，仅支持大小已知且不超过 16 MiB 的文件。首次打开附件时优先使用内置视图，可在「预览视图」中切换到「个人 · 插件名」。没有内置视图时，工作台会直接使用唯一匹配的已启用插件。若有多个匹配项，则需手动选择。

## 标注、分享和更新

- 在支持标注的会话中，使用个人视图时可从「标注列表」选择「标注整份文件」。要引用选中文字或标记具体位置，请切换到支持相应操作的内置视图。
- 「分享预览」仅对有内置预览的文件开放。分享页使用内置视图，不会加载你的个人插件。
- 每个账号最多安装 32 个个人插件，可在「我的预览插件」启用、停用或卸载。更新时按安装步骤打开同一 `id` 的新包，核对后点击「确认替换」。替换会保留原来的启用或停用状态。
- 替换、停用或卸载后，原文件和标注保留。已打开的预览会切回内置视图。如果没有内置视图，可重新选择其他可用插件或下载文件。工作台不会把已打开的文件自动交给新包。

## 在 Session 中开发

在支持 `forkself` 命令的活动会话中运行 `forkself plugin dev DIR`，将 `DIR` 换成本地插件目录。可从仓库根目录交付[色板示例](examples/palette/)。

```sh
forkself plugin dev docs/examples/palette
```

命令只打包目录中的 `manifest.json` 和 `index.html`，将 `preview.fsplugin.zip` 作为附件发送到当前会话。用户可点击「试用插件」，选择内容为 `#1F6B68 #F2B544` 的 `colors.txt`，检查是否显示两块色板。交付不会自动安装。

### 手工打包

直接选中两个文件压缩，ZIP 不超过 2 MiB。根目录只能有以下两个未加密的普通文件，不能包含外层文件夹、隐藏文件或符号链接。两者都须为非空 UTF-8 文本，不能含 NUL 字符。

| 文件 | 解压后上限 | 内容 |
| --- | --- | --- |
| [manifest.json](examples/palette/manifest.json) | 8 KiB | 插件清单 |
| [index.html](examples/palette/index.html) | 1 MiB | 包含内联脚本和样式的完整页面 |

清单必须是单个 JSON 对象，包含以下六个必填字段和可选的 `icon` 字段，每个字段最多出现一次。`type` 和 `entry` 固定为示例中的值。

```json
{
  "type": "preview",
  "id": "example.palette",
  "name": "色板",
  "version": "1.0.0",
  "extensions": ["palette", "txt"],
  "entry": "index.html",
  "icon": "palette"
}
```

- `id` 最多 64 个字符，由小写英文字母和数字组成，可用单个点或连字符分隔各段。
- `name` 为 1 至 64 个可打印字符，首尾不能有空白。`version` 为三段数字，用点分隔，总长不超过 32 个字符。
- `extensions` 包含 1 至 16 个不重复的扩展名，每项由 1 至 16 个小写英文字母或数字组成，省略前导点。
- `icon`（可选）用于提供左侧栏 Preview Session 条目前置图标：可填写内置图标名称（如 `palette`、`globe`、`image`、`code`、`book`、`table`、`box`、`sparkles`、`layers`、`puzzle` 等），或不超过 4 KiB 的安全内联 `<svg>...</svg>` 矢量图形（禁止包含脚本、事件属性或外部链接）。

### 在 iframe 中接收文件

在 `index.html` 加载时监听 `window` 的 `message` 事件。工作台在插件 iframe 内派发 `MessageEvent`。当 `data.type` 为 `forkself.preview` 时，`data.name` 是文件名，`data.mime` 是 MIME 类型（可能为空字符串），`data.bytes` 是当前文件的原始字节（`ArrayBuffer`）。以下示例按 UTF-8 显示文本文件。

```html
<pre id="preview"></pre>
<script>
  window.addEventListener('message', ({ data }) => {
    if (data?.type !== 'forkself.preview' || !(data.bytes instanceof ArrayBuffer)) return
    const { name, mime, bytes } = data
    document.querySelector('#preview').textContent =
      name + ' (' + (mime || '未知类型') + ')\n' + new TextDecoder().decode(bytes)
  })
</script>
```

插件在独立来源的沙箱 iframe 中运行。工作台只传入当前文件，不提供下载地址、登录凭据或会话上下文。请将依赖打包到页面内，沙箱限制网络连接、外部资源、嵌套框架、表单提交和剪贴板访问。将文件内容视为不可信输入，显示文本时使用 `textContent`。
