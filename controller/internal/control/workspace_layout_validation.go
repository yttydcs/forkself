package control

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/yttydcs/forkself/controller/internal/contract"
)

var personalPreviewView = regexp.MustCompile(`^personal:[a-f0-9]{64}$`)

type layoutPatch struct {
	revision int64
	order    []string
	active   string
	tabs     map[string]*layoutTab
	sidebar  *string
}

const (
	maxLayoutTabs   = 1000
	maxSidebarItems = 4096
)

type layoutTab struct {
	content string
	ids     []string
	panes   int
	focused bool
}

func invalidLayout(message string) error {
	return contract.NewProblem(400, "INVALID_WORKSPACE_LAYOUT", message)
}

// Keep JSON keys case-sensitive and reject duplicates before validating the
// resource union. An ignored duplicate must not carry a draft or credential.
func layoutValue(d *json.Decoder, depth int) (any, error) {
	if depth > 106 {
		return nil, errors.New("workspace tree too deep")
	}
	t, err := d.Token()
	if err != nil {
		return nil, err
	}
	switch t {
	case json.Delim('{'):
		obj := map[string]any{}
		for d.More() {
			key, err := d.Token()
			if err != nil {
				return nil, err
			}
			name, ok := key.(string)
			if _, found := obj[name]; !ok || found {
				return nil, errors.New("invalid or duplicate key")
			}
			obj[name], err = layoutValue(d, depth+1)
			if err != nil {
				return nil, err
			}
		}
		_, err = d.Token()
		return obj, err
	case json.Delim('['):
		list := []any{}
		for d.More() {
			if len(list) == maxSidebarItems {
				return nil, errors.New("too many workspace entries")
			}
			value, err := layoutValue(d, depth+1)
			if err != nil {
				return nil, err
			}
			list = append(list, value)
		}
		_, err = d.Token()
		return list, err
	}
	return t, nil
}

func layoutID(value any) string {
	id, _ := value.(string)
	if len(id) != 32 {
		return ""
	}
	for _, c := range id {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return ""
		}
	}
	return id
}

