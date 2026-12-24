import "./fonts.css";

export const terminalFont =
  '"JetBrains Mono", "Symbols Nerd Font Mono", "Canopy Symbols", monospace';

// xterm measures a cell once, when the terminal opens. Load every face
// first so the grid is never sized with a fallback font.
export async function loadFonts(fonts: FontFaceSet = document.fonts) {
  const faces = ["400", "700", "italic 400", "italic 700"].map((style) =>
    fonts.load(`${style} 14px "JetBrains Mono"`),
  );
  faces.push(fonts.load('14px "Symbols Nerd Font Mono"', "\ue0b0"));
  await Promise.allSettled(faces);
}
