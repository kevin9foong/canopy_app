use anyhow::{ensure, Result};
use rusqlite::{Connection, TransactionBehavior};

const V1: &str = "
CREATE TABLE tasks (
    id INTEGER PRIMARY KEY NOT NULL,
    revision INTEGER NOT NULL,
    position INTEGER NOT NULL
);
CREATE TABLE revisions (
    task INTEGER NOT NULL REFERENCES tasks(id),
    revision INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (task, revision)
);
PRAGMA user_version = 1;";

const V2: &str = "
CREATE TABLE runs (
    id INTEGER PRIMARY KEY NOT NULL,
    body TEXT NOT NULL
);
CREATE TABLE attempts (
    id INTEGER PRIMARY KEY NOT NULL,
    run INTEGER NOT NULL REFERENCES runs(id),
    task INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    body TEXT NOT NULL,
    FOREIGN KEY (task, revision) REFERENCES revisions(task, revision)
);
CREATE TABLE results (
    attempt INTEGER PRIMARY KEY NOT NULL REFERENCES attempts(id),
    body TEXT NOT NULL
);
PRAGMA user_version = 2;";

const V3: &str = "
CREATE TABLE run_controls (
    run INTEGER PRIMARY KEY NOT NULL REFERENCES runs(id),
    state TEXT NOT NULL CHECK (state IN ('active', 'paused', 'cancelled')),
    changed_ms INTEGER NOT NULL CHECK (changed_ms >= 0)
);
CREATE TABLE dispatch (
    attempt INTEGER PRIMARY KEY NOT NULL REFERENCES attempts(id),
    state TEXT NOT NULL CHECK (state IN ('reserved', 'unknown', 'acknowledged', 'not_sent')),
    ack TEXT,
    changed_ms INTEGER NOT NULL CHECK (changed_ms >= 0),
    CHECK ((state = 'acknowledged') = (ack IS NOT NULL)),
    CHECK (ack IS NULL OR length(trim(ack)) > 0)
);
CREATE UNIQUE INDEX dispatch_ack ON dispatch(ack) WHERE ack IS NOT NULL;

-- V2 selections have no timestamp. Use the latest start, or zero before any attempt.
INSERT INTO run_controls(run, state, changed_ms)
SELECT r.id, 'paused', coalesce(max(json_extract(a.body, '$.started_ms')), 0)
FROM runs r LEFT JOIN attempts a ON a.run = r.id GROUP BY r.id;

-- Without a result we cannot rule out an earlier send.
INSERT INTO dispatch(attempt, state, changed_ms)
SELECT a.id, 'unknown', json_extract(a.body, '$.started_ms')
FROM attempts a WHERE NOT EXISTS (SELECT 1 FROM results WHERE attempt = a.id);
PRAGMA user_version = 3;";

const V8: &str = "
CREATE TABLE removed(task INTEGER PRIMARY KEY REFERENCES tasks(id));
PRAGMA user_version = 8;";
const V7:&str="
CREATE TABLE drafts(token TEXT PRIMARY KEY NOT NULL,body TEXT NOT NULL, changed_ms INTEGER NOT NULL);
PRAGMA user_version = 7;";
const V6:&str="
CREATE TABLE limits(run INTEGER PRIMARY KEY REFERENCES runs(id), deadline INTEGER, max_attempts INTEGER NOT NULL, awake INTEGER NOT NULL);
CREATE TABLE parked(attempt INTEGER PRIMARY KEY REFERENCES attempts(id), reason TEXT NOT NULL);
PRAGMA user_version = 6;";
const V5:&str="
CREATE TABLE queue(id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, body TEXT NOT NULL);
PRAGMA user_version = 5;";
const V4: &str = "
CREATE TABLE writers (
 attempt INTEGER PRIMARY KEY NOT NULL REFERENCES attempts(id),
 resource TEXT NOT NULL
);
PRAGMA user_version = 4;";
fn install(db: &Connection, sql: &str, immutable: &[&str]) -> Result<()> {
    db.execute_batch(sql)?;
    for table in immutable {
        for action in ["UPDATE", "DELETE"] {
            db.execute_batch(&format!(
                "CREATE TRIGGER {table}_no_{action} BEFORE {action} ON {table}
                 BEGIN SELECT RAISE(ABORT, 'immutable {table}'); END;"
            ))?;
        }
    }
    Ok(())
}

// Keep released DDL stable. Compare SQLite's stored definitions, including
// constraints and trigger bodies, before applying any pending migration.
fn definitions(db: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = db.prepare(
        "SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name",
    )?;
    let rows = stmt.query_map([], |row| row.get(0))?;
    rows.collect()
}

