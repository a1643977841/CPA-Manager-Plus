package usage

import (
	"strings"
	"testing"
)

func TestClassifyUserAgent(t *testing.T) {
	tests := []struct {
		name string
		ua   string
		want string
	}{
		{name: "empty", ua: "", want: "unknown"},
		{name: "whitespace", ua: "   \t\n ", want: "unknown"},
		{name: "claude cli", ua: "claude-cli/1.0.23 (external, cli) axios/1.7", want: "claude-code"},
		{name: "claude code npm", ua: "@anthropic-ai/claude-code/1.2.3", want: "claude-code"},
		{name: "codex rust", ua: "codex_cli_rs/0.32.0 (Mac OS 14)", want: "codex-cli"},
		{name: "codex hyphen", ua: "codex-cli/0.4.0", want: "codex-cli"},
		{name: "openai codex", ua: "openai-codex/1.0", want: "codex-cli"},
		{name: "opencode", ua: "opencode/0.9.1", want: "opencode"},
		{name: "cursor over browser", ua: "Mozilla/5.0 Cursor/0.45 Chrome/130.0 Safari/537.36", want: "cursor"},
		{name: "cline", ua: "Cline/3.2.1 axios/1.7", want: "cline"},
		{name: "roo-code", ua: "Roo-Code/3.1", want: "cline"},
		{name: "roo code", ua: "Roo Code/3.1", want: "cline"},
		{name: "gemini cli", ua: "google-gemini-cli/0.1.0", want: "gemini-cli"},
		{name: "gemini cli short", ua: "gemini-cli/0.2.0", want: "gemini-cli"},
		{name: "aider", ua: "aider/0.50.1 python-httpx/0.27", want: "aider"},
		{name: "continue", ua: "Continue/0.9.0", want: "continue"},
		{name: "windsurf over browser", ua: "Windsurf/1.2 Chrome/128.0", want: "windsurf"},
		{name: "codeium", ua: "codeium-language-server/1.0", want: "windsurf"},
		{name: "cherry-studio", ua: "Cherry-Studio/0.9 Chrome/130.0", want: "cherry-studio"},
		{name: "cherrystudio", ua: "CherryStudio/1.0 Mozilla/5.0", want: "cherry-studio"},
		{name: "vscode over browser", ua: "Visual Studio Code/1.95 Chrome/128.0", want: "vscode"},
		{name: "copilot", ua: "GitHub-Copilot/1.200", want: "vscode"},
		{name: "sdk python openai", ua: "OpenAI/Python 1.55.0", want: "sdk-python"},
		{name: "sdk python anthropic", ua: "anthropic-python/0.40", want: "sdk-python"},
		{name: "sdk python httpx", ua: "python-httpx/0.27.2", want: "sdk-python"},
		{name: "sdk python requests", ua: "python-requests/2.32.3", want: "sdk-python"},
		{name: "sdk python aiohttp", ua: "aiohttp/3.10.0", want: "sdk-python"},
		{name: "sdk python litellm", ua: "litellm/1.50.0", want: "sdk-python"},
		{name: "sdk js openai", ua: "OpenAI/JS 4.70.0", want: "sdk-js"},
		{name: "sdk js node", ua: "OpenAI/Node 4.70.0", want: "sdk-js"},
		{name: "sdk js anthropic", ua: "anthropic-typescript/0.32.0", want: "sdk-js"},
		{name: "sdk js node-fetch", ua: "node-fetch/3.3.2", want: "sdk-js"},
		{name: "sdk js undici", ua: "undici", want: "sdk-js"},
		{name: "sdk js axios", ua: "axios/1.7.7", want: "sdk-js"},
		{name: "sdk js bun", ua: "Bun/1.1.38", want: "sdk-js"},
		{name: "sdk go http", ua: "Go-http-client/2.0", want: "sdk-go"},
		{name: "sdk go openai", ua: "openai-go/0.1.0", want: "sdk-go"},
		{name: "sdk go anthropic", ua: "anthropic-sdk-go/0.2.0", want: "sdk-go"},
		{name: "cli curl", ua: "curl/8.7.1", want: "cli-http"},
		{name: "cli httpie", ua: "HTTPie/3.2.2", want: "cli-http"},
		{name: "cli wget", ua: "Wget/1.24.5", want: "cli-http"},
		{name: "browser mozilla", ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)", want: "browser"},
		{name: "browser edge", ua: "Edg/131.0.0.0", want: "browser"},
		{name: "other", ua: "MyCustomClient/2.0", want: "other"},
		{name: "token boundary discontinue", ua: "discontinue-app/1.0", want: "other"},
		{name: "token boundary incline", ua: "incline-proxy/1.0", want: "other"},
		{name: "token boundary raider", ua: "raider-bot/1.0", want: "other"},
		{name: "token boundary recursor", ua: "recursor/1.0", want: "other"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := ClassifyUserAgent(tc.ua); got != tc.want {
				t.Fatalf("ClassifyUserAgent(%q) = %q, want %q", tc.ua, got, tc.want)
			}
		})
	}
}

