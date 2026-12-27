use super::*;

#[test]
fn snapshot_leaves_a_text_base_ready_for_combining_marks() {
    for alternate in [false, true] {
        let mut grid = Grid::new(4, 32);
        if alternate {
            grid.push(b"primary\x1b[?1049h");
        }
        grid.push(b"\x1b[?2004h\x1b[?1h\x1b[31me");
        let snapshot = grid.snapshot();
        // Any trailing mode command resets xterm's preceding character.
        assert!(snapshot.ends_with(b"e"));
        let mut restored = vt100::Parser::new(4, 32, 0);
        restored.process(&snapshot);
        assert_same_grid(grid.parser.screen(), restored.screen());
        assert_eq!(
            grid.parser.screen().input_mode_formatted(),
            restored.screen().input_mode_formatted()
        );
    }
}

#[test]
fn encoded_csi_erases_display_or_history_without_changing_live_bytes() {
    for (stream, expected, row) in [
        ("A\u{9b}2JZ", " Z", 0),
        ("OLD\r\nB\r\nC\r\nD\r\nA\u{9b}3JZ", "B\nC\nD\nAZ", 3),
    ] {
        let data = stream.as_bytes();
        for split in 0..=data.len() {
            let mut grid = Grid::new(4, 32);
            let before = grid.seq;
            grid.push(&data[..split]);
            grid.push(&data[split..]);
            let ReplyV1::Frame {
                reset: false,
                bytes,
                ..
            } = grid.read(Some(before))
            else {
                panic!("lost live delta at {split}")
            };
            assert_eq!(bytes, data);
            assert_eq!(grid.parser.screen().contents(), expected, "split {split}");
            assert_eq!(grid.parser.screen().cursor_position(), (row, 2));
            let snapshot = grid.snapshot();
            assert!(!snapshot.windows(3).any(|w| w == b"OLD"));
            let mut restored = vt100::Parser::new(4, 32, 0);
            restored.process(&snapshot);
            assert_same_grid(grid.parser.screen(), restored.screen());
        }
    }
}

#[test]
fn unfinished_encoded_csi_survives_a_previous_escape_in_the_tail() {
    for command in ["2JZ", "3JZ", "12;4H!"] {
        let data = format!("\u{9b}{command}");
        let canonical = format!("\x1b[{command}");
        // Stop before the final byte, including a split inside U+009B.
        for split in 1..=data.len() - 2 {
            let mut grid = Grid::new(16, 32);
            grid.push(b"\x1b[0mA");
            let prefix = &data.as_bytes()[..split];
            grid.push(prefix);
            let snapshot = grid.snapshot();
            assert!(
                snapshot.ends_with(prefix)
                    || (split >= 2 && snapshot.ends_with(&canonical.as_bytes()[..split])),
                "missing prefix for {command} at {split}"
            );
            let before = grid.seq;
            let suffix = &data.as_bytes()[split..];
            grid.push(suffix);
            let ReplyV1::Frame {
                reset: false,
                bytes,
                ..
            } = grid.read(Some(before))
            else {
                panic!("lost suffix at {split}")
            };
            assert_eq!(bytes, suffix);
            let mut expected = vt100::Parser::new(16, 32, 0);
            expected.process(b"\x1b[0mA");
            expected.process(canonical.as_bytes());
            assert_same_grid(expected.screen(), grid.parser.screen());
        }
    }
}

#[test]
fn ordinary_utf8_around_encoded_controls_survives_chunking() {
    let text = "£°\u{9d}2;£ÜPRIVATE\u{9c}°£";
    for size in 1..=text.len() {
        let mut grid = Grid::new(4, 32);
        for chunk in text.as_bytes().chunks(size) {
            grid.push(chunk);
        }
        assert_eq!(grid.parser.screen().contents(), "£°°£");
        let mut restored = vt100::Parser::new(4, 32, 0);
        restored.process(&grid.snapshot());
        assert_same_grid(grid.parser.screen(), restored.screen());
    }
}

