use serde::Serialize;
use ts_rs::TS;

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
    pub bell: Option<bool>,
}

#[derive(Clone, Debug, Serialize, TS)]
pub struct CatalogV1 {
    pub active: u32,
    pub sessions: Vec<SessionInfoV1>,
}

#[test]
fn catalog_bindings_match() {
    let source = format!(
        "// Generated from src/catalog.rs\nexport {}\nexport {}\n",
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
