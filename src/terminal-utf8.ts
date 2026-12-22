// xterm can lose U+200D across writes split after E2 80. Hold only a
// possible unfinished scalar and leave decoding (including errors) to xterm.
export class TerminalUtf8 {
  private pending?: Uint8Array;

  // xterm 6 internally splits writes above 128 KiB without checking UTF-8
  // boundaries. Feed one PTY-sized block at a time, plus up to 3 saved bytes.
  *parts(frame: Uint8Array, reset: boolean) {
    const limit = 65536;
    for (let i = 0; i < frame.length || i === 0; i += limit) {
      const chunk =
        frame.length <= limit ? frame : frame.subarray(i, i + limit);
      const bytes = this.push(chunk, reset && i === 0);
      if (bytes.length) yield bytes;
    }
  }

  push(chunk: Uint8Array, reset = false): Uint8Array {
    if (reset) this.pending = undefined;
    if (!chunk.length) return chunk;
    if (this.pending) {
      const joined = new Uint8Array(this.pending.length + chunk.length);
      joined.set(this.pending);
      joined.set(chunk, this.pending.length);
      this.pending = undefined;
      chunk = joined;
    }

    const end = chunk.length;
    if (chunk[end - 1] < 0x80) return chunk;
    let start = end - 1;
    while ((chunk[start] & 0xc0) === 0x80) {
      if (start === 0 || end - start === 3) return chunk;
      start--;
    }
    const lead = chunk[start];
    if (lead < 0xc2 || lead > 0xf4) return chunk;
    const width = lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
    if (end - start >= width) return chunk;

    // Reject overlong encodings, surrogates and values above U+10FFFF.
    if (start + 1 < end) {
      const second = chunk[start + 1];
      if (
        (lead === 0xe0 && second < 0xa0) ||
        (lead === 0xed && second > 0x9f) ||
        (lead === 0xf0 && second < 0x90) ||
        (lead === 0xf4 && second > 0x8f)
      )
        return chunk;
    }
    this.pending = new Uint8Array(chunk.subarray(start));
    return chunk.subarray(0, start);
  }
}
