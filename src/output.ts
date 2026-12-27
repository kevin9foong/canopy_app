import type { ReplyV1 } from "./api";

type Frame = Extract<ReplyV1, { kind: "frame" }>;
/** An answer to a request. The app gives the output of a read as bytes. */
export type Reply =
  | Exclude<ReplyV1, Frame>
  | (Omit<Frame, "bytes"> & { bytes: number[] | Uint8Array });

/** Reads what `ReplyV1::packed` in src/session.rs writes. */
export function unpackReply(packed: ArrayBuffer | number[]): Reply {
  // Tauri gives the bytes as numbers when it cannot use its own protocol.
  const all = new Uint8Array(packed);
  if (all[0] === 2) return { kind: "ended" };
  const header = new DataView(all.buffer, 0, 9);
  return {
    kind: "frame",
    reset: all[0] === 1,
    rows: header.getUint16(1, true),
    cols: header.getUint16(3, true),
    seq: header.getUint32(5, true),
    bytes: all.subarray(9),
  };
}
