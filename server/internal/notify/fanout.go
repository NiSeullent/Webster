package notify

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/adapters/mail"
	"webster/server/internal/adapters/push"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

var kinds = setOf("follow", "friend_request", "friend_accept", "comment", "comment_reply", "mention", "reaction",
	"guestbook_entry", "guestbook_reply", "message_request", "story_reply", "form_submission", "inquiry",
	"booking_request", "booking_update", "order_placed", "order_update", "listing_acquired", "listing_review",
	"report_update", "moderation", "system", "site_published")

var categories = setOf("social", "engagement", "guestbook", "messages", "commerce", "marketplace", "system")

var subjectTypes = setOf("user", "site", "page", "story", "comment", "guestbook_entry", "conversation",
	"form_submission", "inquiry", "booking", "order", "listing", "review", "report")

func setOf(xs ...string) map[string]bool {
	m := make(map[string]bool, len(xs))
	for _, x := range xs {
		m[x] = true
	}
	return m
}

// createdNote is a notification inserted or aggregated by a fan-out (push happens after commit).
type createdNote struct {
	id, recipient, kind, category string
	actor                         *string
	data                          map[string]any
}

// ---------------------------------------------------------------------------------------------------------------
// notify-fanout
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) onFanout(ctx context.Context, ev bus.Event) error {
	var j FanoutJob
	if err := ev.Decode(&j); err != nil {
		return err
	}
	if !kinds[j.Kind] || !categories[j.Category] {
		return bus.Permanent(fmt.Errorf("notify.fanout %s: unknown kind %q / category %q", ev.ID, j.Kind, j.Category))
	}
	if j.SourceEventID == "" || !ids.Valid(j.SourceEventID, ids.Event) {
		j.SourceEventID = ev.ID
	}
	if j.Subject != nil && (!subjectTypes[j.Subject.Type] || len(j.Subject.ID) > 40) {
		j.Subject = nil
	}
	if j.Data == nil {
		j.Data = map[string]any{}
	}
	if j.SiteID != nil {
		if _, ok, err := m.sites.SiteRef(ctx, *j.SiteID); err != nil {
			return bus.Retry(err, 5*time.Second)
		} else if !ok {
			j.SiteID = nil
		}
	}
	// Per-recipient filters are read outside the transaction (policy sources use their own connections).
	var recips []string
	seen := map[string]bool{}
	for _, rid := range j.RecipientIDs {
		if seen[rid] || !ids.Valid(rid, ids.User) {
			continue
		}
		seen[rid] = true
		if j.ActorID != nil && *j.ActorID == rid {
			continue // never notify the actor themself
		}
		ok, err := m.admits(ctx, rid, j)
		if err != nil {
			return bus.Retry(err, 5*time.Second)
		}
		if ok {
			recips = append(recips, rid)
		}
	}
	var created []createdNote
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		created = created[:0]
		return bus.Once(ctx, tx, "notify-fanout", ev.ID, func() error {
			for _, rid := range recips {
				n, ok, err := m.upsert(ctx, tx, rid, j)
				if err != nil {
					return err
				}
				if ok {
					created = append(created, n)
				}
			}
			return nil
		})
	})
	if err != nil {
		return bus.Retry(err, 5*time.Second)
	}
	for _, n := range created {
		m.pushNotification(ctx, n)
	}
	return nil
}

// admits applies blocks, mutes (D-5.8), account status and the in-app category switch.
func (m *Module) admits(ctx context.Context, recipient string, j FanoutJob) (bool, error) {
	st, err := m.users.Status(ctx, recipient)
	if err != nil || st == "" || st == "deactivated" || st == "pending_deletion" {
		return false, err
	}
	if j.ActorID != nil {
		rel, err := m.d.Policy.Relation(ctx, recipient, *j.ActorID)
		if err != nil {
			return false, err
		}
		if rel.Blocked() || rel.MuteSites || rel.MuteStories {
			return false, nil
		}
	}
	inApp, _, err := m.channel(ctx, recipient, j.Category)
	return inApp, err
}

