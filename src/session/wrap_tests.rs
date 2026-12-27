use super::*;
use vt100::Parser;

fn reset(grid: &mut Grid, after: Option<u32>) -> (Parser, u32) {
    let ReplyV1::Frame {
        rows,
        cols,
        seq,
        reset: true,
        bytes,
    } = grid.read(after)
    else {
        panic!("expected snapshot")
    };
    let mut view = Parser::new(rows, cols, HISTORY_ROWS);
    view.process(&bytes);
    (view, seq)
}

fn delta(grid: &mut Grid, view: &mut Parser, after: u32, data: &[u8]) -> u32 {
    grid.push(data);
    let ReplyV1::Frame {
        seq,
        reset: false,
        bytes,
        ..
    } = grid.read(Some(after))
    else {
        panic!("expected delta")
    };
    assert_eq!(bytes, data);
    view.process(&bytes);
    seq
}

fn compare(grid: &Grid, view: &Parser, wraps: &[bool]) {
    assert_same_grid(grid.parser.screen(), view.screen());
    let mut live = grid.parser.screen().clone();
    let mut replay = view.screen().clone();
    for screen in [&mut live, &mut replay] {
        screen.set_scrollback(HISTORY_ROWS);
        assert_eq!(screen.scrollback(), wraps.len());
    }
    for (i, &wrapped) in wraps.iter().enumerate() {
        let offset = wraps.len() - i;
        live.set_scrollback(offset);
        replay.set_scrollback(offset);
        assert_eq!(live.row_wrapped(0), wrapped, "fixture row {i}");
        assert_eq!(replay.row_wrapped(0), wrapped, "restored row {i}");
        assert_eq!(replay.contents(), live.contents(), "offset {offset}");
        for col in 0..live.size().1 {
            assert_eq!(
                replay.cell(0, col),
                live.cell(0, col),
                "row {i}, column {col}"
            );
        }
    }
}

fn wrapped_grid() -> Grid {
    let mut grid = Grid::new(3, 6);
    // A hard break at the margin, then two soft breaks in history.
    // The wide glyph ends exactly at the history/viewport boundary.
    grid.push("HARD!!\r\n\x1b[31mabcdef\x1b[32m1234界\x1b[0mGHIJKLmn\r\n>".as_bytes());
    grid
}

fn boundary_grid() -> Grid {
    let mut grid = Grid::new(3, 6);
    grid.push(b"abcdefG\r\n2\r\n3");
    grid
}

fn check_boundary(grid: &mut Grid, offset: usize, wrapped: bool, next: &str) {
    let (mut view, _) = reset(grid, None);
    let screen = view.screen_mut();
    screen.set_scrollback(offset);
    assert_eq!(screen.scrollback(), offset);
    assert_eq!(screen.row_wrapped(0), wrapped);
    assert_eq!(
        screen.rows(0, 6).take(2).collect::<Vec<_>>(),
        ["abcdef", next]
    );
}

#[test]
fn split_home_erase_breaks_history_wrap() {
    for erase in ["J", "0J", "2J", "K", "0K", "2K"] {
        let mut grid = boundary_grid();
        for byte in format!("\x1b[H\x1b[{erase}new").bytes() {
            grid.push(&[byte]);
        }
        check_boundary(&mut grid, 1, false, "new");
    }
}

#[test]
fn erase_follows_old_row_when_identical_text_scrolls_in_same_chunk() {
    let mut grid = boundary_grid();
    grid.push(b"\x1b[H\x1b[2JabcdefG\r\n2\r\n3");
    check_boundary(&mut grid, 2, false, "abcdef");
    check_boundary(&mut grid, 1, true, "G");
}

