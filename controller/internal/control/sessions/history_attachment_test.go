package sessions

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

func TestHistoryDestination(t *testing.T) {
	for _, test := range []struct{ body, name, want string }{
		{"[report](file:///C:/work/%E6%8A%A5%E5%91%8A%201.md#L1-L3)", "报告 1.md", "file:///C:/work/%E6%8A%A5%E5%91%8A%201.md"},
		{"![preview](./图.png)", "图.png", "./图.png"},
		{"[source](C:\\work\\app.mjs)", "app.mjs", "C:\\work\\app.mjs"},
		{"[source](<build/output 1.json> \"data\")", "output 1.json", "build/output 1.json"},
		{"[song][s]\n\n[s]: /cwd/files/track.mp3", "track.mp3", "/cwd/files/track.mp3"},
		{"[open](report.md#L1) [again](report.md#L2)", "report.md", "report.md"},
		{"> [private](a/report.md)\n\n`[code](b/report.md)` [link](ok/report.md)", "report.md", "ok/report.md"},
	} {
		got, err := historyDestination([]byte(test.body), test.name, replyLink)
		if err != nil || got != test.want {
			t.Errorf("resolve %q = %q, %v, want %q", test.body, got, err, test.want)
		}
	}
	for _, body := range []string{
		"report.md", "[report.md](other.md)", "`[code](report.md)`", "    [example](report.md)",
		"```md\n[example](report.md)\n```", "> [quote](report.md)", "<a href=\"report.md\">text</a>",
		"[one](x/report.md) ![two](y/report.md)", "[one](report.md) [two](" + strings.Repeat("x", 4096) + "/report.md)",
	} {
		if got, err := historyDestination([]byte(body), "report.md", replyLink); err == nil || got != "" {
			t.Errorf("unexpected match for %.90q: %q", body, got)
		}
	}
}

func TestHistoryPath(t *testing.T) {
	for _, ref := range []string{
		"../x.md", "a/%2E./x.md", "sub%2F..%2fx.md", "a%5c%2E%2E%5cx.md", "x.md/.", "a./x.md", "sub%20/x.md",
		"https://host/x.md", "https%3a//host/x.md", "aib://file/x.md", "mailto:x.md", "file://host/x.md", "file:////host/x.md",
		"file:///C:%5cdir/x.md", "//host/share/x.md", "%2f%2fhost/x.md", `\\host\share\x.md`, "C://host/x.md", "d:x.md",
		"x.md?key=x.md", "x%3F/x.md", "d:stream/x.md", "a%0A/x.md", "a%ff/x.md", "bad%/x.md",
	} {
		if got := historyPath(ref); got != "" {
			t.Errorf("accepted %q as %q", ref, got)
		}
	}
}

func TestHistoryMarkdownImages(t *testing.T) {
	for _, test := range []struct{ body, want string }{
		{"[link](other/x.png) ![figure](./images/x.png#detail)", "./images/x.png"},
		{"[![figure](images/x.png)](https://example.com)", "images/x.png"},
		{"![figure](file:///C:/work/%E5%9B%BE/x.png)", "file:///C:/work/%E5%9B%BE/x.png"},
		{"![figure][image]\n\n[image]: /work/images/x.png", "/work/images/x.png"},
		{"![1](a/x.png) ![2](b/x.png)", ""},
		{"[image](x.png)", ""},
		{"![![hidden](x.png)](y.png)", ""},
		{"<img src=\"x.png\">", ""},
		{"> ![image](x.png)", ""},
		{"```\n![image](x.png)\n```", ""},
		{"`![image](x.png)`", ""},
		{"![external](https://example.org/x.png)", ""},
		{"![external](file://server/share/x.png)", ""},
		{"![private](a/%2e%2e/x.png)", ""},
	} {
		got, err := historyDestination([]byte(test.body), "x.png", documentImage)
		if got != test.want || (err == nil) != (test.want != "") {
			t.Errorf("image in %q = %q, %v, want %q", test.body, got, err, test.want)
		}
	}
	r := &Repository{}
	for _, test := range []struct{ asset, name, body string }{
		{"", "x.png", "![x](x.png)"},
		{"asset", "x.svg", "![x](x.svg)"},
		{"asset", "../x.png", "![x](x.png)"},
		{"asset", "x.png", "![x](x.png)\x00"},
		{"asset", "x.png", "![x](x.png)\xff"},
		{"asset", "x.png", "![x](x.png)" + strings.Repeat("a", 1<<20)},
	} {
		if _, err := r.AttachmentImageReferenceTx(t.Context(), nil, "u", "s", "event", test.asset, test.name, []byte(test.body)); err == nil {
			t.Errorf("accepted %q in %q (%d bytes)", test.name, test.asset, len(test.body))
		}
	}
}

