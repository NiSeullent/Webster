// Package mail is the e-mail adapter boundary (brief §3: external providers only behind adapters). The core depends
// only on Sender. This package ships `noop` (the default), `log` and `smtp` (any SMTP relay: a self-hosted MTA,
// or a provider's SMTP endpoint). Configuration: WEBSTER_MAIL_* (docs/ops/configuration.md, FromEnv).
package mail

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	"mime"
	"net"
	"net/mail"
	"net/smtp"
	"os"
	"strings"
	"sync"
	"time"
)

// Message is one plain-text e-mail. Bodies never carry private content (message bodies, private site titles).
type Message struct {
	To      string
	Subject string
	Text    string
}

// Sender delivers one message.
type Sender interface {
	Name() string
	Send(ctx context.Context, m Message) error
}

// Config is the SMTP configuration.
type Config struct {
	Provider string // noop | log | smtp
	Addr     string // host:port of the SMTP server
	Username string
	Password string
	From     string // "WEBSTER <no-reply@example.com>"
	// TLS: "starttls" (default: upgrade when the server offers it, required when credentials are set),
	// "tls" (implicit TLS, port 465) or "none" (plain; only for a relay on a trusted network).
	TLS     string
	Timeout time.Duration
}

// FromEnv reads WEBSTER_MAIL_PROVIDER, WEBSTER_MAIL_SMTP_ADDR, WEBSTER_MAIL_SMTP_USERNAME,
// WEBSTER_MAIL_SMTP_PASSWORD, WEBSTER_MAIL_FROM, WEBSTER_MAIL_SMTP_TLS and WEBSTER_MAIL_TIMEOUT.
func FromEnv() Config {
	c := Config{Provider: os.Getenv("WEBSTER_MAIL_PROVIDER"), Addr: os.Getenv("WEBSTER_MAIL_SMTP_ADDR"),
		Username: os.Getenv("WEBSTER_MAIL_SMTP_USERNAME"), Password: os.Getenv("WEBSTER_MAIL_SMTP_PASSWORD"),
		From: os.Getenv("WEBSTER_MAIL_FROM"), TLS: strings.ToLower(os.Getenv("WEBSTER_MAIL_SMTP_TLS"))}
	if d, err := time.ParseDuration(os.Getenv("WEBSTER_MAIL_TIMEOUT")); err == nil && d > 0 {
		c.Timeout = d
	}
	return c
}

// New returns the sender for c.Provider.
func New(c Config, log *slog.Logger) (Sender, error) {
	switch c.Provider {
	case "", "noop":
		return Noop{}, nil
	case "log":
		return &Log{log: log}, nil
	case "smtp":
		if c.Addr == "" || c.From == "" {
			return nil, errors.New("mail: smtp needs WEBSTER_MAIL_SMTP_ADDR and WEBSTER_MAIL_FROM")
		}
		if _, err := mail.ParseAddress(c.From); err != nil {
			return nil, fmt.Errorf("mail: WEBSTER_MAIL_FROM: %w", err)
		}
		switch c.TLS {
		case "", "starttls", "tls", "none":
		default:
			return nil, fmt.Errorf("mail: WEBSTER_MAIL_SMTP_TLS must be starttls, tls or none")
		}
		if c.Timeout <= 0 {
			c.Timeout = 15 * time.Second
		}
		return &SMTP{c: c}, nil
	}
	return nil, fmt.Errorf("mail: unknown provider %q (available: noop, log, smtp)", c.Provider)
}

// Noop drops every message.
type Noop struct{}

func (Noop) Name() string                        { return "noop" }
func (Noop) Send(context.Context, Message) error { return nil }

// Log writes messages to the structured log (development) and keeps the last ones.
type Log struct {
	log  *slog.Logger
	mu   sync.Mutex
	sent []Message
}

func (l *Log) Name() string { return "log" }

func (l *Log) Send(ctx context.Context, m Message) error {
	if l.log != nil {
		l.log.InfoContext(ctx, "mail (log adapter)", "subject", m.Subject)
	}
	l.mu.Lock()
	l.sent = append(l.sent, m)
	if len(l.sent) > 1000 {
		l.sent = l.sent[len(l.sent)-1000:]
	}
	l.mu.Unlock()
	return nil
}