// channel returns the (in_app, push) switches of a category (absent row = defaults).
func (m *Module) channel(ctx context.Context, userID, category string) (bool, bool, error) {
	inApp, pushOn := true, true
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT in_app, push FROM notification_category_settings WHERE user_id = $1 AND category = $2`,
		userID, category).Scan(&inApp, &pushOn)
	if db.IsNoRows(err) {
		return true, true, nil
	}
	return inApp, pushOn, err
}

// upsert inserts the notification or aggregates it into the unread row of the same group (data-model.md §4.6).
func (m *Module) upsert(ctx context.Context, tx pgx.Tx, rid string, j FanoutJob) (createdNote, bool, error) {
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM notifications WHERE recipient_id = $1 AND event_id = $2)`,
		rid, j.SourceEventID).Scan(&exists); err != nil {
		return createdNote{}, false, err
	}
	if exists {
		return createdNote{}, false, nil
	}
	data, _ := json.Marshal(j.Data)
	var st, sid *string
	if j.Subject != nil {
		st, sid = &j.Subject.Type, &j.Subject.ID
	}
	note := createdNote{recipient: rid, kind: j.Kind, category: j.Category, actor: j.ActorID, data: j.Data}
	aggregated := false
	for attempt := 0; attempt < 2; attempt++ {
		if j.GroupKey != nil {
			// Same actor again (toggle, repeat) does not inflate the count.
			err := tx.QueryRow(ctx, `UPDATE notifications SET
					actor_count = actor_count + CASE WHEN actor_id IS NOT DISTINCT FROM $3 THEN 0 ELSE 1 END,
					actor_id = $3, data = $4, event_id = $5, subject_type = $6, subject_id = $7, seen_at = NULL,
					updated_at = now()
				WHERE recipient_id = $1 AND group_key = $2 AND read_at IS NULL RETURNING id`,
				rid, *j.GroupKey, j.ActorID, data, j.SourceEventID, st, sid).Scan(&note.id)
			if err == nil {
				aggregated = true
				break
			}
			if !db.IsNoRows(err) {
				return note, false, err
			}
		}
		id := ids.New(ids.Notification)
		tag, err := tx.Exec(ctx, `INSERT INTO notifications (id, recipient_id, kind, category, actor_id, subject_type,
			subject_id, site_id, data, group_key, event_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
			ON CONFLICT DO NOTHING`, id, rid, j.Kind, j.Category, j.ActorID, st, sid, j.SiteID, data, j.GroupKey, j.SourceEventID)
		if err != nil {
			return note, false, err
		}
		if tag.RowsAffected() == 1 {
			note.id = id
			break
		}
		if j.GroupKey == nil {
			return note, false, nil // raced with the same event
		}
	}
	if note.id == "" {
		return note, false, nil
	}
	_, err := m.d.Bus.Enqueue(ctx, tx, "webster.notify.created", actorOf(j.ActorID), map[string]any{
		"notification_id": note.id, "recipient_id": rid, "kind": j.Kind, "category": j.Category, "aggregated": aggregated})
	return note, err == nil, err
}

// ---------------------------------------------------------------------------------------------------------------
// Push
// ---------------------------------------------------------------------------------------------------------------

type pushSettings struct {
	enabled    bool
	quietStart string // HH:MM or ""
	quietEnd   string
}