func TestSanitizeUserAgentPrefix(t *testing.T) {
	if got := SanitizeUserAgentPrefix(""); got != "" {
		t.Fatalf("empty UA = %q, want empty", got)
	}
	redacted := SanitizeUserAgentPrefix("MyClient/1.0 user@example.com Bearer sk-1234567890abcdef1234567890abcdef")
	for _, forbidden := range []string{"user@example.com", "sk-1234567890abcdef1234567890abcdef"} {
		if strings.Contains(redacted, forbidden) {
			t.Fatalf("SanitizeUserAgentPrefix leaked %q: %q", forbidden, redacted)
		}
	}
	if !strings.Contains(redacted, "MyClient/1.0") {
		t.Fatalf("SanitizeUserAgentPrefix dropped product prefix: %q", redacted)
	}

	opaque := "CustomApp/2.0 abcdef0123456789abcdef0123456789abcdef0123"
	if got := SanitizeUserAgentPrefix(opaque); strings.Contains(got, "abcdef0123456789") {
		t.Fatalf("SanitizeUserAgentPrefix leaked opaque token: %q", got)
	}

	longUA := strings.Repeat("ClientName/1.0 ", 12)
	if got := SanitizeUserAgentPrefix(longUA); len(got) > maxUserAgentPrefixBytes {
		t.Fatalf("SanitizeUserAgentPrefix length = %d, want <= %d: %q", len(got), maxUserAgentPrefixBytes, got)
	}

	for _, tc := range []struct {
		name string
		in   string
		want string
	}{
		{
			name: "slash delimited jwt",
			in:   "MyCLI/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig",
			want: "MyCLI/[redacted]",
		},
		{
			name: "slash delimited 32-char hex token",
			in:   "MyCLI/0123456789abcdef0123456789abcdef",
			want: "MyCLI/[redacted]",
		},
		{
			name: "query string redacted wholesale",
			in:   "MyCLI/v1?token=eyJhbGciOiJIUzI1NiJ9&id=0123456789abcdef0123456789abcdef",
			want: "MyCLI/v1?[redacted]",
		},
		{
			name: "equals and ampersand delimited token and hex",
			in:   "MyCLI/v1;token=eyJhbGciOiJIUzI1NiJ9&id=0123456789abcdef0123456789abcdef",
			want: "MyCLI/v1;token=[redacted]&id=[redacted]",
		},
		{
			name: "wrapped slash delimited token",
			in:   "(MyCLI/0123456789abcdef0123456789abcdef)",
			want: "(MyCLI/[redacted])",
		},
		{
			name: "colon delimited short sess token",
			in:   "id:sess-short123",
			want: "id:[redacted]",
		},
		{
			name: "colon delimited short jwt prefix",
			in:   "tok:eyJabc",
			want: "tok:[redacted]",
		},
		{
			name: "semicolon and comma delimiters preserved",
			in:   "app;tok:eyJabc,id:sess-short123",
			want: "app;tok:[redacted],id:[redacted]",
		},
		{
			name: "benign client version preserved",
			in:   "claude-cli/1.0.23 (darwin; arm64)",
			want: "claude-cli/1.0.23 (darwin; arm64)",
		},
		{
			name: "aws access key id redacted",
			in:   "CustomCLI/1.0 AKIAIOSFODNN7EXAMPLE",
			want: "CustomCLI/1.0 [redacted]",
		},
		{
			name: "basic auth credentials redacted",
			in:   "CustomCLI/1.0 Basic dXNlcjpwYXNz",
			want: "CustomCLI/1.0 Basic [redacted]",
		},
		{
			name: "short bearer token redacted",
			in:   "CustomCLI/1.0 Bearer shorttok",
			want: "CustomCLI/1.0 Bearer [redacted]",
		},
		{
			name: "url query parameters redacted before truncation",
			in:   "CustomBot/1.0 (+https://example.com/cb?key=abc123def456&auth=xyz789)",
			want: "CustomBot/1.0 (+https://example.com/cb?[redacted])",
		},
	} {
		if got := SanitizeUserAgentPrefix(tc.in); got != tc.want {
			t.Fatalf("SanitizeUserAgentPrefix(%s) = %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestReadFailFieldsAndExtractFailCodeFromRawJSON(t *testing.T) {
	rawNested := []byte(`{
		"timestamp":"2026-12-20T00:00:00Z",
		"model":"gpt-4o",
		"user_agent":"claude-cli/1.0.23",
		"failed":true,
		"fail":{"status_code":429,"code":" Rate Limit/Exceeded ","body":"upstream limit for alice@example.com"}
	}`)
	event, err := NormalizeRaw(rawNested)
	if err != nil {
		t.Fatalf("NormalizeRaw nested fail: %v", err)
	}
	if event.FailStatusCode != 429 || event.FailCode != "rate_limit_exceeded" {
		t.Fatalf("event fail = (%d, %q), want (429, %q)", event.FailStatusCode, event.FailCode, "rate_limit_exceeded")
	}
	if event.ClientCategory != "claude-code" {
		t.Fatalf("ClientCategory = %q, want claude-code", event.ClientCategory)
	}
	if !strings.Contains(event.FailSummary, "***@example.com") {
		t.Fatalf("FailSummary did not preserve sanitization: %q", event.FailSummary)
	}
	if got := ExtractFailCodeFromRawJSON(event.RawJSON); got != "rate_limit_exceeded" {
		t.Fatalf("ExtractFailCodeFromRawJSON(nested) = %q, want rate_limit_exceeded", got)
	}

	if got := ExtractFailCodeFromRawJSON(`{"fail_code":"Context_Length_Exceeded"}`); got != "context_length_exceeded" {
		t.Fatalf("ExtractFailCodeFromRawJSON(snake) = %q", got)
	}
	if got := ExtractFailCodeFromRawJSON(`{"failCode":"upstream:timeout"}`); got != "upstream:timeout" {
		t.Fatalf("ExtractFailCodeFromRawJSON(camel) = %q", got)
	}
	if got := ExtractFailCodeFromRawJSON(`{"fail":{"code":"sk-secret12345678901234567890123456"}}`); got != "" {
		t.Fatalf("ExtractFailCodeFromRawJSON(secret) = %q, want empty", got)
	}
	if got := ExtractFailCodeFromRawJSON(`{"fail":{"code":"` + strings.Repeat("a", 120) + `"}}`); got != "" {
		// looksSecret catches opaque tokens >= 32 chars without spaces/slashes
		t.Fatalf("ExtractFailCodeFromRawJSON(long opaque) = %q, want empty", got)
	}
	if got := SanitizeFailCode(strings.Repeat("err_", 25) + "end"); len(got) > maxFailCodeBytes {
		t.Fatalf("SanitizeFailCode length = %d, want <= %d: %q", len(got), maxFailCodeBytes, got)
	}

	// Verify ClientCategory and FailCode do not change EventHash.
	baseEvent, err := NormalizeRaw([]byte(`{"timestamp":"2026-12-20T00:00:00Z","model":"gpt-4o","failed":true}`))
	if err != nil {
		t.Fatalf("NormalizeRaw base: %v", err)
	}
	taggedEvent, err := NormalizeRaw([]byte(`{"timestamp":"2026-12-20T00:00:00Z","model":"gpt-4o","failed":true,"user_agent":"curl/8.7.1","fail_code":"timeout"}`))
	if err != nil {
		t.Fatalf("NormalizeRaw tagged: %v", err)
	}
	if baseEvent.EventHash != taggedEvent.EventHash {
		t.Fatalf("EventHash changed: base=%q tagged=%q", baseEvent.EventHash, taggedEvent.EventHash)
	}

	for _, slug := range []string{
		"insufficient_quota_exceeded_tier",
		"upstream_provider_rate_limit_exceeded",
		"context_length_exceeded:max_input_tokens_reached_for_model",
		"http_429_rate_limit_exceeded",
	} {
		if got := SanitizeFailCode(slug); got != slug {
			t.Fatalf("SanitizeFailCode(%q) = %q, want %q", slug, got, slug)
		}
	}

	for _, sensitive := range []string{
		"err / eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.sig",
		"err sk-1234567890abcdef1234567890",
		"err/xoxb-123456789012-abcdef",
		"err/ghp_1234567890abcdef1234567890abcdef1234",
		"Bearer/secret_token_value",
		"err Bearer secret_token",
		"err user@example.com",
		"err/0123456789abcdef0123456789abcdef",
		"err/aB3dE9fG2hI8jK1lM7nO",
	} {
		if got := SanitizeFailCode(sensitive); got != "" {
			t.Fatalf("SanitizeFailCode(%q) = %q, want empty", sensitive, got)
		}
	}
}
