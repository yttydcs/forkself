"""Send a version-specific approval request to a configured release bot."""

import json
import os
import sys
import urllib.request

service = sys.argv[1]
if service not in ("controller", "dashboard"):
    sys.exit("Unknown deployment service")
display_name = service.capitalize()

app_id = os.environ["FEISHU_APP_ID"]
app_secret = os.environ["FEISHU_APP_SECRET"]
receive_id = os.environ["FEISHU_RECEIVE_ID"]
ref_name = os.environ.get("GITHUB_REF_NAME", "main")
sha = os.environ.get("GITHUB_SHA", "")[:7]
commit_title = (os.environ.get("COMMIT_MSG", "").splitlines() or ["(no message)"])[0][:120]
actor = os.environ["GITHUB_ACTOR"]
run_url = os.environ.get("RUN_URL", "")
repo = os.environ.get("GITHUB_REPOSITORY", "")

# Use the exact immutable version tag (vX.Y.Z for stable, dev-<run>-<sha> for dev)
channel = os.environ["RELEASE_CHANNEL"]
tag = os.environ["APP_VERSION"]
is_stable = channel == "stable"
header_template = "green" if is_stable else "blue"
channel_badge = "🏆 稳定版 (stable)" if is_stable else "🧪 快速迭代版 (dev)"
header_title = f"🏆 [稳定版] {display_name} {tag} · 待确认发版" if is_stable else f"🧪 [快速迭代] {display_name} {tag} · 待确认发版"
deploy_btn = f"🏆 发布稳定版 ({tag})" if is_stable else f"🧪 发布迭代版 ({tag})"


def post(url, payload, token=None):
    hdr = {"Content-Type": "application/json"}
    if token:
        hdr["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=hdr)
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


tok_resp = post(
    "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal",
    {"app_id": app_id, "app_secret": app_secret},
)
if tok_resp.get("code") != 0:
    raise SystemExit(f"Feishu auth failed: code={tok_resp.get('code')} msg={tok_resp.get('msg')}")
token = tok_resp["tenant_access_token"]

receive_type = "chat_id" if receive_id.startswith("oc_") else "open_id"
card = {
    "config": {"wide_screen_mode": True, "update_multi": True},
    "header": {
        "template": header_template,
        "title": {"tag": "plain_text", "content": header_title},
    },
    "elements": [
        {
            "tag": "div",
            "text": {
                "tag": "lark_md",
                "content": (
                    f"**发布通道**：{channel_badge}\n"
                    f"**版本号**：`{tag}`\n"
                    f"**仓库**：`{repo}` (`{ref_name}`)\n"
                    f"**提交**：`{sha}` · {commit_title}（{actor}）\n"
                    f"**镜像**：`ai-builder-{service}:{tag}`（已推至 ACR）\n"
                    f"**CI 记录**：[查看 GitHub Actions]({run_url})"
                ),
            },
        },
        {"tag": "hr"},
        {
            "tag": "action",
            "actions": [
                {
                    "tag": "button",
                    "type": "primary",
                    "text": {"tag": "plain_text", "content": deploy_btn},
                    "value": {"action": "deploy", "service": service, "tag": tag},
                },
                {
                    "tag": "button",
                    "type": "danger",
                    "text": {"tag": "plain_text", "content": "⏪ 回滚上一版"},
                    "value": {"action": "rollback", "service": service},
                },
                {
                    "tag": "button",
                    "type": "default",
                    "text": {"tag": "plain_text", "content": "📊 查看状态"},
                    "value": {"action": "status"},
                },
            ],
        },
        {
            "tag": "note",
            "elements": [{"tag": "plain_text", "content": "点击发布后由独立服务 aib-release-bot 拉取镜像、锁定不可变版本并校验 /healthz（失败自动回滚）"}],
        },
    ],
}

send_resp = post(
    f"https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type={receive_type}",
    {"receive_id": receive_id, "msg_type": "interactive", "content": json.dumps(card, ensure_ascii=False)},
    token=token,
)
if send_resp.get("code") != 0:
    raise SystemExit(f"Feishu send card failed: code={send_resp.get('code')} msg={send_resp.get('msg')}")
print(f"Sent Feishu release approval card for {service}:{tag}")
