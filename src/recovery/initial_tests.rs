use super::*;

fn rect(x: i32, y: i32, width: u32, height: u32) -> Bounds {
    Bounds {
        x,
        y,
        width,
        height,
    }
}

fn geometry(b: Bounds) -> (i32, i32, u32, u32) {
    (b.x, b.y, b.width, b.height)
}

#[test]
fn small_desktop_keeps_the_same_client_on_reattach() {
    let area = rect(0, 0, 1024, 728);
    let first = initial_fit(rect(55, 24, 900, 800), area).unwrap();
    assert_eq!(geometry(first), (55, 0, 900, 664));
    assert!(initial_fit(first, area).is_none());
    assert_eq!(geometry(fit(first, &[area], area)), geometry(first));
}

#[test]
fn roomy_desktop_preserves_native_placement() {
    let area = rect(0, 0, 1920, 1040);
    assert!(initial_fit(rect(310, 90, 900, 800), area).is_none());
}

#[test]
fn left_display_respects_top_taskbar_on_launch_and_reattach() {
    let primary = rect(0, 0, 1920, 1040);
    let left = rect(-1024, 40, 1024, 728);
    let first = initial_fit(rect(-880, 0, 900, 800), left).unwrap();
    assert_eq!(geometry(first), (-920, 40, 900, 664));
    assert_eq!(
        geometry(fit(first, &[primary, left], primary)),
        geometry(first)
    );
}