func (m *Module) pushSettings(ctx context.Context, userID string) (pushSettings, error) {
	s := pushSettings{enabled: true}
	var qs, qe *string
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT push_enabled, to_char(quiet_hours_start, 'HH24:MI'), to_char(quiet_hours_end, 'HH24:MI')
		FROM notification_settings WHERE user_id = $1`, userID).Scan(&s.enabled, &qs, &qe)
	if db.IsNoRows(err) {
		return s, nil
	}
	if qs != nil && qe != nil {
		s.quietStart, s.quietEnd = *qs, *qe
	}
	return s, err
}

func hm(s string) int {
	var h, mm int
	_, _ = fmt.Sscanf(s, "%d:%d", &h, &mm)
	return h*60 + mm
}

// quietUntil returns the end of the current quiet period in the user's timezone (zero when not quiet).
func quietUntil(now time.Time, tz string, s pushSettings) time.Time {
	if s.quietStart == "" || s.quietStart == s.quietEnd {
		return time.Time{}
	}
	loc, err := time.LoadLocation(tz)
	if err != nil || tz == "" {
		loc = time.UTC
	}
	l := now.In(loc)
	cur := l.Hour()*60 + l.Minute()
	start, end := hm(s.quietStart), hm(s.quietEnd)
	inQuiet := (start < end && cur >= start && cur < end) || (start > end && (cur >= start || cur < end))
	if !inQuiet {
		return time.Time{}
	}
	day := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, loc)
	until := day.Add(time.Duration(end) * time.Minute)
	if !until.After(l) {
		until = until.Add(24 * time.Hour)
	}
	return until.UTC()
}

var pushTitles = map[string]string{
	"follow": "새 팔로워 / New follower", "friend_request": "친구 요청 / Friend request", "friend_accept": "친구 수락 / Friend request accepted",
	"comment": "새 댓글 / New comment", "comment_reply": "새 답글 / New reply", "mention": "멘션 / You were mentioned",
	"reaction": "새 반응 / New reaction", "guestbook_entry": "방명록 / New guestbook entry", "guestbook_reply": "방명록 답글 / Guestbook reply",
	"site_published": "새 사이트 / New site", "moderation": "운영 알림 / Moderation update", "report_update": "신고 결과 / Report update",
}

// pushNotification sends a created notification through the push adapter (never private content; collapse id =
// notification id), or defers it during quiet hours. message_request notifications are never pushed (§4.7).
func (m *Module) pushNotification(ctx context.Context, n createdNote) {
	if n.kind == "message_request" {
		return
	}
	m.emailNotification(ctx, n)
	_, pushOn, err := m.channel(ctx, n.recipient, n.category)
	if err != nil || !pushOn {
		return
	}
	s, err := m.pushSettings(ctx, n.recipient)
	if err != nil || !s.enabled {
		return
	}
	u, err := m.users.Get(ctx, n.recipient)
	if err != nil {
		return
	}
	if until := quietUntil(time.Now(), u.Timezone, s); !until.IsZero() {
		_, _ = m.d.DB.Pool.Exec(ctx, `UPDATE notifications SET push_deferred_until = $2 WHERE id = $1`, n.id, until)
		return
	}
	m.sendPush(ctx, n)
}

// emailNotification mails a created notification when the user turned e-mail on (globally and for the category)
// and has a verified address. Like push it carries only the kind and the actor's name, never private content.
// Quiet hours defer pushes only.
func (m *Module) emailNotification(ctx context.Context, n createdNote) {
	if _, ok := m.mail.(mail.Noop); ok {
		return
	}
	var global, cat bool
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT coalesce((SELECT email_enabled FROM notification_settings WHERE user_id = $1), false),
		coalesce((SELECT email FROM notification_category_settings WHERE user_id = $1 AND category = $2), false)`,
		n.recipient, n.category).Scan(&global, &cat)
	if err != nil || !global || !cat {
		return
	}
	u, err := m.users.Get(ctx, n.recipient)
	if err != nil || !u.EmailVerified || u.Email == "" || u.Status != "active" {
		return
	}
	title := pushTitles[n.kind]
	if title == "" {
		title = "WEBSTER"
	}
	who := ""
	if n.actor != nil {
		if sums, err := m.users.Summaries(ctx, []string{*n.actor}); err == nil {
			who = sums[*n.actor].DisplayName
		}
	}
	text := title + "\n"
	if who != "" {
		text += who + "\n"
	}
	text += "\n" + m.d.Config.PublicURL + "/notifications\n\n" +
		"이메일 알림은 설정에서 끌 수 있습니다 / Turn e-mail notifications off in Settings: " +
		m.d.Config.PublicURL + "/settings/notifications\n"
	if err := m.mail.Send(ctx, mail.Message{To: u.Email, Subject: "WEBSTER · " + title, Text: text}); err != nil {
		m.log.WarnContext(ctx, "notification e-mail failed", "notification_id", n.id, "err", err)
	}
}

