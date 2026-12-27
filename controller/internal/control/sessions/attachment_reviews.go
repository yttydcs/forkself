package sessions

import (
	"context"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type ReviewTarget struct {
	SessionID, AssetID, OwnerID, ProjectID string
}

type ReviewRegion struct {
	X        *float64                `json:"x"`
	Y        *float64                `json:"y"`
	Width    *float64                `json:"width"`
	Height   *float64                `json:"height"`
	Model    *ReviewModelPosition    `json:"model,omitempty"`
	Document *ReviewDocumentPosition `json:"document,omitempty"`
}

// Coordinates refer to a page or slide, or to a point within a block or cell.
// Page and block numbers are one-based.
type ReviewDocumentPosition struct {
	Kind     string          `json:"kind"`
	Page     *int            `json:"page,omitempty"`
	Sheet    *string         `json:"sheet,omitempty"`
	Cell     *string         `json:"cell,omitempty"`
	Block    *int            `json:"block,omitempty"`
	Excerpt  *string         `json:"excerpt,omitempty"`
	Line     *int            `json:"line,omitempty"`
	Viewport *ReviewViewport `json:"viewport,omitempty"`
}

// A web pin is relative to a viewport, not the current device or a URL.
type ReviewViewport struct {
	Width   int `json:"width"`
	Height  int `json:"height"`
	ScrollX int `json:"scrollX"`
	ScrollY int `json:"scrollY"`
}

func validReviewCell(cell string) bool {
	// Excel's last cell is XFD1048576. Reject ranges, absolute references and leading zeros.
	col, i := 0, 0
	for i < len(cell) && cell[i] >= 'A' && cell[i] <= 'Z' {
		col = col*26 + int(cell[i]-'A') + 1
		if col > 16384 {
			return false
		}
		i++
	}
	if i == 0 || i == len(cell) || cell[i] < '1' || cell[i] > '9' {
		return false
	}
	row, err := strconv.Atoi(cell[i:])
	return err == nil && row <= 1048576
}

func (p *ReviewDocumentPosition) valid(point bool) bool {
	index := func(n *int) bool { return n != nil && *n > 0 && *n <= 1_000_000 }
	text := func(s string, limit int) bool {
		return utf8.ValidString(s) && utf8.RuneCountInString(s) <= limit && strings.IndexFunc(s, unicode.IsControl) < 0
	}
	if p.Excerpt != nil && !text(*p.Excerpt, 240) {
		return false
	}
	if p.Kind != "web" && p.Viewport != nil || p.Kind != "source" && p.Line != nil {
		return false
	}
	switch p.Kind {
	case "web":
		v := p.Viewport
		return p.Page == nil && p.Sheet == nil && p.Cell == nil && p.Block == nil && p.Excerpt == nil &&
			v != nil && v.Width > 0 && v.Width <= 16384 && v.Height > 0 && v.Height <= 16384 &&
			v.ScrollX >= 0 && v.ScrollX <= 100_000_000 && v.ScrollY >= 0 && v.ScrollY <= 100_000_000
	case "source":
		return point && p.Page == nil && p.Sheet == nil && p.Cell == nil && p.Block == nil &&
			p.Line != nil && *p.Line >= 1 && *p.Line <= (1<<20)+1
	case "pdf", "pptx":
		return index(p.Page) && p.Sheet == nil && p.Cell == nil && p.Block == nil && p.Excerpt == nil
	case "docx":
		return point && index(p.Block) && p.Page == nil && p.Sheet == nil && p.Cell == nil
	case "xlsx":
		return point && p.Page == nil && p.Block == nil && p.Sheet != nil && *p.Sheet != "" &&
			text(*p.Sheet, 64) && p.Cell != nil && validReviewCell(*p.Cell)
	}
	return false
}

// Point is in the model's centered, unit-radius frame. X and Y on the parent
// region record the point's screen position when the reviewer placed it.
type ReviewModelPosition struct {
	Point []*float64 `json:"point"`
	Yaw   *float64   `json:"yaw"`
	Pitch *float64   `json:"pitch"`
	Zoom  *float64   `json:"zoom"`
}

func (p *ReviewModelPosition) valid() bool {
	inRange := func(n *float64, low, high float64) bool {
		return n != nil && *n >= low && *n <= high
	}
	if len(p.Point) != 3 || !inRange(p.Yaw, -math.Pi, math.Pi) ||
		!inRange(p.Pitch, -math.Pi/2, math.Pi/2) || !inRange(p.Zoom, .25, 8) {
		return false
	}
	for _, coord := range p.Point {
		if !inRange(coord, -1.001, 1.001) {
			return false
		}
	}
	return true
}

func (p *ReviewRegion) valid() bool {
	if p.X == nil || p.Y == nil || p.Width == nil || p.Height == nil {
		return false
	}
	x, y, w, h := *p.X, *p.Y, *p.Width, *p.Height
	if p.Model != nil && (w != 0 || h != 0 || !p.Model.valid()) {
		return false
	}
	if p.Document != nil && (p.Model != nil || !p.Document.valid(w == 0 && h == 0)) {
		return false
	}
	return x >= 0 && y >= 0 && x+w <= 1 && y+h <= 1 && (w == 0 && h == 0 || w > 0 && h > 0)
}

type ReviewNoteInput struct {
	Text   string        `json:"text"`
	Region *ReviewRegion `json:"region,omitempty"`
	Quote  string        `json:"quote,omitempty"`
}

type ReviewNote struct {
	ReviewNoteInput
	ID        string    `json:"id"`
	Author    string    `json:"author"`
	CreatedAt time.Time `json:"createdAt"`
	Resolved  bool      `json:"resolved"`
}

const noteColumns = `id,author,body,quote,region,created_at,resolved`

func scanReviewNote(row pgx.Row) (ReviewNote, error) {
	var n ReviewNote
	err := row.Scan(&n.ID, &n.Author, &n.Text, &n.Quote, &n.Region, &n.CreatedAt, &n.Resolved)
	return n, missingRow(err)
}

func (r *Repository) ReviewNotes(ctx context.Context, target ReviewTarget) ([]ReviewNote, error) {
	rows, err := pgutil.Executor(ctx, r.pool).Query(ctx, `SELECT `+noteColumns+` FROM aib_cp_attachment_notes
		WHERE session_id=$1 AND asset_id=$2 ORDER BY created_at,id`, target.SessionID, target.AssetID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (ReviewNote, error) { return scanReviewNote(row) })
}

func (r *Repository) AddReviewNote(ctx context.Context, target ReviewTarget, author, inviteID string, in ReviewNoteInput, now time.Time) (ReviewNote, error) {
	in.Text = strings.TrimSpace(in.Text)
	if in.Text == "" || utf8.RuneCountInString(in.Text) > 2000 || utf8.RuneCountInString(in.Quote) > 500 ||
		strings.Contains(in.Text, "\x00") || strings.Contains(in.Quote, "\x00") {
		return ReviewNote{}, invalid("Provide a note of 1–2000 characters and an optional quotation of at most 500 characters.")
	}
	if in.Region != nil && (in.Quote != "" || !in.Region.valid()) {
		return ReviewNote{}, invalid("Use a valid image, model or document position within normalized bounds, without a separate quotation.")
	}
	var note ReviewNote
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		// Serialize the two quota checks with insertion, including concurrent visitors.
		if err := pgutil.LockTransactionKey(ctx, tx, "attachment-note", target.SessionID+":"+target.AssetID); err != nil {
			return err
		}
		var total, recent int
		if err := tx.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE invite_id=$3 AND created_at>$4)
			FROM aib_cp_attachment_notes WHERE session_id=$1 AND asset_id=$2`, target.SessionID, target.AssetID, inviteID, now.Add(-time.Minute)).Scan(&total, &recent); err != nil {
			return err
		}
		if inviteID != "" && recent >= 20 {
			return contract.NewProblem(429, "REVIEW_RATE_LIMIT", "This invitation allows up to 20 notes per minute.")
		}
		if total >= 500 {
			return conflict("REVIEW_NOTE_LIMIT", "This file has reached the limit of 500 notes.")
		}
		var err error
		note, err = scanReviewNote(tx.QueryRow(ctx, `INSERT INTO aib_cp_attachment_notes
			(id,session_id,asset_id,author,invite_id,body,quote,region,created_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING `+noteColumns,
			newID("arn_"), target.SessionID, target.AssetID, author, inviteID, in.Text, in.Quote, in.Region, now))
		return err
	})
	return note, err
}

func (r *Repository) ResolveReviewNote(ctx context.Context, target ReviewTarget, id string, resolved bool) (ReviewNote, error) {
	return scanReviewNote(pgutil.Executor(ctx, r.pool).QueryRow(ctx, `UPDATE aib_cp_attachment_notes SET resolved=$4
		WHERE session_id=$1 AND asset_id=$2 AND id=$3 RETURNING `+noteColumns, target.SessionID, target.AssetID, id, resolved))
}
