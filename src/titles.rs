use serde::Serialize;
use ts_rs::TS;

/// What a live session reports about itself, for tab and sidebar labels.
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
pub struct TitleV1 {
    pub id: u32,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    /// The name that a person gave to the tab of this pane.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

#[test]
fn title_bindings_match() {
    let source = format!(
        "// Generated from src/titles.rs\nexport {}\n",
        TitleV1::decl()
    );
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::write("src/titles.ts", &source).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string("src/titles.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}
