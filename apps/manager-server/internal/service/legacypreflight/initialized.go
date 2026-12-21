package legacypreflight

import (
	"context"
	"database/sql"
	"errors"
	"sort"
	"strings"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/domain/bootstrap"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/processlock"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/freshstore"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/sqlite"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/security"
)

// startupLifecycleState distinguishes the three startup admission states:
// completed initialized normal v2, unfinished Fresh/Upgrade, and unknown or
// legacy/historical sources that require full classification.
type startupLifecycleState string

const (
	startupLifecycleInitializedV2   startupLifecycleState = "initialized-v2"
	startupLifecycleUnfinished      startupLifecycleState = "unfinished"
	startupLifecycleUnknownOrLegacy startupLifecycleState = "unknown-or-legacy"
)

// nativeV2RequiredColumns defines the carried-forward Phase 1–3 schema
// contract shared by full classification and bounded initialized-v2 startup
// verification.
var nativeV2RequiredColumns = map[string][]string{
	"settings":                                {"key:text:1", "value:text"},
	"usage_events":                            {"id:integer:1", "event_hash:text", "timestamp_ms:integer"},
	"gateway_api_key_identities":              {"id:text:1", "revision:integer", "lifecycle:text", "created_at_ms:integer", "updated_at_ms:integer"},
	"gateway_credential_identities":           {"id:text:1", "revision:integer", "lifecycle:text", "created_at_ms:integer", "updated_at_ms:integer"},
	"gateway_api_key_mutation_intents":        strings.Fields("id:text:1 kind:text runtime_identity:text observed_runtime_generation:text api_key_id:text expected_revision:integer old_api_key_hash:text new_api_key_hash:text created_at_ms:integer owner_instance:text forward_completed_at_ms:integer"),
	"gateway_api_key_source_bindings":         strings.Fields("binding_id:integer:1 api_key_id:text runtime_identity:text api_key_hash:text observed_runtime_generation:text first_seen_at_ms:integer last_seen_at_ms:integer retired_at_ms:integer"),
	"gateway_credential_source_bindings":      strings.Fields("binding_id:integer:1 credential_id:text runtime_identity:text source_auth_id:text auth_index:text provider:text physical_name:text account_snapshot:text account_id_snapshot:text observed_runtime_generation:text first_seen_at_ms:integer last_seen_at_ms:integer retired_at_ms:integer"),
	"gateway_credential_delete_intents":       strings.Fields("id:text:1 runtime_identity:text observed_runtime_generation:text physical_name:text owner_instance:text created_at_ms:integer forward_completed_at_ms:integer revoked_ownership_json:text"),
	"gateway_credential_delete_intent_items":  {"intent_id:text:1", "credential_id:text", "source_auth_id:text:2", "expected_revision:integer"},
	"gateway_usage_identity_projection_v1":    strings.Fields("usage_event_id:integer:1 event_hash:text request_id:text evidence_timestamp_ms:integer api_key_state:text api_key_id:text api_key_source_hash:text credential_state:text credential_id:text credential_source_auth_id:text schema_version:integer projected_at_ms:integer"),
	"gateway_usage_identity_projection_state": strings.Fields("state_name:text:1 schema_version:integer status:text last_processed_event_id:integer target_event_id:integer processed_events:integer binding_revision:integer last_run_started_at_ms:integer updated_at_ms:integer finished_at_ms:integer last_error:text"),
	"gateway_quota_policies":                  strings.Fields("id:text:1 revision:integer state:text enforcement:text action:text created_at_ms:integer updated_at_ms:integer"),
	"gateway_quota_policy_rules":              strings.Fields("policy_id:text:1 metric:text:2 limit_value:integer window_kind:text duration_ms:integer calendar_months:integer anchor_at_ms:integer timezone:text"),
	"gateway_api_key_policy_bindings":         strings.Fields("api_key_id:text:1 policy_id:text revision:integer enabled:integer created_at_ms:integer updated_at_ms:integer"),
	"gateway_quota_decision_events_v1":        strings.Fields("decision_id:text:1 schema_version:integer dedupe_key:text api_key_id:text policy_id:text policy_revision:integer binding_revision:integer metric:text enforcement:text action:text outcome:text reason_code:text limit_value:integer observed_value:integer window_start_ms:integer window_end_ms:integer source_usage_event_id:integer source_event_fingerprint:text evidence_timestamp_ms:integer evaluated_at_ms:integer"),
	"gateway_source_binding_revision":         {"id:integer:1", "revision:integer"},
}

