const fs = require("node:fs");
const cycle = process.argv[2];
if (!cycle) {
  console.log(
    "PID=" +
      process.ppid +
      " TOKEN=" +
      process.env.CNP_TOKEN +
      " SIZE=" +
      process.stdout.columns +
      "x" +
      process.stdout.rows,
  );
} else {
  const parent = process.ppid;
  const deadline = Date.now() + 120000;
  fs.writeFileSync("ready" + cycle, String(process.pid));
  const interval = setInterval(() => {
    if (
      process.platform === "darwin" &&
      (parent <= 1 || process.ppid !== parent || Date.now() > deadline)
    )
      process.exit(1);
    if (!fs.existsSync("go" + cycle)) return;
    clearInterval(interval);
    for (let n = 1; n <= 3; n++) console.log("DETACHED-" + cycle + "-" + n);
    // The program says that its work is done, as an agent does.
    process.stdout.write("\x1b]7501;state=done\x07");
    if (cycle === "activity") {
      console.log("Waiting for reply");
      const lines = require("node:readline").createInterface({
        input: process.stdin,
      });
      lines.once("line", (value) => {
        console.log(
          value === "continue" ? "Reply received" : "Unexpected reply",
        );
        lines.close();
      });
    }
  }, 25);
}
