package push

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"
)

// DefaultExpoURL is Expo's push API (https://docs.expo.dev/push-notifications/sending-notifications/).
const DefaultExpoURL = "https://exp.host/--/api/v2/push/send"

// ExpoConfig configures the Expo push sender (WEBSTER_PUSH_EXPO_URL, WEBSTER_PUSH_EXPO_ACCESS_TOKEN).
type ExpoConfig struct {
	// URL of the send endpoint; DefaultExpoURL when empty. Self-hosted relays and tests point it elsewhere.
	URL string
	// AccessToken is sent as "Authorization: Bearer …" when the Expo project enforces push security.
	AccessToken string
	// Timeout of one HTTP request (default 10 s).
	Timeout time.Duration
	Client  *http.Client
}

// ExpoConfigFromEnv reads the Expo settings from the process environment (docs/ops/configuration.md).
func ExpoConfigFromEnv() ExpoConfig {
	c := ExpoConfig{URL: os.Getenv("WEBSTER_PUSH_EXPO_URL"), AccessToken: os.Getenv("WEBSTER_PUSH_EXPO_ACCESS_TOKEN")}
	if d, err := time.ParseDuration(os.Getenv("WEBSTER_PUSH_EXPO_TIMEOUT")); err == nil && d > 0 {
		c.Timeout = d
	}
	return c
}

// Expo delivers through Expo's push service, which forwards to APNs and FCM. The mobile app (Expo SDK) registers its
// Expo push token ("ExponentPushToken[…]") as the device's push_token under the apns or fcm provider; tokens in any
// other format belong to another sender and are skipped.
type Expo struct {
	cfg    ExpoConfig
	client *http.Client
	log    *slog.Logger
}

// NewExpo returns an Expo sender.
func NewExpo(cfg ExpoConfig, log *slog.Logger) *Expo {
	if cfg.URL == "" {
		cfg.URL = DefaultExpoURL
	}
	if cfg.Timeout <= 0 {
		cfg.Timeout = 10 * time.Second
	}
	c := cfg.Client
	if c == nil {
		c = &http.Client{Timeout: cfg.Timeout}
	}
	return &Expo{cfg: cfg, client: c, log: log}
}

func (e *Expo) Name() string { return "expo" }

// IsExpoToken reports whether tok is an Expo push token.
func IsExpoToken(tok string) bool {
	return (strings.HasPrefix(tok, "ExponentPushToken[") || strings.HasPrefix(tok, "ExpoPushToken[")) &&
		strings.HasSuffix(tok, "]")
}

type expoMessage struct {
	To       string         `json:"to"`
	Title    string         `json:"title,omitempty"`
	Body     string         `json:"body,omitempty"`
	Data     map[string]any `json:"data,omitempty"`
	Sound    string         `json:"sound,omitempty"`
	Badge    *int           `json:"badge,omitempty"`
	Priority string         `json:"priority,omitempty"`
	TTL      int            `json:"ttl,omitempty"`
}

type expoTicket struct {
	Status  string `json:"status"`
	ID      string `json:"id"`
	Message string `json:"message"`
	Details struct {
		Error string `json:"error"`
	} `json:"details"`
}

// ErrNotExpoToken is returned for device tokens the Expo service cannot address.
var ErrNotExpoToken = errors.New("push: not an Expo push token")

// Send posts one message. A DeviceNotRegistered ticket is ErrInvalidToken (the caller disables the device).
func (e *Expo) Send(ctx context.Context, d Device, p Payload) error {
	if !IsExpoToken(d.Token) {
		return ErrNotExpoToken
	}
	data := map[string]any{"url": p.DeepLink}
	if p.CollapseID != "" {
		data["notification_id"] = p.CollapseID
	}
	msg := []expoMessage{{To: d.Token, Title: p.Title, Body: p.Body, Data: data, Sound: "default", Badge: p.Badge,
		Priority: "high", TTL: 24 * 3600}}
	body, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.cfg.URL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Accept-Encoding", "identity")
	if e.cfg.AccessToken != "" {
		req.Header.Set("Authorization", "Bearer "+e.cfg.AccessToken)
	}
	res, err := e.client.Do(req)
	if err != nil {
		return fmt.Errorf("push: expo: %w", err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("push: expo: %w", err)
	}
	if res.StatusCode/100 != 2 {
		return fmt.Errorf("push: expo: HTTP %d: %.200s", res.StatusCode, raw)
	}
	var out struct {
		Data   []expoTicket `json:"data"`
		Errors []struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return fmt.Errorf("push: expo: bad response: %w", err)
	}
	if len(out.Errors) > 0 {
		return fmt.Errorf("push: expo: %s: %s", out.Errors[0].Code, out.Errors[0].Message)
	}
	if len(out.Data) != 1 {
		return fmt.Errorf("push: expo: %d tickets for 1 message", len(out.Data))
	}
	t := out.Data[0]
	if t.Status == "ok" {
		if e.log != nil {
			e.log.DebugContext(ctx, "push sent (expo)", "device_id", d.ID, "ticket", t.ID)
		}
		return nil
	}
	if t.Details.Error == "DeviceNotRegistered" {
		return fmt.Errorf("%w (expo: %s)", ErrInvalidToken, t.Message)
	}
	return fmt.Errorf("push: expo: %s: %s", t.Details.Error, t.Message)
}

// DeviceDisabler disables a device whose token the provider reported as unregistered. Provided by users (which owns
// the devices table); notify calls it when a sender returns ErrInvalidToken.
type DeviceDisabler interface {
	DisableDevice(ctx context.Context, deviceID string) error
}