func (m *Module) sendPush(ctx context.Context, n createdNote) {
	title := pushTitles[n.kind]
	if title == "" {
		title = "WEBSTER"
	}
	body := ""
	if n.actor != nil {
		if sums, err := m.users.Summaries(ctx, []string{*n.actor}); err == nil {
			if s, ok := sums[*n.actor]; ok {
				body = s.DisplayName
			}
		}
	}
	if t, ok := n.data["title"].(string); ok && n.kind == "site_published" {
		body = strings.TrimSpace(body + " · " + t)
	}
	badge, _ := m.UnreadCount(ctx, n.recipient)
	m.deliver(ctx, n.recipient, push.Payload{Title: title, Body: body, CollapseID: n.id,
		DeepLink: "webster://notifications", Badge: &badge})
}

func (m *Module) deliver(ctx context.Context, userID string, p push.Payload) {
	devs, err := m.users.Devices(ctx, userID)
	if err != nil {
		return
	}
	for _, d := range devs {
		if d.Token == nil || *d.Token == "" {
			continue
		}
		dev := push.Device{ID: d.ID, UserID: d.UserID, Platform: d.Platform, Provider: d.Provider, Token: *d.Token}
		if d.Locale != nil {
			dev.Locale = *d.Locale
		}
		err := m.d.Push.Send(ctx, dev, p)
		switch {
		case err == nil, errors.Is(err, push.ErrNotExpoToken):
		case errors.Is(err, push.ErrInvalidToken):
			// The provider says the token is gone (app uninstalled): stop sending to it.
			if m.devices != nil {
				if err := m.devices.DisableDevice(ctx, d.ID); err != nil {
					m.log.WarnContext(ctx, "disable device", "device_id", d.ID, "err", err)
				}
			}
		default:
			m.log.WarnContext(ctx, "push failed", "device_id", d.ID, "err", err)
		}
	}
}

// deferredPush sends pushes deferred by quiet hours once they are due (unread notifications only).
func (m *Module) deferredPush(ctx context.Context) error {
	rows, err := m.d.DB.Pool.Query(ctx, `UPDATE notifications SET push_deferred_until = NULL
		WHERE id IN (SELECT id FROM notifications WHERE push_deferred_until <= now() LIMIT 500)
		RETURNING id, recipient_id, kind, category, actor_id, data, read_at IS NULL`)
	if err != nil {
		return err
	}
	var due []createdNote
	for rows.Next() {
		var n createdNote
		var data []byte
		var unread bool
		if err := rows.Scan(&n.id, &n.recipient, &n.kind, &n.category, &n.actor, &data, &unread); err != nil {
			rows.Close()
			return err
		}
		_ = json.Unmarshal(data, &n.data)
		if unread {
			due = append(due, n)
		}
	}
	rows.Close()
	for _, n := range due {
		m.sendPush(ctx, n)
	}
	return rows.Err()
}