// Sent returns a copy of the recorded messages.
func (l *Log) Sent() []Message {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]Message(nil), l.sent...)
}

// SMTP sends through an SMTP server.
type SMTP struct{ c Config }

func (s *SMTP) Name() string { return "smtp" }

// headerSafe rejects CR/LF (header injection).
func headerSafe(v string) bool { return !strings.ContainsAny(v, "\r\n") }

// Build renders the RFC 5322 message (exported for tests).
func Build(from string, m Message, now time.Time, msgID string) ([]byte, error) {
	if !headerSafe(m.To) || !headerSafe(m.Subject) || !headerSafe(from) {
		return nil, errors.New("mail: header contains a line break")
	}
	var b strings.Builder
	b.WriteString("From: " + from + "\r\n")
	b.WriteString("To: " + m.To + "\r\n")
	b.WriteString("Subject: " + mime.QEncoding.Encode("utf-8", m.Subject) + "\r\n")
	b.WriteString("Date: " + now.UTC().Format(time.RFC1123Z) + "\r\n")
	if msgID != "" {
		b.WriteString("Message-ID: <" + msgID + ">\r\n")
	}
	b.WriteString("MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n")
	b.WriteString("Auto-Submitted: auto-generated\r\n\r\n")
	// Dot-stuffing is done by net/smtp's DATA writer.
	for _, line := range strings.Split(strings.ReplaceAll(m.Text, "\r\n", "\n"), "\n") {
		b.WriteString(line + "\r\n")
	}
	return []byte(b.String()), nil
}

func (s *SMTP) Send(ctx context.Context, m Message) error {
	to, err := mail.ParseAddress(m.To)
	if err != nil {
		return fmt.Errorf("mail: recipient: %w", err)
	}
	from, _ := mail.ParseAddress(s.c.From)
	host, _, err := net.SplitHostPort(s.c.Addr)
	if err != nil {
		return fmt.Errorf("mail: WEBSTER_MAIL_SMTP_ADDR: %w", err)
	}
	deadline := time.Now().Add(s.c.Timeout)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	dialer := &net.Dialer{Deadline: deadline}
	var conn net.Conn
	if s.c.TLS == "tls" {
		conn, err = tls.DialWithDialer(dialer, "tcp", s.c.Addr, &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", s.c.Addr)
	}
	if err != nil {
		return fmt.Errorf("mail: dial: %w", err)
	}
	_ = conn.SetDeadline(deadline)
	c, err := smtp.NewClient(conn, host)
	if err != nil {
		conn.Close()
		return fmt.Errorf("mail: %w", err)
	}
	defer c.Close()
	if s.c.TLS == "" || s.c.TLS == "starttls" {
		if ok, _ := c.Extension("STARTTLS"); ok {
			if err := c.StartTLS(&tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}); err != nil {
				return fmt.Errorf("mail: starttls: %w", err)
			}
		} else if s.c.Username != "" {
			return errors.New("mail: server offers no STARTTLS; refusing to send credentials in clear text")
		}
	}
	if s.c.Username != "" {
		if err := c.Auth(smtp.PlainAuth("", s.c.Username, s.c.Password, host)); err != nil {
			return fmt.Errorf("mail: auth: %w", err)
		}
	}
	msg, err := Build(s.c.From, Message{To: to.String(), Subject: m.Subject, Text: m.Text}, time.Now(), "")
	if err != nil {
		return err
	}
	if err := c.Mail(from.Address); err != nil {
		return fmt.Errorf("mail: MAIL FROM: %w", err)
	}
	if err := c.Rcpt(to.Address); err != nil {
		return fmt.Errorf("mail: RCPT TO: %w", err)
	}
	w, err := c.Data()
	if err != nil {
		return fmt.Errorf("mail: DATA: %w", err)
	}
	if _, err := w.Write(msg); err != nil {
		return fmt.Errorf("mail: DATA: %w", err)
	}
	if err := w.Close(); err != nil {
		return fmt.Errorf("mail: DATA: %w", err)
	}
	return c.Quit()
}
