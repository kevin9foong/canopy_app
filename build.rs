fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        tauri_build::build();
        return;
    }

    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu") {
        // Recent MinGW adds a second RT_MANIFEST with the same resource ID.
        // Keep Tauri's icon and merged manifest, and leave the compiler's
        // startup objects and every other resource alone.
        let script = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap())
            .join("canopy-resources.ld");
        std::fs::write(
            &script,
            "SECTIONS { /DISCARD/ : { *default-manifest.o(.rsrc) } } INSERT BEFORE .rsrc;\n",
        )
        .expect("write MinGW resource filter");
        println!("cargo:rustc-link-arg=-T{}", script.display());
    }
    let windows =
        tauri_build::WindowsAttributes::new().app_manifest(include_str!("src/windows.manifest"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("build Windows resources");
}
