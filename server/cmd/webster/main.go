// Command webster is the WEBSTER server binary.
//
//	webster serve            HTTP API (+ outbox relay, consumers and scheduler unless disabled)
//	webster worker           outbox relay, consumers and scheduler only (no HTTP)
//	webster migrate up       apply pending migrations
//	webster migrate status   list migrations and their state
//	webster seed             create the demo/admin accounts (docs/ops/seed.md)
//	webster admin ...        create-admin | grant-role | suspend | unsuspend | set-password | reindex
//	webster jobs run <name>  run one scheduler job now
//	webster storage export|import <dir>   mirror the bucket to/from a directory (backups)
//	webster routes           print implemented / unimplemented operationIds
//	webster version
//
// Configuration comes from WEBSTER_* environment variables (docs/ops/configuration.md).
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sort"
	"strings"
	"syscall"
	"text/tabwriter"
	"time"

	"golang.org/x/sync/errgroup"

	"webster/server/internal/app"
	"webster/server/internal/auth"
	"webster/server/internal/kernel"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/config"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/logx"
	"webster/server/internal/seed"
	"webster/server/internal/users"
	"webster/server/migrations"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "webster:", err)
		os.Exit(1)
	}
}

func usage() error {
	return errors.New("usage: webster serve | worker | migrate up|status | seed | admin <cmd> | jobs run <name> | " +
		"storage export|import <dir> | routes | version")
}

func run(args []string) error {
	if len(args) == 0 {
		return usage()
	}
	if args[0] == "version" {
		fmt.Println(config.Version)
		return nil
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	log := logx.New(os.Stderr, cfg.LogFormat, cfg.LogLevel).With("ns", cfg.Namespace)
	slog.SetDefault(log)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	switch args[0] {
	case "migrate":
		return migrate(ctx, cfg, args[1:])
	case "storage":
		return storageCmd(ctx, cfg, args[1:])
	case "serve":
		return serve(ctx, cfg, log, true)
	case "worker":
		return serve(ctx, cfg, log, false)
	case "seed":
		return withApp(ctx, cfg, log, func(a *app.App) error {
			sc, err := seed.Run(ctx, a.Deps, a.Modules, cfg.SeedPassword, log)
			if err != nil {
				return err
			}
			// Let the relay publish the seed events once (consumers run elsewhere).
			_, _ = a.Deps.Bus.RelayOnce(ctx)
			fmt.Printf("seeded %d accounts (password documented in docs/ops/seed.md)\n", len(sc.Users))
			return nil
		})
	case "admin":
		return withApp(ctx, cfg, log, func(a *app.App) error { return adminCmd(ctx, a, args[1:]) })
	case "jobs":
		if len(args) != 3 || args[1] != "run" {
			return errors.New("usage: webster jobs run <name>")
		}
		return withApp(ctx, cfg, log, func(a *app.App) error {
			if err := a.Scheduler.RunJob(ctx, args[2]); err != nil {
				return err
			}
			_, _ = a.Deps.Bus.RelayOnce(ctx)
			return nil
		})
	case "routes":
		return withApp(ctx, cfg, log, func(a *app.App) error {
			impl, missing := a.RouteCoverage()
			var mods []string
			for m := range impl {
				mods = append(mods, m)
			}
			sort.Strings(mods)
			total := 0
			for _, m := range mods {
				fmt.Printf("%-12s %3d  %s\n", m, len(impl[m]), strings.Join(impl[m], " "))
				total += len(impl[m])
			}
			fmt.Printf("implemented %d, not implemented (501) %d\n", total, len(missing))
			return nil
		})
	}
	return usage()
}

func migrate(ctx context.Context, cfg *config.Config, args []string) error {
	if len(args) != 1 || (args[0] != "up" && args[0] != "status") {
		return errors.New("usage: webster migrate up|status")
	}
	d, err := db.Open(ctx, cfg.DatabaseURL, 2)
	if err != nil {
		return err
	}
	defer d.Close()
	if args[0] == "up" {
		applied, err := db.Migrate(ctx, d.Pool, migrations.FS)
		if err != nil {
			return err
		}
		if len(applied) == 0 {
			fmt.Println("database is up to date")
		}
		for _, v := range applied {
			fmt.Printf("applied %04d\n", v)
		}
		return nil
	}
	st, err := db.Status(ctx, d.Pool, migrations.FS)
	if err != nil {
		return err
	}
	tw := tabwriter.NewWriter(os.Stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "VERSION\tNAME\tSTATE\tAPPLIED AT")
	bad := false
	for _, s := range st {
		state := "pending"
		at := ""
		if s.Applied {
			state = "applied"
			at = s.AppliedAt.UTC().Format(time.RFC3339)
		}
		if s.ChecksumMismatch {
			state = "CHECKSUM MISMATCH"
			bad = true
		}
		fmt.Fprintf(tw, "%04d\t%s\t%s\t%s\n", s.Version, s.Name, state, at)
	}
	tw.Flush()
	if bad {
		return errors.New("an applied migration was modified")
	}
	return nil
}

func withApp(ctx context.Context, cfg *config.Config, log *slog.Logger, fn func(*app.App) error) error {
	a, err := app.New(ctx, app.Options{Config: cfg, Log: log})
	if err != nil {
		return err
	}
	defer a.Close()
	return fn(a)
}

func serve(ctx context.Context, cfg *config.Config, log *slog.Logger, withHTTP bool) error {
	a, err := app.New(ctx, app.Options{Config: cfg, Log: log})
	if err != nil {
		return err
	}
	defer a.Close()
	g, gctx := errgroup.WithContext(ctx)
	if withHTTP {
		srv := &http.Server{Addr: cfg.HTTPAddr, Handler: a.Handler, ReadHeaderTimeout: 10 * time.Second,
			ReadTimeout: 5 * time.Minute, WriteTimeout: 5 * time.Minute, IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 64 << 10}
		g.Go(func() error {
			log.Info("http listening", "addr", cfg.HTTPAddr, "version", config.Version)
			if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				return err
			}
			return nil
		})
		g.Go(func() error {
			<-gctx.Done()
			sctx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
			defer cancel()
			return srv.Shutdown(sctx)
		})
	}
	if cfg.RunWorkers || !withHTTP {
		g.Go(func() error { return a.RunWorkers(gctx) })
	}
	if cfg.RunScheduler || !withHTTP {
		g.Go(func() error { return a.RunScheduler(gctx) })
	}
	err = g.Wait()
	log.Info("shutdown complete")
	return err
}

