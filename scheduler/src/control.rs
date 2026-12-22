use crate::{store, Attempt, Id, Outcome, Status, Store};
use anyhow::{bail, ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};

#[derive(Debug, PartialEq, Eq, Clone)]
pub enum RunState {
    Active,
    Paused,
    Cancelled,
}

#[derive(Debug, PartialEq, Eq, Clone)]
pub enum Dispatch {
    Reserved,
    Unknown,
    Acknowledged(String),
    NotSent,
}

fn dispatch(db: &Connection, id: Id) -> Result<Dispatch> {
    let (state, token): (String, Option<String>) = db.query_row(
        "SELECT state, ack FROM dispatch WHERE attempt=?",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    match state.as_str() {
        "reserved" => Ok(Dispatch::Reserved),
        "unknown" => Ok(Dispatch::Unknown),
        "acknowledged" => Ok(Dispatch::Acknowledged(token.context("Missing receipt")?)),
        "not_sent" => Ok(Dispatch::NotSent),
        _ => bail!("Invalid dispatch state"),
    }
}

fn unsent_result(status: Status, now: i64) -> Result<String> {
    let outcome = Outcome {
        finished_ms: now,
        status,
        outputs: Default::default(),
        checks: Default::default(),
        artifacts: vec![],
        evidence: vec![],
        provider_turn: None,
    };
    outcome.validate()?;
    Ok(serde_json::to_string(&outcome)?)
}

// Never-sent reservations have zero execution duration. An edit cannot
// withdraw a permit already issued to an adapter.
pub(crate) fn invalidate_reservations(db: &Connection) -> Result<()> {
    let mut query = db.prepare("SELECT attempt FROM dispatch WHERE state='reserved'")?;
    let reserved = query
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<Id>>>()?;
    for id in reserved {
        if store::stale(db, id)? {
            retire(db, id)?;
        }
    }
    Ok(())
}

pub(crate) fn retire(db: &Connection, id: Id) -> Result<()> {
    let at = db.query_row(
        "SELECT changed_ms FROM dispatch WHERE attempt=? AND state='reserved'",
        [id],
        |row| row.get(0),
    )?;
    db.execute("UPDATE dispatch SET state='not_sent' WHERE attempt=?", [id])?;
    db.execute(
        "INSERT INTO results(attempt,body) VALUES(?,?)",
        params![id, unsent_result(Status::Cancelled, at)?],
    )?;
    Ok(())
}

impl Store {
    pub fn withdraw_unsent(&mut self, id: Id) -> Result<()> {
        self.write(|db| retire(db, id))
    }
}
fn change_run(db: &Connection, run: Id, state: &str, now: i64) -> Result<()> {
    let changed = db.execute(
        "UPDATE run_controls SET state=?2, changed_ms=?3
         WHERE run=?1 AND (state!='cancelled' OR ?2='cancelled')
         AND (changed_ms<?3 OR (changed_ms=?3 AND state=?2))
         AND NOT EXISTS (
           SELECT 1 FROM attempts a LEFT JOIN dispatch d ON d.attempt=a.id
           LEFT JOIN results r ON r.attempt=a.id WHERE a.run=?1
           AND (d.changed_ms>?3 OR json_extract(a.body,'$.started_ms')>?3
                OR json_extract(r.body,'$.finished_ms')>?3)
         )",
        params![run, state, now],
    )?;
    ensure!(changed == 1, "Missing or cancelled run, or stale timestamp");
    Ok(())
}

fn resolve(db: &Connection, id: Id, token: Option<&str>, now: i64) -> Result<()> {
    let changed = db.execute(
        "UPDATE dispatch SET state=CASE WHEN ?2 IS NULL THEN 'not_sent' ELSE 'acknowledged' END,
            ack=?2, changed_ms=?3
         WHERE attempt=?1 AND state='unknown' AND changed_ms<=?3
         AND NOT EXISTS (SELECT 1 FROM results WHERE attempt=?1)
         AND EXISTS (SELECT 1 FROM attempts a JOIN run_controls c ON c.run=a.run
                     WHERE a.id=?1 AND c.changed_ms<=?3)",
        params![id, token, now],
    )?;
    ensure!(
        changed == 1,
        "Expected an unresolved send and current timestamp"
    );
    Ok(())
}

impl Store {
    pub fn run_state(&self, run: Id) -> Result<RunState> {
        let state: String =
            self.db
                .query_row("SELECT state FROM run_controls WHERE run=?", [run], |r| {
                    r.get(0)
                })?;
        match state.as_str() {
            "active" => Ok(RunState::Active),
            "paused" => Ok(RunState::Paused),
            "cancelled" => Ok(RunState::Cancelled),
            _ => bail!("Invalid run state"),
        }
    }

    pub fn dispatch(&self, id: Id) -> Result<Dispatch> {
        dispatch(&self.db, id)
    }

    pub fn pause(&mut self, run: Id, now: i64) -> Result<()> {
        self.write(|db| change_run(db, run, "paused", now))
    }

    pub fn resume(&mut self, run: Id, now: i64) -> Result<()> {
        self.write(|db| change_run(db, run, "active", now))
    }

    pub fn cancel(&mut self, run: Id, now: i64) -> Result<()> {
        self.write(|db| {
            change_run(db, run, "cancelled", now)?;
            // Only reservations are known to have had no external effect.
            db.execute(
                "INSERT INTO results(attempt, body)
                 SELECT a.id, ?2 FROM attempts a JOIN dispatch d ON d.attempt=a.id
                 WHERE a.run=?1 AND d.state='reserved'
                 AND NOT EXISTS (SELECT 1 FROM results WHERE attempt=a.id)",
                params![run, unsent_result(Status::Cancelled, now)?],
            )?;
            db.execute(
                "UPDATE dispatch SET state='not_sent', changed_ms=?2
                 WHERE state='reserved' AND attempt IN (SELECT id FROM attempts WHERE run=?1)",
                params![run, now],
            )?;
            Ok(())
        })
    }

    /// Only the caller receiving true may send, once. A crash after this commit
    /// leaves the lease held until the provider's actual disposition is known.
    pub fn begin_send(&mut self, id: Id, now: i64) -> Result<bool> {
        self.begin_send_at(id, || now)
    }
    pub fn begin_send_at(&mut self, id: Id, clock: impl FnOnce() -> i64) -> Result<bool> {
        self.write(|db| {
 let now=clock();
            let body: Option<String> = db.query_row(
                "SELECT a.body FROM attempts a JOIN dispatch d ON d.attempt=a.id
                 JOIN run_controls c ON c.run=a.run
                 WHERE a.id=?1 AND d.state='reserved' AND d.changed_ms<=?2
                 AND c.state='active' AND c.changed_ms<=?2
                 AND NOT EXISTS (SELECT 1 FROM results WHERE attempt=a.id)",
                params![id, now],
                |r| r.get(0),
            ).optional()?;
            let Some(body) = body else { return Ok(false) };
            let attempt: Attempt = serde_json::from_str(&body)?;
            attempt.validate()?;
            if crate::limits::stopped(db,attempt.run,now)?{retire(db,id)?;return Ok(false)}
if now < attempt.started_ms || !store::authorized(db, attempt.run, attempt.key)? {
                return Ok(false);
            }
            if let Err(error) = store::verify_inputs(db, &attempt) {
                if matches!(error.downcast_ref::<rusqlite::Error>(), Some(rusqlite::Error::QueryReturnedNoRows)) {
                    return Ok(false);
                }
                if error.is::<rusqlite::Error>() || error.is::<serde_json::Error>() {
                    return Err(error);
                }
                return Ok(false);
            }
            Ok(db.execute(
                "UPDATE dispatch SET state='unknown', changed_ms=? WHERE attempt=? AND state='reserved'",
                params![now, id],
            )? == 1)
        })
    }

    /// A provider receipt can arrive after pause or cancellation.
    pub fn acknowledge(&mut self, id: Id, token: &str, now: i64) -> Result<()> {
        ensure!(!token.trim().is_empty(), "Empty receipt");
        self.write(|db| {
            if let Dispatch::Acknowledged(existing) = dispatch(db, id)? {
                ensure!(existing == token, "Conflicting receipt");
                return Ok(());
            }
            resolve(db, id, Some(token), now)
        })
    }

    /// Caller must have positive proof that the provider did not accept the
    /// send. A timeout or missing receipt alone is insufficient.
    pub fn reconcile_not_sent(&mut self, id: Id, now: i64) -> Result<()> {
        self.write(|db| {
            resolve(db, id, None, now)?;
            db.execute(
                "INSERT INTO results(attempt, body) VALUES (?, ?)",
                params![id, unsent_result(Status::Failed, now)?],
            )?;
            Ok(())
        })
    }
}

impl Store {
    /// Discover work from the database alone after a crash, including unknown
    /// sends belonging to cancelled runs. Only begin_send can grant a send.
    pub fn pending(&self) -> Result<Vec<(Id, Attempt, Dispatch)>> {
        let tx = self.db.unchecked_transaction()?;
        let mut items = Vec::new();
        {
            let mut query=tx.prepare("SELECT a.id,a.body FROM attempts a LEFT JOIN results r ON r.attempt=a.id WHERE r.attempt IS NULL ORDER BY a.id")?;
            let mut rows = query.query([])?;
            while let Some(row) = rows.next()? {
                let id = row.get(0)?;
                let attempt: Attempt = serde_json::from_str(&row.get::<_, String>(1)?)?;
                attempt.validate()?;
                items.push((id, attempt, dispatch(&tx, id)?));
            }
        }
        tx.commit()?;
        Ok(items)
    }
}
