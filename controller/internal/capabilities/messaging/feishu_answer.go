package messaging

import (
	"encoding/json"
	"regexp"
	"strings"
	"unicode/utf8"
)

var answerHeading = regexp.MustCompile(`^#{1,6}[ \t]+`)

// Only an explicit status from the author can set the color. Words like
// "normal" inside one of several checks cannot establish the overall result.
func formatFeishuAnswer(text string) replyPart {
	first, rest, _ := strings.Cut(strings.TrimSpace(text), "\n")
	title := strings.TrimSpace(answerHeading.ReplaceAllString(strings.TrimSpace(first), ""))
	title = unwrapBold(title)
	rest = strings.TrimSpace(rest)
	if utf8.RuneCountInString(title) <= 100 {
		switch {
		case strings.HasPrefix(title, "✅"), strings.HasPrefix(title, "❌"), strings.HasPrefix(title, "⚠"):
			if rest == "" {
				return replyPart{kind: "headline", value: title}
			}
			// Keep detailed requests (including tables and code) as one rich
			// message. Never discard a qualification after a positive headline.
			if !strings.HasPrefix(title, "✅") && !strings.ContainsAny(rest, "|`") && !strings.Contains(rest, "**") && !strings.Contains(rest, "](") {
				kind := "findings"
				if strings.HasPrefix(title, "⚠") {
					kind = "incomplete"
				}
				return replyPart{kind: kind, value: title + "\n" + rest}
			}
			return replyPart{kind: "markdown", value: "**" + title + "**\n\n" + rest}
		}
	}
	if strings.ContainsAny(text, "\n`") || strings.Contains(text, "**") || strings.Contains(text, "](") || answerHeading.MatchString(text) {
		return replyPart{kind: "markdown", value: text}
	}
	return replyPart{kind: "text", value: text}
}

func unwrapBold(s string) string {
	if len(s) > 4 && strings.HasPrefix(s, "**") && strings.HasSuffix(s, "**") && strings.Count(s, "**") == 2 {
		return strings.TrimSpace(s[2 : len(s)-2])
	}
	return s
}

func feishuResultCard(part replyPart) (json.RawMessage, error) {
	title, body, _ := strings.Cut(part.value, "\n")
	color := "red"
	if part.kind == "incomplete" {
		color = "orange"
	}
	plain := func(s string) map[string]string { return map[string]string{"tag": "plain_text", "content": s} }
	return json.Marshal(map[string]any{
		"msg_type": "interactive",
		"card": map[string]any{
			"header":   map[string]any{"template": color, "title": plain(title)},
			"elements": []any{map[string]any{"tag": "div", "text": plain(body)}},
		},
	})
}