func adminCmd(ctx context.Context, a *app.App, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: webster admin create-admin|grant-role|suspend|unsuspend|set-password|reindex ...")
	}
	if args[0] == "reindex" {
		// Rebuild every Meilisearch index from Postgres (docs/ops/restore.md).
		return reindexAll(ctx, a, os.Stdout)
	}
	d := a.Deps
	reader, _ := kernel.MustLookup[users.Reader](d.Registry)
	writer, _ := kernel.MustLookup[users.Writer](d.Registry)
	accounts, _ := kernel.MustLookup[auth.Accounts](d.Registry)
	authn, _ := kernel.MustLookup[auth.Authenticator](d.Registry)
	roles, _ := kernel.MustLookup[moderation.RoleAdmin](d.Registry)
	fs := flag.NewFlagSet(args[0], flag.ContinueOnError)
	handle := fs.String("handle", "", "user handle")
	email := fs.String("email", "", "email (create-admin)")
	name := fs.String("name", "Administrator", "display name (create-admin)")
	password := fs.String("password", os.Getenv("WEBSTER_ADMIN_PASSWORD"), "password (or WEBSTER_ADMIN_PASSWORD)")
	role := fs.String("role", "moderator", "admin|moderator (grant-role)")
	until := fs.String("until", "", "RFC 3339 end of suspension (suspend; empty = indefinite)")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	if *handle == "" {
		return errors.New("-handle is required")
	}
	resolve := func() (string, error) {
		id, _, err := reader.ResolveHandle(ctx, *handle)
		if err != nil {
			return "", fmt.Errorf("no user with handle %q", *handle)
		}
		return id, nil
	}
	record := func(action, target string, md map[string]any) {
		_ = d.Audit.Record(ctx, nil, audit.Entry{Action: action, TargetType: "user", TargetID: target, Metadata: md})
	}
	switch args[0] {
	case "create-admin":
		if *email == "" || len(*password) < 12 {
			return errors.New("create-admin needs -email and a -password of at least 12 characters")
		}
		id, err := accounts.CreateAccount(ctx, users.CreateUser{Handle: *handle, Email: *email, DisplayName: *name}, *password)
		if err != nil {
			return err
		}
		if err := roles.GrantRole(ctx, "", id, "admin"); err != nil {
			return err
		}
		_, _ = d.Bus.RelayOnce(ctx)
		fmt.Println("created admin", id)
	case "grant-role":
		id, err := resolve()
		if err != nil {
			return err
		}
		if *role != "admin" && *role != "moderator" {
			return errors.New("-role must be admin or moderator")
		}
		if err := roles.GrantRole(ctx, "", id, *role); err != nil {
			return err
		}
		fmt.Println("granted", *role, "to", id)
	case "suspend", "unsuspend":
		id, err := resolve()
		if err != nil {
			return err
		}
		var u *time.Time
		if *until != "" {
			t, err := time.Parse(time.RFC3339, *until)
			if err != nil {
				return fmt.Errorf("-until: %w", err)
			}
			u = &t
		}
		st := users.StatusSuspended
		if args[0] == "unsuspend" {
			st, u = users.StatusActive, nil
		}
		if err := writer.SetStatus(ctx, nil, id, st, u, bus.SystemActor()); err != nil {
			return err
		}
		if st == users.StatusSuspended {
			n, err := authn.RevokeAllSessions(ctx, id, "admin", "")
			if err != nil {
				return err
			}
			fmt.Printf("revoked %d sessions\n", n)
		}
		record("moderation."+args[0]+"_user", id, map[string]any{"via": "cli"})
		_, _ = d.Bus.RelayOnce(ctx)
		fmt.Println(args[0]+"ed", id)
	case "set-password":
		id, err := resolve()
		if err != nil {
			return err
		}
		if len(*password) < 10 {
			return errors.New("-password must be at least 10 characters")
		}
		if err := accounts.SetPassword(ctx, id, *password); err != nil {
			return err
		}
		if _, err := authn.RevokeAllSessions(ctx, id, "password_changed", ""); err != nil {
			return err
		}
		record("auth.password_change", id, map[string]any{"via": "cli"})
		fmt.Println("password set; sessions revoked")
	default:
		return fmt.Errorf("unknown admin command %q", args[0])
	}
	return nil
}