func TestHistoryInlineImage(t *testing.T) {
	for _, test := range []struct{ body, want string }{
		{"![image](./images/x.png#detail)", "./images/x.png"},
		{"[image](images/x.png)", ""},
		{"![image](./images/x.png) [open](images/x.png)", "./images/x.png"},
		{"[other](other/x.png) ![image](images/x.png)", ""},
		{"![image](images/x.png) [other](other/x.png)", ""},
		{"![image](images/x.png) ![other](other/x.png)", ""},
		{"[link](x.png) `![hidden](x.png)`", ""},
		{"> ![hidden](x.png)", ""},
		{"![external](https://example.org/x.png)", ""},
	} {
		got, err := historyDestination([]byte(test.body), "x.png", replyImage)
		if got != test.want || (err == nil) != (test.want != "") {
			t.Errorf("inline image in %q = %q, %v, want %q", test.body, got, err, test.want)
		}
	}
	r := &Repository{}
	for _, name := range []string{"x.svg", "x.pdf", "a.md", "x.mp4", "foo/x.png"} {
		if _, err := r.InlineImageReferenceTx(t.Context(), nil, "u", "s", "assistant", name); err == nil {
			t.Errorf("accepted inline preview of %q", name)
		}
	}
}

func TestAttachmentReferenceInput(t *testing.T) {
	r := &Repository{}
	for _, name := range []string{"", "../x.md", `x\app.js`, ".env.json", "a.exe", "x.md#L2", "CON.md", "x?.md", "x\x00.md"} {
		if _, err := r.AttachmentReferenceTx(t.Context(), nil, "u", "s", "assistant", name); err == nil {
			t.Errorf("accepted filename %q", name)
		}
	}
	for _, name := range []string{"doc.DOCX", "demo.mp4", "page.tsx", "a.mjs", "report.json", "音频.WAV"} {
		if !historyFileType(name) {
			t.Errorf("unexpectedly rejected %q", name)
		}
	}
}

