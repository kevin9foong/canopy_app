process.stdin.setRawMode(true);
process.stdout.write("\x1b[?1049h\x1b[2J\x1b[3;5HCANOPY EDITOR");
process.stdin.on("data", (chunk) => {
  if (!chunk.includes(113)) return;
  process.stdout.write("\x1b[?1049l");
  process.stdin.setRawMode(false);
  process.stdin.pause();
});
