export function freshIdentity(lines, marker) {
  const index = lines.indexOf(marker);
  if (index < 0 || index !== lines.lastIndexOf(marker)) return undefined;
  const line = lines[index + 1];
  return /^PID=\d+ TOKEN=\w+ SIZE=\d+x\d+$/.test(line) ? line : undefined;
}
