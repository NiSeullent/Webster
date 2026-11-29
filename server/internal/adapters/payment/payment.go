// Package payment is the payment-provider adapter boundary (brief §3, server-modules.md §2.18). The core and the
// business module depend only on Provider. Real providers (vendor SDKs) are added by A09 in sub-packages; this
// package ships `noop` (rejects), `log` (approves and logs, development only) and `fake` (deterministic, signed
// webhooks — used by tests and demos).
package payment

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
)

// Payment statuses (payments.status).
const (
	StatusPending        = "pending"
	StatusRequiresAction = "requires_action"
	StatusSucceeded      = "succeeded"
	StatusFailed         = "failed"
	StatusCancelled      = "cancelled"
	StatusRefunded       = "refunded"
)

// CreateInput describes a charge.
type CreateInput struct {
	PaymentID      string // pay_… (also the provider idempotency key)
	Amount         int64  // minor units
	Currency       string // ISO 4217
	Description    string
	BuyerID        string
	ReturnURL      string
	Metadata       map[string]string
	PaymentMethod  string // opaque client token from the provider's widget ("" = provider default)
}

// NextAction is the client step after CreatePayment (payments.next_action).
type NextAction struct {
	Type string `json:"type"` // redirect | none
	URL  string `json:"url,omitempty"`
}

// CreateResult is the provider's answer.
type CreateResult struct {
	ProviderRef string
	Status      string
	NextAction  NextAction
	FailureCode string
	// ProviderData is sanitised provider payload stored in payments.provider_data (no card data, no secrets).
	ProviderData map[string]any
}

// WebhookEvent is a verified provider notification.
type WebhookEvent struct {
	EventRef    string // provider event id (dedupe key, payment_webhook_events)
	ProviderRef string
	Status      string
	Amount      int64
	FailureCode string
}

// ErrSignature is returned by ParseWebhook for unverifiable requests.
var ErrSignature = errors.New("payment: webhook signature invalid")

// ErrNotSupported is returned by the noop provider.
var ErrNotSupported = errors.New("payment: no payment provider configured")

// Provider is implemented by every adapter.
type Provider interface {
	Name() string
	CreatePayment(ctx context.Context, in CreateInput) (CreateResult, error)
	ParseWebhook(ctx context.Context, header http.Header, body []byte) (WebhookEvent, error) // verifies the signature
	Refund(ctx context.Context, providerRef string, amount int64) error
}

// New returns the provider named by WEBSTER_PAYMENT_PROVIDER.
func New(name, webhookSecret string, log *slog.Logger) (Provider, error) {
	switch name {
	case "", "noop":
		return Noop{}, nil
	case "log":
		return &Log{log: log}, nil
	case "fake":
		return NewFake(webhookSecret), nil
	}
	return nil, fmt.Errorf("payment: unknown provider %q (available: noop, log, fake)", name)
}

// Noop rejects every payment (deployments without commerce).
type Noop struct{}

func (Noop) Name() string { return "noop" }
func (Noop) CreatePayment(context.Context, CreateInput) (CreateResult, error) {
	return CreateResult{}, ErrNotSupported
}
func (Noop) ParseWebhook(context.Context, http.Header, []byte) (WebhookEvent, error) {
	return WebhookEvent{}, ErrSignature
}
func (Noop) Refund(context.Context, string, int64) error { return ErrNotSupported }

// Log approves every payment immediately and logs it. Development only.
type Log struct{ log *slog.Logger }

func (l *Log) Name() string { return "log" }
func (l *Log) CreatePayment(ctx context.Context, in CreateInput) (CreateResult, error) {
	if l.log != nil {
		l.log.InfoContext(ctx, "payment (log adapter): approved", "payment_id", in.PaymentID, "amount", in.Amount,
			"currency", in.Currency)
	}
	return CreateResult{ProviderRef: "log_" + in.PaymentID, Status: StatusSucceeded, NextAction: NextAction{Type: "none"},
		ProviderData: map[string]any{"adapter": "log"}}, nil
}
func (l *Log) ParseWebhook(context.Context, http.Header, []byte) (WebhookEvent, error) {
	return WebhookEvent{}, ErrSignature
}
func (l *Log) Refund(ctx context.Context, ref string, amount int64) error {
	if l.log != nil {
		l.log.InfoContext(ctx, "payment (log adapter): refund", "provider_ref", ref, "amount", amount)
	}
	return nil
}

