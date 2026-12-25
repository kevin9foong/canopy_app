/** Monospace families that people often install, in the order to offer. */
export const knownFonts = [
  "SF Mono",
  "Menlo",
  "Monaco",
  "Fira Code",
  "Cascadia Code",
  "Cascadia Mono",
  "Consolas",
  "Source Code Pro",
  "IBM Plex Mono",
  "Hack",
  "Iosevka",
  "Berkeley Mono",
  "Geist Mono",
  "Commit Mono",
  "Monaspace Neon",
  "Victor Mono",
  "Roboto Mono",
  "Inconsolata",
  "Ubuntu Mono",
  "DejaVu Sans Mono",
  "MesloLGS NF",
  "JetBrainsMono Nerd Font",
  "FiraCode Nerd Font",
  "Hack Nerd Font",
  "Andale Mono",
  "Courier New",
] as const;

const sample = "mmmmmmmmmmlliWW00";

/** The families of the list that this computer has. A family that is not
 * installed draws with the fallback, so its text is as wide as the
 * fallback's with each of two different fallbacks. */
export function installedFonts(
  names: readonly string[],
  width: (font: string) => number,
): string[] {
  const fallbacks = ["monospace", "serif"].map(
    (family) => [family, width(family)] as const,
  );
  return names.filter((name) =>
    fallbacks.some(
      ([family, plain]) => width(`"${name}", ${family}`) !== plain,
    ),
  );
}

/** The width of a line of text in a font list, or nothing when the page
 * cannot measure text. */
export function fontWidth(): ((font: string) => number) | undefined {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return undefined;
  return (font) => {
    context.font = `72px ${font}`;
    return context.measureText(sample).width;
  };
}
