use super::*;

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