// onDMPush pushes "New message" (plus the sender's name) for new user messages to active, unmuted members
// (server-modules.md §2.13). No in-app notification is created for messages; quiet hours drop the push.
func (m *Module) onDMPush(ctx context.Context, ev bus.Event) error {
	if m.dm == nil {
		return nil
	}
	var in struct {
		MessageID      string  `json:"message_id"`
		ConversationID string  `json:"conversation_id"`
		SenderID       *string `json:"sender_id"`
	}
	if err := ev.Decode(&in); err != nil {
		return err
	}
	if in.SenderID == nil {
		return nil
	}
	sender, recips, err := m.dm.PushTargets(ctx, in.MessageID)
	if err != nil || sender == "" {
		return nil
	}
	name := ""
	if sums, err := m.users.Summaries(ctx, []string{sender}); err == nil {
		name = sums[sender].DisplayName
	}
	for _, rid := range recips {
		_, pushOn, err := m.channel(ctx, rid, "messages")
		if err != nil || !pushOn {
			continue
		}
		s, err := m.pushSettings(ctx, rid)
		if err != nil || !s.enabled {
			continue
		}
		if u, err := m.users.Get(ctx, rid); err != nil || !quietUntil(time.Now(), u.Timezone, s).IsZero() {
			continue
		}
		m.deliver(ctx, rid, push.Payload{Title: "새 메시지 / New message", Body: name, CollapseID: in.MessageID,
			DeepLink: "webster://messages/" + in.ConversationID})
	}
	return nil
}

// ---------------------------------------------------------------------------------------------------------------
// notify-sources: domain events → fan-out jobs
// ---------------------------------------------------------------------------------------------------------------

var sourceSubjects = []string{"webster.social.followed", "webster.social.friend_requested", "webster.social.friend_accepted",
	"webster.engage.commented", "webster.engage.reacted", "webster.guestbook.entry_created", "webster.guestbook.entry_replied",
	"webster.dm.message_requested", "webster.site.form_submitted", "webster.site.published", "webster.business.>",
	"webster.marketplace.acquired", "webster.marketplace.reviewed", "webster.moderation.action_applied"}

func strp(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func (m *Module) onSource(ctx context.Context, ev bus.Event) error {
	jobs, err := m.jobsFor(ctx, ev)
	if err != nil {
		return err
	}
	if len(jobs) == 0 {
		return nil
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		return bus.Once(ctx, tx, "notify-sources", ev.ID, func() error {
			for i, j := range jobs {
				if j.SourceEventID == "" {
					j.SourceEventID = ev.ID
				}
				if len(jobs) > 1 && i > 0 {
					// Distinct jobs of one event (e.g. reply + mention) get distinct, deterministic source ids so
					// (recipient, event_id) dedupe does not swallow them.
					j.SourceEventID = ids.Deterministic(ids.Event, ev.OccurredAt, ev.ID+":"+fmt.Sprint(i))
				}
				if err := m.Fanout(ctx, tx, j); err != nil {
					return err
				}
			}
			return nil
		})
	})
	if err != nil {
		return bus.Retry(err, 5*time.Second)
	}
	return nil
}

func actorID(ev bus.Event) *string {
	if ev.Actor.UserID != nil && *ev.Actor.UserID != "" {
		id := *ev.Actor.UserID
		return &id
	}
	return nil
}