var nativeV2RequiredTableNames = func() []string {
	names := make([]string, 0, len(nativeV2RequiredColumns))
	for name := range nativeV2RequiredColumns {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}()

type initializedV2Candidate struct {
	state         startupLifecycleState
	kind          string
	freshIdentity *bootstrap.FreshIdentity
}

// classifyInitializedV2Candidate separates stores that carry exclusive
// ownership and persisted completion evidence (finalized Fresh receipt or
// completed Upgrade record) from unfinished migrations and unknown/legacy
// sources before any full legacy classification runs.
func classifyInitializedV2Candidate(paths sqlite.InspectionPaths, options Options, lock *processlock.Lock, upgradeStage UpgradeStage) initializedV2Candidate {
	if upgradeStage.normalized() == UpgradeStageInProgress {
		return initializedV2Candidate{state: startupLifecycleUnfinished}
	}
	if lock == nil || !lockMatchesDatabasePath(lock, paths.Database) {
		return initializedV2Candidate{state: startupLifecycleUnknownOrLegacy}
	}
	if options.FreshAdmission && upgradeStage.normalized() == UpgradeStageNone {
		pending, pendingErr := lock.PendingFreshAdmission()
		if pendingErr != nil {
			return initializedV2Candidate{state: startupLifecycleUnknownOrLegacy}
		}
		if pending != nil {
			return initializedV2Candidate{state: startupLifecycleUnfinished}
		}
		identity, err := lock.FreshIdentity()
		if err == nil && identity != nil && identity.Valid() && identity.DatabasePath == lock.DatabasePath() {
			return initializedV2Candidate{
				state:         startupLifecycleInitializedV2,
				kind:          "fresh-completed",
				freshIdentity: identity,
			}
		}
		return initializedV2Candidate{state: startupLifecycleUnknownOrLegacy}
	}
	if !options.FreshAdmission && upgradeStage.normalized() == UpgradeStageComplete {
		identity, err := lock.FreshIdentity()
		if err != nil || identity != nil {
			return initializedV2Candidate{state: startupLifecycleUnknownOrLegacy}
		}
		return initializedV2Candidate{
			state: startupLifecycleInitializedV2,
			kind:  "upgrade-completed",
		}
	}
	return initializedV2Candidate{state: startupLifecycleUnknownOrLegacy}
}

// admitInitializedV2 runs the bounded, WAL-consistent startup check for a
// store that already holds exclusive ownership and persisted completion
// evidence. It skips full legacy classification and history scans when
// verified, and declines via (Report{}, false, nil) whenever the store must
// continue through the conservative full classification path.
func admitInitializedV2(
	ctx context.Context,
	paths sqlite.InspectionPaths,
	options Options,
	lock *processlock.Lock,
	upgradeStage UpgradeStage,
	allowInPlaceWALRead bool,
	walWitness *sqlite.ValidatedWALWitness,
) (Report, bool, error) {
	candidate := classifyInitializedV2Candidate(paths, options, lock, upgradeStage)
	if candidate.state != startupLifecycleInitializedV2 {
		return Report{}, false, nil
	}
	var freshProtector *security.Protector
	if candidate.freshIdentity != nil {
		rawKey, keyErr := security.LoadExistingDataKey(options.DataKey, paths.DataKey)
		if keyErr != nil {
			return Report{}, false, nil
		}
		protector, protErr := security.NewProtector(rawKey)
		if protErr != nil {
			return Report{}, false, nil
		}
		freshProtector = protector
	}
	observed, err := sqlite.InspectInitializedSource(ctx, paths, sqlite.InitializedInspectionOptions{
		ManagerLock:         lock,
		AllowInPlaceWALRead: allowInPlaceWALRead && !options.readOnlySnapshot && !options.ObserveOnly,
		RequiredTables:      nativeV2RequiredTableNames,
		ValidatedWALWitness: walWitness,
	}, func(ctx context.Context, db *sql.DB, inspected *sqlite.LegacyInspection) error {
		if !options.FreshAdmission && inspected.FreshOwnershipCheckpointPresent {
			return errors.New("Fresh store requires its product-owned admission path")
		}
		if !nativeV2Schema(*inspected) {
			return sqlite.ErrInitializedInspectionFallback
		}
		if candidate.freshIdentity != nil {
			return verifyCompletedFreshCheckpoint(ctx, db, freshProtector, *candidate.freshIdentity, lock.DatabasePath())
		}
		return nil
	})
	if err != nil {
		if errors.Is(err, sqlite.ErrInitializedInspectionFallback) {
			return Report{}, false, nil
		}
		return Report{}, false, err
	}
	report := Report{
		SourceKind: SourceKindNativeV2,
		Observed:   observed,
		Unknown: []string{
			"exact-source-release", "compatibility-profile", "verified-backup", "full-database-integrity", "archive-content",
		},
		Blocked:           []string{},
		UpgradeAuthorized: false,
		CompatibilityProfile: &CompatibilityProfile{
			Status:  "not-applicable",
			Reasons: []string{"native-v2-source"},
		},
		ExactSourceRelease: &ProfileObservation{
			Status: "unknown",
			Reason: "trusted-release-evidence-unavailable",
		},
	}
	bridge := legacyBridgeObservations(&report)
	report.BridgeReadiness = &bridge
	if afterInitializedV2FastAdmission != nil {
		afterInitializedV2FastAdmission(candidate.kind)
	}
	return report, true, nil
}

func verifyCompletedFreshCheckpoint(
	ctx context.Context,
	db *sql.DB,
	protector *security.Protector,
	expectedIdentity bootstrap.FreshIdentity,
	canonicalDBPath string,
) error {
	record, err := freshstore.New(db).Load(ctx)
	if err != nil {
		if errors.Is(err, freshstore.ErrNotFresh) || errors.Is(err, freshstore.ErrConflict) {
			return sqlite.ErrInitializedInspectionFallback
		}
		return err
	}
	if record.ConfigGroupsInvalid {
		return sqlite.ErrInitializedInspectionFallback
	}
	op := record.Operation
	if op.Identity != expectedIdentity || op.Identity.DatabasePath != canonicalDBPath {
		return sqlite.ErrInitializedInspectionFallback
	}
	if !op.ProductComplete || op.MissingInferenceCompletionRequired() {
		return sqlite.ErrInitializedInspectionFallback
	}
	if !record.Authority.ClaimClosed || record.Admin == nil {
		return sqlite.ErrInitializedInspectionFallback
	}
	if record.Connection != nil {
		if _, err := protector.UnprotectString(record.Connection.ManagementKey); err != nil {
			return sqlite.ErrInitializedInspectionFallback
		}
	}
	if record.AdoptionCiphertext != "" {
		if _, err := protector.UnprotectString(record.AdoptionCiphertext); err != nil {
			return sqlite.ErrInitializedInspectionFallback
		}
	}
	return nil
}
