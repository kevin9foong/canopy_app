use serde::Serialize;
use ts_rs::TS;

/// Why a terminal needs a person: a program in it waits for an answer, its
/// work stopped with an error, or it rang the bell.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum BellV1 {
    Asks,
    Failed,
    Rang,
}

#[derive(Clone, Debug, Serialize, TS)]
pub struct SessionInfoV1 {
    pub id: u32,
    pub ended: bool,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub working: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub done: Option<bool>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bell: Option<BellV1>,
    /// The agent that runs in it, and its words about what it does.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doing: Option<String>,
}

#[derive(Clone, Debug, Serialize, TS)]
pub struct CatalogV1 {
    pub active: u32,
    pub sessions: Vec<SessionInfoV1>,
}

#[test]
fn catalog_bindings_match() {
    let source = format!(
        "// Generated from src/catalog.rs\nexport {}\nexport {}\nexport {}\n",
        BellV1::decl(),
        SessionInfoV1::decl(),
        CatalogV1::decl()
    );
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::write("src/catalog.ts", &source).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string("src/catalog.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}