// jobsFor maps one domain event to fan-out jobs (who gets notified, realtime.md §10 notify-sources).
func (m *Module) jobsFor(ctx context.Context, ev bus.Event) ([]FanoutJob, error) {
	var d map[string]any
	if err := ev.Decode(&d); err != nil {
		return nil, err
	}
	s := func(k string) string { v, _ := d[k].(string); return v }
	job := func(kind, cat, actor string, recips []string, subj *Subject, site, group string, data map[string]any) FanoutJob {
		if data == nil {
			data = map[string]any{}
		}
		return FanoutJob{Kind: kind, Category: cat, ActorID: strp(actor), RecipientIDs: recips, Subject: subj,
			SiteID: strp(site), GroupKey: strp(group), Data: data}
	}
	switch ev.Subject {
	case "webster.social.followed":
		return []FanoutJob{job("follow", "social", s("follower_id"), []string{s("followee_id")},
			&Subject{"user", s("follower_id")}, "", "follow", nil)}, nil
	case "webster.social.friend_requested":
		return []FanoutJob{job("friend_request", "social", s("from_user_id"), []string{s("to_user_id")},
			&Subject{"user", s("from_user_id")}, "", "", map[string]any{"request_id": s("request_id")})}, nil
	case "webster.social.friend_accepted":
		accepter := ""
		if a := actorID(ev); a != nil {
			accepter = *a
		}
		other := s("user_a")
		if other == accepter {
			other = s("user_b")
		}
		if accepter == "" {
			return nil, nil
		}
		return []FanoutJob{job("friend_accept", "social", accepter, []string{other}, &Subject{"user", accepter}, "", "", nil)}, nil
	case "webster.engage.commented":
		author, subj := s("author_id"), &Subject{"comment", s("comment_id")}
		tgt := s("target_type") + ":" + s("target_id")
		var jobs []FanoutJob
		done := map[string]bool{author: true}
		for _, rid := range []string{s("reply_to_user_id"), s("parent_author_id")} {
			if rid != "" && !done[rid] {
				done[rid] = true
				jobs = append(jobs, job("comment_reply", "engagement", author, []string{rid}, subj, s("site_id"), "", nil))
			}
		}
		var mentions []string
		if ms, ok := d["mention_ids"].([]any); ok {
			for _, x := range ms {
				if id, _ := x.(string); id != "" && !done[id] {
					done[id] = true
					mentions = append(mentions, id)
				}
			}
		}
		if len(mentions) > 0 {
			jobs = append(jobs, job("mention", "engagement", author, mentions, subj, s("site_id"), "", nil))
		}
		if o := s("site_owner_id"); o != "" && !done[o] {
			jobs = append(jobs, job("comment", "engagement", author, []string{o}, subj, s("site_id"), "comment:"+tgt, nil))
		}
		return jobs, nil
	case "webster.engage.reacted":
		if active, _ := d["active"].(bool); !active {
			return nil, nil
		}
		tt := s("target_type")
		if !subjectTypes[tt] {
			return nil, nil
		}
		return []FanoutJob{job("reaction", "engagement", s("user_id"), []string{s("owner_id")}, &Subject{tt, s("target_id")},
			s("site_id"), "reaction:"+tt+":"+s("target_id"), map[string]any{"reaction": s("kind")})}, nil
	case "webster.guestbook.entry_created":
		return []FanoutJob{job("guestbook_entry", "guestbook", s("author_id"), []string{s("owner_id")},
			&Subject{"guestbook_entry", s("entry_id")}, s("site_id"), "guestbook:"+s("guestbook_id"),
			map[string]any{"guestbook_id": s("guestbook_id"), "status": s("status"), "visibility": s("visibility")})}, nil
	case "webster.guestbook.entry_replied":
		return []FanoutJob{job("guestbook_reply", "guestbook", s("owner_id"), []string{s("author_id")},
			&Subject{"guestbook_entry", s("entry_id")}, "", "", map[string]any{"guestbook_id": s("guestbook_id")})}, nil
	case "webster.dm.message_requested":
		return []FanoutJob{job("message_request", "messages", s("from_user_id"), []string{s("to_user_id")},
			&Subject{"conversation", s("conversation_id")}, "", "", map[string]any{"request_id": s("request_id")})}, nil
	case "webster.site.form_submitted":
		return []FanoutJob{job("form_submission", "engagement", s("submitter_id"), []string{s("owner_id")},
			&Subject{"form_submission", s("submission_id")}, s("site_id"), "", map[string]any{"form_id": s("form_id")})}, nil
	case "webster.site.published":
		return m.publishJobs(ctx, d)
	case "webster.business.order_placed":
		return []FanoutJob{job("order_placed", "commerce", s("buyer_id"), []string{s("seller_id")}, &Subject{"order", s("order_id")}, "", "", nil)}, nil
	case "webster.business.order_updated":
		return []FanoutJob{job("order_update", "commerce", "", []string{s("buyer_id")}, &Subject{"order", s("order_id")}, "", "",
			map[string]any{"from": s("from"), "to": s("to")})}, nil
	case "webster.business.booking_requested":
		return []FanoutJob{job("booking_request", "commerce", s("user_id"), []string{s("seller_id")}, &Subject{"booking", s("booking_id")}, "", "",
			map[string]any{"status": s("status")})}, nil
	case "webster.business.booking_updated":
		return []FanoutJob{job("booking_update", "commerce", "", []string{s("user_id")}, &Subject{"booking", s("booking_id")}, "", "",
			map[string]any{"status": s("status")})}, nil
	case "webster.business.inquiry_created":
		return []FanoutJob{job("inquiry", "commerce", s("user_id"), []string{s("seller_id")}, &Subject{"inquiry", s("inquiry_id")}, "", "", nil)}, nil
	case "webster.marketplace.acquired":
		return []FanoutJob{job("listing_acquired", "marketplace", s("buyer_id"), []string{s("seller_id")},
			&Subject{"listing", s("listing_id")}, "", "", map[string]any{"status": s("status")})}, nil
	case "webster.marketplace.reviewed":
		rating := d["rating"]
		return []FanoutJob{job("listing_review", "marketplace", s("author_id"), []string{s("seller_id")},
			&Subject{"review", s("review_id")}, "", "", map[string]any{"listing_id": s("listing_id"), "rating": rating})}, nil
	case "webster.moderation.action_applied":
		// The moderation module enqueues its own notify.fanout job for the target owner (with the moderator's
		// user message and source_event_id = this event); mapping it here as well would only race with that job.
		return nil, nil
	}
	return nil, nil // business.payment_updated and future subjects: nobody to notify
}

