package usage

import (
	"regexp"
	"strings"
)

// ClientClassifierVersion versions the deterministic User-Agent category mapping.
const ClientClassifierVersion = 2

const maxUserAgentPrefixBytes = 64

var canonicalClientCategories = map[string]struct{}{
	"claude-code":   {},
	"codex-cli":     {},
	"omp":           {},
	"workbuddy":     {},
	"opencode":      {},
	"cursor":        {},
	"cline":         {},
	"gemini-cli":    {},
	"aider":         {},
	"continue":      {},
	"windsurf":      {},
	"cherry-studio": {},
	"vscode":        {},
	"sdk-python":    {},
	"sdk-js":        {},
	"sdk-go":        {},
	"cli-http":      {},
	"browser":       {},
	"other":         {},
	"unknown":       {},
}

var (
	uaEmailPattern       = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)
	uaBasicAuthPattern   = regexp.MustCompile(`(?i)\bbasic\s+[A-Za-z0-9+/=]{4,}`)
	uaBearerAuthPattern  = regexp.MustCompile(`(?i)\bbearer\s+\S+`)
	uaQueryStringPattern = regexp.MustCompile(`\?[^)\s"']+`)
	uaLongTokenPrefix    = regexp.MustCompile(`(?i)^(?:sk-|aiza|gh[pousr]_|github_pat_|xox[abprse]-|eyj|hf_|glpat-|ya29\.|cpamp_|sess-|pk_(?:live|test)_|rk_(?:live|test)_|akia[0-9a-z]{12,})`)
)

type clientCategoryRule struct {
	category string
	match    func(lower string) bool
}

var clientCategoryRules = []clientCategoryRule{
	{
		category: "claude-code",
		match: func(lower string) bool {
			return strings.Contains(lower, "claude-cli") ||
				strings.Contains(lower, "claude-code") ||
				strings.Contains(lower, "@anthropic-ai/claude-code")
		},
	},
	{
		category: "omp",
		match: func(lower string) bool {
			return lower == "omp" ||
				strings.HasPrefix(lower, "omp/") ||
				strings.HasPrefix(lower, "omp-") ||
				strings.Contains(lower, " omp/") ||
				strings.Contains(lower, " omp-") ||
				strings.Contains(lower, "oh-my-pi")
		},
	},
	{
		category: "workbuddy",
		match: func(lower string) bool {
			return strings.Contains(lower, "workbuddy")
		},
	},
	{
		category: "codex-cli",
		match: func(lower string) bool {
			return strings.Contains(lower, "codex_cli_rs") ||
				strings.Contains(lower, "codex-cli") ||
				strings.Contains(lower, "codex-tui") ||
				strings.Contains(lower, "codex_tui") ||
				strings.Contains(lower, "openai-codex")
		},
	},
	{
		category: "opencode",
		match: func(lower string) bool {
			return strings.Contains(lower, "opencode")
		},
	},
	{
		category: "cursor",
		match: func(lower string) bool {
			return containsToken(lower, "cursor")
		},
	},
	{
		category: "cline",
		match: func(lower string) bool {
			return containsToken(lower, "cline") ||
				strings.Contains(lower, "roo-code") ||
				strings.Contains(lower, "roo code")
		},
	},
	{
		category: "gemini-cli",
		match: func(lower string) bool {
			return strings.Contains(lower, "gemini-cli") ||
				strings.Contains(lower, "google-gemini-cli")
		},
	},
	{
		category: "aider",
		match: func(lower string) bool {
			return containsToken(lower, "aider")
		},
	},
	{
		category: "continue",
		match: func(lower string) bool {
			return containsToken(lower, "continue")
		},
	},
	{
		category: "windsurf",
		match: func(lower string) bool {
			return strings.Contains(lower, "windsurf") ||
				strings.Contains(lower, "codeium")
		},
	},
	{
		category: "cherry-studio",
		match: func(lower string) bool {
			return strings.Contains(lower, "cherry-studio") ||
				strings.Contains(lower, "cherrystudio")
		},
	},
	{
		category: "vscode",
		match: func(lower string) bool {
			return strings.Contains(lower, "vscode") ||
				strings.Contains(lower, "visual studio code") ||
				containsToken(lower, "copilot")
		},
	},
	{
		category: "sdk-python",
		match: func(lower string) bool {
			return strings.Contains(lower, "openai/python") ||
				strings.Contains(lower, "anthropic-python") ||
				strings.Contains(lower, "python-httpx") ||
				strings.Contains(lower, "python-requests") ||
				strings.Contains(lower, "aiohttp") ||
				strings.Contains(lower, "litellm")
		},
	},
	{
		category: "sdk-js",
		match: func(lower string) bool {
			return strings.Contains(lower, "openai/js") ||
				strings.Contains(lower, "openai/node") ||
				strings.Contains(lower, "anthropic-typescript") ||
				strings.Contains(lower, "node-fetch") ||
				strings.Contains(lower, "undici") ||
				strings.Contains(lower, "axios") ||
				strings.Contains(lower, "bun/")
		},
	},
	{
		category: "sdk-go",
		match: func(lower string) bool {
			return strings.Contains(lower, "go-http-client") ||
				strings.Contains(lower, "go-resty") ||
				strings.Contains(lower, "openai-go") ||
				strings.Contains(lower, "anthropic-sdk-go")
		},
	},
	{
		category: "cli-http",
		match: func(lower string) bool {
			return strings.Contains(lower, "curl/") ||
				strings.Contains(lower, "httpie") ||
				strings.Contains(lower, "wget/")
		},
	},
	{
		category: "browser",
		match: func(lower string) bool {
			return strings.Contains(lower, "mozilla/") ||
				strings.Contains(lower, "chrome/") ||
				strings.Contains(lower, "safari/") ||
				strings.Contains(lower, "firefox/") ||
				strings.Contains(lower, "edg/")
		},
	},
}

