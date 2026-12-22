use crate::{Id, Store};
use anyhow::{ensure, Result};
use rusqlite::params;

impl Store {
    /// Only called once by the owner of the profile after a cold start.
    pub fn recover(&mut self, now: i64) -> Result<()> {
        ensure!(now >= 0, "Invalid recovery clock");
        self.write(|db|{
 db.execute("UPDATE run_controls SET state='paused',changed_ms=max(changed_ms,?) WHERE state='active'",[now])?;
 let mut stmt=db.prepare("SELECT d.attempt FROM dispatch d LEFT JOIN results r ON r.attempt=d.attempt WHERE d.state='reserved' AND r.attempt IS NULL")?;
 let ids=stmt.query_map([],|r|r.get::<_,Id>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
 for id in ids{crate::control::retire(db,id)?;}
 Ok(())
 })
    }
    pub fn backup(&mut self, token: &str, body: Option<&str>, at: i64) -> Result<()> {
        ensure!(
            !token.is_empty()
                && token.len() <= 80
                && token
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-'),
            "Invalid backup identifier"
        );
        self.write(|db|{
 if let Some(data)=body{
 ensure!(data.len()<=4*1024*1024,"Draft too large to back up");
 db.execute("INSERT INTO drafts(token,body,changed_ms) VALUES(?,?,?) ON CONFLICT(token) DO UPDATE SET body=excluded.body,changed_ms=excluded.changed_ms",params![token,data,at])?;
 }else{db.execute("DELETE FROM drafts WHERE token=?",[token])?;}
 Ok(())
 })
    }
    pub fn has_backup(&self, token: &str) -> Result<bool> {
        Ok(self
            .db
            .prepare("SELECT 1 FROM drafts WHERE token=?")?
            .exists([token])?)
    }
    pub fn backups(&self) -> Result<Vec<String>> {
        let mut stmt = self
            .db
            .prepare("SELECT body FROM drafts ORDER BY changed_ms DESC,token LIMIT 20")?;
        let items = stmt.query_map([], |row| row.get(0))?;
        Ok(items.collect::<rusqlite::Result<_>>()?)
    }
}

impl Store {
    /// A user has checked that an interrupted attempt is no longer running.
    /// Preserve the unknown dispatch receipt. Never assert success or retry it.
    pub fn confirm_interrupted(&mut self, id: Id, now: i64) -> Result<()> {
        self.write(|db|{
 let outcome=crate::Outcome{status:crate::Status::Interrupted,finished_ms:now,evidence:vec!["Operator confirmed process stopped. External effects unknown.".into()],outputs:Default::default(),checks:Default::default(),artifacts:vec![],provider_turn:None};
 outcome.validate()?;
 let count=db.execute("INSERT INTO results(attempt,body) SELECT a.id,?2 FROM attempts a JOIN dispatch d ON d.attempt=a.id JOIN run_controls c ON c.run=a.run WHERE a.id=?1 AND c.state IN ('paused','cancelled') AND d.state IN ('unknown','acknowledged') AND d.changed_ms<=?3 AND NOT EXISTS(SELECT 1 FROM results WHERE attempt=?1)",params![id,serde_json::to_string(&outcome)?,now])?;
 ensure!(count==1,"Only an interrupted attempt awaiting review can be released");
 Ok(())
 })
    }
}
