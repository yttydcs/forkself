package kernel

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// CollaborationAccess checks live project and resource permissions before taking a case lock.
// The API derives Actor from the authenticated principal, never from a command body.
type CollaborationAccess interface {
	AuthorizeWorkTx(ctx context.Context, tx pgx.Tx, a Actor, projectID string, write bool) (admin bool, err error)
	CheckWorkSessionTx(ctx context.Context, tx pgx.Tx, a Actor, projectID, sessionID string) error
	WorkResidentSessionTx(ctx context.Context, tx pgx.Tx, a Actor, projectID, residentID string) (string, error)
	CheckWorkWorkspaceTx(ctx context.Context, tx pgx.Tx, a Actor, projectID, workspaceID string) error
}

type Collaboration struct {
	Access  CollaborationAccess
	Compact bool
	Publish WorkPublisher
}

// WorkPublisher records the business event and its collaboration recipients
// in the mutation transaction. Details and role checks stay in the Case store.
type WorkPublisher func(context.Context, pgx.Tx, WorkEvent) error

type WorkEvent struct {
	ProjectID, CreatorID, CaseID, Kind, SubjectID string
	Seq                                           int64
	Recipients                                    []string
}

type WorkCreate struct {
	ProjectID       string `json:"projectId,omitempty"`
	Title           string `json:"title"`
	Objective       string `json:"objective"`
	WorkspaceID     string `json:"workspaceId,omitempty"`
	OwnerSessionID  string `json:"ownerSessionId,omitempty"`
	OwnerResidentID string `json:"ownerResidentId,omitempty"`
	Priority        string `json:"priority,omitempty"`
	MaxSessions     *int   `json:"maxSessions,omitempty"`
	ParentCaseID    string `json:"parentCaseId,omitempty"`
}

type WorkManage struct {
	OwnerResidentID string `json:"ownerResidentId,omitempty"`
	Action          string `json:"action"`
	ExpectedVersion int64  `json:"expectedVersion"`
	Priority        string `json:"priority,omitempty"`
	MaxSessions     *int   `json:"maxSessions,omitempty"`
	SessionID       string `json:"sessionId,omitempty"`
	Reason          string `json:"reason,omitempty"`
}

type WorkReviewer struct {
	Key       string `json:"key"`
	SessionID string `json:"sessionId"`
}

type WorkTaskCreate struct {
	Title             string         `json:"title"`
	Acceptance        string         `json:"acceptance,omitempty"`
	AssigneeSessionID string         `json:"assigneeSessionId,omitempty"`
	Reviewers         []WorkReviewer `json:"reviewers,omitempty"`
	DependsOn         []string       `json:"dependsOn,omitempty"`
}

type WorkTaskManage struct {
	Action          string `json:"action"`
	ExpectedVersion int64  `json:"expectedVersion"`
	SessionID       string `json:"sessionId,omitempty"`
	Reason          string `json:"reason,omitempty"`
}

type WorkSubmit struct {
	ExpectedVersion int64    `json:"expectedVersion"`
	ArtifactRef     string   `json:"artifactRef"`
	Summary         string   `json:"summary"`
	Resolves        []string `json:"resolves,omitempty"`
}

type WorkFinding struct {
	Title      string `json:"title"`
	Acceptance string `json:"acceptance,omitempty"`
	TaskID     string `json:"taskId,omitempty"`
}

type WorkDecide struct {
	Decision      string        `json:"decision"`
	SubmissionID  string        `json:"submissionId"`
	AssignmentRev int64         `json:"assignmentRev"`
	Summary       string        `json:"summary"`
	Findings      []WorkFinding `json:"findings,omitempty"`
}

type WorkReassign struct {
	SessionID     string `json:"sessionId"`
	AssignmentRev int64  `json:"assignmentRev"`
	Reason        string `json:"reason"`
}

type BoardCase struct {
	CreatorID       string    `json:"creatorId"`
	ID              string    `json:"id"`
	ProjectID       string    `json:"projectId"`
	Title           string    `json:"title"`
	Objective       string    `json:"objective"`
	Priority        string    `json:"priority"`
	MaxSessions     int       `json:"maxSessions"`
	Status          string    `json:"status"`
	Version         int64     `json:"version"`
	OwnerSessionID  string    `json:"ownerSessionId,omitempty"`
	OwnerResidentID string    `json:"ownerResidentId,omitempty"`
	SourceSessionID string    `json:"sourceSessionId,omitempty"`
	WorkspaceID     string    `json:"workspaceId,omitempty"`
	ParentCaseID    string    `json:"parentCaseId,omitempty"`
	SessionIDs      []string  `json:"sessionIds"`
	TaskCount       int       `json:"taskCount"`
	DoneCount       int       `json:"doneCount"`
	MainTaskCount   int       `json:"mainTaskCount"`
	MainDoneCount   int       `json:"mainDoneCount"`
	FixedCount      int       `json:"fixedCount"`
	Running         int       `json:"running"`
	Queued          int       `json:"queued"`
	QueueReason     string    `json:"queueReason,omitempty"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

type BoardSession struct {
	SessionID string `json:"sessionId"`
}

type BoardTask struct {
	ID                  string         `json:"id"`
	Title               string         `json:"title"`
	Acceptance          string         `json:"acceptance,omitempty"`
	AssigneeSessionID   string         `json:"assigneeSessionId,omitempty"`
	Version             int64          `json:"version"`
	State               string         `json:"state"`
	DependsOn           []string       `json:"dependsOn,omitempty"`
	CurrentSubmissionID string         `json:"currentSubmissionId,omitempty"`
	OriginReviewID      string         `json:"originReviewId,omitempty"`
	Reviewers           []WorkReviewer `json:"reviewers,omitempty"`
	CreatedAt           time.Time      `json:"createdAt,omitzero" db:"-"`
	UpdatedAt           time.Time      `json:"updatedAt,omitzero" db:"-"`
}

type BoardSubmission struct {
	ID          string    `json:"id"`
	TaskID      string    `json:"taskId"`
	Revision    int       `json:"revision"`
	ArtifactRef string    `json:"artifactRef"`
	Summary     string    `json:"summary"`
	SubmittedBy string    `json:"submittedBy"`
	Resolves    []string  `json:"resolves,omitempty"`
	CreatedAt   time.Time `json:"createdAt,omitzero" db:"-"`
}

type BoardReview struct {
	ID                string    `json:"id"`
	TaskID            string    `json:"taskId"`
	SubmissionID      string    `json:"submissionId"`
	Key               string    `json:"key"`
	OriginalSessionID string    `json:"originalSessionId"`
	AssignedSessionID string    `json:"assignedSessionId"`
	AssignmentRev     int64     `json:"assignmentRev"`
	Status            string    `json:"status"`
	Summary           string    `json:"summary,omitempty"`
	UpdatedAt         time.Time `json:"updatedAt,omitzero" db:"-"`
}

type BoardDetail struct {
	Partial            bool              `json:"partial,omitempty"`
	Next               string            `json:"next,omitempty"`
	ParentTaskID       string            `json:"parentTaskId,omitempty"`
	Findings           []BoardTask       `json:"findings,omitempty"`
	SummariesShortened bool              `json:"summariesShortened,omitempty"`
	Case               BoardCase         `json:"case"`
	Sessions           []BoardSession    `json:"sessions"`
	Tasks              []BoardTask       `json:"tasks"`
	Submissions        []BoardSubmission `json:"submissions"`
	Reviews            []BoardReview     `json:"reviews"`
}