#[test]
fn encoded_control_strings_hide_payloads_and_end_at_st() {
    for start in [
        "\u{9d}2;", "\u{90}q", "\u{98}", "\u{9e}", "\u{9f}", "\x1b]2;", "\x1bPq",
    ] {
        for end in ["\u{9c}", "\x1b\\"] {
            let text = format!("A{start}ÜPRIVATE🌲{end}界B");
            let mut grid = Grid::new(4, 32);
            let seq = grid.seq;
            for byte in text.as_bytes().chunks(1) {
                grid.push(byte);
                assert!(!String::from_utf8_lossy(&grid.snapshot()).contains("PRIVATE"));
            }
            assert_eq!(grid.parser.screen().contents(), "A界B", "{text:?}");
            let ReplyV1::Frame {
                reset: false,
                bytes,
                ..
            } = grid.read(Some(seq))
            else {
                panic!("lost delta")
            };
            assert_eq!(bytes, text.as_bytes());
        }
    }
}

fn check_remounts(prefix: &[u8], stream: &[u8]) {
    let mut live = vt100::Parser::new(3, 32, 0);
    live.process(prefix);
    live.process(stream);
    assert_eq!(live.screen().contents(), "A界B");

    for split in 0..=stream.len() {
        let mut grid = Grid::new(3, 32);
        grid.push(prefix);
        grid.push(&stream[..split]);
        let ReplyV1::Frame {
            mut seq,
            rows,
            cols,
            reset: true,
            bytes,
        } = grid.read(None)
        else {
            panic!("expected reset at {split}")
        };
        assert!(!String::from_utf8_lossy(&bytes).contains("PRIVATE"));
        let mut view = vt100::Parser::new(rows, cols, 0);
        view.process(&bytes);
        assert_same_grid(grid.parser.screen(), view.screen());

        for byte in stream[split..].chunks(1) {
            grid.push(byte);
            let ReplyV1::Frame {
                seq: next,
                reset: false,
                bytes,
                ..
            } = grid.read(Some(seq))
            else {
                panic!("expected delta after reset at {split}")
            };
            assert_eq!(bytes, byte);
            seq = next;
            view.process(&bytes);
            assert_same_grid(grid.parser.screen(), view.screen());
        }
        assert_same_grid(live.screen(), view.screen());
    }
}

#[test]
fn osc_and_dcs_remount_at_every_byte() {
    for control in [
        "\x1b]0;PRIVATE🌲title\x07",
        "\x1b]2;PRIVATE🌲title\x1b\\",
        "\x1bP1;2qPRIVATEdata\x1b\\",
        "\x1b]2;PRIVATEtitle\x18",
        "\x1bPqPRIVATEdata\x1a",
    ] {
        check_remounts(b"", format!("A{control}界B").as_bytes());
    }
}

#[test]
fn osc_remount_across_lookback_and_tail_eviction() {
    // Sweep the meaningful boundaries without replaying every padding
    // byte against every possible split of a full ring.
    for padding in [120, LIMIT - 8] {
        let mut prefix = b"A\x1b]2;".to_vec();
        prefix.extend(vec![b'x'; padding]);
        check_remounts(&prefix, "PRIVATE🌲title\x1b\\界B".as_bytes());
    }
}

#[test]
fn utf8_continuations_never_terminate_device_data_in_the_grid() {
    for code in ["Pq", "X", "^", "_"] {
        let mut grid = Grid::new(3, 32);
        for byte in format!("A\x1b{code}ÜPRIVATE\x07MORE\x1b\\B")
            .as_bytes()
            .chunks(1)
        {
            grid.push(byte);
            assert!(!String::from_utf8_lossy(&grid.snapshot()).contains("PRIVATE"));
        }
        assert_eq!(grid.parser.screen().contents(), "AB");
    }
}