// ClassifyUserAgent maps a raw or sanitized User-Agent header into a fixed,
// low-cardinality client category using deterministic precedence rules.
func ClassifyUserAgent(ua string) string {
	trimmed := strings.TrimSpace(ua)
	if trimmed == "" {
		return "unknown"
	}
	lower := strings.ToLower(trimmed)
	for _, rule := range clientCategoryRules {
		if rule.match(lower) {
			return rule.category
		}
	}
	return "other"
}

// NormalizeClientCategory returns the lowercased canonical category when valid,
// or an empty string for unknown/invalid values.
func NormalizeClientCategory(category string) string {
	normalized := strings.ToLower(strings.TrimSpace(category))
	if _, ok := canonicalClientCategories[normalized]; ok {
		return normalized
	}
	return ""
}

// SanitizeUserAgentPrefix produces a short redacted User-Agent prefix suitable
// for local admin hover display (maximum 64 UTF-8 bytes), removing credentials,
// email addresses, and high-entropy token fields (including subsegments split
// by '/', '=', '?', '&', ':', ';', and ',').
func SanitizeUserAgentPrefix(ua string) string {
	cleaned := sanitizeRequestMetadata(ua, 0)
	if cleaned == "" {
		return ""
	}
	cleaned = SanitizeCredentialText(cleaned)
	cleaned = uaEmailPattern.ReplaceAllString(cleaned, "[redacted]")
	cleaned = uaBasicAuthPattern.ReplaceAllString(cleaned, "Basic [redacted]")
	cleaned = uaBearerAuthPattern.ReplaceAllString(cleaned, "Bearer [redacted]")
	cleaned = uaQueryStringPattern.ReplaceAllString(cleaned, "?[redacted]")
	fields := strings.Fields(cleaned)
	for i, field := range fields {
		fields[i] = redactUserAgentField(field)
	}
	cleaned = strings.Join(fields, " ")
	return truncateUTF8Bytes(strings.TrimSpace(cleaned), maxUserAgentPrefixBytes)
}

func isUserAgentDelimiter(b byte) bool {
	switch b {
	case '/', '=', '?', '&', ':', ';', ',':
		return true
	default:
		return false
	}
}

func redactUserAgentField(field string) string {
	if !strings.ContainsAny(field, "/=?&:;,") {
		trimmed := strings.Trim(field, `"'(),;[]{}<>`)
		if looksLikeRedactedUAToken(trimmed) {
			return "[redacted]"
		}
		return field
	}
	var b strings.Builder
	b.Grow(len(field))
	start := 0
	for i := 0; i <= len(field); i++ {
		if i < len(field) && !isUserAgentDelimiter(field[i]) {
			continue
		}
		seg := field[start:i]
		b.WriteString(redactUserAgentSubsegment(seg))
		if i < len(field) {
			b.WriteByte(field[i])
		}
		start = i + 1
	}
	return b.String()
}

func redactUserAgentSubsegment(seg string) string {
	if seg == "" {
		return seg
	}
	const wrappers = `"'(),;[]{}<>`
	left := 0
	for left < len(seg) && strings.ContainsRune(wrappers, rune(seg[left])) {
		left++
	}
	right := len(seg)
	for right > left && strings.ContainsRune(wrappers, rune(seg[right-1])) {
		right--
	}
	trimmed := seg[left:right]
	if looksLikeRedactedUAToken(trimmed) {
		return seg[:left] + "[redacted]" + seg[right:]
	}
	return seg
}

func looksLikeRedactedUAToken(token string) bool {
	if token == "" || token == "[redacted]" {
		return false
	}
	lower := strings.ToLower(token)
	if uaLongTokenPrefix.MatchString(lower) {
		return true
	}
	if len(token) >= 32 {
		return true
	}
	return false
}

func containsToken(haystack, needle string) bool {
	if needle == "" {
		return false
	}
	offset := 0
	for {
		idx := strings.Index(haystack[offset:], needle)
		if idx < 0 {
			return false
		}
		start := offset + idx
		end := start + len(needle)
		leftOK := start == 0 || !isASCIILetter(haystack[start-1])
		rightOK := end == len(haystack) || !isASCIILetter(haystack[end])
		if leftOK && rightOK {
			return true
		}
		offset = start + 1
	}
}

func isASCIILetter(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}
