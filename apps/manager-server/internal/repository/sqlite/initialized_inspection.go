package sqlite

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/processlock"
)

// ErrInitializedInspectionFallback signals that a source did not qualify for
// the bounded initialized-v2 startup check and must continue through the full
// source classification path.
var ErrInitializedInspectionFallback = errors.New("initialized v2 inspection fallback required")

// Unexported test seam invoked only when InspectInitializedSource runs
// validateInspectionWALHeader (i.e. when no matching ValidatedWALWitness is
// supplied). Production leaves it nil.
var beforeInitializedWALHeaderValidation func()

// ValidatedWALWitness records the database and WAL file identities observed
// directly from the open descriptors validated by ValidateWALHeaderWithWitness.
// Its fields are unexported so only ValidateWALHeaderWithWitness can mint one.
type ValidatedWALWitness struct {
	databasePath string
	databaseInfo os.FileInfo
	walInfo      os.FileInfo
}

func (w *ValidatedWALWitness) matches(databasePath string, dbInfo, walInfo os.FileInfo) bool {
	if w == nil || w.databasePath != databasePath {
		return false
	}
	return sameWitnessFileInfo(w.databaseInfo, dbInfo) && sameWitnessFileInfo(w.walInfo, walInfo)
}

func sameWitnessFileInfo(a, b os.FileInfo) bool {
	if a == nil || b == nil {
		return false
	}
	if !os.SameFile(a, b) || a.Size() != b.Size() || a.Mode() != b.Mode() || !a.ModTime().Equal(b.ModTime()) {
		return false
	}
	return sameFileChangeStamp(a, b)
}

func fileChangeStamp(info os.FileInfo) (string, bool) {
	if info == nil {
		return "", false
	}
	stat := reflect.ValueOf(info.Sys())
	if stat.Kind() == reflect.Pointer && !stat.IsNil() {
		stat = stat.Elem()
	}
	if stat.Kind() == reflect.Struct {
		for _, name := range []string{"Ctim", "Ctimespec"} {
			if stamp := stat.FieldByName(name); stamp.IsValid() && stamp.CanInterface() {
				return fmt.Sprint(stamp.Interface()), true
			}
		}
		if seconds, nanos := stat.FieldByName("Ctime"), stat.FieldByName("Ctimensec"); seconds.IsValid() && nanos.IsValid() && seconds.CanInterface() && nanos.CanInterface() {
			return fmt.Sprint(seconds.Interface(), ":", nanos.Interface()), true
		}
	}
	return "", false
}

func sameFileChangeStamp(a, b os.FileInfo) bool {
	stampA, okA := fileChangeStamp(a)
	stampB, okB := fileChangeStamp(b)
	if okA != okB {
		return false
	}
	if okA && stampA != stampB {
		return false
	}
	return true
}

// InitializedInspectionOptions configures one bounded, WAL-consistent read of
// an already-owned v2 store without legacy history or profile scans.
type InitializedInspectionOptions struct {
	ManagerLock         *processlock.Lock
	AllowInPlaceWALRead bool
	RequiredTables      []string
	ValidatedWALWitness *ValidatedWALWitness
}

func canonicalInspectionDatabasePath(databasePath string) (string, error) {
	if strings.TrimSpace(databasePath) == "" {
		return "", errors.New("explicit database path is required")
	}
	abs, err := filepath.Abs(databasePath)
	if err != nil {
		return "", errors.New("invalid source path")
	}
	clean := filepath.Clean(abs)
	if parent, resolveErr := filepath.EvalSymlinks(filepath.Dir(clean)); resolveErr == nil {
		clean = filepath.Join(parent, filepath.Base(clean))
	} else if !os.IsNotExist(resolveErr) {
		return "", errors.New("source directory cannot be resolved")
	}
	return clean, nil
}

