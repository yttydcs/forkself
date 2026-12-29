package sessions

import (
	"bytes"
	"context"
	"errors"
	"net/url"
	"path"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

type AttachmentReference struct {
	Session             Session
	Destination         string
	MarkdownDestination string
	Existing            *Attachment
}

type historyTarget uint8

const (
	replyLink historyTarget = iota
	replyImage
	documentImage
)

type historySource struct {
	target          historyTarget
	markdownAssetID string
	markdown        []byte
}

// AttachmentReferenceTx resolves a filename in an owned reply. The destination
// is for the Node only. Recheck the same reference before recording a delivery.
func (r *Repository) AttachmentReferenceTx(ctx context.Context, tx pgx.Tx, ownerID, sessionID, sourceEventID, name string) (AttachmentReference, error) {
	return r.resolveAttachmentTx(ctx, tx, ownerID, sessionID, sourceEventID, name, historySource{target: replyLink})
}

// InlineImageReferenceTx only authorizes automatic preview for images visibly
// embedded in the reply. Ordinary links require a user-initiated fetch.
func (r *Repository) InlineImageReferenceTx(ctx context.Context, tx pgx.Tx, ownerID, sessionID, sourceEventID, name string) (AttachmentReference, error) {
	return r.resolveAttachmentTx(ctx, tx, ownerID, sessionID, sourceEventID, name, historySource{target: replyImage})
}

// AttachmentImageReferenceTx accepts bytes from the stored Markdown asset.
// Neither the document path nor an image path can come from the browser.
func (r *Repository) AttachmentImageReferenceTx(ctx context.Context, tx pgx.Tx, ownerID, sessionID, sourceEventID, markdownAssetID, name string, markdown []byte) (AttachmentReference, error) {
	if !contract.EntityID(markdownAssetID).Valid() || len(markdown) > 1<<20 || !utf8.Valid(markdown) || bytes.IndexByte(markdown, 0) >= 0 {
		return AttachmentReference{}, invalid("Choose a UTF-8 Markdown attachment of at most 1 MiB.")
	}
	return r.resolveAttachmentTx(ctx, tx, ownerID, sessionID, sourceEventID, name, historySource{
		target: documentImage, markdownAssetID: markdownAssetID, markdown: markdown,
	})
}

func (r *Repository) resolveAttachmentTx(ctx context.Context, tx pgx.Tx, ownerID, sessionID, sourceEventID, name string, source historySource) (AttachmentReference, error) {
	if !contract.EntityID(ownerID).Valid() || !contract.EntityID(sessionID).Valid() || !contract.EntityID(sourceEventID).Valid() ||
		!contract.ValidFilename(name) || strings.HasPrefix(name, ".") || !historyFileType(name) {
		return AttachmentReference{}, invalid("Choose a supported file name and an assistant reply.")
	}
	if source.target != replyLink {
		switch strings.ToLower(path.Ext(name)) {
		case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		default:
			return AttachmentReference{}, invalid("Choose a supported embedded image.")
		}
	}
	initial, err := r.OwnedTx(ctx, tx, ownerID, sessionID)
	if err != nil {
		return AttachmentReference{}, err
	}
	// Follow the membership, machine, session lock order used for inbox delivery.
	if initial.ProjectID != "" {
		var role string
		if err := tx.QueryRow(ctx, `SELECT role FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2 FOR SHARE`, initial.ProjectID, ownerID).Scan(&role); err != nil {
			return AttachmentReference{}, missingRow(err)
		}
		if role == "viewer" {
			return AttachmentReference{}, contract.NewProblem(403, "PROJECT_READ_ONLY", "This project role cannot publish files.")
		}
	}
	var windows bool
	machineErr := tx.QueryRow(ctx, `SELECT coalesce(record#>>'{machine,os}'='windows',false)
 FROM aib_cp_machines WHERE id=$1 AND owner_id=$2 AND NOT revoked AND instance_id<>''
 AND kind='node' AND cluster_id IS NULL FOR SHARE`, initial.MachineID, ownerID).Scan(&windows)
	if machineErr != nil && !errors.Is(machineErr, pgx.ErrNoRows) {
		return AttachmentReference{}, machineErr
	}
	s, err := readSession(ctx, tx, sessionID, true)
	if err != nil {
		return AttachmentReference{}, err
	}
	if s.OwnerID != ownerID || s.ProjectID != initial.ProjectID || s.ArchivedAt != nil {
		return AttachmentReference{}, missing()
	}
	if s.ResidentScope == "system" || s.AutomationScopes != nil || s.AutomationTargetScope != "" || s.CaseExecution != nil || s.CaseRole == "reviewer" {
		return AttachmentReference{}, contract.NewProblem(403, "RUNTIME_SCOPE_DENIED", "This session cannot publish files.")
	}
	reply, err := historyReply(ctx, tx, s, sourceEventID)
	if err != nil {
		return AttachmentReference{}, err
	}
	ref := AttachmentReference{Session: s}
	body := reply.body
	if source.target == documentImage {
		document, err := historyDelivery(ctx, tx, s.ID, reply.ids, deliveryLookup{assetID: source.markdownAssetID})
		if err != nil {
			return AttachmentReference{}, err
		}
		if document == nil || document.AssetID != source.markdownAssetID || !contract.ValidFilename(document.Name) || strings.HasPrefix(document.Name, ".") {
			return AttachmentReference{}, missing()
		}
		switch strings.ToLower(path.Ext(document.Name)) {
		case ".md", ".markdown", ".mdx":
		default:
			return AttachmentReference{}, invalid("Choose a Markdown attachment in this reply.")
		}
		if document.Size != int64(len(source.markdown)) {
			return AttachmentReference{}, conflict("DELIVERY_SOURCE_STALE", "The stored Markdown no longer matches the delivered attachment.")
		}
		ref.MarkdownDestination, err = historyDestination(reply.body, document.Name, replyLink)
		if err != nil {
			return AttachmentReference{}, err
		}
		body = source.markdown
	}
	ref.Destination, err = historyDestination(body, name, source.target)
	if err != nil {
		return AttachmentReference{}, err
	}
	ref.Existing, err = historyDelivery(ctx, tx, s.ID, reply.ids, deliveryLookup{name: name, markdownAssetID: source.markdownAssetID})
	if err != nil {
		return AttachmentReference{}, err
	}
	if ref.Existing != nil {
		return ref, nil
	}
	if machineErr != nil || s.WorkerMachineID != "" || s.MachineID != initial.MachineID || s.Target() != initial.Target() || s.ExecutionEpoch != initial.ExecutionEpoch {
		return AttachmentReference{}, instanceChanged()
	}
	if err := checkHistoryLocation(ctx, tx, s, reply.sequence, windows); err != nil {
		return AttachmentReference{}, err
	}
	return ref, nil
}

func checkHistoryLocation(ctx context.Context, tx pgx.Tx, s Session, sequence int64, windows bool) error {
	if s.WorktreeCleaned || s.NeedsArchiveRestore || s.AllowNativeIDReset || sequence <= s.PortableThrough || s.Cwd == "" ||
		s.Worktree && (s.WorktreeBranch == "" || !contract.MachinePathWithin(s.Cwd, s.ExpectedWorktreePath, windows)) {
		return instanceChanged()
	}
	if s.ProjectID != "" {
		var root string
		err := tx.QueryRow(ctx, `SELECT path FROM aib_cp_workspaces WHERE id=$1 AND project_id=$2 AND machine_id=$3
 AND status='ready' AND NOT deleted AND NOT needs_rebuild AND pending_command_id IS NULL
 AND worker_machine_id IS NULL FOR SHARE`, s.WorkspaceID, s.ProjectID, s.MachineID).Scan(&root)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err != nil || !contract.MachinePathWithin(residentCwd(s), root, windows) {
			return contract.NewProblem(403, "PROJECT_DIRECTORY_DENIED", "The original project workspace is no longer available.")
		}
	}
	// Events carry no worker ID. A new process on the same persistent machine
	// is fine, but a session opened on multiple workers has ambiguous storage.
	var changed bool
	err := tx.QueryRow(ctx, `SELECT
 EXISTS(SELECT FROM aib_cp_commands WHERE session_id=$1 AND kind='open' AND machine_id<>$2)
 OR coalesce((SELECT event_json#>>'{data,nativeSessionId}' FROM aib_cp_session_events
  WHERE session_id=$1 AND sequence<=$3 AND event_json->>'type'='native_session' ORDER BY sequence DESC LIMIT 1),
  (SELECT event_json#>>'{data,nativeSessionId}' FROM aib_cp_session_events
  WHERE session_id=$1 AND sequence>$3 AND event_json->>'type'='native_session' ORDER BY sequence LIMIT 1), '')<>$4`,
		s.ID, s.MachineID, sequence, s.NativeSessionID).Scan(&changed)
	if err != nil {
		return err
	}
	if changed {
		return instanceChanged()
	}
	return nil
}

const maxHistoryReplyBytes = 256 << 10

type storedReply struct {
	sequence int64
	ids      []string
	body     []byte
}

// File retrieval and reply annotations must agree on the events that break
// a stream of assistant deltas.
const replyTimeline = `WITH timeline AS NOT MATERIALIZED (
 SELECT sequence,event_id,event_json->>'type' AS kind,event_json FROM aib_cp_session_events
 WHERE session_id=$1 AND (
   event_json->>'type' IN ('assistant_message','assistant_delta','user_message','error','delegation_started',
     'inbox_received','inbox_batch','turn_started','turn_start','turn_completed','turn_complete','turn_finished','turn_end','turn_failed','turn_interrupted')
   OR (event_json->>'type'='file_delivery' AND event_json#>>'{data,retrieved}' IS DISTINCT FROM 'true')
   OR (event_json->>'type'='status' AND event_json#>>'{data,status}' NOT IN ('running','waiting_permission'))
   OR (event_json->>'type'='notice' AND event_json->>'text' IS DISTINCT FROM 'ACP session update')
   OR (event_json->>'type' IN ('tool_call','tool_result')
     AND coalesce(event_json#>>'{data,toolCallId}',event_json#>>'{data,id}','') !~* '^[0-9a-f-]{8,}:')
 )
)`

// Look both ways from the supplied event. Starting at an arbitrary delta
// could strip a code fence, a quote or another link with the same filename.
func historyReply(ctx context.Context, tx pgx.Tx, s Session, source string) (storedReply, error) {
	rows, err := tx.Query(ctx, replyTimeline+`, source AS (
 SELECT sequence,kind FROM timeline t WHERE event_id=$2 AND (kind='assistant_message'
 OR kind='assistant_delta' AND (SELECT kind FROM timeline WHERE sequence<t.sequence ORDER BY sequence DESC LIMIT 1) IS DISTINCT FROM 'assistant_delta')
)
SELECT t.sequence,t.event_id,t.kind,coalesce(t.event_json->>'text','')
 FROM timeline t,source s WHERE t.sequence BETWEEN s.sequence AND coalesce((
  SELECT sequence FROM timeline WHERE sequence>s.sequence AND (s.kind='assistant_message' OR kind<>'assistant_delta')
  ORDER BY sequence LIMIT 1),$3)
 ORDER BY t.sequence`, s.ID, source, s.LastSeq)
	if err != nil {
		return storedReply{}, err
	}
	defer rows.Close()
	var reply storedReply
	var complete bool
	for rows.Next() {
		var seq int64
		var id, kind, body string
		if err := rows.Scan(&seq, &id, &kind, &body); err != nil {
			return storedReply{}, err
		}
		if reply.sequence == 0 {
			reply.sequence, reply.ids = seq, []string{id}
		} else if complete || kind != "assistant_delta" {
			// Some Harnesses echo the streamed message as a final event.
			// The dashboard links receipts for either ID to the same reply.
			if kind == "assistant_message" && body == string(reply.body) {
				reply.ids = append(reply.ids, id)
			}
			complete = true
			break
		}
		if len(body) > maxHistoryReplyBytes-len(reply.body) {
			return storedReply{}, invalid("The assistant reply is too large to retrieve files.")
		}
		reply.body = append(reply.body, body...)
		complete = kind == "assistant_message"
	}
	if err := rows.Err(); err != nil {
		return storedReply{}, err
	}
	if reply.sequence == 0 {
		return storedReply{}, missing()
	}
	if !complete && (s.Status == "running" || s.Status == "waiting_permission" || s.Status == "opening") {
		return storedReply{}, conflict("DELIVERY_SOURCE_STALE", "Wait for the assistant reply to finish.")
	}
	return reply, nil
}

type deliveryLookup struct {
	name, assetID   string
	markdownAssetID string
}

// For a document lookup, resolve the name by asset ID within the same reply
// and still reject multiple receipts with that name. Embedded images belong
// only to their own document, never to other links in the assistant reply.
func historyDelivery(ctx context.Context, tx pgx.Tx, session string, sources []string, lookup deliveryLookup) (*Attachment, error) {
	rows, err := tx.Query(ctx, `WITH receipts AS (
 SELECT file FROM aib_cp_session_events e
 CROSS JOIN LATERAL jsonb_array_elements(e.event_json#>'{data,attachments}') file
 WHERE session_id=$1 AND event_json->>'type'='file_delivery'
 AND event_json#>>'{data,markdownAssetId}' IS NOT DISTINCT FROM nullif($4,'')
 AND (
 event_json#>>'{data,sourceEventId}'=ANY($2)
 OR ($4='' AND file->>'assetId' IN (SELECT event_json#>>'{data,assetId}' FROM aib_cp_session_events
     WHERE session_id=$1 AND event_json->>'type'='file_delivery_link' AND event_json#>>'{data,sourceEventId}'=ANY($2)
     AND event_json#>>'{data,markdownAssetId}' IS NULL))
 ))
SELECT DISTINCT file FROM receipts WHERE file->>'name'=coalesce(nullif($3,''),
 (SELECT file->>'name' FROM receipts WHERE file->>'assetId'=$5 LIMIT 1)) LIMIT 2`,
		session, sources, lookup.name, lookup.markdownAssetID, lookup.assetID)
	if err != nil {
		return nil, err
	}
	files, err := pgx.CollectRows(rows, pgx.RowTo[Attachment])
	if err != nil || len(files) == 0 {
		return nil, err
	}
	if len(files) != 1 {
		return nil, ambiguousHistoryFile()
	}
	return &files[0], nil
}

func ambiguousHistoryFile() error {
	return conflict("DELIVERY_SOURCE_AMBIGUOUS", "The reply references multiple files with this name.")
}

func historyDestination(body []byte, name string, target historyTarget) (string, error) {
	var destination, matched string
	tree := goldmark.DefaultParser().Parse(text.NewReader(body))
	err := ast.Walk(tree, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		var dest []byte
		var image bool
		next := ast.WalkContinue
		switch node := n.(type) {
		case *ast.Blockquote:
			return ast.WalkSkipChildren, nil
		case *ast.Link:
			if target == documentImage {
				return ast.WalkContinue, nil
			}
			dest = node.Destination
		case *ast.Image:
			image = true
			dest = node.Destination
			// Nested Markdown here is alt text, not another visible link.
			next = ast.WalkSkipChildren
		default:
			return ast.WalkContinue, nil
		}
		ref, _, _ := strings.Cut(string(util.UnescapePunctuations(dest)), "#")
		local := historyPath(ref)
		if local == "" || path.Base(local) != name {
			return next, nil
		}
		if len(ref) > 4096 {
			return ast.WalkStop, invalid("The linked file path is too long.")
		}
		if matched != "" && matched != local {
			return ast.WalkStop, ambiguousHistoryFile()
		}
		// Reply images and ordinary links share a receipt namespace. Both
		// count for ambiguity, but only the image can authorize preview.
		matched = local
		if target != replyImage || image {
			destination = ref
		}
		return next, nil
	})
	if err != nil {
		return "", err
	}
	if destination == "" {
		return "", contract.NewProblem(404, "NOT_FOUND", "No matching local file link in this reply.")
	}
	return destination, nil
}

