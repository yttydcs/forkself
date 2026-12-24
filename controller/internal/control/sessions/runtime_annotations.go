package sessions

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type AnnotationQuery struct {
	AssetID, Status, After string
	Limit                  int
}

type RuntimeAnnotation struct {
	ReviewNote
	AssetID     string `json:"assetId"`
	FileName    string `json:"fileName"`
	FileVersion int    `json:"fileVersion"`
	Number      int    `json:"number"`
	Guest       bool   `json:"guest"`
}

type RuntimeAnnotationPage struct {
	Annotations []RuntimeAnnotation `json:"annotations"`
	Next        string              `json:"next,omitempty"`
	Untrusted   bool                `json:"untrusted"`
}

func (r *Repository) RuntimeAnnotations(ctx context.Context, secret string, q AnnotationQuery) (RuntimeAnnotationPage, error) {
	var page RuntimeAnnotationPage
	s, err := r.Runtime(ctx, secret)
	if err != nil {
		return page, err
	}
	if s.ResidentScope == "system" {
		return page, missing()
	}
	if q.Limit < 1 || q.Limit > 50 || (q.Status != "open" && q.Status != "resolved" && q.Status != "all") {
		return page, invalid("Use status open, resolved or all and a limit of 1 to 50 annotations.")
	}
	validID := func(id, prefix string) bool {
		return id == "" || len(id) > len(prefix) && strings.HasPrefix(id, prefix) && contract.EntityID(id).Valid()
	}
	if !validID(q.AssetID, "asset_") || !validID(q.After, "arn_") {
		return page, invalid("Use a valid asset ID and annotation cursor.")
	}
	// Only attachments already delivered to this conversation qualify. In
	// particular, an owner can annotate a private capture before sending it.
	// Number before filtering so #N agrees with the review panel. Include the
	// cursor even if its resolved flag changed between pages.
	count := q.Limit + 1
	if q.After != "" {
		count++
	}
	rows, err := pgutil.Executor(ctx, r.pool).Query(ctx, `
WITH delivered AS (
 SELECT DISTINCT file->>'assetId' AS asset_id FROM aib_cp_session_events e
 CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.event_json#>'{data,attachments}')='array'
   THEN e.event_json#>'{data,attachments}' ELSE '[]'::jsonb END) file
 WHERE e.session_id=$1 AND e.sequence<=$2 AND e.event_json->>'type' IN ('user_message','file_delivery')
),
visible AS (
 SELECT n.id,n.created_at,n.resolved,n.asset_id,a.record->>'name' AS name,(a.record->>'version')::int AS version,
   row_number() OVER (PARTITION BY n.asset_id ORDER BY n.created_at,n.id) AS number
 FROM aib_cp_attachment_notes n
 JOIN delivered d ON d.asset_id=n.asset_id
 JOIN aib_res_records a ON a.id=n.asset_id AND a.record->>'kind'='asset'
 WHERE n.session_id=$1 AND ($3='' OR n.asset_id=$3)
   AND coalesce(a.record->>'projectId','')=$4 AND ($4<>'' OR a.record->>'ownerId'=$5)
)
SELECT v.asset_id,v.name,v.version,v.number,n.id,n.author,n.body,n.quote,n.region,n.created_at,n.resolved,n.invite_id<>''
 FROM visible v JOIN aib_cp_attachment_notes n ON n.id=v.id
 WHERE ($6='' OR (v.created_at,v.id)>=(SELECT created_at,id FROM visible WHERE id=$6))
   AND (v.id=$6 OR $7='all' OR v.resolved=($7='resolved'))
 ORDER BY v.created_at,v.id LIMIT $8`, s.ID, s.LastSeq, q.AssetID, s.ProjectID, s.OwnerID, q.After, q.Status, count)
	if err != nil {
		return page, err
	}
	notes, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (RuntimeAnnotation, error) {
		var n RuntimeAnnotation
		err := row.Scan(&n.AssetID, &n.FileName, &n.FileVersion, &n.Number, &n.ID, &n.Author, &n.Text, &n.Quote, &n.Region, &n.CreatedAt, &n.Resolved, &n.Guest)
		return n, err
	})
	if err != nil {
		return page, err
	}
	if q.After != "" {
		if len(notes) == 0 || notes[0].ID != q.After {
			return page, invalid("This annotation cursor is unavailable. Restart the listing without after.")
		}
		notes = notes[1:]
	}
	if len(notes) > q.Limit {
		notes = notes[:q.Limit]
		page.Next = notes[q.Limit-1].ID
	}
	page.Annotations, page.Untrusted = notes, true
	return page, nil
}
