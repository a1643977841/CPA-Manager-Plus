package upgradebackfill

import (
	"database/sql"
	"encoding/json"
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/usage"
)

func TestNormalizeUsageEventFieldsHonorsRawExplicitCacheInputMode(t *testing.T) {
	// OpenAI defaults to included_in_input when no explicit mode is present, so
	// carrying cache_input_mode="separate_from_input" in raw_json proves
	// RawCacheAccountingHintsFromJSON ExplicitMode takes precedence.
	row := UsageEventNormalizationInput{
		TimestampMS:    time.Date(2026, time.March, 15, 12, 0, 0, 0, time.UTC).UnixMilli(),
		Provider:       sql.NullString{String: "openai", Valid: true},
		ExecutorType:   sql.NullString{String: "openai", Valid: true},
		Model:          "gpt-5",
		InputTokens:    100,
		OutputTokens:   50,
		CachedTokens:   40,
		TotalTokens:    190,
		RawJSON:        sql.NullString{String: `{"usage":{"cache_input_mode":"separate_from_input","input_tokens":100,"cached_tokens":40,"output_tokens":50}}`, Valid: true},
		CacheInputMode: sql.NullString{String: usage.CacheInputModeIncluded, Valid: true},
	}

	NormalizeUsageEventFields(&row)

	if !row.CacheInputMode.Valid || row.CacheInputMode.String != usage.CacheInputModeSeparate {
		t.Fatalf("CacheInputMode = %+v, want %q", row.CacheInputMode, usage.CacheInputModeSeparate)
	}
	if !row.NormalizedUncachedInputTokens.Valid || row.NormalizedUncachedInputTokens.Int64 != 100 {
		t.Fatalf("NormalizedUncachedInputTokens = %+v, want 100", row.NormalizedUncachedInputTokens)
	}
	if !row.NormalizedTotalInputTokens.Valid || row.NormalizedTotalInputTokens.Int64 != 140 {
		t.Fatalf("NormalizedTotalInputTokens = %+v, want 140", row.NormalizedTotalInputTokens)
	}
	if !row.NormalizedCacheReadTokens.Valid || row.NormalizedCacheReadTokens.Int64 != 40 {
		t.Fatalf("NormalizedCacheReadTokens = %+v, want 40", row.NormalizedCacheReadTokens)
	}
	if !row.NormalizedCacheCreationTokens.Valid || row.NormalizedCacheCreationTokens.Int64 != 0 {
		t.Fatalf("NormalizedCacheCreationTokens = %+v, want 0", row.NormalizedCacheCreationTokens)
	}
}

func TestNormalizeUsageEventFieldsPreservesPersistedCacheInputModeWhenRawJSONEmpty(t *testing.T) {
	row := UsageEventNormalizationInput{
		TimestampMS:    time.Date(2026, time.March, 15, 12, 0, 0, 0, time.UTC).UnixMilli(),
		Provider:       sql.NullString{String: "openai", Valid: true},
		ExecutorType:   sql.NullString{String: "openai", Valid: true},
		Model:          "gpt-5",
		InputTokens:    120,
		OutputTokens:   30,
		CachedTokens:   45,
		TotalTokens:    195,
		CacheInputMode: sql.NullString{String: usage.CacheInputModeSeparate, Valid: true},
	}

	NormalizeUsageEventFields(&row)

	if !row.CacheInputMode.Valid || row.CacheInputMode.String != usage.CacheInputModeSeparate {
		t.Fatalf("CacheInputMode = %+v, want %q", row.CacheInputMode, usage.CacheInputModeSeparate)
	}
	if !row.NormalizedUncachedInputTokens.Valid || row.NormalizedUncachedInputTokens.Int64 != 120 {
		t.Fatalf("NormalizedUncachedInputTokens = %+v, want 120", row.NormalizedUncachedInputTokens)
	}
	if !row.NormalizedTotalInputTokens.Valid || row.NormalizedTotalInputTokens.Int64 != 165 {
		t.Fatalf("NormalizedTotalInputTokens = %+v, want 165", row.NormalizedTotalInputTokens)
	}
	if !row.NormalizedCacheReadTokens.Valid || row.NormalizedCacheReadTokens.Int64 != 45 {
		t.Fatalf("NormalizedCacheReadTokens = %+v, want 45", row.NormalizedCacheReadTokens)
	}
}

