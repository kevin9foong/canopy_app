use super::*;

// Run the reader synchronously inside the native resize, with no thread timing.
fn deliver(grid: &Mutex<Grid>, watch: &OutputWatch, data: &[u8]) {
    let mut reader = grid.try_lock().expect("native resize blocked the reader");
    reader.receive(data);
    watch.publish(&reader);
}

#[test]
fn repaint_uses_new_margin_and_publishes_prompt() {
    let grid = Mutex::new(Grid::new(4, 100));
    grid.lock().unwrap().used = true;
    let watch = OutputWatch::default();
    let repaint = b"\x1b[1;110Hright\x1b[2;1HPS> ";
    resize_grid(&grid, &watch, 4, 120, || {
        deliver(&grid, &watch, repaint);
        Ok(())
    })
    .unwrap();

    let mut g = grid.lock().unwrap();
    let screen = g.parser.screen();
    assert_eq!(screen.size(), (4, 120));
    assert_eq!(screen.contents(), format!("{}right\nPS> ", " ".repeat(109)));
    assert_eq!(screen.cursor_position(), (1, 4));
    assert!(g.has_unread());
    assert_eq!(watch.state.lock().unwrap().seq, repaint.len() as u32);
    assert!(
        matches!(g.read(Some(0)), ReplyV1::Frame { cols: 120, bytes, reset: false, .. } if bytes == repaint)
    );
}

#[test]
fn failed_shrink_keeps_existing_and_incoming_right_edge() {
    let grid = Mutex::new(Grid::new(4, 120));
    let watch = OutputWatch::default();
    deliver(&grid, &watch, b"\x1b[1;110Hbefore");
    let before = grid.lock().unwrap().seq;
    let data = b"\x1b[2;110Hafter";
    let result = resize_grid(&grid, &watch, 4, 100, || {
        deliver(&grid, &watch, data);
        anyhow::bail!("native failure")
    });
    assert!(result.is_err());
    let mut g = grid.lock().unwrap();
    let screen = g.parser.screen();
    assert_eq!(screen.size(), (4, 120));
    let pad = " ".repeat(109);
    assert_eq!(screen.contents(), format!("{pad}before\n{pad}after"));
    assert_eq!(watch.state.lock().unwrap().seq, before + data.len() as u32);
    assert!(
        matches!(g.read(Some(before)), ReplyV1::Frame { bytes, reset: false, .. } if bytes == data)
    );
}

#[test]
fn overflow_preserves_order_and_latest_prompt() {
    for success in [true, false] {
        let grid = Mutex::new(Grid::new(4, 100));
        let watch = OutputWatch::default();
        let mut stream = b"first\r\n".to_vec();
        for i in 0..16000 {
            stream.extend_from_slice(format!("\r{i:05}").as_bytes());
        }
        let col = if success { 110 } else { 90 };
        stream.extend_from_slice(format!("\x1b[3;{col}HPS> ").as_bytes());
        let result = resize_grid(&grid, &watch, 4, 120, || {
            for chunk in stream.chunks(8192) {
                deliver(&grid, &watch, chunk);
            }
            let committed = grid.try_lock().unwrap().seq as usize;
            assert!(committed >= stream.len() - LIMIT);
            anyhow::ensure!(success, "native failure");
            Ok(())
        });
        assert_eq!(result.is_ok(), success);
        let mut g = grid.lock().unwrap();
        let cols = if success { 120 } else { 100 };
        assert_eq!(g.parser.screen().size(), (4, cols));
        assert_eq!(g.seq as usize, stream.len());
        assert_eq!(watch.state.lock().unwrap().seq, g.seq);
        assert!(g.tail.iter().eq(&stream[stream.len() - LIMIT..]));
        let ReplyV1::Frame {
            reset: true, bytes, ..
        } = g.read(Some(0))
        else {
            panic!("stale reader needs a snapshot");
        };
        let mut view = vt100::Parser::new(4, cols, 0);
        view.process(&bytes);
        assert_eq!(
            view.screen().contents(),
            format!("first\n15999\n{}PS> ", " ".repeat(col - 1))
        );
        assert_eq!(view.screen().cursor_position(), (2, col as u16 + 3));
    }
}

#[test]
fn split_csi_and_utf8_survive_resize_boundaries() {
    let grid = Mutex::new(Grid::new(4, 100));
    let watch = OutputWatch::default();
    deliver(&grid, &watch, b"\x1b[1;11");
    resize_grid(&grid, &watch, 4, 120, || {
        deliver(&grid, &watch, b"0H\xe7");
        deliver(&grid, &watch, b"\x95");
        Ok(())
    })
    .unwrap();
    deliver(&grid, &watch, b"\x8c!");
    let g = grid.lock().unwrap();
    assert_eq!(
        g.parser.screen().contents(),
        format!("{}界!", " ".repeat(109))
    );
    assert_eq!(g.parser.screen().cursor_position(), (0, 112));
}

#[test]
fn exit_during_resize_stays_terminal() {
    let grid = Mutex::new(Grid::new(4, 100));
    let watch = OutputWatch::default();
    resize_grid(&grid, &watch, 4, 120, || {
        deliver(&grid, &watch, b"last bytes");
        let mut g = grid.try_lock().unwrap();
        g.ended = true;
        watch.publish(&g);
        Ok(())
    })
    .unwrap();
    let mut g = grid.lock().unwrap();
    assert!(watch.state.lock().unwrap().ended);
    assert!(!g.has_unread());
    assert!(matches!(g.read(None), ReplyV1::Ended));
}

#[test]
fn final_detached_marker_commits_without_another_read() {
    let grid = Mutex::new(Grid::new(4, 100));
    let watch = OutputWatch::default();
    resize_grid(&grid, &watch, 4, 120, || {
        deliver(&grid, &watch, b"DETACHED-1-3\r\n");
        Ok(())
    })
    .unwrap();
    assert_eq!(
        grid.lock().unwrap().parser.screen().contents(),
        "DETACHED-1-3"
    );
}