pub(crate) fn migrate(db: &mut Connection) -> Result<()> {
    // REPLACE can implicitly delete an existing row. Fire delete triggers too.
    db.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA recursive_triggers = ON;
         PRAGMA synchronous = FULL;",
    )?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: i64 = tx.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    ensure!(
        (0..=8).contains(&version),
        "unknown scheduler schema version {version}"
    );
    let expected = Connection::open_in_memory()?;
    let steps: [(&str, &[&str]); 8] = [
        (V1, &["revisions"]),
        (V2, &["runs", "attempts", "results"]),
        (V3, &[]),
        (V4, &["writers"]),
        (V5, &[]),
        (V6, &["limits"]),
        (V7, &[]),
        (V8, &["removed"]),
    ];
    let (installed, pending) = steps.split_at(version as usize);
    for &(sql, tables) in installed {
        install(&expected, sql, tables)?;
    }
    ensure!(
        definitions(&tx)? == definitions(&expected)?,
        "scheduler schema does not match version {version}"
    );
    for &(sql, tables) in pending {
        install(&tx, sql, tables)?;
    }
    ensure!(
        !tx.prepare("PRAGMA foreign_key_check")?.exists([])?,
        "scheduler foreign key violation"
    );
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrades_task_history_without_authorizing_it() -> Result<()> {
        use crate::{Key, Store, Task};
        let path = std::env::temp_dir().join(format!(
            "canopy-v1-{}-{}.sqlite",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ));
        let db = Connection::open(&path)?;
        install(&db, V1, &["revisions"])?;
        let original = Task::new("First", "/review\n$skill");
        db.execute("INSERT INTO tasks VALUES (7,1,3)", [])?;
        db.execute(
            "INSERT INTO revisions VALUES (7,1,?)",
            [serde_json::to_string(&original)?],
        )?;
        drop(db);
        let mut store = Store::open(&path)?;
        let key = Key {
            task: 7,
            revision: 1,
        };
        assert_eq!(store.task(key)?, original);
        let next = store.edit(key, Task::new("Second", "Edited"))?;
        drop(store);
        let store = Store::open(&path)?;
        assert_eq!(store.task(key)?, original);
        assert_eq!(store.board()?, [next]);
        assert!(!store.db.prepare("SELECT 1 FROM runs")?.exists([])?);
        assert!(store
            .db
            .execute(
                "INSERT OR REPLACE INTO revisions VALUES (7,1,'rewrite')",
                []
            )
            .is_err());
        drop(store);
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn pauses_v2_runs_and_holds_unfinished_sends_for_review() -> Result<()> {
        use crate::{Attempt, Key, Outcome, Selection, Task};
        use serde_json::to_string;

        let mut db = Connection::open_in_memory()?;
        install(&db, V1, &["revisions"])?;
        install(&db, V2, &["runs", "attempts", "results"])?;
        let key = Key {
            task: 7,
            revision: 1,
        };
        db.execute("INSERT INTO tasks VALUES (7,1,0)", [])?;
        db.execute(
            "INSERT INTO revisions VALUES (7,1,?)",
            [to_string(&Task::new("Review", "/review"))?],
        )?;
        db.execute(
            "INSERT INTO runs VALUES (1,?1),(2,?1),(3,?1)",
            [to_string(&Selection::new(vec![key]))?],
        )?;
        db.execute(
            "INSERT INTO attempts VALUES (11,1,7,1,?),(12,2,7,1,?)",
            [
                to_string(&Attempt::new(1, key, 100))?,
                to_string(&Attempt::new(2, key, 200))?,
            ],
        )?;
        db.execute(
            "INSERT INTO results VALUES (11,?)",
            [to_string(&Outcome::success(150, "Reviewed"))?],
        )?;
        migrate(&mut db)?;
        migrate(&mut db)?;
        let mut controls =
            db.prepare("SELECT run, state, changed_ms FROM run_controls ORDER BY run")?;
        let rows = controls.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })?;
        assert_eq!(
            rows.collect::<rusqlite::Result<Vec<_>>>()?,
            [
                (1, "paused".to_owned(), 100),
                (2, "paused".to_owned(), 200),
                (3, "paused".to_owned(), 0)
            ]
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM dispatch", [], |r| r.get::<_, i64>(0))?,
            1
        );
        assert!(db
            .prepare(
                "SELECT 1 FROM dispatch WHERE attempt = 12 AND state = 'unknown'
                 AND ack IS NULL AND changed_ms = 200"
            )?
            .exists([])?);
        Ok(())
    }

    #[test]
    fn invalid_history_rolls_back_ddl_and_version() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        install(&db, V1, &["revisions"])?;
        db.execute_batch(
            "PRAGMA foreign_keys = OFF;
             INSERT INTO revisions VALUES (7, 1, 'orphan');",
        )?;
        let before = definitions(&db)?;
        assert!(migrate(&mut db)
            .unwrap_err()
            .to_string()
            .contains("foreign key violation"));
        assert_eq!(definitions(&db)?, before);
        assert_eq!(
            db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?,
            1
        );
        db.execute("INSERT INTO tasks VALUES (7, 1, 0)", [])?;
        migrate(&mut db)
    }

    #[test]
    fn rejects_unrecognized_databases_and_missing_guards() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch("PRAGMA user_version = 9")?;
        assert!(migrate(&mut db).is_err());
        db.execute_batch("PRAGMA user_version = 0; CREATE TABLE unrelated (id INTEGER)")?;
        assert!(migrate(&mut db).is_err());
        let mut db = Connection::open_in_memory()?;
        migrate(&mut db)?;
        db.execute_batch("DROP TRIGGER results_no_DELETE")?;
        assert!(migrate(&mut db).is_err());
        Ok(())
    }
}
