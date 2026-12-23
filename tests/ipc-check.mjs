import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

function checkCompatibility() {
  const program = ts.createProgram(["tests/contracts/check.ts"], {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length) {
    throw Error(
      "Incompatible IPC V1. Restore the V1 shape in the Rust type, or add a " +
        "new protocol version for a breaking change. V1 stays frozen.\n" +
        ts.formatDiagnostics(diagnostics, {
          getCurrentDirectory: ts.sys.getCurrentDirectory,
          getCanonicalFileName: (name) => name,
          getNewLine: () => "\n",
        }),
    );
  }
}

const testFile = /\.(test|spec)\.[cm]?[jt]sx?$/i;
function checkImports(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  function check(specifier) {
    if (!specifier || !ts.isStringLiteralLike(specifier))
      throw Error(file + " requires a literal module path");
    const name = specifier.text.replaceAll("\\", "/").split(/[?#]/)[0];
    if (file !== "src/client.ts" && /(^|\/)@tauri-apps\//i.test(name)) {
      throw Error(
        file +
          " must use src/client.ts for Tauri. Export a function there and import it.",
      );
    }
    if (
      !testFile.test(file) &&
      (/(^|\/)(tests|__tests__|vitest|@vitest|playwright(?:-core)?|@playwright)(\/|$)/i.test(
        name,
      ) ||
        /\.(test|spec)(\.|$)/i.test(name))
    ) {
      throw Error(file + " imports test code " + name);
    }
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) check(node.moduleSpecifier);
    } else if (ts.isExternalModuleReference(node)) check(node.expression);
    else if (ts.isImportTypeNode(node)) check(node.argument.literal);
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    )
      check(node.arguments[0]);
    ts.forEachChild(node, visit);
  }
  visit(source);
}

function negativeControls() {
  for (const example of [
    'export * from "@tauri-apps/api/core"',
    'import("@tauri-apps/api/event")',
    'require("@tauri-apps/api/core")',
  ])
    assert.throws(
      () => checkImports("src/view.tsx", example),
      /must use src\/client/,
    );
  assert.throws(
    () => checkImports("src/client.ts", 'import "../tests/fake"'),
    /imports test code/,
  );

  const dir = mkdtempSync(join(tmpdir(), "canopy-ipc-"));
  try {
    cpSync("tests/contracts", join(dir, "tests/contracts"), {
      recursive: true,
    });
    mkdirSync(join(dir, "src"));
    cpSync("src/managed-api.ts", join(dir, "src/managed-api.ts"));
    cpSync("src/queue-api.ts", join(dir, "src/queue-api.ts"));
    cpSync("src/progress-api.ts", join(dir, "src/progress-api.ts"));
    cpSync("src/control-api.ts", join(dir, "src/control-api.ts"));
    cpSync("src/board-api.ts", join(dir, "src/board-api.ts"));
    cpSync("src/projects.ts", join(dir, "src/projects.ts"));
    cpSync("src/layout.ts", join(dir, "src/layout.ts"));
    cpSync("src/catalog.ts", join(dir, "src/catalog.ts"));
    const stale = readFileSync("tests/contracts/v1.ts", "utf8").replace(
      "seq: number",
      "seq: string",
    );
    writeFileSync(join(dir, "src/api.ts"), stale);
    const child = spawnSync(
      process.execPath,
      [process.argv[1], "--contract-only"],
      {
        cwd: dir,
        encoding: "utf8",
        windowsHide: true,
        timeout: 30000,
      },
    );
    if (child.error) throw child.error;
    assert.equal(child.status, 1, child.stderr);
    assert.match(child.stderr, /Incompatible IPC V1[\s\S]*TS2344[\s\S]*seq/);
    console.log(
      "Rejected stale frame.seq (string) in isolated subprocess, exit 1, TS2344",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

checkCompatibility();
if (process.argv[2] !== "--contract-only") {
  for (const path of readdirSync("src", { recursive: true })) {
    if (!/\.[cm]?[jt]sx?$/i.test(path)) continue;
    const file = "src/" + path.replaceAll("\\", "/");
    checkImports(file, readFileSync(file, "utf8"));
  }
  negativeControls();
  console.log(
    "IPC V1 compatibility, client boundary and test isolation passed",
  );
}
