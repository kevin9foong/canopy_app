const { stdin, stdout } = process;
switch (process.argv[2]) {
  case "paste": {
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    let received = "";
    stdin.on("data", (chunk) => {
      received += chunk;
      if (!received.includes("END") || !received.endsWith("\r")) return;
      stdin.setRawMode(false);
      stdin.pause();
      console.log(
        received === "Canopy\rsecond line\rEND\r"
          ? "Paste verified"
          : "Paste mismatch",
      );
    });
    console.log("Copy [Canopy]");
    console.log("Unicode  café  東京  λ");
    console.log("Raw input ready");
    break;
  }
  case "scroll":
    console.log("HistoryWrap".repeat(32));
    console.log("Hard break");
    for (let n = 1; n <= 300; n++) console.log("Record " + n);
    break;
  default:
    console.log("Grid " + stdout.columns + "x" + stdout.rows);
}