#[test]
fn overflow_mid_control_discards_payload_but_live_deltas_are_exact() {
    for (start, end) in [
        (&b"\x1b]2;PRIVATE"[..], &b"last\x07"[..]),
        (&b"\x1bP$qPRIVATE"[..], &b"last\x1b\\"[..]),
    ] {
        let mut grid = Grid::new(3, 32);
        grid.push(b"first");
        let before = grid.seq;
        grid.push(start);
        let ReplyV1::Frame {
            seq,
            bytes,
            reset: false,
            ..
        } = grid.read(Some(before))
        else {
            panic!()
        };
        assert_eq!(bytes, start);
        for _ in 0..9 {
            grid.push(&[b'x'; 8192]);
        }
        let ReplyV1::Frame {
            seq,
            bytes,
            reset: true,
            ..
        } = grid.read(Some(seq))
        else {
            panic!()
        };
        assert!(bytes.len() < 256);
        let mut restored = vt100::Parser::new(3, 32, 0);
        restored.process(&bytes);
        grid.push(end);
        grid.push(b"second\x1b]0;PRIVATE\x07!");
        let ReplyV1::Frame {
            bytes,
            reset: false,
            ..
        } = grid.read(Some(seq))
        else {
            panic!()
        };
        restored.process(&bytes);
        assert_eq!(restored.screen().contents(), "firstsecond!");
        assert_same_grid(grid.parser.screen(), restored.screen());
        assert!(!String::from_utf8_lossy(&grid.snapshot()).contains("PRIVATE"));
        assert_eq!(grid.tail.len(), LIMIT);
    }
}

#[test]
fn reset_discards_the_previous_history_boundary() {
    for depth in [1, 3, 50, HISTORY_ROWS] {
        let mut grid = Grid::new(3, 24);
        let labels = b"repeated\r\n".repeat(depth);
        grid.push(&labels);
        grid.push(b"old-a\r\nold-b\r\nold-c\x1b[3J\x1b");
        grid.push(b"c");
        grid.push(&labels);
        grid.push(b"a\r\nb\r\nc");
        let mut restored = vt100::Parser::new(3, 24, HISTORY_ROWS + 1);
        restored.process(&grid.snapshot());
        assert_eq!(restored.screen().contents(), "a\nb\nc");
        restored.screen_mut().set_scrollback(HISTORY_ROWS + 1);
        assert_eq!(restored.screen().scrollback(), depth);
        assert!(restored.screen().contents().starts_with("repeated\n"));
    }
}

#[test]
fn a_repeated_character_is_in_the_snapshot() {
    for (stream, expected) in [
        // Claude Code draws the lines around its prompt like this.
        (
            "\x1b[38;2;136;136;136m─\x1b[29b─\r\n>",
            "─".repeat(31) + "\n>",
        ),
        // They also cover text that was there before.
        (
            "─ tc is failing failures:\r─\x1b[29b─\r\n>",
            "─".repeat(31) + "\n>",
        ),
        ("a\x1b[bZ", "aaZ".into()),
        ("a\x1b[0bZ", "aaZ".into()),
        ("a\u{9b}3bZ", "aaaaZ".into()),
        ("界\x1b[2bZ", "界界界Z".into()),
        ("e\u{301}\x1b[2bZ", "e\u{301}e\u{301}e\u{301}Z".into()),
        ("\x1b[44m \x1b[3b\x1b[mZ", "    Z".into()),
        // A repeat wraps like other text, past 255 characters too.
        ("a\x1b[299bZ", "a".repeat(300) + "Z"),
        // xterm repeats only a character that comes right before.
        ("a\x1b[m\x1b[3bZ", "aZ".into()),
        ("a\x1b[2b\x1b[3bZ", "aaaZ".into()),
        ("a\x1b[>0q\x1b[3bZ", "aZ".into()),
        ("a\r\n\x1b[3bZ", "a\nZ".into()),
        ("a\x1b[?3bZ", "aZ".into()),
    ] {
        let data = stream.as_bytes();
        for split in 0..=data.len() {
            let mut grid = Grid::new(12, 32);
            let before = grid.seq;
            grid.push(&data[..split]);
            grid.push(&data[split..]);
            assert_eq!(
                grid.parser.screen().contents(),
                expected,
                "{stream:?} split {split}"
            );
            let ReplyV1::Frame {
                reset: false,
                bytes,
                ..
            } = grid.read(Some(before))
            else {
                panic!("lost live delta at {split}")
            };
            assert_eq!(bytes, data);
            let mut restored = vt100::Parser::new(12, 32, 0);
            restored.process(&grid.snapshot());
            assert_same_grid(grid.parser.screen(), restored.screen());
        }
    }
}
