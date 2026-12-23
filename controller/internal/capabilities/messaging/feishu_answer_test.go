package messaging

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestFeishuAutomaticAnswer(t *testing.T) {
	for _, tc := range []struct {
		name, text, kind string
		want             []string
	}{
		{"normal", "✅ BSD SIT 正常", "post", []string{`"style":["bold"]`, `"text":"✅ BSD SIT 正常"`}},
		{"no raw markers", "### **✅ 本次检查正常**", "post", []string{`"text":"✅ 本次检查正常"`}},
		{"findings", "❌ 测试环境发现 2 个问题\n1. 登录超时\n2. 图片无法加载", "interactive", []string{`"template":"red"`, `"content":"❌ 测试环境发现 2 个问题"`, `"content":"1. 登录超时\n2. 图片无法加载"`}},
		{"partial", "⚠️ 未完全核实\n1. 首页打不开\n2. 无权限检查后台", "interactive", []string{`"template":"orange"`, "首页打不开", "无权限检查后台"}},
		{"detail", "✅ 首页正常\n\n|检查|结果|\n|---|---|\n|后台|未核实|", "post", []string{`"tag":"md"`, "未核实"}},
		{"preserve order", "已完成只读巡检。\n\n**总体结论：测试环境运行正常。** 7 个页面可打开。\n### 明细\n|检查|结果|", "post", []string{`"tag":"md"`, `"text":"已完成只读巡检。\n\n**总体结论：测试环境运行正常。** 7 个页面可打开。\n### 明细\n|检查|结果|"`}},
		{"unknown", "部分正常，后台登录失败。\n请复查。", "post", []string{"部分正常", "登录失败"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			parts, err := prepareReply(AutomaticReply(tc.text), nil)
			if err != nil {
				t.Fatal(err)
			}
			raw, err := feishuReplyPayload(parts, []string{""})
			if err != nil || !json.Valid(raw) || !strings.Contains(string(raw), `"msg_type":"`+tc.kind+`"`) {
				t.Fatal(string(raw), err)
			}
			for _, fragment := range tc.want {
				if !strings.Contains(string(raw), fragment) {
					t.Errorf("missing %q in %s", fragment, raw)
				}
			}
			for _, forbidden := range []string{`"url":`, `"action":`, `"button"`, `"receive_id":`, `"interactionId":`} {
				if strings.Contains(string(raw), forbidden) {
					t.Fatalf("unexpected action %s", raw)
				}
			}
		})
	}
}

func TestFeishuAnswerScopeAndSafety(t *testing.T) {
	for _, in := range [][]ContentBlock{AutomaticReply("收到"), {{Type: "text", Text: "**unchanged**"}}, {{Type: "text", Text: "❌ test\n1. issue"}}} {
		parts, err := prepareReply(in, nil)
		if err != nil || len(parts) != 1 || parts[0].kind != "text" || parts[0].value != in[0].Text {
			t.Fatal("explicit or ordinary text was changed", parts, err)
		}
	}
	for _, text := range []string{"✅ Bearer private", "❌ 发现问题\n1. <at id=all>all</at>", "⚠️ 未核实\n1. file:///tmp/secret", "### 检查\n![photo](https://example.org/1.png)"} {
		if _, err := prepareReply(AutomaticReply(text), nil); err == nil {
			t.Fatal("unsafe answer was not blocked")
		}
	}
}