// publishJobs notifies followers (and friends) who may list the site on their home surface (D-5.3: unlisted and
// private sites are never announced; mutes suppress it, D-5.8). Large audiences are chunked (EV-9.5).
func (m *Module) publishJobs(ctx context.Context, d map[string]any) ([]FanoutJob, error) {
	siteID, _ := d["site_id"].(string)
	owner, _ := d["owner_id"].(string)
	ref, ok, err := m.sites.SiteRef(ctx, siteID)
	if err != nil {
		return nil, bus.Retry(err, 5*time.Second)
	}
	if !ok || ref.State != "published" || ref.Kind == "story" || ref.Kind == "profile" {
		return nil, nil
	}
	if ref.Visibility != "public" && ref.Visibility != "followers" && ref.Visibility != "friends" {
		return nil, nil
	}
	title := ""
	if m.shares != nil {
		if t, ok, err := m.shares.ResolveShare(ctx, types.Viewer{UserID: owner}, "site", siteID); err == nil && ok {
			title = t.Title
			if r := []rune(title); len(r) > 140 {
				title = string(r[:140])
			}
		}
	}
	var jobs []FanoutJob
	after := ""
	var chunk []string
	flush := func() {
		if len(chunk) > 0 {
			jobs = append(jobs, FanoutJob{Kind: "site_published", Category: "social", ActorID: strp(owner),
				RecipientIDs: chunk, Subject: &Subject{"site", siteID}, SiteID: strp(siteID),
				Data: map[string]any{"title": title, "kind": ref.Kind}})
			chunk = nil
		}
	}
	for page := 0; page < 100; page++ {
		ids, err := m.followers.FollowerIDs(ctx, owner, after, 500)
		if err != nil {
			return nil, bus.Retry(err, 5*time.Second)
		}
		for _, f := range ids {
			after = f
			ok, err := m.d.Policy.CanListSite(ctx, types.Viewer{UserID: f}, ref, policy.SurfaceHome)
			if err != nil {
				return nil, bus.Retry(err, 5*time.Second)
			}
			if ok {
				chunk = append(chunk, f)
				if len(chunk) == 1000 {
					flush()
				}
			}
		}
		if len(ids) < 500 {
			break
		}
	}
	flush()
	return jobs, nil
}

