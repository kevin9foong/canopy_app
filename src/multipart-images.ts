import type { ImageAddon } from "@xterm/addon-image";
import { inlineHandler } from "./unsized-images";

const equals = 61;
const longestName = "MultipartFile".length;
// Room for the arguments of a picture, next to its data.
const argumentRoom = 4096;
// The add-on gets the picture in pieces of this many characters.
const piece = 65_536;

/**
 * Shows an inline picture that a program sends in parts.
 *
 * The imgcat of iTerm2 sends a picture as many short sequences, because
 * some programs between it and the terminal drop a long one:
 * "MultipartFile=" with the arguments, "FilePart=" with some of the data
 * for each part, and "FileEnd". The image add-on knows only "File=", with
 * the arguments and all the data in one sequence.
 *
 * The add-on's handler is wrapped. The parts are put together as the one
 * sequence, which the handler gets when the picture ends. Every other
 * sequence passes straight through. Call this after unsizedImages(), so
 * that a picture in parts can come without its size too.
 */
export function multipartImages(addon: ImageAddon) {
  const found = inlineHandler(addon);
  if (!found) return false;
  const { handler, most } = found;
  const { start, put, end, reset } = handler;
  const limit = most + argumentRoom;

  let state: "name" | "pass" | "arguments" | "part" = "name";
  let name = "";
  // The picture so far, as one "File=" sequence. The room doubles when it
  // is full, so that many short parts take no more than their characters.
  let picture: Uint8Array | undefined;
  let length = 0;

  const add = (data: ArrayLike<number>) => {
    if (!picture) return;
    const next = length + data.length;
    // The picture is kept as bytes. A character that takes more than one
    // is no part of a picture, and would come out as another letter.
    if (next > limit || Array.prototype.some.call(data, (code) => code > 127)) {
      picture = undefined;
      return;
    }
    if (next > picture.length) {
      const larger = new Uint8Array(Math.min(limit, next * 2));
      larger.set(picture.subarray(0, length));
      picture = larger;
    }
    picture.set(data, length);
    length = next;
  };
  const codes = (text: string) =>
    Uint32Array.from(text, (char) => char.charCodeAt(0));
  const pass = () => {
    state = "pass";
    put.call(handler, codes(name), 0, name.length);
  };

  handler.start = () => {
    state = "name";
    name = "";
    start.call(handler);
  };

  handler.put = (data, from, to) => {
    if (state === "name") {
      while (from < to && data[from] !== equals && name.length <= longestName)
        name += String.fromCharCode(data[from++]);
      if (from === to) return;
      if (data[from] === equals && name === "MultipartFile") {
        state = "arguments";
        picture = new Uint8Array(piece);
        length = 0;
        add(codes("File"));
      } else if (data[from] === equals && name === "FilePart") {
        state = "part";
        from++;
      } else pass();
    }
    if (state === "pass") put.call(handler, data, from, to);
    else add(data.subarray(from, to));
  };

  handler.end = (success) => {
    if (state === "name" && name !== "FileEnd") pass();
    if (state === "pass") return end.call(handler, success);
    if (state === "arguments") add(codes(":"));
    const whole = state === "name" && success ? picture : undefined;
    if (state === "name" || !success) picture = undefined;
    // The add-on gets nothing of a sequence that shows no picture.
    if (!whole) return end.call(handler, false);
    for (let at = 0; at < length; at += piece) {
      const some = Uint32Array.from(
        whole.subarray(at, Math.min(at + piece, length)),
      );
      put.call(handler, some, 0, some.length);
    }
    return end.call(handler, true);
  };

  handler.reset = () => {
    picture = undefined;
    reset?.call(handler);
  };
  return true;
}
