---
name: team-management
description: 用户授权组织多人协作、分配职责或建立长期角色时使用。按交付需要选择已有会话、临时会话或常驻角色。
---

# 组织项目协作

先用 `forkself status` 确认当前身份与项目，用 `forkself case budget` 核对可用并发。用户只问方案时只答方案。委托、持久化职责和跨机器访问分别受用户授权约束。

## 谁来做

- 先列出需要的交付物、相互依赖和独立复查条件。能独立完成就直接做。已有会话掌握上下文时优先复用，尤其是提出问题的测试或审查会话。
- 一次性工作用 `forkself session start --harness HARNESS --title "职责" --prompt "范围、验收、回传方式" --watch=true`。跨机器前确认目标位置、可用工具和文件版本。只传必要资料。清楚约定写入范围、成果引用和冲突处理。
- 对用户明确委托的持续职责，先用 `forkself resident list` 查重。受权的项目管理会话可用 `forkself resident create --name "发行检查" --instructions "目标、处理权限、验收、维护周期和停止条件"`，保存返回的角色 ID。用 `forkself resident ensure ROLE_ID` 获取该角色的会话。已存在的会话不会因此收到新任务。无权限时说明缺少的能力，不改授权或重复创建。
- 只有具有项目会话协作权限的会话才能接收 Case 分派。新建的最小权限常驻角色只能在自己的工作区执行职责和安排自己的定时，不分配 Case 任务给它。一般分派使用有相应权限的实际会话 ID。用 `forkself task create --case CASE_ID --title "可验收成果" --assign SESSION_ID` 分配，按需要加 `--review REVIEWER_ID`、`--test TESTER_ID`。未就绪的任务只登记依赖。角色名称不能代替会话 ID。

## 怎么交接

执行者提交固定版本和复验方法。负责人整合相互依赖的结果，确保原复查者能拿到该版本。不要把内部协作记录写进面向客户的交付物。只剩等待时释放当前回合，收到通知后核对实际状态。用户未授权的权限和发布决定仍交给用户。