// ---------------------------------------------------------------------------------------------------------------
// notify-activity: the actor's own log
// ---------------------------------------------------------------------------------------------------------------

var activitySubjects = []string{"webster.social.followed", "webster.engage.>", "webster.guestbook.entry_created",
	"webster.site.published", "webster.story.posted", "webster.marketplace.acquired", "webster.business.order_placed",
	"webster.business.booking_requested"}

type activity struct {
	actor, verb, objType, objID, site string
	data                              map[string]any
}

func (m *Module) onActivity(ctx context.Context, ev bus.Event) error {
	var d map[string]any
	if err := ev.Decode(&d); err != nil {
		return err
	}
	s := func(k string) string { v, _ := d[k].(string); return v }
	var a *activity
	switch ev.Subject {
	case "webster.social.followed":
		a = &activity{s("follower_id"), "followed", "user", s("followee_id"), "", nil}
	case "webster.engage.commented":
		a = &activity{s("author_id"), "commented", "comment", s("comment_id"), s("site_id"),
			map[string]any{"target_type": s("target_type"), "target_id": s("target_id")}}
	case "webster.engage.reacted":
		if active, _ := d["active"].(bool); active {
			a = &activity{s("user_id"), "reacted", s("target_type"), s("target_id"), s("site_id"), map[string]any{"reaction": s("kind")}}
		}
	case "webster.engage.bookmarked":
		if active, _ := d["active"].(bool); active {
			a = &activity{s("user_id"), "bookmarked", s("target_type"), s("target_id"), s("site_id"), nil}
		}
	case "webster.engage.collected":
		a = &activity{s("user_id"), "collected", "collection", s("collection_id"), s("site_id"),
			map[string]any{"target_type": s("target_type"), "target_id": s("target_id")}}
	case "webster.guestbook.entry_created":
		a = &activity{s("author_id"), "guestbook_signed", "guestbook_entry", s("entry_id"), s("site_id"),
			map[string]any{"guestbook_id": s("guestbook_id"), "owner_id": s("owner_id")}}
	case "webster.site.published":
		a = &activity{s("owner_id"), "site_published", "site", s("site_id"), s("site_id"), nil}
	case "webster.story.posted":
		a = &activity{s("owner_id"), "story_posted", "story", s("story_id"), s("site_id"), nil}
	case "webster.marketplace.acquired":
		a = &activity{s("buyer_id"), "listing_acquired", "listing", s("listing_id"), "", nil}
	case "webster.business.order_placed":
		a = &activity{s("buyer_id"), "ordered", "order", s("order_id"), "", nil}
	case "webster.business.booking_requested":
		a = &activity{s("user_id"), "booked", "booking", s("booking_id"), "", nil}
	}
	if a == nil || a.actor == "" || a.objID == "" || !activityObjects[a.objType] {
		return nil
	}
	if a.data == nil {
		a.data = map[string]any{}
	}
	var site *string
	if a.site != "" {
		if _, ok, err := m.sites.SiteRef(ctx, a.site); err != nil {
			return bus.Retry(err, 5*time.Second)
		} else if ok {
			site = &a.site
		}
	}
	if st, err := m.users.Status(ctx, a.actor); err != nil {
		return bus.Retry(err, 5*time.Second)
	} else if st == "" {
		return nil // account gone
	}
	data, _ := json.Marshal(a.data)
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		return bus.Once(ctx, tx, "notify-activity", ev.ID, func() error {
			_, err := tx.Exec(ctx, `INSERT INTO activities (actor_id, verb, object_type, object_id, site_id, data, created_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7)`, a.actor, a.verb, a.objType, a.objID, site, data, ev.OccurredAt)
			return err
		})
	})
	if err != nil {
		return bus.Retry(err, 5*time.Second)
	}
	return nil
}

var activityObjects = setOf("user", "site", "page", "story", "comment", "collection", "guestbook_entry", "share_link",
	"listing", "review", "order", "booking")
