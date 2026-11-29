package business

import (
	"context"
	"net/http"
	"regexp"
	"sort"
	"time"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
)

var (
	hhmm    = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$`)
	isoDate = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}$`)
	weekday = map[string]time.Weekday{"sun": time.Sunday, "mon": time.Monday, "tue": time.Tuesday, "wed": time.Wednesday,
		"thu": time.Thursday, "fri": time.Friday, "sat": time.Saturday}
)

// MaxSlots caps one availability answer.
const MaxSlots = 2000

type interval struct{ start, end int } // minutes after midnight

type rules struct {
	days   map[time.Weekday][]interval
	closed map[string]bool // YYYY-MM-DD
}

func minutes(s string) int {
	return int(s[0]-'0')*600 + int(s[1]-'0')*60 + int(s[3]-'0')*10 + int(s[4]-'0')
}

// parseRules validates services.availability: {"mon":[{"start":"10:00","end":"17:00"}],…,"exceptions":[{"date",
// "closed":true}]}.
func parseRules(av map[string]any) (rules, error) {
	r := rules{days: map[time.Weekday][]interval{}, closed: map[string]bool{}}
	for k, raw := range av {
		if k == "exceptions" {
			list, ok := raw.([]any)
			if !ok {
				return r, httpx.ErrInvalidField("/availability/exceptions", "type", "Expected a list.")
			}
			for i, it := range list {
				e, _ := it.(map[string]any)
				d, _ := e["date"].(string)
				if !isoDate.MatchString(d) {
					return r, httpx.ErrInvalidField("/availability/exceptions/"+itoa(i)+"/date", "format", "Expected YYYY-MM-DD.")
				}
				if c, _ := e["closed"].(bool); c {
					r.closed[d] = true
				}
			}
			continue
		}
		wd, ok := weekday[k]
		if !ok {
			return r, httpx.ErrInvalidField("/availability/"+k, "enum", "Use mon…sun and exceptions.")
		}
		list, ok := raw.([]any)
		if !ok || len(list) > 8 {
			return r, httpx.ErrInvalidField("/availability/"+k, "type", "Expected up to 8 intervals.")
		}
		for i, it := range list {
			iv, _ := it.(map[string]any)
			s, _ := iv["start"].(string)
			e, _ := iv["end"].(string)
			if !hhmm.MatchString(s) || !hhmm.MatchString(e) || minutes(s) >= minutes(e) {
				return r, httpx.ErrInvalidField("/availability/"+k+"/"+itoa(i), "format", "Expected {start, end} as HH:MM with start < end.")
			}
			r.days[wd] = append(r.days[wd], interval{minutes(s), minutes(e)})
		}
	}
	return r, nil
}

type slot struct {
	Start     time.Time `json:"start"`
	End       time.Time `json:"end"`
	Remaining int       `json:"remaining"`
}

// slots lists the bookable slots of s in [from, to) (business time zone), after now, with the remaining capacity
// (capacity minus confirmed bookings starting at that slot).
func (m *Module) slots(ctx context.Context, s Service, tz string, from, to time.Time) ([]slot, error) {
	r, err := parseRules(s.Availability)
	if err != nil {
		return nil, err
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		loc = time.UTC
	}
	now := m.d.Clock.Now()
	var out []slot
	day := time.Date(from.In(loc).Year(), from.In(loc).Month(), from.In(loc).Day(), 0, 0, 0, 0, loc)
	for ; day.Before(to) && len(out) < MaxSlots; day = day.AddDate(0, 0, 1) {
		if r.closed[day.Format("2006-01-02")] {
			continue
		}
		for _, iv := range r.days[day.Weekday()] {
			for st := iv.start; st+s.DurationMinutes <= iv.end && len(out) < MaxSlots; st += s.DurationMinutes {
				start := day.Add(time.Duration(st) * time.Minute)
				if start.Before(from) || !start.Before(to) || !start.After(now) {
					continue
				}
				out = append(out, slot{Start: start.UTC(), End: start.Add(time.Duration(s.DurationMinutes) * time.Minute).UTC(), Remaining: s.Capacity})
			}
		}
	}
	if len(out) == 0 {
		return []slot{}, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT slot_start, count(*) FROM booking_requests WHERE service_id = $1
		AND status = 'confirmed' AND slot_start >= $2 AND slot_start < $3 GROUP BY slot_start`, s.ID, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	taken := map[int64]int{}
	for rows.Next() {
		var t time.Time
		var n int
		if err := rows.Scan(&t, &n); err != nil {
			return nil, err
		}
		taken[t.Unix()] = n
	}
	for i := range out {
		out[i].Remaining = max(0, s.Capacity-taken[out[i].Start.Unix()])
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Start.Before(out[j].Start) })
	return out, rows.Err()
}

func (m *Module) getServiceAvailability(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	s, b, err := m.visibleService(ctx, v, httpx.PathParam(r, "serviceId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	from, err1 := time.Parse(time.RFC3339, r.URL.Query().Get("from"))
	to, err2 := time.Parse(time.RFC3339, r.URL.Query().Get("to"))
	if err1 != nil || err2 != nil {
		httpx.WriteError(w, r, httpx.ErrInvalidField("query.from", "format", "from and to must be RFC 3339 timestamps."))
		return
	}
	if !to.After(from) || to.Sub(from) > 31*24*time.Hour {
		httpx.WriteError(w, r, httpx.ErrInvalidField("query.to", "range", "to must be after from and at most 31 days later."))
		return
	}
	list, err := m.slots(ctx, s, b.Timezone, from, to)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"service_id": s.ID, "timezone": b.Timezone, "items": list})
}

// slotAvailable checks a requested slot against the service's availability and confirmed bookings.
func (m *Module) slotAvailable(ctx context.Context, s Service, tz string, start time.Time) (bool, error) {
	list, err := m.slots(ctx, s, tz, start, start.Add(time.Minute))
	if err != nil {
		return false, err
	}
	for _, x := range list {
		if x.Start.Equal(start.UTC()) {
			return x.Remaining > 0, nil
		}
	}
	return false, nil
}

var _ = types.Viewer{}
