package sessions

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

type UsageQuery struct {
	ProjectID string    `json:"projectId"`
	CaseID    string    `json:"caseId,omitempty"`
	Since     time.Time `json:"since"`
	Until     time.Time `json:"until"`
	View      string    `json:"view"`
	Sort      string    `json:"sort"`
	Limit     int       `json:"limit"`
	Offset    int       `json:"offset"`
}

type UsageMetrics struct {
	SessionCount     int   `json:"sessionCount"`
	MeasuredSessions int   `json:"measuredSessions"`
	InputTokens      int64 `json:"inputTokens"`
	CachedTokens     int64 `json:"cachedTokens"`
	CacheWriteTokens int64 `json:"cacheWriteTokens"`
	OutputTokens     int64 `json:"outputTokens"`
	TotalTokens      int64 `json:"totalTokens"`
	UsageCount       int64 `json:"usageCount"`
	RunMs            int64 `json:"runMs"`
	ToolCalls        int64 `json:"toolCalls"`
	ToolFailures     int64 `json:"toolFailures"`
	FailedTurns      int64 `json:"failedTurns"`
}
type UsageRow struct {
	UsageMetrics
	ID             string `json:"id"`
	Label          string `json:"label"`
	ModelID        string `json:"modelId,omitempty"`
	CompletedCount *int   `json:"completedCount,omitempty"`
}
type UsageStats struct {
	Summary UsageMetrics `json:"summary"`
	Rows    []UsageRow   `json:"rows"`
	Total   int          `json:"total"`
}

// ReadUsage runs inside the authorized project snapshot. Only the caller's own
// sessions are visible, just as for runtime session reads. Completion counts
// come from the shared task board, even for Cases without any measured turns.
func ReadUsage(ctx context.Context, tx pgx.Tx, q UsageQuery, user string, now time.Time, completed map[string]int) (UsageStats, error) {
	out := UsageStats{Rows: []UsageRow{}}
	extra := []string{}
	if q.View == "days" {
		for day := q.Since.UTC().Truncate(24 * time.Hour); day.Before(q.Until); day = day.Add(24 * time.Hour) {
			extra = append(extra, day.Format(time.DateOnly))
		}
	} else if q.View == "cases" {
		for id := range completed {
			extra = append(extra, id)
		}
	}
	rows, err := tx.Query(ctx, usageQuerySQL, q.ProjectID, user, q.CaseID, q.Since, q.Until, now, q.View, q.Sort, extra, q.Limit, q.Offset)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var item UsageRow
		var summary bool
		if err := rows.Scan(&summary, &out.Total, &item.ID, &item.Label, &item.ModelID, &item.SessionCount, &item.MeasuredSessions,
			&item.InputTokens, &item.CachedTokens, &item.CacheWriteTokens, &item.OutputTokens, &item.TotalTokens, &item.UsageCount,
			&item.RunMs, &item.ToolCalls, &item.ToolFailures, &item.FailedTurns); err != nil {
			return out, err
		}
		if summary {
			out.Summary = item.UsageMetrics
			continue
		}
		if q.View == "cases" || q.View == "days" {
			n := completed[item.ID]
			item.CompletedCount = &n
		}
		out.Rows = append(out.Rows, item)
	}
	return out, rows.Err()
}

