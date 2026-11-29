// Package scheduler runs periodic jobs on exactly one instance: the holder of the Postgres advisory lock
// pg_try_advisory_lock(hashtext('<ns>:scheduler')) (realtime.md §13, ADR-0305 §4). Jobs that publish delayed work
// must enqueue events with deterministic ids so a leadership handover cannot double-publish.
package scheduler

import (
	"context"
	"fmt"
	"log/slog"
	"runtime/debug"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"webster/server/internal/platform/db"
)

// Job is a periodic task.
type Job struct {
	Name    string
	Every   time.Duration
	Timeout time.Duration // default: Every (max 10 min)
	Run     func(ctx context.Context) error
}

// Scheduler executes jobs while it holds the leader lock.
type Scheduler struct {
	db   *db.DB
	log  *slog.Logger
	ns   string
	mu   sync.Mutex
	jobs []Job
	last map[string]time.Time
}

// New returns a scheduler for namespace ns.
func New(d *db.DB, ns string, log *slog.Logger) *Scheduler {
	return &Scheduler{db: d, ns: ns, log: log, last: map[string]time.Time{}}
}

// Add registers jobs (before Run).
func (s *Scheduler) Add(jobs ...Job) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.jobs = append(s.jobs, jobs...)
}

// Jobs returns the registered jobs.
func (s *Scheduler) Jobs() []Job {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Job(nil), s.jobs...)
}

// RunJob executes one job by name immediately (ops tooling and tests), without the leader lock.
func (s *Scheduler) RunJob(ctx context.Context, name string) error {
	for _, j := range s.Jobs() {
		if j.Name == name {
			return s.exec(ctx, j)
		}
	}
	return fmt.Errorf("scheduler: unknown job %q", name)
}

func (s *Scheduler) exec(ctx context.Context, j Job) (err error) {
	to := j.Timeout
	if to == 0 {
		to = j.Every
		if to > 10*time.Minute || to == 0 {
			to = 10 * time.Minute
		}
	}
	jctx, cancel := context.WithTimeout(ctx, to)
	defer cancel()
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("panic: %v\n%s", p, debug.Stack())
		}
	}()
	return j.Run(jctx)
}

// Run blocks until ctx is done, acting as leader whenever it can acquire the lock.
func (s *Scheduler) Run(ctx context.Context) error {
	key := s.ns + ":scheduler"
	for ctx.Err() == nil {
		conn, err := s.db.Pool.Acquire(ctx)
		if err != nil {
			wait(ctx, 5*time.Second)
			continue
		}
		var leader bool
		if err := conn.QueryRow(ctx, `SELECT pg_try_advisory_lock(hashtext($1))`, key).Scan(&leader); err != nil || !leader {
			conn.Release()
			wait(ctx, 5*time.Second)
			continue
		}
		s.log.InfoContext(ctx, "scheduler: leader", "namespace", s.ns)
		s.lead(ctx, conn)
		_, _ = conn.Exec(context.Background(), `SELECT pg_advisory_unlock(hashtext($1))`, key)
		conn.Release()
	}
	return nil
}

func (s *Scheduler) lead(ctx context.Context, conn *pgxpool.Conn) {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	hb := time.Now()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-t.C:
			if now.Sub(hb) > 15*time.Second {
				if err := conn.Ping(ctx); err != nil {
					s.log.WarnContext(ctx, "scheduler: lost leader connection", "err", err)
					return
				}
				hb = now
			}
			for _, j := range s.Jobs() {
				if last, ok := s.last[j.Name]; ok && now.Sub(last) < j.Every {
					continue
				}
				s.last[j.Name] = now
				start := time.Now()
				if err := s.exec(ctx, j); err != nil && ctx.Err() == nil {
					s.log.ErrorContext(ctx, "scheduler: job failed", "job", j.Name, "err", err)
				} else {
					s.log.DebugContext(ctx, "scheduler: job done", "job", j.Name, "dur", time.Since(start))
				}
			}
		}
	}
}

func wait(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}
