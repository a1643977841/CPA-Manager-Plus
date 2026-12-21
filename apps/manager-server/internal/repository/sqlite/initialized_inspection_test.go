package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/processlock"
)

func TestInspectInitializedSourceColdAndInPlaceWALWitness(t *testing.T) {
	ctx := context.Background()
	requiredTables := []string{"settings", "usage_events", "gateway_source_binding_revision"}

	t.Run("cold-owned-source-skips-history-and-creates-no-shm", func(t *testing.T) {
		dir := t.TempDir()
		dbPath := filepath.Join(dir, "usage.sqlite")
		db, err := Open(dbPath)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		lock, err := processlock.Acquire(dbPath)
		if err != nil {
			t.Fatal(err)
		}
		defer lock.Close()

		paths := InspectionPaths{
			Database: dbPath,
			DataKey:  filepath.Join(dir, "data.key"),
			Archives: filepath.Join(dir, "usage-archives"),
		}
		dbBefore := walInPlaceTestDigest(t, dbPath)
		verifyCalled := false
		result, err := InspectInitializedSource(ctx, paths, InitializedInspectionOptions{
			ManagerLock:    lock,
			RequiredTables: requiredTables,
		}, func(ctx context.Context, conn *sql.DB, inspected *LegacyInspection) error {
			verifyCalled = true
			if inspected.SQLite != "observed" || len(inspected.Tables) != len(requiredTables) {
				t.Fatalf("unexpected bounded schema inspection: sqlite=%q tables=%d", inspected.SQLite, len(inspected.Tables))
			}
			return nil
		})
		if err != nil {
			t.Fatalf("InspectInitializedSource cold: %v", err)
		}
		if !verifyCalled {
			t.Fatal("verify callback did not run")
		}
		if result.Consistency != "manager-fenced-cold" || result.SQLite != "observed" {
			t.Fatalf("cold result consistency=%q sqlite=%q", result.Consistency, result.SQLite)
		}
		if result.History["migrations"] != "not-inspected" || result.History["archives"] != "not-inspected" {
			t.Fatalf("expected history not-inspected, got %v", result.History)
		}
		walInPlaceTestAssertNoSHM(t, dbPath)
		if after := walInPlaceTestDigest(t, dbPath); after != dbBefore {
			t.Fatal("cold initialized inspection changed database bytes")
		}
	})

	t.Run("inplace-wal-witness-skips-second-validation-and-revalidates-on-drift", func(t *testing.T) {
		dir, database, paths := walInPlaceTestCrashFixture(t)
		walInPlaceTestBlockTempStaging(t, dir)

		lock, err := processlock.AcquireExisting(database)
		if err != nil {
			t.Fatal(err)
		}
		defer lock.Close()

		dbBefore := walInPlaceTestDigest(t, database)
		walBefore := walInPlaceTestDigest(t, database+"-wal")

		var validations int
		prevHook := beforeInitializedWALHeaderValidation
		beforeInitializedWALHeaderValidation = func() { validations++ }
		t.Cleanup(func() { beforeInitializedWALHeaderValidation = prevHook })

		walFixtureTables := []string{"settings", "usage_events"}
		// Without witness: validates WAL header once.
		result, err := InspectInitializedSource(ctx, paths, InitializedInspectionOptions{
			ManagerLock:         lock,
			AllowInPlaceWALRead: true,
			RequiredTables:      walFixtureTables,
		}, nil)
		if err != nil {
			t.Fatalf("InspectInitializedSource without witness: %v", err)
		}
		if result.Consistency != "manager-fenced-wal-inplace" {
			t.Fatalf("consistency = %q, want manager-fenced-wal-inplace", result.Consistency)
		}
		if !result.FreshOwnershipCheckpointPresent || !inspectionHasColumns(&result, "usage_events", "wal_only") {
			t.Fatalf("WAL-only schema/checkpoint not observed: checkpoint=%v tables=%+v", result.FreshOwnershipCheckpointPresent, result.Tables)
		}
		if validations != 1 {
			t.Fatalf("wal validations without witness = %d, want 1", validations)
		}
		// With matching witness minted by ValidateWALHeaderWithWitness: skips
		// redundant WAL header scan.
		witness, err := ValidateWALHeaderWithWitness(database)
		if err != nil {
			t.Fatalf("ValidateWALHeaderWithWitness: %v", err)
		}
		validations = 0
		result, err = InspectInitializedSource(ctx, paths, InitializedInspectionOptions{
			ManagerLock:         lock,
			AllowInPlaceWALRead: true,
			RequiredTables:      walFixtureTables,
			ValidatedWALWitness: witness,
		}, nil)
		if err != nil {
			t.Fatalf("InspectInitializedSource with matching witness: %v", err)
		}
		if result.Consistency != "manager-fenced-wal-inplace" {
			t.Fatalf("consistency = %q, want manager-fenced-wal-inplace", result.Consistency)
		}
		if validations != 0 {
			t.Fatalf("wal validations with matching witness = %d, want 0", validations)
		}

		// Verify DB and WAL bytes stayed untouched.
		if after := walInPlaceTestDigest(t, database); after != dbBefore {
			t.Fatal("database bytes changed during in-place initialized inspection")
		}
		if after := walInPlaceTestDigest(t, database+"-wal"); after != walBefore {
			t.Fatal("WAL bytes changed during in-place initialized inspection")
		}

		// Rewrite the WAL in place with the exact same byte length and restored
		// mtime, then remove -shm: ctime change must invalidate the witness and
		// force re-validation before any SQLite open or -shm creation.
		if err := os.Remove(database + "-shm"); err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		walOrigInfo, err := os.Lstat(database + "-wal")
		if err != nil {
			t.Fatal(err)
		}
		walBytes, err := os.ReadFile(database + "-wal")
		if err != nil {
			t.Fatal(err)
		}
		walBytes[32+16] ^= 0xff
		walFD, err := os.OpenFile(database+"-wal", os.O_WRONLY, 0)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := walFD.WriteAt(walBytes, 0); err != nil {
			_ = walFD.Close()
			t.Fatal(err)
		}
		if err := walFD.Close(); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(database+"-wal", walOrigInfo.ModTime(), walOrigInfo.ModTime()); err != nil {
			t.Fatal(err)
		}
		validations = 0
		_, err = InspectInitializedSource(ctx, paths, InitializedInspectionOptions{
			ManagerLock:         lock,
			AllowInPlaceWALRead: true,
			RequiredTables:      walFixtureTables,
			ValidatedWALWitness: witness,
		}, nil)
		if !errors.Is(err, ErrInitializedInspectionFallback) {
			t.Fatalf("corrupt WAL with same-size restored-mtime rewrite err = %v, want %v", err, ErrInitializedInspectionFallback)
		}
		if validations != 1 {
			t.Fatalf("wal validations after same-size rewrite = %d, want 1", validations)
		}
		walInPlaceTestAssertNoSHM(t, database)
	})

	t.Run("non-empty-wal-without-inplace-and-rollback-journal-fall-back-without-touching-sidecars", func(t *testing.T) {
		dir, database, paths := walInPlaceTestCrashFixture(t)
		lock, err := processlock.AcquireExisting(database)
		if err != nil {
			t.Fatal(err)
		}
		defer lock.Close()

		// Non-empty WAL with AllowInPlaceWALRead=false falls back without creating -shm.
		_, err = InspectInitializedSource(ctx, paths, InitializedInspectionOptions{
			ManagerLock:         lock,
			AllowInPlaceWALRead: false,
			RequiredTables:      requiredTables,
		}, nil)
		if !errors.Is(err, ErrInitializedInspectionFallback) {
			t.Fatalf("disallowed in-place WAL err = %v, want %v", err, ErrInitializedInspectionFallback)
		}
		walInPlaceTestAssertNoSHM(t, database)

		// Non-empty rollback journal falls back without deleting live -journal.
		journalPath := database + "-journal"
		if err := os.WriteFile(journalPath, []byte("live rollback journal"), 0o600); err != nil {
			t.Fatal(err)
		}
		journalBefore := walInPlaceTestDigest(t, journalPath)
		_, err = InspectInitializedSource(ctx, paths, InitializedInspectionOptions{
			ManagerLock:         lock,
			AllowInPlaceWALRead: true,
			RequiredTables:      requiredTables,
		}, nil)
		if !errors.Is(err, ErrInitializedInspectionFallback) {
			t.Fatalf("rollback journal err = %v, want %v", err, ErrInitializedInspectionFallback)
		}
		if after := walInPlaceTestDigest(t, journalPath); after != journalBefore {
			t.Fatal("rollback journal was modified")
		}
		_ = dir
	})

	t.Run("missing-required-table-falls-back", func(t *testing.T) {
		dir := t.TempDir()
		dbPath := filepath.Join(dir, "legacy.sqlite")
		db, err := sql.Open("sqlite", dbPath)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`create table settings (key text primary key, value text)`); err != nil {
			_ = db.Close()
			t.Fatal(err)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		lock, err := processlock.Acquire(dbPath)
		if err != nil {
			t.Fatal(err)
		}
		defer lock.Close()

		paths := InspectionPaths{Database: dbPath, DataKey: filepath.Join(dir, "data.key"), Archives: filepath.Join(dir, "usage-archives")}
		_, err = InspectInitializedSource(ctx, paths, InitializedInspectionOptions{
			ManagerLock:    lock,
			RequiredTables: requiredTables,
		}, nil)
		if !errors.Is(err, ErrInitializedInspectionFallback) {
			t.Fatalf("legacy schema err = %v, want %v", err, ErrInitializedInspectionFallback)
		}
	})

	t.Run("source-mutation-during-callback-fallback-returns-change-error", func(t *testing.T) {
		dir := t.TempDir()
		dbPath := filepath.Join(dir, "usage.sqlite")
		db, err := Open(dbPath)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		lock, err := processlock.Acquire(dbPath)
		if err != nil {
			t.Fatal(err)
		}
		defer lock.Close()

		paths := InspectionPaths{Database: dbPath, DataKey: filepath.Join(dir, "data.key"), Archives: filepath.Join(dir, "usage-archives")}
		result, err := InspectInitializedSource(ctx, paths, InitializedInspectionOptions{
			ManagerLock:    lock,
			RequiredTables: requiredTables,
		}, func(ctx context.Context, conn *sql.DB, inspected *LegacyInspection) error {
			if writeErr := os.WriteFile(paths.DataKey, []byte("mutated-mid-read"), 0o600); writeErr != nil {
				t.Fatalf("mutate source mid-read: %v", writeErr)
			}
			return ErrInitializedInspectionFallback
		})
		if err == nil || errors.Is(err, ErrInitializedInspectionFallback) || !strings.Contains(err.Error(), "source changed during inspection") {
			t.Fatalf("expected source changed error instead of fallback, got err=%v consistency=%q", err, result.Consistency)
		}
		if result.Consistency != "changed" {
			t.Fatalf("consistency = %q, want changed", result.Consistency)
		}
	})
}