func TestAttachmentReferencePG(t *testing.T) {
	r, ctx := budgetFixture(t), t.Context()
	_, err := r.pool.Exec(ctx, `
 UPDATE aib_cp_machines SET owner_id='u',instance_id='new';
 INSERT INTO aib_cp_workspaces(id,project_id,owner_id,machine_id,status,path,record)
 VALUES ('w','p','u','m','ready','/work','{}');
 UPDATE aib_cp_sessions SET workspace_id='w',
 meta='{"session":{"cwd":"/work","nativeSessionId":"native"},"hibernated":true}' WHERE id IN ('a','d');
 INSERT INTO aib_cp_session_events(session_id,sequence,event_id,event_json)
 SELECT id,n,e->>'eventId',e FROM unnest(ARRAY['a','d']) id CROSS JOIN jsonb_array_elements($json$[
 {"eventId":"user","type":"user_message","text":"[a](a.md)"},
 {"eventId":"native","type":"native_session","data":{"nativeSessionId":"native"}},
 {"eventId":"fence","type":"assistant_delta","text":"~~~\n"},
 {"eventId":"status","type":"status","data":{"status":"running"}},
 {"eventId":"sub","type":"tool_call","data":{"toolCallId":"deadbeef:tool"}},
 {"eventId":"middle","type":"assistant_delta","text":"[a](a.md)\n~~~"},
 {"eventId":"tool","type":"tool_call"},
 {"eventId":"start","type":"assistant_delta","text":"[a](reports/"},
 {"eventId":"wait","type":"status","data":{"status":"waiting_permission"}},
 {"eventId":"receipt","type":"file_delivery","data":{"retrieved":true,"sourceEventId":"other","attachments":[{"assetId":"other","name":"a.md"}]}},
 {"eventId":"end","type":"assistant_delta","text":"a.md#L3)"},
 {"eventId":"echo","type":"assistant_message","text":"[a](reports/a.md#L3)"},
 {"eventId":"next","type":"user_message","text":"continue"},
 {"eventId":"single","type":"assistant_message","text":"[a](other/a.md) ![logo](top/x.png)"},
 {"eventId":"tail","type":"assistant_delta","text":"[a](last/a.md)"}
 ]$json$::jsonb) WITH ORDINALITY AS events(e,n);
 UPDATE aib_cp_sessions SET last_seq=15 WHERE id IN ('a','d');`)
	if err != nil {
		t.Fatal(err)
	}

	check := func(t *testing.T, tx pgx.Tx, owner, session, event string, code contract.ErrorCode) AttachmentReference {
		t.Helper()
		ref, err := r.AttachmentReferenceTx(ctx, tx, owner, session, event, "a.md")
		var p *contract.Problem
		if code == "" && err != nil || code != "" && (!errors.As(err, &p) || p.Code != code) {
			t.Fatalf("%s/%s/%s: want %q, got %v", owner, session, event, code, err)
		}
		return ref
	}
	begin := func(t *testing.T) pgx.Tx {
		t.Helper()
		tx, err := r.pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = tx.Rollback(ctx) })
		return tx
	}

	t.Run("source and receipts", func(t *testing.T) {
		tx := begin(t)
		for _, event := range []string{"user", "fence", "middle", "end", "tool", "unknown"} {
			check(t, tx, "u", "a", event, "NOT_FOUND")
		}
		check(t, tx, "v", "a", "start", "NOT_FOUND")
		start := check(t, tx, "u", "a", "start", "")
		if start.Existing != nil || !start.Session.Hibernated || start.Destination != "reports/a.md" {
			t.Fatal(start)
		}
		now := time.Now()
		file := Attachment{AssetID: "first", Name: "a.md", Size: 12, MediaType: "text/plain"}
		if _, err := r.RecordDeliveryTx(ctx, tx, start.Session, file, "echo", now); err != nil {
			t.Fatal(err)
		}
		if got := check(t, tx, "u", "a", "start", "").Existing; got == nil || *got != file {
			t.Fatal("missing receipt for coalesced reply", got)
		}
		single := check(t, tx, "u", "a", "single", "")
		if single.Existing != nil || single.Destination != "other/a.md" || check(t, tx, "u", "d", "start", "").Existing != nil {
			t.Fatal("mixed replies or sessions")
		}
		if _, err := r.LinkDeliveryTx(ctx, tx, single.Session, file.AssetID, "single", now); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec(ctx, "UPDATE aib_cp_machines SET revoked=true"); err != nil {
			t.Fatal(err)
		}
		if got := check(t, tx, "u", "a", "single", "").Existing; got == nil || *got != file {
			t.Fatal("missing linked delivery", got)
		}
		check(t, tx, "u", "a", "tail", "INSTANCE_CHANGED")
	})

	t.Run("inline image preview", func(t *testing.T) {
		tx := begin(t)
		ref, err := r.InlineImageReferenceTx(ctx, tx, "u", "a", "single", "x.png")
		if err != nil || ref.Destination != "top/x.png" || ref.MarkdownDestination != "" || ref.Existing != nil {
			t.Fatal("incorrect inline preview", ref, err)
		}
		if _, err := tx.Exec(ctx, `UPDATE aib_cp_session_events SET event_json=jsonb_set(event_json,'{text}','"[logo](top/x.png)"')
 WHERE session_id='a' AND event_id='single'`); err != nil {
			t.Fatal(err)
		}
		if _, err := r.InlineImageReferenceTx(ctx, tx, "u", "a", "single", "x.png"); err == nil {
			t.Fatal("a plain link authorized an automatic preview")
		}
		if _, err := r.AttachmentReferenceTx(ctx, tx, "u", "a", "single", "x.png"); err != nil {
			t.Fatal("user-initiated fetch rejected", err)
		}
	})

	t.Run("Markdown image receipts", func(t *testing.T) {
		tx := begin(t)
		body := []byte("![logo](./images/x.png)")
		doc := Attachment{AssetID: "document", Name: "a.md", Size: int64(len(body))}
		now := time.Now()
		source := check(t, tx, "u", "a", "single", "")
		if _, err := r.RecordDeliveryTx(ctx, tx, source.Session, doc, "", now); err != nil {
			t.Fatal(err)
		}
		resolve := func(event string, data []byte, code contract.ErrorCode) AttachmentReference {
			t.Helper()
			ref, err := r.AttachmentImageReferenceTx(ctx, tx, "u", "a", event, doc.AssetID, "x.png", data)
			var p *contract.Problem
			if code == "" && err != nil || code != "" && (!errors.As(err, &p) || p.Code != code) {
				t.Fatalf("image in %q: want %q, got %v", event, code, err)
			}
			return ref
		}
		resolve("single", body, "NOT_FOUND")
		s := check(t, tx, "u", "a", "single", "").Session
		if _, err := r.LinkDeliveryTx(ctx, tx, s, doc.AssetID, "single", now); err != nil {
			t.Fatal(err)
		}
		resolve("start", body, "NOT_FOUND")
		resolve("single", body[:len(body)-1], "DELIVERY_SOURCE_STALE")
		ref := resolve("single", body, "")
		if ref.Existing != nil || ref.MarkdownDestination != "other/a.md" || ref.Destination != "./images/x.png" {
			t.Fatal("incorrect Markdown image reference", ref)
		}
		image := Attachment{AssetID: "another_image", Name: "x.png", MediaType: "image/png"}
		req := AttachmentFetch{SourceEventID: "single", MarkdownAssetID: "another_document"}
		if _, err := r.RecordRetrievedFileTx(ctx, tx, ref.Session, image, req, now); err != nil {
			t.Fatal(err)
		}
		ref = resolve("single", body, "")
		if ref.Existing != nil {
			t.Fatal("mixed different Markdown attachments")
		}
		req.MarkdownAssetID, image.AssetID = doc.AssetID, "image"
		if _, err := r.RecordRetrievedFileTx(ctx, tx, ref.Session, image, req, now); err != nil {
			t.Fatal(err)
		}
		if got := resolve("single", body, "").Existing; got == nil || *got != image {
			t.Fatal("missing document-scoped receipt", got)
		}
		ordinary, err := r.AttachmentReferenceTx(ctx, tx, "u", "a", "single", image.Name)
		if err != nil || ordinary.Existing != nil || ordinary.Destination != "top/x.png" {
			t.Fatal("mixed a regular link and an embedded image", ordinary, err)
		}
		duplicate := doc
		duplicate.AssetID = "duplicate"
		if _, err := r.RecordDeliveryTx(ctx, tx, ordinary.Session, duplicate, "single", now); err != nil {
			t.Fatal(err)
		}
		resolve("single", body, "DELIVERY_SOURCE_AMBIGUOUS")
	})

	for _, tc := range []struct {
		name, sql, session, source string
		code                       contract.ErrorCode
	}{
		{"owner changed", "UPDATE aib_cp_sessions SET owner_id='v'", "a", "single", "NOT_FOUND"},
		{"archived", "UPDATE aib_cp_sessions SET archived_at=now()", "a", "single", "NOT_FOUND"},
		{"viewer", "UPDATE aib_cp_project_members SET role='viewer' WHERE user_id='u'", "a", "single", "PROJECT_READ_ONLY"},
		{"workspace moved", "UPDATE aib_cp_workspaces SET path='/other'", "a", "single", "PROJECT_DIRECTORY_DENIED"},
		{"system", `UPDATE aib_cp_sessions SET meta='{"session":{"residentScope":"system"}}'`, "a", "single", "RUNTIME_SCOPE_DENIED"},
		{"automation", `UPDATE aib_cp_sessions SET meta='{"automationScopes":[]}'`, "a", "single", "RUNTIME_SCOPE_DENIED"},
		{"reviewer", `UPDATE aib_cp_sessions SET meta='{"session":{"caseRole":"reviewer"}}'`, "a", "single", "RUNTIME_SCOPE_DENIED"},
		{"case", `UPDATE aib_cp_sessions SET meta='{"session":{"caseExecution":{}}}'`, "a", "single", "RUNTIME_SCOPE_DENIED"},
		{"native changed", `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{session,nativeSessionId}','"other"')`, "d", "single", "INSTANCE_CHANGED"},
		{"machine changed", `INSERT INTO aib_cp_commands(id,session_id,machine_id,kind,record) VALUES('c','a','n','open','{}')`, "a", "single", "INSTANCE_CHANGED"},
		{"personal machine reassigned", "UPDATE aib_cp_machines SET owner_id='v'", "d", "single", "INSTANCE_CHANGED"},
		{"project machine reassigned", "UPDATE aib_cp_machines SET owner_id='v'", "a", "single", "INSTANCE_CHANGED"},
		{"cluster worker", "UPDATE aib_cp_sessions SET worker_machine_id='n'", "a", "single", "INSTANCE_CHANGED"},
		{"cluster", "UPDATE aib_cp_machines SET kind='kubernetes_cluster'", "a", "single", "INSTANCE_CHANGED"},
		{"unarchived closed session", "UPDATE aib_cp_sessions SET status='closed'", "d", "single", ""},
		{"pending reply", "UPDATE aib_cp_sessions SET status='running'", "a", "tail", "DELIVERY_SOURCE_STALE"},
		{"oversized", `UPDATE aib_cp_session_events SET event_json=jsonb_set(event_json,'{text}',to_jsonb(repeat('a',262144))) WHERE event_id='end'`, "a", "start", "INVALID_REQUEST"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tx := begin(t)
			if _, err := tx.Exec(ctx, tc.sql); err != nil {
				t.Fatal(err)
			}
			check(t, tx, "u", tc.session, tc.source, tc.code)
		})
	}
}