func TestNormalizeUsageEventFieldsEffectiveServiceTierForCodexFastMode(t *testing.T) {
	// Codex reports default/auto in response_service_tier even when Fast Mode
	// (priority) was requested, so EffectiveServiceTier selects request_service_tier.
	codexRow := UsageEventNormalizationInput{
		TimestampMS:         time.Date(2026, time.March, 15, 12, 0, 0, 0, time.UTC).UnixMilli(),
		Provider:            sql.NullString{String: "codex", Valid: true},
		ExecutorType:        sql.NullString{String: "codex", Valid: true},
		Model:               "gpt-5-codex",
		ServiceTier:         sql.NullString{String: "default", Valid: true},
		RequestServiceTier:  sql.NullString{String: "priority", Valid: true},
		ResponseServiceTier: sql.NullString{String: "default", Valid: true},
		InputTokens:         100,
		OutputTokens:        25,
		TotalTokens:         125,
	}

	NormalizeUsageEventFields(&codexRow)

	if !codexRow.ServiceTier.Valid || codexRow.ServiceTier.String != "priority" {
		t.Fatalf("codex ServiceTier = %+v, want priority", codexRow.ServiceTier)
	}
	if !codexRow.RequestServiceTier.Valid || codexRow.RequestServiceTier.String != "priority" {
		t.Fatalf("codex RequestServiceTier = %+v, want priority", codexRow.RequestServiceTier)
	}

	// Non-Codex providers continue to prefer response_service_tier.
	openaiRow := UsageEventNormalizationInput{
		TimestampMS:         time.Date(2026, time.March, 15, 12, 0, 0, 0, time.UTC).UnixMilli(),
		Provider:            sql.NullString{String: "openai", Valid: true},
		ExecutorType:        sql.NullString{String: "openai", Valid: true},
		Model:               "gpt-5",
		ServiceTier:         sql.NullString{String: "auto", Valid: true},
		RequestServiceTier:  sql.NullString{String: "auto", Valid: true},
		ResponseServiceTier: sql.NullString{String: "priority", Valid: true},
		InputTokens:         100,
		OutputTokens:        25,
		TotalTokens:         125,
	}

	NormalizeUsageEventFields(&openaiRow)

	if !openaiRow.ServiceTier.Valid || openaiRow.ServiceTier.String != "priority" {
		t.Fatalf("openai ServiceTier = %+v, want priority", openaiRow.ServiceTier)
	}
}

func TestNormalizeUsageEventFieldsMergesPartialResponseMetadataWithRawHeaders(t *testing.T) {
	baseTS := time.Date(2026, time.March, 15, 12, 0, 0, 0, time.UTC)
	row := UsageEventNormalizationInput{
		TimestampMS:  baseTS.UnixMilli(),
		Provider:     sql.NullString{String: "codex", Valid: true},
		ExecutorType: sql.NullString{String: "codex", Valid: true},
		Model:        "gpt-5-codex",
		InputTokens:  50,
		OutputTokens: 20,
		TotalTokens:  70,
		ResponseMetadataJSON: sql.NullString{
			String: `{"errors":{"kind":"rate_limit","code":"quota_exceeded"}}`,
			Valid:  true,
		},
		RawJSON: sql.NullString{
			String: `{"response_headers":{"x-request-id":"req-merged-42","x-codex-plan-type":"plus","x-codex-primary-used-percent":"82.5","x-codex-primary-reset-after-seconds":"120"}}`,
			Valid:  true,
		},
	}

	NormalizeUsageEventFields(&row)

	if !row.HeaderErrorKind.Valid || row.HeaderErrorKind.String != "rate_limit" {
		t.Fatalf("HeaderErrorKind = %+v, want rate_limit", row.HeaderErrorKind)
	}
	if !row.HeaderErrorCode.Valid || row.HeaderErrorCode.String != "quota_exceeded" {
		t.Fatalf("HeaderErrorCode = %+v, want quota_exceeded", row.HeaderErrorCode)
	}
	if !row.HeaderTraceID.Valid || row.HeaderTraceID.String != "req-merged-42" {
		t.Fatalf("HeaderTraceID = %+v, want req-merged-42", row.HeaderTraceID)
	}
	if !row.HeaderQuotaPlanType.Valid || row.HeaderQuotaPlanType.String != "plus" {
		t.Fatalf("HeaderQuotaPlanType = %+v, want plus", row.HeaderQuotaPlanType)
	}
	if !row.HeaderQuotaUsedPercent.Valid || row.HeaderQuotaUsedPercent.Float64 != 82.5 {
		t.Fatalf("HeaderQuotaUsedPercent = %+v, want 82.5", row.HeaderQuotaUsedPercent)
	}
	wantRecoverAt := baseTS.Add(120 * time.Second).UnixMilli()
	if !row.HeaderQuotaRecoverAtMS.Valid || row.HeaderQuotaRecoverAtMS.Int64 != wantRecoverAt {
		t.Fatalf("HeaderQuotaRecoverAtMS = %+v, want %d", row.HeaderQuotaRecoverAtMS, wantRecoverAt)
	}
	if !row.ResponseMetadataJSON.Valid {
		t.Fatal("ResponseMetadataJSON should be valid after merge")
	}
	var decoded map[string]any
	if err := json.Unmarshal([]byte(row.ResponseMetadataJSON.String), &decoded); err != nil {
		t.Fatalf("unmarshal merged ResponseMetadataJSON: %v", err)
	}
	for _, key := range []string{"errors", "quota", "trace"} {
		if _, ok := decoded[key]; !ok {
			t.Fatalf("merged ResponseMetadataJSON missing %q: %s", key, row.ResponseMetadataJSON.String)
		}
	}
}