func TestVerifyInspectionSourceUnchanged(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "usage.sqlite")
	db, err := Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	paths := InspectionPaths{
		Database: dbPath,
		DataKey:  filepath.Join(dir, "data.key"),
		Archives: filepath.Join(dir, "usage-archives"),
	}
	before, err := InspectLegacySource(ctx, paths, InspectionOptions{SourceStopped: true})
	if err != nil {
		t.Fatal(err)
	}
	lock, err := processlock.Acquire(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()

	afterFiles, unchanged, err := VerifyInspectionSourceUnchanged(ctx, paths, before, lock)
	if err != nil || !unchanged || len(afterFiles) != len(before.Files) {
		t.Fatalf("VerifyInspectionSourceUnchanged unchanged=%v len=%d err=%v", unchanged, len(afterFiles), err)
	}

	// Canceled context fails immediately.
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if _, _, err := VerifyInspectionSourceUnchanged(canceled, paths, before, lock); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled err = %v, want context.Canceled", err)
	}

	// Nil lock fails closed.
	if _, _, err := VerifyInspectionSourceUnchanged(ctx, paths, before, nil); err == nil {
		t.Fatal("expected error with nil lock")
	}

	// Newly appearing WAL file is detected as changed.
	if err := os.WriteFile(dbPath+"-wal", []byte("concurrent wal"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, unchanged, err := VerifyInspectionSourceUnchanged(ctx, paths, before, lock); err != nil || unchanged {
		t.Fatalf("expected WAL creation to mark source changed: unchanged=%v err=%v", unchanged, err)
	}
	if err := os.Remove(dbPath + "-wal"); err != nil {
		t.Fatal(err)
	}

	// Newly appearing data.key is detected as changed.
	if err := os.WriteFile(paths.DataKey, []byte("concurrent key"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, unchanged, err := VerifyInspectionSourceUnchanged(ctx, paths, before, lock); err != nil || unchanged {
		t.Fatalf("expected data.key creation to mark source changed: unchanged=%v err=%v", unchanged, err)
	}
}
