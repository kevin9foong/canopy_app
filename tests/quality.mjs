import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import * as prettier from "prettier";
import ts from "typescript";

// Run from the project root, including files not yet staged in Git.
const read = (file) => readFileSync(file, "utf8");
function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

const docs = globSync("**/*.md", {
  exclude: ["**/{node_modules,dist,target,gen}/**", ".tools/**", ".git/**"],
});
let links = 0;
for (const file of docs) {
  // Inline links, images and reference definitions. Check local file paths
  // independently of URL fragments and optional Markdown link titles.
  const targets = /(?:\]\(\s*|^ {0,3}\[[^\]]+\]:\s*)(?:<([^>]+)>|([^\s)]+))/gm;
  for (const match of read(file).matchAll(targets)) {
    const url = match[1] ?? match[2];
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(url)) continue;
    links++;
    try {
      const path = decodeURIComponent(url.split(/[?#]/, 1)[0]);
      if (!existsSync(resolve(dirname(file), path)))
        fail(file + " missing " + url);
    } catch {
      fail(file + " invalid URL " + url);
    }
  }
}
console.log("Checked %d local links in %d documents", links, docs.length);

const config = ts.getParsedCommandLineOfConfigFile(
  resolve("tsconfig.json"),
  {
    strict: true,
    noEmit: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
    noFallthroughCasesInSwitch: true,
  },
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic: report },
);
function report(error) {
  fail(
    ts.formatDiagnostics([error], {
      ...ts.sys,
      getCanonicalFileName: (name) => name,
      getNewLine: () => "\n",
    }),
  );
}
if (config) {
  config.errors.forEach(report);
  const program = ts.createProgram(config.fileNames, config.options);
  ts.getPreEmitDiagnostics(program).forEach(report);
  console.log("Checked %d TypeScript project files", config.fileNames.length);
}

let formatted = 0;
const extensions = "*.{js,mjs,cjs,ts,tsx,jsx,css,html}";
for (const file of globSync([
  extensions,
  "{src,tests,tools,acceptance}/**/" + extensions,
])) {
  const source = read(file);
  if (/^\/\/ Generated from src\/[^\r\n]+\.rs\r?\n/.test(source)) continue;
  if (!(await prettier.check(source, { filepath: file, endOfLine: "auto" }))) {
    fail(
      `Prettier mismatch in ${file}. Run node node_modules/prettier/bin/prettier.cjs --write ${file}`,
    );
  }
  formatted++;
}
console.log("Checked formatting of %d files", formatted);
if (process.exitCode) console.error("Reproduce with node", process.argv[1]);