func parseLayoutPatch(raw []byte) (layoutPatch, error) {
	var p layoutPatch
	if !utf8.Valid(raw) || len(raw) > 1<<20 {
		return p, invalidLayout("Supply at most 1 MiB of UTF-8 JSON per layout update.")
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	value, err := layoutValue(d, 0)
	obj, ok := value.(map[string]any)
	if _, tail := d.Token(); err != nil || tail != io.EOF || !ok {
		return p, invalidLayout("Provide one layout update with unique fields and at most 4096 items per sidebar list.")
	}
	revision, ok := obj["revision"].(json.Number)
	p.revision, err = revision.Int64()
	if !ok || err != nil || p.revision < 0 || p.revision >= maxLayoutRevision || len(obj) < 2 {
		return p, invalidLayout("Provide a safe revision and a layout change.")
	}
	seen := map[string]bool{}
	for key, value := range obj {
		switch key {
		case "revision":
		case "sidebar":
			if !validSidebar(value) {
				return p, invalidLayout("Invalid sidebar preferences. Check width, filters and unique tree keys.")
			}
			content, err := layoutContent(value, "sidebar")
			if err != nil {
				return p, err
			}
			p.sidebar = &content
		case "activeTabId":
			if p.active = layoutID(value); p.active == "" {
				return p, invalidLayout("Invalid active tab ID.")
			}
		case "order":
			list, _ := value.([]any)
			if len(list) == 0 || len(list) > maxLayoutTabs {
				return p, invalidLayout("Keep between 1 and 1000 tabs.")
			}
			inOrder := make(map[string]bool, len(list))
			for _, item := range list {
				id := layoutID(item)
				if id == "" || inOrder[id] {
					return p, invalidLayout("Provide valid, distinct tab IDs in order.")
				}
				inOrder[id] = true
				p.order = append(p.order, id)
			}
		case "tabs":
			list, ok := value.([]any)
			if !ok || len(list) > maxLayoutTabs || len(list) == 0 && len(obj) == 2 {
				return p, invalidLayout("Provide an array of at most 1000 changed tabs.")
			}
			p.tabs = make(map[string]*layoutTab, len(list))
			for _, item := range list {
				tab, _ := item.(map[string]any)
				id := layoutID(tab["id"])
				root, hasRoot := tab["root"]
				focus, hasFocus := tab["focusedPaneId"]
				fields := 3
				if locked, present := tab["locked"]; present {
					if _, ok := locked.(bool); !ok {
						return p, invalidLayout("Use a boolean for the tab lock or omit it.")
					}
					fields++
				}
				if alias, present := tab["alias"]; present {
					if !validTabAlias(alias) {
						return p, invalidLayout("Use a trimmed, single-line tab alias of 1 to 100 characters without control characters, or omit it to restore the default title.")
					}
					fields++
				}
				if id == "" || seen[id] || len(tab) != fields || !hasRoot || !hasFocus || (root == nil) != (focus == nil) {
					return p, invalidLayout("Each tab needs a unique ID, root and focused pane.")
				}
				seen[id] = true
				t := &layoutTab{ids: []string{id}}
				if root != nil && (!t.addNode(root, layoutID(focus), seen) || !t.focused) {
					return p, invalidLayout("Invalid pane tree, resource or focus. Use at most 100 panes per tab.")
				}
				t.content, err = layoutContent(tab, "tab")
				if err != nil {
					return p, err
				}
				p.tabs[id] = t
			}
		default:
			return p, invalidLayout("Unexpected workspace update field.")
		}
	}
	return p, nil
}

func layoutContent(value any, kind string) (string, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(value); err != nil {
		return "", err
	}
	content := strings.TrimSuffix(buf.String(), "\n")
	if len(content) > 256<<10 {
		return "", contract.NewProblem(413, "WORKSPACE_LAYOUT_TOO_LARGE", "A workspace "+kind+" exceeds 256 KiB.")
	}
	return content, nil
}

func validTabAlias(value any) bool {
	s, ok := value.(string)
	// Match JavaScript trim(), which includes the byte order mark.
	return ok && s != "" && utf8.RuneCountInString(s) <= 100 &&
		strings.TrimFunc(s, func(r rune) bool { return unicode.IsSpace(r) || r == '\uFEFF' }) == s &&
		strings.IndexFunc(s, func(r rune) bool { return unicode.IsControl(r) || r == '\u2028' || r == '\u2029' }) < 0
}

func validSidebar(value any) bool {
	obj, ok := value.(map[string]any)
	if !ok {
		return false
	}
	for key, v := range obj {
		switch key {
		case "width":
			n, _ := v.(json.Number)
			width, err := n.Int64()
			if err != nil || width < 220 || width > 420 {
				return false
			}
		case "collapsed", "unresolvedExpanded", "archivedExpanded":
			if _, ok := v.(bool); !ok {
				return false
			}
		case "filters":
			filters, _ := v.(map[string]any)
			if len(filters) != 3 {
				return false
			}
			for _, field := range []string{"projects", "machines", "archived"} {
				if _, ok := filters[field].(bool); !ok {
					return false
				}
			}
		case "foldedMachines", "foldedProjects", "foldedResidentGroups", "foldedAgents", "foldedDevices",
			"expandedClusters", "expandedIdleParents", "collapsedActiveParents":
			items, ok := v.([]any)
			if !ok || len(items) > maxSidebarItems {
				return false
			}
			seen := make(map[string]bool, len(items))
			for _, item := range items {
				if key == "collapsedActiveParents" {
					pair, _ := item.([]any)
					if len(pair) != 2 || (pair[1] != "" && !validSidebarKey(pair[1])) {
						return false
					}
					item = pair[0]
				}
				id, _ := item.(string)
				if !validSidebarKey(id) || seen[id] {
					return false
				}
				seen[id] = true
			}
		default:
			return false
		}
	}
	return true
}

func validSidebarKey(value any) bool {
	s, ok := value.(string)
	return ok && len(s) > 0 && len(s) <= 1024 && strings.IndexFunc(s, func(r rune) bool {
		return unicode.IsControl(r) || unicode.IsSpace(r) || r == '\uFEFF'
	}) < 0
}

func (t *layoutTab) addNode(value any, focus string, seen map[string]bool) bool {
	node, _ := value.(map[string]any)
	id := layoutID(node["id"])
	if id == "" || seen[id] || len(t.ids) >= 200 {
		return false
	}
	seen[id] = true
	t.ids = append(t.ids, id)
	switch node["type"] {
	case "pane":
		t.panes++
		t.focused = t.focused || id == focus
		return t.panes <= 100 && len(node) == 3 && validLayoutResource(node["resource"])
	case "split":
		ratio, _ := node["ratio"].(json.Number)
		n, err := strconv.ParseFloat(string(ratio), 64)
		return len(node) == 6 && err == nil && n >= 0.05 && n <= 0.95 &&
			(node["direction"] == "horizontal" || node["direction"] == "vertical") &&
			t.addNode(node["first"], focus, seen) && t.addNode(node["second"], focus, seen)
	}
	return false
}

func layoutText(v any, limit int) bool {
	s, ok := v.(string)
	return ok && strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= limit &&
		strings.IndexFunc(s, func(r rune) bool { return r < 32 || r == 127 }) < 0
}

var layoutResourceFields = map[string]struct {
	required string
	optional []string
}{
	"work-overview":   {},
	"work-usage":      {},
	"new":             {optional: []string{"projectId", "machineId", "harnessId", "workspaceId", "cwd", "modelId", "requireModelReview", "resumeSessionId", "resumeTitle"}},
	"session":         {"sessionId", nil},
	"terminal":        {"sessionId", nil},
	"kubernetes-logs": {"sessionId", nil},
	"kubernetes":      {"deviceId", []string{"namespace", "target"}},
	"case":            {"caseId", []string{"projectId", "title"}},
	"project":         {"projectId", nil},
	"script-run":      {"runId", []string{"title"}},
	"table":           {"tableId", []string{"title"}},
	"memory":          {"memoryId", []string{"title"}},
	"machines":        {optional: []string{"machineId"}},
	"machine":         {"machineId", []string{"section", "projectId", "harnessId", "cwd", "modelId"}},
}

func validLayoutResource(value any) bool {
	resource, _ := value.(map[string]any)
	kind, _ := resource["kind"].(string)
	if kind == "website" {
		// The entry URL can contain credentials. Only opaque IDs may sync.
		session, _ := resource["sessionId"].(string)
		return len(resource) == 3 && contract.EntityID(session).Valid() && layoutID(resource["pageId"]) != ""
	}
	if kind == "preview-session" {
		id, _ := resource["previewSessionId"].(string)
		if !validPreviewSessionID(id) || layoutID(resource["pageId"]) == "" {
			return false
		}
		fields := 3
		if session, present := resource["sessionId"]; present {
			s, ok := session.(string)
			if !ok || !contract.EntityID(s).Valid() {
				return false
			}
			fields++
		}
		if view, present := resource["viewId"]; present {
			v, ok := view.(string)
			if !ok || v == "" || !validPreviewPluginChoice(v) {
				return false
			}
			fields++
		}
		return len(resource) == fields
	}
	if kind == "attachment" {
		// Only the scoped IDs and a built-in view can persist. Rebuild credentials at display time.
		session, _ := resource["sessionId"].(string)
		asset, _ := resource["assetId"].(string)
		if !contract.EntityID(session).Valid() || !contract.EntityID(asset).Valid() {
			return false
		}
		view, _ := resource["viewId"].(string)
		return len(resource) == 3 || len(resource) == 4 &&
			(slices.Contains([]string{"web", "graphic", "markdown", "table", "tree", "formatted", "source",
				"image", "pdf", "docx", "xlsx", "pptx", "audio", "video", "model", "archive", "choose"}, view) || personalPreviewView.MatchString(view))
	}
	fields, ok := layoutResourceFields[kind]
	if !ok || fields.required != "" && resource[fields.required] == nil {
		return false
	}
	for k, v := range resource {
		if k == "kind" {
			continue
		}
		if k == "" || k != fields.required && !slices.Contains(fields.optional, k) {
			return false
		}
		var valid bool
		switch k {
		case "requireModelReview":
			_, valid = v.(bool)
		case "section":
			s, _ := v.(string)
			valid = slices.Contains([]string{"details", "harnesses", "directories", "sessions"}, s)
		case "title", "resumeTitle", "resumeSessionId", "modelId":
			valid = layoutText(v, 512)
		case "harnessId":
			valid = layoutText(v, 128)
		case "cwd":
			valid = layoutText(v, 4096)
		case "namespace":
			valid = layoutText(v, 253)
		case "target":
			t, _ := v.(map[string]any)
			valid = layoutText(t["kind"], 80) && layoutText(t["namespace"], 253) &&
				t["namespace"] == resource["namespace"] && layoutText(t["name"], 253) &&
				layoutText(t["uid"], 128) && (len(t) == 4 || len(t) == 5 && layoutText(t["resourceVersion"], 128))
		default:
			id, _ := v.(string)
			valid = contract.EntityID(id).Valid()
		}
		if !valid {
			return false
		}
	}
	return true
}
