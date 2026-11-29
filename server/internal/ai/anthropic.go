package ai

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
)

// DefaultModel is the default Claude model of the Anthropic provider (WEBSTER_AI_MODEL overrides it).
const DefaultModel = "claude-opus-5-5"

// AnthropicProvider generates changes with Claude through the official Anthropic Go SDK (Messages API, streaming).
//
//   - The system prompt (language summary + component registry) is stable and prompt-cached.
//   - Adaptive thinking is always on for Claude Opus 5.5; depth is set with output_config.effort.
//   - Server-side refusal fallbacks are enabled (`fallbacks: "default"`, beta server-side-fallback-2026-07-01);
//     a final `refusal` stop reason is reported as an error, never as content.
//   - Repair rounds continue the same conversation: the previous assistant message (content unchanged, thinking
//     blocks included) plus a user message with the diagnostics.
type AnthropicProvider struct {
	client    anthropic.Client
	model     string
	effort    anthropic.BetaOutputConfigEffort
	maxTokens int64
}

// AnthropicOptions configures the provider.
type AnthropicOptions struct {
	APIKey  string
	Model   string
	BaseURL string // tests: an HTTP stub
	Timeout time.Duration
	HTTP    *http.Client
}

// NewAnthropicProvider returns a Claude-backed provider. The API key is required.
func NewAnthropicProvider(o AnthropicOptions) (*AnthropicProvider, error) {
	if o.APIKey == "" {
		return nil, errors.New("ai: WEBSTER_AI_API_KEY is required for the anthropic provider")
	}
	if o.Model == "" {
		o.Model = DefaultModel
	}
	if o.Timeout <= 0 {
		o.Timeout = 120 * time.Second
	}
	opts := []option.RequestOption{option.WithAPIKey(o.APIKey), option.WithRequestTimeout(o.Timeout), option.WithMaxRetries(2)}
	if o.BaseURL != "" {
		opts = append(opts, option.WithBaseURL(o.BaseURL))
	}
	if o.HTTP != nil {
		opts = append(opts, option.WithHTTPClient(o.HTTP))
	}
	return &AnthropicProvider{client: anthropic.NewClient(opts...), model: o.Model, effort: anthropic.BetaOutputConfigEffortHigh, maxTokens: 32000}, nil
}

func (p *AnthropicProvider) Name() string  { return "anthropic" }
func (p *AnthropicProvider) Model() string { return p.model }
func (p *AnthropicProvider) IsLLM() bool   { return true }
func (p *AnthropicProvider) Label() string {
	return "Claude (" + p.model + ", Anthropic) — every answer is compiled and checked before you see it"
}

// ErrRefused is returned when the model (and its fallbacks) declined the request.
var ErrRefused = errors.New("ai: the model declined this request")

type anthropicConversation struct {
	messages []anthropic.BetaMessageParam
}

// Generate implements Provider.
func (p *AnthropicProvider) Generate(ctx context.Context, req GenerateRequest) (GenerateResult, error) {
	var messages []anthropic.BetaMessageParam
	if req.Previous != nil {
		if conv, ok := req.Previous.Conversation.(*anthropicConversation); ok && conv != nil {
			messages = append(messages, conv.messages...)
		}
		messages = append(messages, anthropic.NewBetaUserMessage(anthropic.NewBetaTextBlock(repairMessage(req.Previous))))
	} else {
		messages = []anthropic.BetaMessageParam{anthropic.NewBetaUserMessage(anthropic.NewBetaTextBlock(userMessage(req)))}
	}
	params := anthropic.BetaMessageNewParams{
		Model:     anthropic.Model(p.model),
		MaxTokens: p.maxTokens,
		System: []anthropic.BetaTextBlockParam{{
			Text:         SystemPrompt(),
			CacheControl: anthropic.NewBetaCacheControlEphemeralParam(),
		}},
		Messages:     messages,
		OutputConfig: anthropic.BetaOutputConfigParam{Effort: p.effort},
		Betas:        []anthropic.AnthropicBeta{"server-side-fallback-2026-07-01"},
		Fallbacks:    anthropic.BetaFallbacksParamOfDefault(),
	}
	stream := p.client.Beta.Messages.NewStreaming(ctx, params)
	msg := anthropic.BetaMessage{}
	for stream.Next() {
		if err := msg.Accumulate(stream.Current()); err != nil {
			return GenerateResult{}, fmt.Errorf("ai: anthropic stream: %w", err)
		}
	}
	if err := stream.Err(); err != nil {
		var apiErr *anthropic.Error
		if errors.As(err, &apiErr) {
			return GenerateResult{}, fmt.Errorf("ai: anthropic API error %d: %w", apiErr.StatusCode, err)
		}
		return GenerateResult{}, fmt.Errorf("ai: anthropic request failed: %w", err)
	}
	if msg.StopReason == anthropic.BetaStopReasonRefusal {
		return GenerateResult{}, ErrRefused
	}
	var text strings.Builder
	for _, block := range msg.Content {
		if t, ok := block.AsAny().(anthropic.BetaTextBlock); ok {
			text.WriteString(t.Text)
		}
	}
	res, err := parseOutput(text.String())
	res.InputTokens = int(msg.Usage.InputTokens + msg.Usage.CacheReadInputTokens + msg.Usage.CacheCreationInputTokens)
	res.OutputTokens = int(msg.Usage.OutputTokens)
	res.Raw = text.String()
	res.Conversation = &anthropicConversation{messages: append(messages, msg.ToParam())}
	if err != nil {
		// a malformed answer is a failed attempt (repairable), not a provider outage
		return res, errMalformed{err}
	}
	if msg.StopReason == anthropic.BetaStopReasonMaxTokens {
		return res, errMalformed{errors.New("the answer was cut off (max_tokens)")}
	}
	return res, nil
}

// errMalformed marks a provider answer that could not be parsed (stage `output`, repairable).
type errMalformed struct{ error }

func (e errMalformed) Unwrap() error { return e.error }
