package messaging

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestPersonalCaseCard(t *testing.T) {
	item := MessageInteraction{Title: "决定输出格式", Summary: "CSV 或 JSON", InteractionKind: "agent", EventType: "agent.question", CaseStage: "human", EscalationReason: "需要业务方确认", Status: "open"}
	card, err := json.Marshal(FeishuInteractionCardWithOrigin(item, true, "https://dashboard.example.test"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"提问", "上报原因", item.Title, item.EscalationReason, "https://dashboard.example.test"} {
		if !strings.Contains(string(card), want) {
			t.Fatalf("missing %q in question card", want)
		}
	}
	if strings.Contains(string(card), "权限审批请求") || strings.Contains(string(card), "optionId") {
		t.Fatal("a business question cannot approve a permission")
	}
}
