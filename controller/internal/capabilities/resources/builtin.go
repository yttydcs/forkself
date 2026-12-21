package resources

import (
	_ "embed"
	"strings"
)

//go:embed forkself_skill.md
var BuiltinForkSelfSkill string

func init() {
	BuiltinForkSelfSkill = strings.ReplaceAll(BuiltinForkSelfSkill, "\r\n", "\n")
}

const BuiltinMemorySkill = "---\n" +
	"name: forkself-memory\n" +
	"description: Use forkself-memory MCP tools to search personal, project and library memory within the current permissions.\n" +
	"---\n" +
	"\n" +
	"# 共享记忆（ForkSelf）\n" +
	"\n" +
	"通过 `forkself-memory` MCP 工具按需检索与维护记忆。\n" +
	"\n" +
	"## 工作流程\n" +
	"1. 用 `memory_list_scopes` 查看可访问的空间和记忆库，写入前检查 `canWrite`。\n" +
	"2. 用 `memory_index` 查看目录和摘要。使用 `projectId` 或 `libraryId` 指定范围，查询项目或记忆库时设 `includeGlobal=false`。\n" +
	"3. 用 `memory_read` 按 ID 批量读取需要的正文。\n" +
	"4. 用 `memory_search` 按关键词或标签检索记忆。\n" +
	"5. 用 `memory_save` 更新已有条目时携带 `expectedVersion`。遇到版本冲突时先重读最新版本再合并。\n" +
	"\n" +
	"## 约束\n" +
	"- 优先直接调用 `forkself-memory` MCP 工具，无需硬编码平台地址。\n" +
	"- 平台会话可用 `forkself memory scopes` 查看本会话的实际权限。访问受限时不得换用个人令牌绕过权限检查。\n" +
	"- 个人空间记忆仅供个人会话读取，只有获得明确授权的个人分身能在会话中维护。项目与 Case 会话不能访问个人空间记忆。\n" +
	"- 项目绑定的记忆库默认只读。角色专用记忆库中的私有内容不能抄入项目记忆。\n"