#[test]
fn unrelated_erases_and_string_payloads_preserve_history_wrap() {
    for data in [
        "\x1b[1;2H\x1b[J",
        "\x1b[1;2H\x1b[K",
        "\x1b[2;1H\x1b[2K",
        "\x1b[?1049h\x1b[H\x1b[2Jedit\x1b[?1049l",
        "\x1b[H\x1b]0;[2J\x07\x1bPq[2K\x1b\\",
    ] {
        let mut grid = boundary_grid();
        grid.push(data.as_bytes());
        check_boundary(&mut grid, 1, true, "G");
    }
}

#[test]
fn colored_history_wraps_across_viewport_after_reset_and_overflow() {
    let mut grid = wrapped_grid();
    let (view, seq) = reset(&mut grid, None);
    compare(&grid, &view, &[false, true, true]);
    grid.push(&vec![0; UNREAD + 1]);
    let (view, _) = reset(&mut grid, Some(seq));
    compare(&grid, &view, &[false, true, true]);
}

#[test]
fn editor_exit_restores_wraps_and_continues_scrolling() {
    let mut grid = wrapped_grid();
    grid.push(b"\x1b[?1049h\x1b[Hedit");
    let (mut view, seq) = reset(&mut grid, None);
    assert_same_grid(grid.parser.screen(), view.screen());
    let seq = delta(&mut grid, &mut view, seq, b"\x1b[?1049l");
    compare(&grid, &view, &[false, true, true]);
    delta(&mut grid, &mut view, seq, b"1234567");
    compare(&grid, &view, &[false, true, true, true]);
}

#[test]
fn resized_history_preserves_physical_rows_without_joining_old_width() {
    for (cols, first, second) in [(4, "abcd", "1234"), (8, "abcdef", "123456")] {
        let mut grid = Grid::new(3, 6);
        grid.push(b"abcdef123456AB\r\nCD\r\n>");
        grid.parser.screen_mut().set_size(3, cols);
        let (mut view, _) = reset(&mut grid, None);
        assert_same_grid(grid.parser.screen(), view.screen());
        let screen = view.screen_mut();
        screen.set_scrollback(HISTORY_ROWS);
        assert_eq!(screen.scrollback(), 2);
        assert!(!screen.row_wrapped(0));
        assert!(!screen.row_wrapped(1));
        assert_eq!(
            screen.rows(0, cols).collect::<Vec<_>>(),
            [first, second, "AB"]
        );
    }
}

#[test]
fn wrapped_history_budget_includes_markers_and_only_keeps_whole_rows() {
    let mut grid = Grid::new(3, 400);
    grid.push(&vec![b'x'; 400 * 1010]);
    let (bytes, continues) = history_bytes(grid.parser.screen_mut(), None, &grid.breaks);
    assert!(continues);
    assert!(bytes.len() <= HISTORY_BYTES);
    let (mut view, _) = reset(&mut grid, None);
    assert_same_grid(grid.parser.screen(), view.screen());
    let screen = view.screen_mut();
    screen.set_scrollback(HISTORY_ROWS);
    let kept = screen.scrollback();
    assert!((600..HISTORY_ROWS).contains(&kept));
    for offset in 1..=kept {
        screen.set_scrollback(offset);
        assert!(screen.row_wrapped(0));
        assert_eq!(screen.rows(0, 400).next().unwrap(), "x".repeat(400));
    }
}

#[test]
fn identical_wraps_survive_eviction_and_terminal_reset() {
    let mut grid = boundary_grid();
    grid.push(b"\x1b[H\x1b[2J");
    grid.push(&b"abcdef".repeat(HISTORY_ROWS + 2));
    check_boundary(&mut grid, HISTORY_ROWS, false, "abcdef");
    check_boundary(&mut grid, 1, true, "abcdef");
    grid.push(b"abcdef");
    check_boundary(&mut grid, HISTORY_ROWS, true, "abcdef");
    assert!(grid.breaks.0.is_empty());

    let mut grid = boundary_grid();
    grid.push(b"\x1b[H\x1b[2J\x1bcabcdefG\r\n2\r\n3");
    check_boundary(&mut grid, 1, true, "G");
}
