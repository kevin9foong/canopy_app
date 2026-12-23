/// Compare a generated TypeScript file with its Rust types, or rewrite it when
/// UPDATE_BINDINGS is set.
pub fn check(path: &str, source: &str) {
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::write(path, source).unwrap();
    }
    let current = std::fs::read_to_string(path).unwrap().replace("\r\n", "\n");
    assert!(
        current == source,
        "{path} does not match its Rust types. Set UPDATE_BINDINGS=1 for \
         `node dev.mjs cargo test --locked bindings_match`, then review the diff."
    );
}
