// Package push is the push-notification adapter boundary (brief §3). The core depends only on Sender; vendor
// SDKs live behind it. This package ships `noop`, `log` and `expo` (HTTP sender for Expo's push service, which the
// Expo mobile app uses for both APNs and FCM; expo.go).
package push

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
)

// Device is the delivery target (from users.Reader.Devices).
type Device struct {
	ID       string
	UserID   string
	Platform string // ios | android | web
	Provider string // apns | fcm | webpush | noop
	Token    string
	Locale   string
}

// Payload never carries private content (server-modules.md §2.13).
type Payload struct {
	Title      string
	Body       string
	CollapseID string // notification id
	DeepLink   string
	Badge      *int
}

// ErrInvalidToken tells the caller to disable the device (provider reported an unregistered token).
var ErrInvalidToken = fmt.Errorf("push: invalid or unregistered token")

// Sender delivers one notification to one device.
type Sender interface {
	Name() string
	Send(ctx context.Context, d Device, p Payload) error
}

// New returns the sender named by WEBSTER_PUSH_PROVIDER: "noop", "log" (the defaults; nothing leaves the server)
// or "expo" (Expo's push service; WEBSTER_PUSH_EXPO_URL / WEBSTER_PUSH_EXPO_ACCESS_TOKEN, see ExpoConfigFromEnv).
func New(name string, log *slog.Logger) (Sender, error) {
	switch name {
	case "", "noop":
		return Noop{}, nil
	case "log":
		return &Log{log: log}, nil
	case "expo":
		return NewExpo(ExpoConfigFromEnv(), log), nil
	}
	return nil, fmt.Errorf("push: unknown provider %q (available: noop, log, expo)", name)
}

// Noop drops every notification.
type Noop struct{}

func (Noop) Name() string                                { return "noop" }
func (Noop) Send(context.Context, Device, Payload) error { return nil }

// Log writes notifications to the structured log (development) and keeps the last ones for tests.
type Log struct {
	log  *slog.Logger
	mu   sync.Mutex
	sent []Sent
}

// Sent is a recorded delivery.
type Sent struct {
	Device  Device
	Payload Payload
}

func (l *Log) Name() string { return "log" }

func (l *Log) Send(ctx context.Context, d Device, p Payload) error {
	if l.log != nil {
		l.log.InfoContext(ctx, "push (log adapter)", "device_id", d.ID, "provider", d.Provider, "title", p.Title,
			"collapse_id", p.CollapseID, "deep_link", p.DeepLink)
	}
	l.mu.Lock()
	l.sent = append(l.sent, Sent{Device: d, Payload: p})
	if len(l.sent) > 1000 {
		l.sent = l.sent[len(l.sent)-1000:]
	}
	l.mu.Unlock()
	return nil
}

// Sent returns a copy of the recorded deliveries.
func (l *Log) Sent() []Sent {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]Sent(nil), l.sent...)
}
