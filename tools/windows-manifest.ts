import { readFileSync } from "node:fs";

function requireValid(condition: boolean) {
  if (!condition) throw new Error("Invalid PE resource layout");
}

function inspect(file: Buffer) {
  const u16 = (offset: number) => file.readUInt16LE(offset);
  const u32 = (offset: number) => file.readUInt32LE(offset);
  const pe = u32(0x3c);
  requireValid(
    u16(0) === 0x5a4d && u32(pe) === 0x4550 && u16(pe + 4) === 0x8664,
  );
  const optional = pe + 24;
  const size = u16(pe + 20);
  requireValid(
    size >= 136 && u16(optional) === 0x20b && u32(optional + 108) >= 3,
  );

  // Map an RVA to file-backed bytes only, including for each manifest payload.
  function locate(rva: number, length: number) {
    requireValid(length > 0);
    for (let i = 0; i < u16(pe + 6); i++) {
      const section = optional + size + i * 40;
      const delta = rva - u32(section + 12);
      if (delta < 0 || delta + length > u32(section + 16)) continue;
      const start = u32(section + 20) + delta;
      requireValid(start + length <= file.length);
      return start;
    }
    throw new Error("Unmapped resource");
  }

  const span = u32(optional + 132);
  if (!span) return [];
  const base = locate(u32(optional + 128), span);
  function entries(offset: number, directories: boolean) {
    requireValid(offset + 16 <= span);
    const count = u16(base + offset + 12) + u16(base + offset + 14);
    requireValid(offset + 16 + count * 8 <= span);
    return Array.from({ length: count }, (_, i) => {
      const entry = base + offset + 16 + i * 8;
      const id = u32(entry);
      const target = u32(entry + 4);
      requireValid(target >>> 31 === Number(directories));
      return { id: id >>> 31 ? "named" : id, offset: target & 0x7fffffff };
    });
  }

  const manifests = [];
  for (const type of entries(0, true)) {
    if (type.id !== 24) continue; // RT_MANIFEST
    for (const name of entries(type.offset, true)) {
      for (const language of entries(name.offset, false)) {
        requireValid(language.offset + 16 <= span);
        const data = base + language.offset;
        const length = u32(data + 4);
        const start = locate(u32(data), length);
        const bytes = file.subarray(start, start + length);
        const encoding =
          bytes.readUInt16LE(0) === 0xfeff ? "utf-16le" : "utf-8";
        // Check the generated manifest tags without printing XML or resource names.
        const xml = new TextDecoder(encoding, { fatal: true })
          .decode(bytes)
          .replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, "");
        manifests.push({ id: name.id, xml });
      }
    }
  }
  return manifests;
}

function check(manifests: { id: number | string; xml: string }[]) {
  if (manifests.length !== 1 || manifests[0].id !== 1)
    return "Embed exactly one RT_MANIFEST resource with ID 1.";
  const { xml } = manifests[0];
  const identities =
    xml.match(/<(?:[\w.-]+:)?assemblyIdentity(?=\s)[^>]*>/g) ?? [];
  if (
    !identities.some(
      (tag: string) =>
        /\sname\s*=\s*["']Microsoft\.Windows\.Common-Controls["']/.test(tag) &&
        /\sversion\s*=\s*["']6\.0\.0\.0["']/.test(tag),
    )
  )
    return "Include Microsoft.Windows.Common-Controls version 6.0.0.0.";
  const levels =
    xml.match(/<(?:[\w.-]+:)?requestedExecutionLevel(?=[\s/>])[^>]*>/g) ?? [];
  if (
    levels.length !== 1 ||
    !/\slevel\s*=\s*["']asInvoker["']/.test(levels[0]) ||
    !/\suiAccess\s*=\s*["']false["']/.test(levels[0])
  )
    return 'Set requestedExecutionLevel to asInvoker with uiAccess="false".';
  const paths = xml.match(/<(?:[\w.-]+:)?longPathAware(?=[\s/>])[^>]*>/g) ?? [];
  if (
    paths.length !== 1 ||
    !/<((?:[\w.-]+:)?longPathAware)(?:\s[^>]*)?>\s*true\s*<\/\1\s*>/.test(xml)
  )
    return "Set longPathAware to true.";
}

function validate() {
  if (process.argv.length !== 3)
    return "Run node tools/windows-manifest.ts EXE.";
  try {
    return check(inspect(readFileSync(process.argv[2])));
  } catch {
    return "Provide a readable x64 PE executable with valid Windows resources.";
  }
}

const problem = validate();
if (problem) {
  console.error("Windows manifest check failed.", problem);
  process.exitCode = 1;
} else {
  console.log("Windows manifest check passed.");
}
