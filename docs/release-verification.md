# 发布台账与验收

每次发布使用独立的 JSON 台账。脚本只需要 Python 3.9 及以上版本和 Git，请在对应的干净 Git 工作树中运行。台账和制品建议放在仓库外，不要将它们提交到公开仓库。

## 登记待发布的版本

先用同一份提交构建所有组件。以下 PowerShell 示例假设制品已保存在上级目录的 `release` 文件夹。

```powershell
$ledger = "../release/dev-123.json"
$tool = ".github/scripts/release.py"
python $tool record --file $ledger --commit (git rev-parse HEAD) --version dev-123 --artifact dashboard=../release/dist --artifact controller=../release/controller --target workbench --target windows
```

`record` 会检查完整的 HEAD 提交号，以及暂存、未暂存和未跟踪文件。Git 已忽略的文件不在检查范围内。已有同名台账会阻止写入。

可以重复指定 `--artifact 名称=路径` 和 `--target 名称`。文件记录 SHA-256，目录按相对路径排序后对文件名及各文件 SHA-256 组成的清单再计算 SHA-256。建议把实际部署的前端目录登记为 `dashboard`，以便验收前发现本地产物变化。台账不保存制品路径。

## 核对线上版本

```powershell
python $tool verify --file $ledger --dashboard https://workbench.example.com/ --health https://workbench.example.com/api/v1/healthz --dist ../release/dist
```

请指向 Controller 返回 JSON 的健康接口。脚本检查 `status`、`buildVersion` 和 `commit`，其中 `version` 代表接口版本。工作台则检查 `version.json` 的 `version` 和 `commit`。两者都必须对应本次台账。随后脚本比对线上首页和首页直接引用的 JS、CSS 与本地文件的 SHA-256。动态加载的分包、浏览器中已经打开的旧页面和独立设备需要另外验证。

HTTPS 默认校验证书，可用 `--ca ../release/ca.pem` 指定可信 CA。也可通过可信本机回环代理使用 HTTP。请传入最终地址，不要包含凭证、查询串或片段。脚本不跟随重定向。

## 记录各目标的验收结果

```powershell
python $tool result --file $ledger --target workbench --status passed --detail "版本和静态文件一致，已实测标签锁定"
python $tool result --file $ledger --target windows --status pending --detail "等待设备上线"
```

`verify` 只执行检查，失败时返回非零退出码。根据实际结果逐个运行 `result`，选择 `passed`、`failed` 或 `pending`。同一目标重试时保留先前记录。请串行写入同一台账，说明只写简短结论，避免粘贴原始日志、访问地址或任何凭证。
