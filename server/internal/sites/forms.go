package sites

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/ratelimit"
	"webster/server/internal/platform/types"
)

// formSubmissionJSON is the OpenAPI FormSubmission.
type formSubmissionJSON struct {
	ID        string             `json:"id"`
	SiteID    string             `json:"site_id"`
	BuildID   *string            `json:"build_id"`
	FormID    string             `json:"form_id"`
	Submitter *types.UserSummary `json:"submitter"`
	Fields    json.RawMessage    `json:"fields"`
	CreatedAt time.Time          `json:"created_at"`
	ReadAt    *time.Time         `json:"read_at"`
}

// acceptsBuild reports whether a form may be submitted against buildID: the current publication's build, or the
// previous publication's for 10 minutes after a republish (data-model.md §4.3).
func (m *Module) acceptsBuild(ctx context.Context, s Site, buildID string) (bool, error) {
	if s.PublishedBuildID != "" && s.PublishedBuildID == buildID {
		return true, nil
	}
	if s.State != "published" {
		return false, nil
	}
	var ok bool
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM site_publications WHERE site_id = $1 AND build_id = $2
		AND status = 'superseded' AND ended_at > now() - make_interval(secs => $3))`,
		s.ID, buildID, PreviousBuildGrace.Seconds()).Scan(&ok)
	return ok, err
}

func (m *Module) submitForm(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		BuildID string          `json:"build_id"`
		Fields  json.RawMessage `json:"fields"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := checkFields(in.Fields); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	siteID, formID := httpx.PathParam(r, "siteId"), httpx.PathParam(r, "formId")
	s, err := m.Get(ctx, siteID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	d, err := m.d.Policy.CanViewSite(ctx, v, s.Ref())
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := d.Err(); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if s.State != "published" {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("not_published", "The site is not published."))
		return
	}
	// Rate class `form`: 10/min, 100/day per (user or IP, site).
	subj, anon := ratelimit.Subject(ctx, false)
	if _, err := m.d.Limiter.Check(ctx, "form", subj+":"+siteID, anon); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	ok, err := m.acceptsBuild(ctx, s, in.BuildID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !ok {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("not_supported", "build_id is not the site's published build.").
			WithDetail("build_id", in.BuildID))
		return
	}
	if has, err := m.HasForm(ctx, in.BuildID, formID); err != nil || !has {
		if err == nil {
			err = httpx.ErrUnprocessable("not_supported", "The published site declares no such form.").WithDetail("form_id", formID)
		}
		httpx.WriteError(w, r, err)
		return
	}
	id := ids.New(ids.FormSubmission)
	var submitter *string
	if !v.Anonymous() {
		submitter = &v.UserID
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO form_submissions (id, site_id, build_id, form_key, submitter_id, fields)
			VALUES ($1,$2,$3,$4,$5,$6)`, id, s.ID, in.BuildID, formID, submitter, []byte(in.Fields)); err != nil {
			return err
		}
		data := map[string]any{"site_id": s.ID, "owner_id": s.OwnerID, "submission_id": id, "form_id": formID}
		if submitter != nil {
			data["submitter_id"] = *submitter
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.site.form_submitted", bus.UserActor(v.UserID), data)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{"accepted": true, "submission_id": id})
}

var fieldNameRe = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`)

// checkFields re-validates FormSubmitRequest.fields (the contract validator does not enforce propertyNames): at most
// 50 fields named per the pattern, each a string of at most 5000 characters, a number or a boolean.
func checkFields(raw json.RawMessage) error {
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return httpx.ErrInvalidField("/fields", "type", "fields must be an object.")
	}
	if len(fields) > 50 {
		return httpx.ErrInvalidField("/fields", "maxProperties", "At most 50 fields.")
	}
	for k, v := range fields {
		if !fieldNameRe.MatchString(k) {
			return httpx.ErrInvalidField("/fields", "propertyNames", "Invalid field name.")
		}
		switch x := v.(type) {
		case string:
			if utf8.RuneCountInString(x) > 5000 {
				return httpx.ErrInvalidField("/fields/"+k, "maxLength", "At most 5000 characters.")
			}
		case float64, bool:
		default:
			return httpx.ErrInvalidField("/fields/"+k, "type", "A field is a string, a number or a boolean.")
		}
	}
	return nil
}

func scanSubmission(row pgx.Row) (formSubmissionJSON, *string, error) {
	var f formSubmissionJSON
	var sub *string
	var fields []byte
	err := row.Scan(&f.ID, &f.SiteID, &f.BuildID, &f.FormID, &sub, &fields, &f.CreatedAt, &f.ReadAt)
	f.Fields = fields
	f.CreatedAt = f.CreatedAt.UTC()
	f.ReadAt = utc(f.ReadAt)
	return f, sub, err
}

const submissionCols = `id, site_id, build_id, form_key, submitter_id, fields, created_at, read_at`

func (m *Module) listFormSubmissions(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	s, err := m.ownSite(ctx, v, httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	p, cur, err := pageCursor(r, "listFormSubmissions")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	q := r.URL.Query()
	args := []any{s.ID, p.Limit + 1, nullIfEmpty(q.Get("form_id"))}
	sql := `SELECT ` + submissionCols + ` FROM form_submissions WHERE site_id = $1 AND ($3::text IS NULL OR form_key = $3)`
	switch q.Get("unread") {
	case "true":
		sql += ` AND read_at IS NULL`
	case "false":
		sql += ` AND read_at IS NOT NULL`
	}
	if cur != nil {
		args = append(args, cur.T, cur.ID)
		sql += ` AND (created_at, id) < ($4, $5)`
	}
	sql += ` ORDER BY created_at DESC, id DESC LIMIT $2`
	rows, err := m.d.DB.Pool.Query(ctx, sql, args...)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var list []formSubmissionJSON
	var subs []*string
	for rows.Next() {
		f, sub, err := scanSubmission(rows)
		if err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list, subs = append(list, f), append(subs, sub)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list, subs = list[:p.Limit], subs[:p.Limit]
		l := list[len(list)-1]
		next = httpx.EncodeCursor("listFormSubmissions", timeCursor{T: l.CreatedAt, ID: l.ID})
	}
	var idList []string
	for _, sub := range subs {
		if sub != nil {
			idList = append(idList, *sub)
		}
	}
	sums := map[string]types.UserSummary{}
	if len(idList) > 0 {
		if sums, err = m.users.SummaryDTOs(ctx, idList, v); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	for i, sub := range subs {
		if sub != nil {
			if us, ok := sums[*sub]; ok {
				list[i].Submitter = &us
			}
		}
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(list, next))
}

func (m *Module) markFormSubmissionRead(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	s, err := m.ownSite(ctx, httpx.ViewerFrom(r), httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	tag, err := m.d.DB.Pool.Exec(ctx, `UPDATE form_submissions SET read_at = coalesce(read_at, now())
		WHERE id = $1 AND site_id = $2`, httpx.PathParam(r, "submissionId"), s.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	httpx.NoContent(w)
}

func (m *Module) submissionsForExport(ctx context.Context, siteID string) ([]formSubmissionJSON, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+submissionCols+` FROM form_submissions WHERE site_id = $1
		ORDER BY created_at, id`, siteID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []formSubmissionJSON
	for rows.Next() {
		f, _, err := scanSubmission(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}
