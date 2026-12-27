// Synthetic output for tests/mac-performance.mjs.
//   agent       an agent at work: some new lines and a status box, 30 times a second
//   screen      a full-screen program that draws every cell again, 60 times a second
//   text FILE   write coloured text of a fixed size to FILE
const [mode, file, megabytes] = process.argv.slice(2);
const words =
  "const session await render frame buffer output terminal pane resize → return value ✓ error 42".split(
    " ",
  );
let seed = 7;
const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
function line(width) {
  let text = "";
  let used = 0;
  while (used < width - 12) {
    const word = words[next(words.length)];
    text += `\x1b[${next(4) ? 38 : 1};5;${next(200) + 20}m${word}\x1b[0m `;
    used += word.length + 1;
  }
  return text;
}
const cols = () => process.stdout.columns || 100;
const rows = () => process.stdout.rows || 30;
if (mode === "text") {
  const lines = [];
  let size = 0;
  while (size < Number(megabytes) * 1e6) {
    const text = line(110) + "\n";
    lines.push(text);
    size += Buffer.byteLength(text);
  }
  require("node:fs").writeFileSync(file, lines.join(""));
} else if (mode === "agent") {
  let tick = 0;
  setInterval(() => {
    const width = Math.min(cols(), 90) - 2;
    const box = [
      "╭" + "─".repeat(width - 2) + "╮",
      "│ " + ("Working… " + tick++).padEnd(width - 4) + " │",
      "╰" + "─".repeat(width - 2) + "╯",
    ].join("\r\n");
    process.stdout.write(
      `\x1b[?25l${tick > 1 ? "\r\x1b[2A\x1b[J" : ""}${line(width)}\r\n${line(width)}\r\n${box}`,
    );
  }, 33);
} else if (mode === "screen") {
  let tick = 0;
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  process.on("SIGINT", () => {
    process.stdout.write("\x1b[?25h\x1b[?1049l", () => process.exit());
  });
  setInterval(() => {
    tick++;
    let frame = "\x1b[H";
    for (let y = 0; y < rows(); y++) {
      if (y) frame += "\r\n";
      for (let x = 0; x < cols(); x += 4) {
        const c = 16 + ((x + y * 3 + tick) % 216);
        frame += `\x1b[38;5;${c};48;5;${232 + ((x + tick) % 12)}m`;
        frame += String.fromCharCode(33 + ((x * 7 + y + tick) % 90)).repeat(
          Math.min(4, cols() - x),
        );
      }
    }
    process.stdout.write(frame + "\x1b[0m");
  }, 16);
}
