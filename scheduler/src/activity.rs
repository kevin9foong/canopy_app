use crate::{Id, Key, Selection, Status, Store};
use anyhow::Result;
use std::collections::{BTreeMap, BTreeSet};

pub struct Activity {
    pub key: Key,
    pub runs: BTreeSet<Id>,
    pub run: Id,
    pub latest: Option<(Id, Option<Status>)>,
}
impl Store {
    // Read selection metadata only. Output streams stay in storage until
    // someone opens a specific task's evidence.
    pub fn activity(&self) -> Result<Vec<Activity>> {
        let tx = self.db.unchecked_transaction()?;
        let mut items = BTreeMap::new();
        let mut stmt = tx.prepare("SELECT id,body FROM runs ORDER BY id")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let run = row.get(0)?;
            let selection: Selection = serde_json::from_str(&row.get::<_, String>(1)?)?;
            for key in selection.ordered {
                let item = items.entry(key.task).or_insert_with(|| Activity {
                    key,
                    runs: BTreeSet::new(),
                    run,
                    latest: None,
                });
                item.runs.insert(run);
                item.key = key;
                item.run = run;
            }
        }
        let mut stmt=tx.prepare("SELECT a.task,a.run,a.id,json_extract(r.body,'$.status') FROM attempts a LEFT JOIN results r ON r.attempt=a.id ORDER BY a.id")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            if let Some(item) = items.get_mut(&row.get::<_, Id>(0)?) {
                if item.run == row.get::<_, Id>(1)? {
                    let status: Option<String> = row.get(3)?;
                    item.latest = Some((
                        row.get(2)?,
                        status
                            .map(|s| serde_json::from_value(s.into()))
                            .transpose()?,
                    ));
                }
            }
        }
        Ok(items.into_values().collect())
    }
    pub fn attempt_ids(&self, task: Id) -> Result<Vec<Id>> {
        let mut stmt = self
            .db
            .prepare("SELECT id FROM attempts WHERE task=? ORDER BY id DESC LIMIT 20")?;
        let ids = stmt.query_map([task], |r| r.get(0))?;
        Ok(ids.collect::<rusqlite::Result<_>>()?)
    }
}