// InspectInitializedSource performs a bounded, WAL-consistent read-only check
// of a store whose exclusive Manager ownership lock is already held. Unlike
// InspectLegacySource it skips the legacy table catalog and history scans,
// reading only the required native v2 tables, persisted connection storage,
// bootstrap state, and caller-supplied identity check. It never copies the
// database, never deletes live WAL/SHM sidecars, and never uses immutable=1
// when a non-empty WAL or rollback journal exists.
func InspectInitializedSource(
	ctx context.Context,
	paths InspectionPaths,
	options InitializedInspectionOptions,
	verify func(context.Context, *sql.DB, *LegacyInspection) error,
) (result LegacyInspection, err error) {
	result = LegacyInspection{
		SQLite:      "not-inspected",
		Consistency: "unknown",
		History: map[string]string{
			"rawDeleted":  "not-inspected",
			"archives":    "not-inspected",
			"migrations":  "not-inspected",
			"maintenance": "not-inspected",
		},
		CacheAccountingV2:        "not-inspected",
		QuotaSnapshotLifecycleV1: "not-inspected",
		Issues:                   []string{},
	}
	if err := ctx.Err(); err != nil {
		return result, err
	}
	canonicalDB, err := canonicalInspectionDatabasePath(paths.Database)
	if err != nil {
		return result, err
	}
	paths.Database = canonicalDB
	if options.ManagerLock == nil || options.ManagerLock.DatabasePath() != paths.Database {
		return result, errors.New("manager ownership fence unavailable")
	}
	if err := options.ManagerLock.Validate(); err != nil {
		return result, errors.New("manager ownership fence unavailable")
	}
	result.Files, err = inspectFiles(paths)
	if err != nil {
		result.Issues = append(result.Issues, "inventory-failed")
		return result, errors.New("source inventory failed")
	}
	for _, file := range result.Files {
		if file.State == "unsupported" {
			return result, ErrInitializedInspectionFallback
		}
	}
	if result.Files[0].State == "missing" || result.Files[0].Size == 0 {
		return result, ErrInitializedInspectionFallback
	}
	wal, journal := result.Files[1], result.Files[3]
	if journal.State != "missing" && journal.Size > 0 {
		return result, ErrInitializedInspectionFallback
	}

	immutable := true
	inPlaceWAL := false
	if wal.State != "missing" && wal.Size > 0 {
		if !options.AllowInPlaceWALRead {
			return result, ErrInitializedInspectionFallback
		}
		if err := auditInspectionSidecars(paths.Database); err != nil {
			return result, err
		}
		if _, err := processlock.InspectDatabaseFile(paths.Database); err != nil {
			return result, errors.New("inspection source unavailable")
		}
		if !options.ValidatedWALWitness.matches(paths.Database, result.Files[0].info, result.Files[1].info) {
			if beforeInitializedWALHeaderValidation != nil {
				beforeInitializedWALHeaderValidation()
			}
			if err := validateInspectionWALHeader(paths.Database); err != nil {
				return result, ErrInitializedInspectionFallback
			}
		}
		if err := platformVFSReady(); err != nil {
			return result, err
		}
		immutable = false
		inPlaceWAL = true
		result.Consistency = "manager-fenced-wal-inplace"
	} else {
		result.Consistency = "manager-fenced-cold"
	}

	defer func() {
		after, checkErr := inspectFiles(paths)
		var stable bool
		if inPlaceWAL {
			stable = checkErr == nil && sameInspectionFilesAllowingSHM(result.Files, after)
		} else {
			stable = checkErr == nil && sameInspectionFiles(result.Files, after)
		}
		if !stable {
			result.Consistency = "changed"
			result.Issues = append(result.Issues, "source-changed")
			changeErr := errors.New("source changed during inspection")
			if errors.Is(err, ErrInitializedInspectionFallback) {
				err = changeErr
			} else {
				err = errors.Join(err, changeErr)
			}
		}
	}()

	db, openErr := sql.Open("sqlite", inspectionDataSourceName(paths.Database, immutable))
	if openErr != nil {
		return result, errors.New("SQLite inspection unavailable")
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	dbClosed := false
	closeDB := func() error {
		if dbClosed {
			return nil
		}
		dbClosed = true
		return db.Close()
	}
	defer func() {
		if closeErr := closeDB(); closeErr != nil {
			err = errors.Join(err, errors.New("SQLite inspection close failed"))
		}
	}()

	if readErr := inspectRequiredSchemaTables(ctx, db, options.RequiredTables, &result); readErr != nil {
		if errors.Is(readErr, ErrInitializedInspectionFallback) {
			return result, ErrInitializedInspectionFallback
		}
		result.SQLite = "failed"
		result.Issues = append(result.Issues, "sqlite-inspection-failed")
		if ctx.Err() != nil {
			return result, ctx.Err()
		}
		return result, errors.New("SQLite source could not be inspected")
	}
	result.SQLite = "observed"

	storage, storageErr := inspectConnectionStorage(ctx, db, paths.Database)
	if storageErr != nil {
		result.Issues = append(result.Issues, "connection-storage-inspection-failed")
		return result, errors.New("persisted connection storage could not be inspected")
	}
	result.ConnectionStorage = storage

	if bootstrapErr := inspectBootstrapState(ctx, db, &result); bootstrapErr != nil {
		result.Issues = append(result.Issues, "history-inspection-failed")
		return result, errors.New("source history could not be inspected")
	}

	if verify != nil {
		if verifyErr := verify(ctx, db, &result); verifyErr != nil {
			return result, verifyErr
		}
	}

	// Close an in-place WAL SQLite handle before re-inspecting the source files
	// or validating the process lock: inspectFiles and lock.Validate open and
	// close descriptors to paths.Database and sidecars, which drops POSIX fcntl
	// record locks held by any still-open SQLite connection on those inodes.
	if inPlaceWAL {
		if closeErr := closeDB(); closeErr != nil {
			return result, errors.New("SQLite inspection close failed")
		}
	}
	during, checkErr := inspectFiles(paths)
	var duringStable bool
	if inPlaceWAL {
		duringStable = checkErr == nil && sameInspectionFilesAllowingSHM(result.Files, during)
	} else {
		duringStable = checkErr == nil && sameInspectionFiles(result.Files, during)
	}
	if !duringStable {
		return result, errors.New("source changed while SQLite was open")
	}
	if err := options.ManagerLock.Validate(); err != nil {
		return result, errors.New("manager ownership fence changed")
	}
	return result, nil
}

// inspectRequiredSchemaTables checks that every required table exists in a
// single sqlite_schema query before reading pragma table_info for those tables.
// Missing any required table immediately returns ErrInitializedInspectionFallback.
func inspectRequiredSchemaTables(ctx context.Context, db inspectionQueryer, requiredTables []string, result *LegacyInspection) error {
	if len(requiredTables) == 0 {
		return ErrInitializedInspectionFallback
	}
	uniqueSet := make(map[string]struct{}, len(requiredTables))
	unique := make([]string, 0, len(requiredTables))
	for _, name := range requiredTables {
		if name == "" {
			return ErrInitializedInspectionFallback
		}
		if _, seen := uniqueSet[name]; seen {
			continue
		}
		uniqueSet[name] = struct{}{}
		unique = append(unique, name)
	}
	sort.Strings(unique)

	placeholders := make([]string, len(unique))
	args := make([]any, len(unique))
	for i, name := range unique {
		placeholders[i] = "?"
		args[i] = name
	}
	rows, err := db.QueryContext(ctx, `select name from sqlite_schema where type = 'table' and name in (`+strings.Join(placeholders, ", ")+`)`, args...)
	if err != nil {
		return err
	}
	present := make(map[string]struct{}, len(unique))
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			_ = rows.Close()
			return err
		}
		present[name] = struct{}{}
	}
	err = rows.Err()
	closeErr := rows.Close()
	if err != nil || closeErr != nil {
		return errors.Join(err, closeErr)
	}
	if len(present) != len(unique) {
		return ErrInitializedInspectionFallback
	}

	tables := make([]InspectionTable, 0, len(unique))
	for _, name := range unique {
		quoted := strings.ReplaceAll(name, `"`, `""`)
		colRows, err := db.QueryContext(ctx, `pragma table_info("`+quoted+`")`)
		if err != nil {
			return err
		}
		table := InspectionTable{Name: name}
		for colRows.Next() {
			var cid, notNull int
			var defaultValue any
			var column InspectionColumn
			if err := colRows.Scan(&cid, &column.Name, &column.Type, &notNull, &defaultValue, &column.PrimaryKey); err != nil {
				_ = colRows.Close()
				return err
			}
			table.Columns = append(table.Columns, column)
			if len(table.Columns) > 256 {
				_ = colRows.Close()
				return errors.New("schema inspection limit exceeded")
			}
		}
		err = colRows.Err()
		closeErr := colRows.Close()
		if err != nil || closeErr != nil {
			return errors.Join(err, closeErr)
		}
		tables = append(tables, table)
	}
	result.Tables = tables
	encoded, _ := json.Marshal(result.Tables)
	digest := sha256.Sum256(encoded)
	result.SchemaFingerprint = hex.EncodeToString(digest[:])
	return nil
}

