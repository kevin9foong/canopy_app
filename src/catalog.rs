use serde::Serialize;
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, TS)]
pub struct SessionInfoV1 {
    pub id: u32,
    pub ended: bool,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unread: Option<bool>,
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
    crate::bindings::check("src/catalog.ts", &source);
}
