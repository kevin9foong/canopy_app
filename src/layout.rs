use crate::catalog::{CatalogV1, SessionInfoV1};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Debug, PartialEq, TS, Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum Tree {
    Leaf(u32),
    Branch {
        #[ts(type = "'x' | 'y'")]
        axis: String,
        ratio: f64,
        first: Box<Tree>,
        second: Box<Tree>,
    },
}

#[derive(TS, Serialize)]
pub struct WindowStateV1 {
    pub window: u32,
    pub active: u32,
    pub sessions: Vec<SessionInfoV1>,
    pub groups: Vec<Tree>,
    pub windows: Vec<u32>,
    // The panes that had the keyboard, the latest last. A page that is new,
    // as after a relaunch, did not see them have it.
    #[ts(optional)]
    pub used: Option<Vec<u32>>,
}

impl From<WindowStateV1> for CatalogV1 {
    fn from(state: WindowStateV1) -> Self {
        Self {
            active: state.active,
            sessions: state.sessions,
        }
    }
}

#[derive(Debug, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ActionV1 {
    Create {
        target: Option<u32>,
        axis: Option<String>,
    },
    Select {
        id: u32,
    },
    Move {
        id: u32,
        window: u32,
        target: Option<u32>,
    },
    Close {
        id: u32,
    },
    Resize {
        tree: Tree,
    },
}

#[test]
fn layout_bindings_match() {
    let source = format!(
        "// Generated from src/layout.rs\nimport type {{ SessionInfoV1 }} from \"./catalog\";\nexport {}\nexport {}\nexport {}\n",
        Tree::decl(), WindowStateV1::decl(), ActionV1::decl()
    );
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::write("src/layout.ts", &source).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string("src/layout.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}

#[test]
fn reject_spoofed_window_and_invalid_ids() {
    for json in [
        r#"{"kind":"select","id":1,"window":1}"#,
        r#"{"kind":"close","id":-1}"#,
        r#"{"kind":"move","id":1,"window":1.5,"target":null}"#,
        r#"{"kind":"resize","tree":{"axis":"x","ratio":0.5,"first":1}}"#,
    ] {
        assert!(serde_json::from_str::<ActionV1>(json).is_err());
    }
    let split = r#"{"kind":"resize","tree":{"axis":"x","ratio":0.5,"first":1,"second":{"axis":"y","ratio":0.4,"first":2,"second":3}}}"#;
    let ActionV1::Resize { tree } = serde_json::from_str(split).unwrap() else {
        panic!()
    };
    assert_eq!(
        serde_json::to_value(&tree).unwrap(),
        serde_json::from_str::<serde_json::Value>(split).unwrap()["tree"]
    );
}