// VerifyInspectionSourceUnchanged confirms under an acquired ManagerLock that
// the source files (database, WAL, SHM, rollback journal, config, data key,
// and usage archives) have not changed since an earlier provisional inspection,
// without re-opening SQLite or repeating full legacy classification.
func VerifyInspectionSourceUnchanged(ctx context.Context, paths InspectionPaths, before LegacyInspection, lock *processlock.Lock) ([]InspectionFile, bool, error) {
	if err := ctx.Err(); err != nil {
		return nil, false, err
	}
	canonicalDB, err := canonicalInspectionDatabasePath(paths.Database)
	if err != nil {
		return nil, false, err
	}
	paths.Database = canonicalDB
	if lock == nil || lock.DatabasePath() != paths.Database {
		return nil, false, errors.New("manager ownership fence unavailable")
	}
	if err := lock.Validate(); err != nil {
		return nil, false, errors.New("manager ownership fence unavailable")
	}
	after, err := inspectFiles(paths)
	if err != nil {
		return nil, false, errors.New("source inventory failed")
	}
	for _, file := range after {
		if file.State == "unsupported" {
			return after, false, nil
		}
	}
	if len(before.Files) != len(after) || len(after) < 8 {
		return after, false, nil
	}
	if !sameInspectionFiles(before.Files[:7], after[:7]) {
		return after, false, nil
	}
	for i := range 7 {
		if before.Files[i].info != nil && !sameFileChangeStamp(before.Files[i].info, after[i].info) {
			return after, false, nil
		}
	}
	if before.Files[7].info != nil && (after[7].info == nil || !os.SameFile(before.Files[7].info, after[7].info)) {
		return after, false, nil
	}
	if err := lock.Validate(); err != nil {
		return nil, false, errors.New("manager ownership fence changed")
	}
	return after, true, nil
}
