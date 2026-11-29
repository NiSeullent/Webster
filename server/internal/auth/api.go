// Package auth owns credentials and sessions (tables credentials, sessions; server-modules.md §2.3, ADR-0304):
// registration, login with brute-force throttling, opaque `wst_` tokens stored as SHA-256, bearer and cookie
// authentication with sliding expiry, session management and password changes.
package auth

import (
	"context"

	"webster/server/internal/platform/types"
	"webster/server/internal/users"
)

// Authenticator is used by httpx.Authenticate and by privacy (re-authentication before deletion).
type Authenticator interface {
	// Authenticate resolves a bearer token or cookie to a Viewer (anonymous Viewer when no credential is present).
	Authenticate(ctx context.Context, token string) (types.Viewer, error)
	RevokeAllSessions(ctx context.Context, userID types.UserID, reason string, exceptSessionID string) (int, error)
	VerifyPassword(ctx context.Context, userID types.UserID, password string) error // used by privacy (deletion)
}

// Accounts creates accounts and sessions outside HTTP (seeding, `webster admin`, the test kit).
type Accounts interface {
	// CreateAccount registers a user with a password (same transaction as the register operation, no session).
	CreateAccount(ctx context.Context, in users.CreateUser, password string) (types.UserID, error)
	// IssueSession creates a session and returns its bearer token.
	IssueSession(ctx context.Context, userID types.UserID, clientKind string) (token string, sessionID string, err error)
	// SetPassword replaces the password (no current-password check).
	SetPassword(ctx context.Context, userID types.UserID, password string) error
}

// SessionListener is notified after sessions are revoked so live connections can be closed within 5 s
// (realtime.md RT-1.5). The realtime module (A06) provides it; without one nothing is notified.
type SessionListener interface {
	SessionsRevoked(ctx context.Context, userID types.UserID, sessionIDs []string, reason string)
}
