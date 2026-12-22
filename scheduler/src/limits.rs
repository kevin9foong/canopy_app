use crate::{Id, Store};
use anyhow::{ensure, Result};
use rusqlite::{params, Connection, OptionalExtension};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    /// Exclusive stop-launching time in milliseconds, on the scheduler clock.
    pub deadline: Option<i64>,
    /// Counts every reservation, including retries and unconfirmed sends.
    pub max_attempts: u32,
    pub awake: bool,
}

pub(crate) fn insert(db: &Connection, run: Id, limits: Limits, now: i64) -> Result<()> {
    ensure!(now >= 0, "Invalid scheduling time");
    ensure!(
        limits.deadline.is_none_or(|deadline| deadline > now),
        "Stop-launching time must be in the future"
    );
    ensure!(
        (1..=10_000).contains(&limits.max_attempts),
        "Attempt limit must be between 1 and 10000"
    );
    db.execute(
        "INSERT INTO limits(run, deadline, max_attempts, awake) VALUES(?, ?, ?, ?)",
        params![run, limits.deadline, limits.max_attempts, limits.awake],
    )?;
    db.execute(
        "UPDATE run_controls SET changed_ms=? WHERE run=?",
        [now, run],
    )?;
    Ok(())
}

fn read(db: &Connection, run: Id) -> Result<Option<Limits>> {
    Ok(db
        .query_row(
            "SELECT deadline, max_attempts, awake FROM limits WHERE run=?",
            [run],
            |row| {
                Ok(Limits {
                    deadline: row.get(0)?,
                    max_attempts: row.get(1)?,
                    awake: row.get(2)?,
                })
            },
        )
        .optional()?)
}

impl Store {
    pub fn limit_reason(&self, run: Id, now: i64) -> Result<Option<String>> {
        let Some(limits) = read(&self.db, run)? else {
            return Ok(None);
        };
        if limits.deadline.is_some_and(|end| now >= end) {
            return Ok(Some("Stop-launching time reached".into()));
        }
        let count: u32 =
            self.db
                .query_row("SELECT count(*) FROM attempts WHERE run=?", [run], |row| {
                    row.get(0)
                })?;
        Ok((count >= limits.max_attempts).then(|| "Attempt limit reached".to_string()))
    }
    pub fn limits(&self, run: Id) -> Result<Option<Limits>> {
        read(&self.db, run)
    }
}

// Called inside the claim or send transaction. Once expiry is observed,
// keep the run's clock at least at the deadline, even across a restart.
// Leave the state active so already sent attempts can still report results.
fn check(db: &Connection, run: Id, now: i64, claiming: bool) -> Result<Option<String>> {
    let Some(limits) = read(db, run)? else {
        return Ok(None);
    };
    if let Some(deadline) = limits.deadline.filter(|&deadline| now >= deadline) {
        db.execute(
            "UPDATE run_controls SET changed_ms=?1 WHERE run=?2 AND changed_ms<?1",
            [deadline, run],
        )?;
        return Ok(Some("Stop-launching time reached".into()));
    }
    let (count, latest): (u32, i64) = db.query_row(
        "SELECT count(a.id), max(c.changed_ms, coalesce(max(d.changed_ms), 0),
                coalesce(max(json_extract(r.body, '$.finished_ms')), 0))
         FROM run_controls c LEFT JOIN attempts a ON a.run=c.run
         LEFT JOIN dispatch d ON d.attempt=a.id LEFT JOIN results r ON r.attempt=a.id
         WHERE c.run=? GROUP BY c.run",
        [run],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    if latest > now {
        return Ok(Some("Clock precedes recorded run activity".into()));
    }
    if claiming && count >= limits.max_attempts {
        return Ok(Some("Attempt limit reached".into()));
    }
    Ok(None)
}

pub(crate) fn reached(db: &Connection, run: Id, now: i64) -> Result<Option<String>> {
    check(db, run, now, true)
}

// A reservation has already spent its slot, including the last allowed one.
pub(crate) fn stopped(db: &Connection, run: Id, now: i64) -> Result<bool> {
    Ok(check(db, run, now, false)?.is_some())
}

impl Store {
    /// An acknowledged provider hold keeps the session and writer leases but
    /// releases its execution slot until the provider can make progress.
    pub fn park(&mut self, id: Id, reason: &str) -> Result<()> {
        ensure!(
            matches!(reason, "approval" | "throttle"),
            "Unknown hold reason"
        );
        self.write(|db|{
            ensure!(db.prepare("SELECT 1 FROM dispatch d JOIN attempts a ON a.id=d.attempt
               JOIN revisions v ON v.task=a.task AND v.revision=a.revision
               LEFT JOIN results r ON r.attempt=a.id WHERE a.id=? AND d.state='acknowledged'
               AND r.attempt IS NULL AND json_extract(v.body,'$.provider') IN ('codex','claude')")?.exists([id])?,"Expected pending managed attempt");
            db.execute("INSERT INTO parked VALUES(?,?) ON CONFLICT(attempt) DO UPDATE SET reason=excluded.reason",params![id,reason])?;
            Ok(())
        })
    }
    pub fn unpark(&mut self, id: Id, now: i64) -> Result<bool> {
        self.write(|db|{
            let run=db.query_row("SELECT a.run FROM attempts a JOIN parked p ON p.attempt=a.id LEFT JOIN results r ON r.attempt=a.id WHERE a.id=? AND r.attempt IS NULL",[id],|r|r.get(0))?;
            let snapshot=crate::schedule::snapshot(db,run,now)?;
            if snapshot.held.is_some()||snapshot.running>=usize::from(snapshot.selection.concurrency){return Ok(false)}
            Ok(db.execute("DELETE FROM parked WHERE attempt=?",[id])?==1)
        })
    }
}
