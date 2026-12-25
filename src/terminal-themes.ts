import type { ITheme } from "@xterm/xterm";

/** A named set of terminal colours, for a dark or a light window. */
export interface Colours {
  id: string;
  name: string;
  light: boolean;
  theme: ITheme & { background: string; foreground: string };
}

// The values are those of each theme as the iTerm2-Color-Schemes collection
// publishes it for terminals.
const table: [string, string, boolean, string][] = [
  [
    "catppuccin-mocha",
    "Catppuccin Mocha",
    false,
    "1e1e2e cdd6f4 f5e0dc 1e1e2e f5e0dc 1e1e2e 45475a f38ba8 a6e3a1 f9e2af 89b4fa f5c2e7 94e2d5 bac2de 585b70 f7aec2 c2ecbf fcd682 aeccfc f398da b1eae1 a6adc8",
  ],
  [
    "dracula",
    "Dracula",
    false,
    "282a36 f8f8f2 f8f8f2 282a36 44475a ffffff 21222c ff5555 50fa7b f1fa8c bd93f9 ff79c6 8be9fd f8f8f2 6272a4 ff6e6e 69ff94 ffffa5 d6acff ff92df a4ffff ffffff",
  ],
  [
    "gruvbox-dark",
    "Gruvbox Dark",
    false,
    "282828 ebdbb2 ebdbb2 282828 665c54 ebdbb2 282828 cc241d 98971a d79921 458588 b16286 689d6a a89984 928374 fb4934 b8bb26 fabd2f 83a598 d3869b 8ec07c ebdbb2",
  ],
  [
    "nord",
    "Nord",
    false,
    "2e3440 d8dee9 eceff4 282828 eceff4 4c566a 3b4252 bf616a a3be8c ebcb8b 81a1c1 b48ead 88c0d0 e5e9f0 596377 bf616a a3be8c ebcb8b 81a1c1 b48ead 8fbcbb eceff4",
  ],
  [
    "rose-pine",
    "Rosé Pine",
    false,
    "191724 e0def4 e0def4 191724 403d52 e0def4 26233a eb6f92 31748f f6c177 9ccfd8 c4a7e7 ebbcba e0def4 6e6a86 eb6f92 31748f f6c177 9ccfd8 c4a7e7 ebbcba e0def4",
  ],
  [
    "tokyo-night",
    "Tokyo Night",
    false,
    "1a1b26 c0caf5 c0caf5 15161e 33467c c0caf5 15161e f7768e 9ece6a e0af68 7aa2f7 bb9af7 7dcfff a9b1d6 414868 ff899d 9fe044 faba4a 8db0ff c7a9ff a4daff c0caf5",
  ],
  [
    "tomorrow-night",
    "Tomorrow Night",
    false,
    "1d1f21 c5c8c6 c5c8c6 1d1f21 373b41 c5c8c6 000000 cc6666 b5bd68 f0c674 81a2be b294bb 8abeb7 ffffff 4c4c4c cc6666 b5bd68 f0c674 81a2be b294bb 8abeb7 ffffff",
  ],
  [
    "catppuccin-latte",
    "Catppuccin Latte",
    true,
    "eff1f5 4c4f69 dc8a78 eff1f5 dc8a78 eff1f5 bcc0cc d20f39 40a02b df8e1d 1e66f5 ea76cb 179299 5c5f77 acb0be e7103f 46b02f e49931 3878f6 ef95d7 19a1a8 6c6f85",
  ],
  [
    "github-light",
    "GitHub Light",
    true,
    "ffffff 1f2328 0969da 3c9cff 1f2328 ffffff 1f2328 cf222e 116329 4d2d00 0969da 8250df 1b7c83 59636e 393f46 a40e26 1a7f37 633c01 218bff a475f9 3192aa 818b98",
  ],
  [
    "gruvbox-light",
    "Gruvbox Light",
    true,
    "fbf1c7 3c3836 3c3836 fbf1c7 3c3836 fbf1c7 fbf1c7 cc241d 98971a d79921 458588 b16286 689d6a 7c6f64 928374 9d0006 79740e b57614 076678 8f3f71 427b58 3c3836",
  ],
  [
    "rose-pine-dawn",
    "Rosé Pine Dawn",
    true,
    "faf4ed 575279 575279 faf4ed dfdad9 575279 f2e9e1 b4637a 286983 ea9d34 56949f 907aa9 d7827e 575279 9893a5 b4637a 286983 ea9d34 56949f 907aa9 d7827e 575279",
  ],
];

const luminance = (colour: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const part = parseInt(colour.slice(at, at + 2), 16) / 255;
    return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** The contrast of two colours, from 1 to 21. */
export const contrast = (a: string, b: string) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

const fields = [
  "background",
  "foreground",
  "cursor",
  "cursorAccent",
  "selectionBackground",
  "selectionForeground",
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

export const colourThemes: readonly Colours[] = table.map(
  ([id, name, light, values]) => {
    const theme: Colours["theme"] = { background: "", foreground: "" };
    values.split(" ").forEach((value, at) => (theme[fields[at]] = "#" + value));
    // The character under a block cursor must read. Where the set gives a
    // faint pair, the text takes the background or the foreground of the
    // set, whichever reads better on the cursor.
    const { cursor, cursorAccent, background, foreground } = theme;
    if (cursor && cursorAccent && contrast(cursorAccent, cursor) < 3)
      theme.cursorAccent =
        contrast(background, cursor) > contrast(foreground, cursor)
          ? background
          : foreground;
    return { id, name, light, theme };
  },
);

/** The named colours that a setting holds, if they are for this kind of
 * window. Nothing for the colours of Canopy. */
export function findColours(id: string, light: boolean): Colours | undefined {
  return colourThemes.find((c) => c.id === id && c.light === light);
}