// Fake is a deterministic provider for tests and demos:
//   - PaymentMethod "decline" (or an amount ending in 99 minor units) fails with failure code "card_declined";
//   - PaymentMethod "3ds" returns requires_action with a redirect, completed later by a webhook;
//   - otherwise the payment succeeds.
//
// The provider reference is "fake_" + hex(sha256(payment id))[:24]. Webhooks are JSON
// {"id","provider_ref","status","amount","failure_code"} signed with HMAC-SHA256(secret, body) in hex in the header
// X-Fake-Signature.
type Fake struct{ secret []byte }

// NewFake returns the fake provider.
func NewFake(secret string) *Fake {
	if secret == "" {
		secret = "fake-webhook-secret"
	}
	return &Fake{secret: []byte(secret)}
}

func (f *Fake) Name() string { return "fake" }

// Ref returns the deterministic provider reference of a payment id.
func (f *Fake) Ref(paymentID string) string {
	s := sha256.Sum256([]byte(paymentID))
	return "fake_" + hex.EncodeToString(s[:12])
}

func (f *Fake) CreatePayment(_ context.Context, in CreateInput) (CreateResult, error) {
	if in.PaymentID == "" || in.Amount < 0 || len(in.Currency) != 3 {
		return CreateResult{}, fmt.Errorf("payment: invalid input")
	}
	ref := f.Ref(in.PaymentID)
	switch {
	case in.PaymentMethod == "decline" || in.Amount%100 == 99:
		return CreateResult{ProviderRef: ref, Status: StatusFailed, FailureCode: "card_declined",
			NextAction: NextAction{Type: "none"}, ProviderData: map[string]any{"adapter": "fake"}}, nil
	case in.PaymentMethod == "3ds":
		return CreateResult{ProviderRef: ref, Status: StatusRequiresAction,
			NextAction:   NextAction{Type: "redirect", URL: "https://fake-payments.invalid/3ds/" + ref},
			ProviderData: map[string]any{"adapter": "fake"}}, nil
	}
	return CreateResult{ProviderRef: ref, Status: StatusSucceeded, NextAction: NextAction{Type: "none"},
		ProviderData: map[string]any{"adapter": "fake"}}, nil
}

// Sign returns the X-Fake-Signature value for body (tests use it to forge valid webhooks).
func (f *Fake) Sign(body []byte) string {
	m := hmac.New(sha256.New, f.secret)
	m.Write(body)
	return hex.EncodeToString(m.Sum(nil))
}

func (f *Fake) ParseWebhook(_ context.Context, h http.Header, body []byte) (WebhookEvent, error) {
	sig := strings.TrimSpace(h.Get("X-Fake-Signature"))
	want := f.Sign(body)
	if sig == "" || !hmac.Equal([]byte(sig), []byte(want)) {
		return WebhookEvent{}, ErrSignature
	}
	var p struct {
		ID          string `json:"id"`
		ProviderRef string `json:"provider_ref"`
		Status      string `json:"status"`
		Amount      int64  `json:"amount"`
		FailureCode string `json:"failure_code"`
	}
	if err := json.Unmarshal(body, &p); err != nil || p.ID == "" || p.ProviderRef == "" {
		return WebhookEvent{}, fmt.Errorf("payment: malformed fake webhook")
	}
	switch p.Status {
	case StatusSucceeded, StatusFailed, StatusCancelled, StatusRefunded:
	default:
		return WebhookEvent{}, fmt.Errorf("payment: unknown status %q", p.Status)
	}
	return WebhookEvent{EventRef: p.ID, ProviderRef: p.ProviderRef, Status: p.Status, Amount: p.Amount,
		FailureCode: p.FailureCode}, nil
}

func (f *Fake) Refund(_ context.Context, ref string, amount int64) error {
	if !strings.HasPrefix(ref, "fake_") || amount < 0 {
		return fmt.Errorf("payment: unknown reference")
	}
	return nil
}