// Split spans at UTC midnight only for daily charts. The summary is computed
// before pagination, counting a session once even if it crosses several days.
const usageQuerySQL = `
WITH observations AS (
    SELECT u.*,greatest(observed_at,$4::timestamptz) AS t0,
       CASE WHEN kind='run' THEN least(coalesce(finished_at,$6::timestamptz),$5::timestamptz)
            ELSE observed_at END AS t1
    FROM aib_cp_session_usage u
    WHERE project_id=$1 AND owner_id=$2 AND ($3='' OR work_case_id=$3)
      AND observed_at<$5 AND
        (observed_at>=$4 OR (kind='run' AND (finished_at IS NULL OR finished_at>$4)))
), buckets AS (
    SELECT CASE $7::text WHEN 'sessions' THEN session_id WHEN 'cases' THEN work_case_id
                WHEN 'models' THEN model_id WHEN 'residents' THEN resident_id
                WHEN 'days' THEN to_char(day,'YYYY-MM-DD') ELSE '' END AS bucket,
           session_id,kind,model_id,input_tokens,cached_tokens,cache_write_tokens,output_tokens,
           CASE WHEN kind<>'run' THEN 0
                WHEN $7='days' THEN extract(epoch FROM (
                   least(t1,(day+interval '1 day') AT TIME ZONE 'UTC')-
                   greatest(t0,day AT TIME ZONE 'UTC')))
                ELSE extract(epoch FROM t1-t0) END AS seconds
    FROM observations
    CROSS JOIN LATERAL generate_series(
        date_trunc('day',t0 AT TIME ZONE 'UTC'),
        CASE WHEN $7='days' AND t1>t0 THEN (t1-interval '1 microsecond') AT TIME ZONE 'UTC'
             ELSE t0 AT TIME ZONE 'UTC' END,interval '1 day') AS g(day)
    WHERE t1>=t0
    UNION ALL SELECT unnest($9::text[]),null,null,null,0,0,0,0,0
), totals AS (
    SELECT grouping(bucket)=1 AS summary,coalesce(bucket,'') AS key,
        CASE WHEN $7='sessions' AND min(model_id)=max(model_id) THEN min(model_id) ELSE '' END AS model,
        count(distinct session_id) AS sessions,
        count(distinct session_id) FILTER (WHERE kind='tokens') AS measured,
        coalesce(sum(input_tokens),0)::bigint AS inp,coalesce(sum(cached_tokens),0)::bigint AS cached,
        coalesce(sum(cache_write_tokens),0)::bigint AS written,coalesce(sum(output_tokens),0)::bigint AS outp,
        count(*) FILTER (WHERE kind='tokens') AS samples,
        round(coalesce(sum(seconds),0)*1000)::bigint AS run_ms,
        count(*) FILTER (WHERE kind='tool') AS calls,
        count(*) FILTER (WHERE kind='tool_failed') AS tool_failures,
        count(*) FILTER (WHERE kind='turn_failed') AS failed
    FROM buckets GROUP BY GROUPING SETS ((),(bucket))
    HAVING grouping(bucket)=1 OR $7 NOT IN ('summary','tasks')
), numbered AS (
    SELECT *,count(*) OVER ()-1 AS total, row_number() OVER (ORDER BY summary DESC,
        CASE WHEN $7='days' THEN 0 WHEN $8='duration' THEN run_ms ELSE inp+cached+written+outp END DESC,key)-1 AS n
    FROM totals
), page AS (
    SELECT * FROM numbered WHERE summary OR (n>$11::int AND n<=$11::int+$10::int)
)
SELECT p.summary,p.total,p.key,
    CASE $7 WHEN 'cases' THEN coalesce(c.title,nullif(p.key,''),'未归属 Case')
            WHEN 'residents' THEN coalesce(nullif(a.record->>'name',''),nullif(p.key,''),'未绑定分身')
            WHEN 'sessions' THEN coalesce(nullif(s.meta#>>'{session,title}',''),p.key)
            WHEN 'models' THEN coalesce(nullif(p.key,''),'未上报模型')
            ELSE p.key END,
    p.model,p.sessions,p.measured,p.inp,p.cached,p.written,p.outp,p.inp+p.cached+p.written+p.outp,
    p.samples,p.run_ms,p.calls,p.tool_failures,p.failed
FROM page p
LEFT JOIN aib_work_cases c ON $7='cases' AND c.id=p.key AND c.project_id=$1
LEFT JOIN aib_cp_sessions s ON $7='sessions' AND s.id=p.key AND s.project_id=$1 AND s.owner_id=$2
LEFT JOIN aib_cp_resident_agents a ON $7='residents' AND a.id=p.key AND a.project_id=$1 AND a.owner_id=$2
ORDER BY p.n`
