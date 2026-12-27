use crate::{Id, Status, Store};
use anyhow::Result;

/// The last attempt of a task.
pub struct Activity {
    pub task: Id,
    pub run: Id,
    pub attempt: Id,
    pub started_ms: i64,
    pub finished_ms: Option<i64>,
    pub status: Option<Status>,
    /// The start of the text that says best how it went.
    pub summary: String,
}
impl Store {
    // Whole outputs stay in storage until someone opens a task.
    pub fn activity(&self) -> Result<Vec<Activity>> {
        let mut stmt = self.db.prepare_cached(
            "SELECT a.task, a.run, a.id, json_extract(a.body,'$.started_ms'),
              json_extract(r.body,'$.finished_ms'), json_extract(r.body,'$.status'),
              substr(CASE json_extract(r.body,'$.status')
                WHEN 'Interrupted' THEN json_extract(r.body,'$.evidence[0]')
                WHEN 'Failed' THEN coalesce(json_extract(r.body,'$.outputs.error'),
                  nullif(json_extract(r.body,'$.outputs.stderr'),''), json_extract(r.body,'$.evidence[0]'))
                ELSE coalesce(json_extract(r.body,'$.outputs.output'), json_extract(r.body,'$.outputs.stdout'))
              END, 1, 600)
             FROM attempts a LEFT JOIN results r ON r.attempt=a.id
             WHERE a.id IN (SELECT max(id) FROM attempts GROUP BY task)
               AND a.task NOT IN removed ORDER BY a.task",
        )?;
        let mut rows = stmt.query([])?;
        let mut items = vec![];
        while let Some(row) = rows.next()? {
            let status: Option<String> = row.get(5)?;
            items.push(Activity {
                task: row.get(0)?,
                run: row.get(1)?,
                attempt: row.get(2)?,
                started_ms: row.get(3)?,
                finished_ms: row.get(4)?,
                status: status
                    .map(|s| serde_json::from_value(s.into()))
                    .transpose()?,
                summary: row.get::<_, Option<String>>(6)?.unwrap_or_default(),
            });
        }
        Ok(items)
    }
    pub fn attempt_ids(&self, task: Id) -> Result<Vec<Id>> {
        let mut stmt = self
            .db
            .prepare("SELECT id FROM attempts WHERE task=? ORDER BY id DESC LIMIT 20")?;
        let ids = stmt.query_map([task], |r| r.get(0))?;
        Ok(ids.collect::<rusqlite::Result<_>>()?)
    }
}