// Parse both Windows and POSIX paths independently of the Controller OS.
// Only compare decoded paths. Send the original escaped href to the Node.
func historyPath(raw string) string {
	uri := len(raw) >= 5 && strings.EqualFold(raw[:5], "file:")
	if uri {
		if !strings.HasPrefix(raw[5:], "///") {
			return ""
		}
		raw = raw[7:]
	}
	local, err := url.PathUnescape(raw)
	if err != nil || !utf8.ValidString(local) || strings.ContainsFunc(local, unicode.IsControl) || strings.Contains(local, "?") || uri && strings.Contains(local, "\\") {
		return ""
	}
	local = strings.ReplaceAll(local, "\\", "/")
	if uri && len(local) >= 4 && local[2:4] == ":/" {
		local = local[1:]
	}
	tail := local
	if len(local) >= 3 && local[1:3] == ":/" && (local[0] >= 'A' && local[0] <= 'Z' || local[0] >= 'a' && local[0] <= 'z') {
		tail = local[2:]
	}
	if strings.Contains(tail, ":") || strings.HasPrefix(tail, "//") || strings.HasSuffix(tail, "/") || path.Base(tail) == "." {
		return ""
	}
	for part := range strings.SplitSeq(tail, "/") {
		if part == ".." || strings.HasSuffix(part, " ") || part != "." && strings.HasSuffix(part, ".") {
			return ""
		}
	}
	return path.Clean(local)
}

func historyFileType(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".pdf", ".zip", ".docx", ".xlsx", ".pptx", ".md", ".txt", ".csv", ".tsv",
		".json", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".go", ".rs", ".java", ".c", ".cpp", ".h", ".hpp",
		".css", ".html", ".htm", ".xml", ".sql", ".yaml", ".yml", ".toml", ".log", ".sh", ".ps1", ".vue", ".mdx", ".ini",
		".jsonl", ".ndjson", ".markdown", ".bash", ".rb", ".php", ".kt", ".swift", ".scss", ".less", ".mp3", ".wav", ".ogg", ".mp4", ".webm":
		return true
	}
	return false
}
