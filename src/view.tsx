import { darkTheme, isLightPalette, lightTheme } from "./palette";
import {
  chosenColours,
  loadSettings,
  settingsEvent,
  terminalOptions,
} from "./settings";
import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { resetTerminal } from "./terminal-reset";
import { TerminalUtf8 } from "./terminal-utf8";
import { Terminal, type ILink } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { ImageAddon } from "@xterm/addon-image";
import { pixelLimit, sharpImages } from "./sharp-images";
import { unsizedImages } from "./unsized-images";
import { multipartImages } from "./multipart-images";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import {
  outputEnd,
  screenText,
  selectionText,
  type ScreenText,
} from "./preview-text";
import { freshLinks } from "./fresh-links";
import {
  linkedFile,
  markerRanges,
  pathRanges,
  webAddress,
  type Cell,
} from "./file-links";
import "@xterm/xterm/css/xterm.css";
import "./view.css";
import type { Client } from "./client";
import { sendInput, watchInput } from "./input";
import { pasteable, pasteReads } from "./paste";
import { pump, inputWake } from "./pump";
import { cursorKey, macTextKey, resizeFont } from "./keys";
import {
  currentPlatform,
  linkKey,
  matchCommand,
  shortcutLabel,
} from "./commands";
import type { LinkHere } from "./pane-menu";
import { defaults, type Keymap } from "./keymap";
import { searchHighlights } from "./search-highlights";
import { inlineDiagrams } from "./inline-diagrams";
import { programStatus } from "./program-status";
import { promptMarks } from "./prompt-marks";
import type { Typing } from "./type-ahead";

// xterm says only inside that data came from a person. The rest is what the
// terminal answers to a program.
type Internals = {
  _core?: {
    coreService?: { onUserInput?(listener: () => void): unknown };
    _renderService?: { _pausedResizeTask?: { flush?(): void } };
  };
};

/** What the pane menu asks of a terminal. */
export type MenuActions = {
  copy(text: string): void;
  paste(): void;
  find(): void;
  /** Goes to the prompt before (-1) or after (1) the ones in view. */
  prompt(step: -1 | 1): void;
  /** The link under the pointer. */
  link(): LinkHere | undefined;
  /** The program gets the mouse, and a drag selects text only with a key. */
  hasMouse(): boolean;
};

export function App({
  client,
  sleep,
  controls,
  meters,
  switching,
  shown = true,
  focusTerminal,
  typing,
  readSelection,
  menuActions,
  readScreen,
  focused = true,
  screenReader = false,
  footerHost,
  keys = defaults,
  openLink,
  openFile,
  openPasted,
  diagramReplies,
  openDiagram,
  ended,
  bell,
}: {
  client: Client;
  sleep?: (ms: number) => Promise<void>;
  controls?: ReactNode;
  /** Shown at the end of the footer, before Quit. */
  meters?: ReactNode;
  switching?: boolean;
  /** False while the pane is not in view. Its terminal stays as it is. */
  shown?: boolean;
  readSelection?: RefObject<(() => string) | null>;
  menuActions?: RefObject<MenuActions | null>;
  readScreen?: RefObject<(() => ScreenText) | null>;
  focusTerminal?: RefObject<(() => void) | null>;
  /** Input that did not come through the keyboard of this terminal, such as
   * the path of a dropped file. */
  typing?: RefObject<Typing | null>;
  focused?: boolean;
  screenReader?: boolean;
  footerHost?: HTMLElement;
  keys?: Keymap;
  openLink?: (url: string) => void;
  /** Show a document or image at a path from the terminal. */
  openFile?: (path: string) => void;
  /** Show the image that a marker such as `[Image #2]` stands for. */
  openPasted?: (number: number) => void;
  /** The replies of agents that have a diagram, which this terminal may
   * show as text. */
  diagramReplies?: () => Promise<string[]>;
  /** Show a diagram at its full size. */
  openDiagram?: (source: string) => void;
  /** The shell of this terminal has exited. */
  ended?: () => void;
  /** The program in this terminal rang the bell, or waits for a person. */
  bell?: () => void;
}) {
  const keymap = useRef(keys);
  keymap.current = keys;
  const follow = useRef(openLink);
  follow.current = openLink;
  const show = useRef(openFile);
  show.current = openFile;
  const showPasted = useRef(openPasted);
  showPasted.current = openPasted;
  const drawings = useRef({ diagramReplies, openDiagram });
  drawings.current = { diagramReplies, openDiagram };
  const hideDrawings = useRef<((hidden: boolean) => void) | null>(null);
  const exited = useRef(ended);
  exited.current = ended;
  const rings = useRef(bell);
  rings.current = bell;
  const applyReader = useRef<((enabled: boolean) => void) | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const quit = useRef<HTMLButtonElement>(null);
  const find = useRef<HTMLInputElement>(null);
  const [finding, setFinding] = useState(false);
  // Moves to the next match, which is newer (1), or to the previous one
  // (-1), or closes the bar.
  const findControl = useRef<
    ((step: 1 | -1 | "open" | "uncover" | "close" | "stop") => void) | null
  >(null);
  const [result, setResult] = useState("");
  const inView = useRef(shown);
  const comeBack = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    inView.current = shown;
    if (shown) comeBack.current?.();
  }, [shown]);
  useLayoutEffect(() => {
    if (!focused || switching) {
      setFinding(false);
      // WebKit sends no blur to a field that goes inert, so the search
      // would go on after the bar is gone.
      findControl.current?.("stop");
    } else if (finding) {
      // The last search stays in the field, selected: typing replaces it.
      find.current?.focus();
      find.current?.select();
      findControl.current?.("open");
    }
  }, [finding, focused, switching]);
  // The count makes the bar wider, and it can then cover the match.
  useLayoutEffect(() => findControl.current?.("uncover"), [result]);
  // Find marks its matches in the text, which a drawing covers.
  useLayoutEffect(() => hideDrawings.current?.(finding), [finding]);
  const [status, setStatus] = useState("Connecting…");
  const [notice, setNotice] = useState("");
  useLayoutEffect(() => {
    const node = host.current!;
    // Some named colours are faint on their background. The terminal lifts
    // those to this contrast, and leaves the colours of Canopy as they are.
    const namedContrast = 3;
    const currentTheme = () =>
      chosenColours()?.theme ?? (isLightPalette() ? lightTheme : darkTheme);
    const term = new Terminal({
      ...terminalOptions(loadSettings()),
      lineHeight: 1.05,
      cursorInactiveStyle: "outline",
      theme: currentTheme(),
      minimumContrastRatio: chosenColours() ? namedContrast : 1,
      scrollback: 10_000,
      // The choice of the Unicode version below is a proposed API.
      allowProposedApi: true,
    });
    // Shells count a symbol such as ⚡ or an emoji as two columns. The
    // terminal must agree, or the line that the shell draws again after
    // its prompt starts one column off.
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    const fit = new FitAddon();
    term.loadAddon(fit);
    // A program can draw a picture in the pane, as a sixel image or with
    // the inline image sequence of iTerm2. A pane keeps 128 MB of pictures
    // and lets the oldest go.
    const images = new ImageAddon({ storageLimit: 128, pixelLimit });
    term.loadAddon(images);
    // On a dense display the pictures use the device pixels.
    sharpImages(images);
    // A picture that comes without the size of its file is shown too.
    unsizedImages(images);
    // So is a picture that comes in parts, as the imgcat of iTerm2 sends it.
    multipartImages(images);
    // A plain click selects text or goes to the program. The platform's
    // command key follows a web link, as in other terminals.
    const mac = currentPlatform() === "mac";
    // The link under the pointer.
    let under: LinkHere | undefined;
    const openWebLink = (event: MouseEvent, uri: string) => {
      if (!(mac ? event.metaKey : event.ctrlKey)) return;
      if (/^https?:\/\//.test(uri)) follow.current?.(uri);
      else {
        const path = linkedFile(uri);
        if (path) show.current?.(path);
      }
    };
    const enter = (link?: LinkHere) => {
      under = link;
      if (link)
        node.title =
          `${linkKey(currentPlatform())} to open ` +
          (link.kind === "web" ? "link" : "in Preview");
      else node.removeAttribute("title");
    };
    const leave = () => enter();
    const enterWeb = (_: unknown, uri: string) =>
      enter({ kind: "web", text: uri, open: () => follow.current?.(uri) });
    term.options.linkHandler = {
      activate: openWebLink,
      // A program can link its text to a file, such as an image that you
      // pasted. openWebLink opens only web addresses and those files.
      allowNonHttpProtocols: true,
      hover: (event, uri) => {
        const path = linkedFile(uri);
        if (/^https?:/.test(uri)) enterWeb(event, uri);
        else if (path)
          enter({ kind: "file", text: path, open: () => show.current?.(path) });
      },
      leave,
    };
    term.loadAddon(
      new WebLinksAddon(openWebLink, {
        urlRegex: webAddress,
        hover: enterWeb,
        leave,
      }),
    );
    // The line of output that holds a row, whole: a long line folds over
    // several rows, and a path that folds is one link.
    const lineAt = (row: number) => {
      const buffer = term.buffer.active;
      let first = row;
      while (
        first > 1 &&
        row - first < 64 &&
        buffer.getLine(first - 1)?.isWrapped
      )
        first--;
      const rows: Cell[][] = [];
      for (let y = first; rows.length < 128; y++) {
        const line = buffer.getLine(y - 1);
        if (!line || (y > first && !line.isWrapped)) break;
        const cells: Cell[] = [];
        for (let x = 0; x < line.length; x++) {
          const cell = line.getCell(x);
          cells.push({
            chars: cell?.getChars() ?? "",
            width: cell?.getWidth() ?? 1,
          });
        }
        rows.push(cells);
      }
      return { first, rows };
    };
    // A path to a document or an image opens in Preview the same way, and so
    // does the marker of an image that you pasted into Claude Code.
    term.registerLinkProvider({
      provideLinks(row, done) {
        if (!term.buffer.active.getLine(row - 1)) return done(undefined);
        const line = lineAt(row);
        const link = (
          { start, end }: Pick<ILink["range"], "start" | "end">,
          first: number,
          here: LinkHere,
        ): ILink => ({
          text: here.text,
          range: {
            start: { x: start.x, y: start.y + first - 1 },
            end: { x: end.x, y: end.y + first - 1 },
          },
          activate(event) {
            if (mac ? event.metaKey : event.ctrlKey) here.open();
          },
          hover: () => enter(here),
          leave,
        });
        const links: ILink[] = [];
        if (show.current)
          for (const { path, ...range } of pathRanges(line.rows))
            links.push(
              link(range, line.first, {
                kind: "file",
                text: path,
                open: () => show.current?.(path),
              }),
            );
        if (showPasted.current) {
          const above = line.first > 1 ? lineAt(line.first - 1) : undefined;
          const below = lineAt(line.first + line.rows.length);
          for (const { number, ...range } of markerRanges([
            ...(above ? [above.rows] : []),
            line.rows,
            below.rows,
          ]))
            links.push(
              link(range, (above ?? line).first, {
                kind: "image",
                text: `[Image #${number}]`,
                open: () => showPasted.current?.(number),
              }),
            );
        }
        const here = links.filter(
          ({ range }) => range.start.y <= row && row <= range.end.y,
        );
        done(here.length ? here : undefined);
      },
    });
    term.open(node);
    freshLinks(term);
    const field = find.current!;
    // In the find field a copy takes the text selected there, or else the
    // match. Select All takes every row of the screen, and the rows after
    // the last line of text are empty. The copied text ends at that line.
    const selected = () =>
      (document.activeElement === field &&
        field.value.slice(field.selectionStart!, field.selectionEnd!)) ||
      term.getSelection().replace(/[\r\n]+$/, "");
    const onCopy = (event: ClipboardEvent) => {
      if (!term.hasSelection() || !event.clipboardData) return;
      event.clipboardData.setData("text/plain", selected());
      event.preventDefault();
      event.stopPropagation();
    };
    node.addEventListener("copy", onCopy, true);
    // The terminal looks for a link only when the pointer comes to a new
    // cell. A dialog that opens over the pointer takes the link away, and
    // the pointer is still in its cell when the dialog closes. Tell the
    // terminal that the pointer came from the cell beside it. A program
    // that reads the pointer gets only the real events.
    const screen = node.querySelector<HTMLElement>(".xterm-screen");
    // Option selects text on macOS where a program has the mouse, as Shift does
    // on Windows. In a shell Option keeps its own uses: a drag selects a block
    // of columns, and a click moves the cursor. The arrow keys of that click
    // are not for a program that has the mouse.
    const hasMouse = () => term.modes.mouseTrackingMode !== "none";
    // The terminal drops a selection when the program hears of the pointer. The
    // way to the menu and to Copy is not for the program.
    const onSelected = (event: MouseEvent) => {
      if (event.type === "mousedown") {
        term.options.macOptionClickForcesSelection = hasMouse();
        term.options.altClickMovesCursor = !hasMouse();
        if (event.button !== 2) return;
      } else if (event.buttons) return;
      if (hasMouse() && term.hasSelection()) event.stopPropagation();
    };
    for (const type of ["mousedown", "mousemove"] as const)
      node.addEventListener(type, onSelected, true);
    let away = false;
    const onLeave = () => void (away = true);
    const onReturn = ({ clientX, clientY }: MouseEvent) => {
      if (!away || !screen || term.modes.mouseTrackingMode !== "none") return;
      away = false;
      const cell = screen.clientWidth / term.cols;
      const beside =
        clientX + cell < screen.getBoundingClientRect().right ? cell : -cell;
      for (const x of [clientX + beside, clientX])
        screen.dispatchEvent(
          new MouseEvent("mousemove", { bubbles: true, clientX: x, clientY }),
        );
    };
    screen?.addEventListener("mouseleave", onLeave);
    node.addEventListener("mousemove", onReturn, true);
    node.addEventListener("mousedown", onReturn, true);
    const diagrams = inlineDiagrams(term, {
      mac,
      replies: async () => (await drawings.current.diagramReplies?.()) ?? [],
      open: (source) => drawings.current.openDiagram?.(source),
    });
    hideDrawings.current = diagrams.hide;
    const prompts = promptMarks(term);
    const applyPalette = () => {
      term.options.theme = currentTheme();
      term.options.minimumContrastRatio = chosenColours() ? namedContrast : 1;
    };
    window.addEventListener("canopy-palette", applyPalette);
    // A pane keeps its own zoom until the size in Settings changes.
    let settingsSize = loadSettings().fontSize;
    const applySettings = () => {
      const settings = loadSettings();
      const options = terminalOptions(settings);
      if (settings.fontSize === settingsSize) delete options.fontSize;
      settingsSize = settings.fontSize;
      Object.assign(term.options, options);
      applyPalette();
      resize();
    };
    window.addEventListener(settingsEvent, applySettings);
    if (readSelection) readSelection.current = () => term.getSelection();
    if (readScreen)
      readScreen.current = () => {
        const buffer = term.buffer.active;
        const selected = term.getSelection();
        if (selected.trim()) {
          const { x, y } = term.getSelectionPosition()!.start;
          let top = y;
          while (buffer.getLine(top)?.isWrapped) top--;
          const line = buffer.getLine(top)?.translateToString() ?? "";
          const indent = line.length - line.trimStart().length;
          return {
            text: selectionText(
              selected,
              top < y ? indent : Math.min(x, indent),
            ),
            origin: "Selection",
          };
        }
        const rows = (start: number, end: number) =>
          Array.from({ length: end - start }, (_, row) => {
            const line = buffer.getLine(start + row);
            return {
              text: line?.translateToString(true) ?? "",
              wrapped: !!line?.isWrapped,
            };
          });
        // The shell marked what the last command printed: that is the
        // document, however far it scrolled, and without the command line.
        // A person who scrolled back above it reads something older.
        const last = prompts.lastOutput();
        if (last && buffer.viewportY + term.rows > last.start) {
          const printed = rows(last.start, last.end);
          // zsh ends an output that has no end of line with a reversed "%"
          // and fills the rest of the row with spaces.
          const end = buffer.getLine(last.end - 1);
          const tail = printed.at(-1)!;
          let x = end?.length ?? 0;
          while (
            x > 0 &&
            !end!
              .getCell(x - 1)
              ?.getChars()
              .trim()
          )
            x--;
          const mark = end?.getCell(x - 1);
          if (mark?.isInverse() && /^[%#]$/.test(mark.getChars()))
            tail.text = tail.text.trimEnd().slice(0, -1);
          const { text, cut } = outputEnd(screenText(printed));
          if (text.trim())
            return { text, origin: "Last command", cut: cut || last.cut };
        }
        // A full-screen program draws its own screen, and its cursor is no
        // prompt.
        const cursor = buffer.baseY + buffer.cursorY - buffer.viewportY;
        return {
          text: screenText(
            rows(buffer.viewportY, buffer.viewportY + term.rows),
            buffer.type === "normal" && cursor >= 0 ? cursor : undefined,
          ),
          origin: "Screen",
        };
      };
    // Only the focused pane mounts Quit. Read its current ref so focus
    // changes and footer moves never restart the renderer or its pump.
    const focusQuit = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest("dialog"))
        return;
      const button = quit.current;
      if (!button) return;
      if (event.target === button && event.key === "Escape") term.focus();
      if (matchCommand(event, currentPlatform(), keymap.current) !== "app.quit")
        return;
      event.preventDefault();
      event.stopPropagation();
      button.focus();
    };
    document.addEventListener("keydown", focusQuit, true);
    let active = true,
      ready = false;
    let requested = false;
    const syncReader = (enabled = requested) => {
      requested = enabled;
      const expose = active && ready && requested;
      if (term.options.screenReaderMode !== expose) {
        term.options.screenReaderMode = expose;
      }
    };
    applyReader.current = syncReader;
    if (focusTerminal)
      focusTerminal.current = () => {
        if (quit.current && !node.inert) term.focus();
      };
    const reads = pasteReads();
    let focusGeneration = 0;
    const invalidatePaste = () => {
      focusGeneration++;
      reads.cancel();
    };
    const fail = () => {
      if (!active) return;
      active = false;
      drawn();
      invalidatePaste();
      term.options.disableStdin = true;
      term.write("\x18\x1b[?25l");
      setStatus("Connection lost");
    };

    const input = inputWake();
    const unwatch = watchInput(client, input.wake);
    let emitted: string[] | undefined;
    // Before the screen is drawn, the terminal does not know the modes of
    // its program, such as bracketed paste. Input waits for them, in order.
    let drawn = () => {};
    const redraw = () => new Promise<void>((done) => (drawn = done));
    let drawing = redraw();
    const enqueue = (input: () => string | Promise<string>) => {
      if (!active || node.inert) return;
      const pending = ready
        ? input()
        : drawing.then(() => (active ? input() : ""));
      void sendInput(client, pending).catch(fail);
    };
    term.onBell(() => rings.current?.());
    programStatus(term, () => rings.current?.());
    let typed = false;
    (term as unknown as Internals)._core?.coreService?.onUserInput?.(
      () => (typed = true),
    );
    term.onData((data) => {
      const person = typed;
      typed = false;
      if (emitted) emitted.push(data);
      // An old question in the restored output has had its answer.
      else if (ready || person) enqueue(() => data);
    });
    // The bytes that the terminal makes of an input in its modes of now.
    const made = (input: () => void) => {
      emitted = [];
      try {
        input();
        return emitted.join("");
      } finally {
        emitted = undefined;
      }
    };
    // xterm emits normalized, optionally bracketed paste via onData.
    const pasted = (text: string) => made(() => term.paste(pasteable(text)));
    const onPaste = (event: ClipboardEvent) => {
      if (event.target === field || !event.clipboardData) return;
      event.preventDefault();
      event.stopPropagation();
      const text = event.clipboardData.getData("text/plain");
      enqueue(() => pasted(text));
    };
    node.addEventListener("paste", onPaste, true);
    if (typing)
      typing.current = {
        text: (data) =>
          enqueue(() =>
            made(() =>
              term.input(cursorKey(data, term.modes.applicationCursorKeysMode)),
            ),
          ),
        paste: (text) => enqueue(() => pasted(text)),
        pasteClipboard: () => enqueue(() => clipboard("paste")),
      };
    // xterm puts off the new size of its renderer while it takes the pane to
    // be out of view, and a busy page tells it late that the pane is back.
    // Until then its scroll area has the old height, and the next scroll
    // leaves the pane above its newest output for good. tests/panes.mjs has
    // the case, for when xterm renames what this reaches for.
    const grid = (cols: number, rows: number) => {
      term.resize(cols, rows);
      (
        term as unknown as Internals
      )._core?._renderService?._pausedResizeTask?.flush?.();
    };
    let resizes = Promise.resolve();
    const measure = document.createElement("canvas").getContext("2d");
    const resize = () => {
      // A pane that is not in view has no size. Its grid stays as it is.
      if (!node.isConnected || !node.clientWidth || !node.clientHeight) return;
      const d = fit.proposeDimensions();
      if (!active || !ready || !d) return;
      // FitAddon divides a rounded canvas by the previous grid size. Near
      // a cell boundary the same pane could gain a column after zoom.
      // Use the DOM renderer's unrounded glyph metrics and 14px scrollbar.
      if (measure) {
        measure.font = `${term.options.fontSize}px ${term.options.fontFamily}`;
        const metrics = measure.measureText("W");
        const height =
          metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
        const row = Math.floor(
          Math.ceil(height * devicePixelRatio) * (term.options.lineHeight ?? 1),
        );
        if (metrics.width > 0 && row > 0) {
          d.cols = Math.floor((node.clientWidth - 14) / metrics.width);
          d.rows = Math.floor((node.clientHeight * devicePixelRatio) / row);
        }
      }
      const rows = Math.min(200, Math.max(2, d.rows)),
        cols = Math.min(500, Math.max(2, d.cols));
      if (rows === term.rows && cols === term.cols) return;
      const selectMatch = highlights.hold();
      // A new width wraps the text again, and the selection stays on its old
      // cells. xterm clears it only for a new height.
      if (cols !== term.cols) term.clearSelection();
      grid(cols, rows);
      selectMatch();
      resizes = resizes
        .then(async () => {
          if (active) await client({ kind: "resize", rows, cols });
        })
        .catch(fail);
    };
    term.textarea?.addEventListener("blur", invalidatePaste);
    let noticeTimer: number | undefined;
    const clipboard = async (action: "copy" | "paste", text = selected()) => {
      try {
        if (action === "copy") {
          if (text) await navigator.clipboard.writeText(text);
        } else if (active && ready) {
          const generation = focusGeneration;
          const text = await reads.read(() => navigator.clipboard.readText());
          if (
            active &&
            ready &&
            text &&
            generation === focusGeneration &&
            term.textarea === document.activeElement
          )
            return pasted(text);
        }
      } catch {
        if (!active) return "";
        setNotice(action === "copy" ? "Copy failed" : "Paste failed");
        window.clearTimeout(noticeTimer);
        noticeTimer = window.setTimeout(() => setNotice(""), 3000);
      }
      return "";
    };
    const highlights = searchHighlights(term, field, setResult);
    const { navigate } = highlights;
    const search = () => navigate(0);
    // Where Find starts when it opens: at the match that is still selected,
    // or, with the keys for the next and the previous match, one from it.
    let first: 1 | -1 | "stay" = "stay";
    findControl.current = (step) => {
      if (step === "stop") return highlights.clear();
      if (step === "uncover") return highlights.uncover();
      // The last word is searched again: from its match, if that is still
      // selected, or else from the newest one.
      if (step === "open") {
        if (field.value) navigate(term.hasSelection() ? first : 0);
        first = "stay";
        return;
      }
      if (step !== "close") return navigate(step);
      setFinding(false);
      term.focus();
    };
    // A click on something else closes the bar. When another app takes the
    // keys, the field stays the active element and gets them back later, so
    // the bar stays open with its match.
    const onFindBlur = () => {
      if (document.activeElement === field) return;
      highlights.clear();
      setFinding(false);
    };
    field.addEventListener("blur", onFindBlur);
    field.addEventListener("input", search);
    const openFind = (step: typeof first = "stay") => {
      if (!quit.current || node.inert) return;
      first = step;
      field.placeholder =
        term.buffer.active.type === "alternate"
          ? "Find on this screen"
          : "Find";
      setResult("");
      setFinding(true);
    };
    if (menuActions)
      menuActions.current = {
        copy: (text) => void clipboard("copy", text.replace(/[\r\n]+$/, "")),
        // The keyboard comes back first: a paste is for the pane that has it.
        paste: () => {
          term.focus();
          enqueue(() => clipboard("paste"));
        },
        find: () => openFind(),
        hasMouse,
        link: () => under,
        // It does what the key does, also where there is no prompt.
        prompt: (step) => {
          term.focus();
          const mac = currentPlatform() === "mac";
          term.textarea?.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: step < 0 ? "ArrowUp" : "ArrowDown",
              code: step < 0 ? "ArrowUp" : "ArrowDown",
              metaKey: mac,
              ctrlKey: !mac,
              shiftKey: !mac,
              bubbles: true,
              cancelable: true,
            }),
          );
        },
      };
    const onShortcut = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const platform = currentPlatform();
      const command = matchCommand(event, platform, keymap.current);
      const taken = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      if (command === "terminal.find") {
        taken();
        if (event.target === field) field.select();
        else openFind();
        return;
      }
      if (
        command === "terminal.find-next" ||
        command === "terminal.find-previous"
      ) {
        taken();
        const step = command === "terminal.find-next" ? 1 : -1;
        if (event.target === field) navigate(step);
        else openFind(step);
        return;
      }
      // These act on the terminal from the field too.
      const shared =
        command === "terminal.copy" || command?.startsWith("terminal.font-");
      if (event.target === field && !shared) {
        if (event.key === "Escape" || event.key === "Enter") {
          taken();
          if (event.key === "Escape") {
            setFinding(false);
            term.focus();
          } else navigate(event.shiftKey ? 1 : -1);
        }
        return;
      }
      const size = term.options.fontSize ?? loadSettings().fontSize;
      switch (command) {
        case "terminal.prompt-previous":
        case "terminal.prompt-next":
          // Without a mark to jump to, the keys belong to the program.
          if (
            event.target === term.textarea &&
            prompts.jump(command === "terminal.prompt-previous" ? -1 : 1)
          )
            taken();
          return;
        case "terminal.font-bigger":
        case "terminal.font-smaller":
        case "terminal.font-reset":
          taken();
          // Reset returns to the size chosen in Settings.
          term.options.fontSize =
            command === "terminal.font-reset"
              ? loadSettings().fontSize
              : resizeFont(command, size);
          resize();
          return;
        case "terminal.copy":
        case "terminal.paste":
          // Leave Cmd+C and Cmd+V to the webview. They reach xterm as
          // clipboard events, and WebKit asks before a script may read
          // the clipboard.
          if (event.metaKey) return;
          taken();
          if (event.repeat) return;
          if (command === "terminal.copy") void clipboard("copy");
          else enqueue(() => clipboard("paste"));
          return;
        case "terminal.select-all":
          taken();
          term.selectAll();
          return;
        case "terminal.clear":
          taken();
          prompts.clearTerminal();
          return;
        case "terminal.scroll-top":
          taken();
          term.scrollToTop();
          return;
        case "terminal.scroll-bottom":
          taken();
          term.scrollToBottom();
          return;
      }
      const text = platform === "mac" ? macTextKey(event) : undefined;
      if (text && event.target === term.textarea) {
        taken();
        term.input(text);
      }
    };
    node.addEventListener("keydown", onShortcut, true);
    // A program that finds its old size again draws nothing, and the rows that
    // the terminal dropped in between stay wrong. Let a size settle first.
    // A pane that comes into view takes its size at once.
    let settling: number | undefined;
    let visible = false;
    const observer = new ResizeObserver(() => {
      const wasVisible = visible;
      visible = node.clientWidth > 0;
      if (!wasVisible) return resize();
      settling ??= window.setTimeout(() => {
        settling = undefined;
        resize();
      }, 100);
    });
    observer.observe(node);
    const utf8 = new TerminalUtf8();
    void pump(
      client,
      async (frame) => {
        if (frame.reset) {
          // The snapshot may paint history and a hidden primary buffer.
          // Build the readable rows only after the final screen is drawn.
          if (ready) drawing = redraw();
          ready = false;
          syncReader();
          prompts.clear();
          resetTerminal(term);
          grid(frame.cols, frame.rows);
        }
        for (const bytes of utf8.parts(
          new Uint8Array(frame.bytes),
          frame.reset,
        )) {
          if (!active) return;
          await new Promise<void>((done) => term.write(bytes, done));
        }
        if (!ready && active) {
          ready = true;
          drawn();
          resize();
          syncReader();
          // The terminal draws its cursor only after it had the keys once.
          // A pane that came back without them shows its cursor as an
          // outline too: tell the terminal that the keys came and went.
          const keys = term.textarea;
          if (
            keys &&
            keys !== document.activeElement &&
            !term.modes.sendFocusMode
          ) {
            keys.dispatchEvent(new FocusEvent("focus"));
            keys.dispatchEvent(new FocusEvent("blur"));
          }
          if (
            quit.current &&
            !node.inert &&
            document.activeElement === document.body
          )
            term.focus();
          setStatus("Live");
        }
      },
      () => active,
      sleep ?? input.sleep,
      input,
      () =>
        inView.current
          ? undefined
          : new Promise<void>((back) => (comeBack.current = back)),
    )
      .then(() => {
        if (active) {
          active = false;
          drawn();
          invalidatePaste();
          term.options.disableStdin = true;
          prompts.clear();
          resetTerminal(term);
          term.write("\x1b[?25l");
          setStatus("Session ended");
          exited.current?.();
        }
      })
      .catch(fail);
    return () => {
      active = false;
      drawn();
      comeBack.current?.();
      invalidatePaste();
      unwatch();
      input.dispose();
      if (readSelection) readSelection.current = null;
      if (menuActions) menuActions.current = null;
      if (readScreen) readScreen.current = null;
      if (focusTerminal) focusTerminal.current = null;
      if (typing) typing.current = null;
      observer.disconnect();
      window.clearTimeout(settling);
      window.clearTimeout(noticeTimer);
      node.removeEventListener("keydown", onShortcut, true);
      node.removeEventListener("copy", onCopy, true);
      node.removeEventListener("paste", onPaste, true);
      for (const type of ["mousedown", "mousemove"] as const)
        node.removeEventListener(type, onSelected, true);
      node.removeEventListener("mousemove", onReturn, true);
      node.removeEventListener("mousedown", onReturn, true);
      field.removeEventListener("input", search);
      findControl.current = null;
      field.removeEventListener("blur", onFindBlur);
      highlights.clear();
      document.removeEventListener("keydown", focusQuit, true);
      term.textarea?.removeEventListener("blur", invalidatePaste);
      window.removeEventListener("canopy-palette", applyPalette);
      window.removeEventListener(settingsEvent, applySettings);
      prompts.dispose();
      hideDrawings.current = null;
      diagrams.dispose();
      applyReader.current = null;
      term.dispose();
    };
  }, [
    client,
    sleep,
    focusTerminal,
    typing,
    readSelection,
    menuActions,
    readScreen,
  ]);
  // Change only the accessibility tree. Restarting the pump would lose
  // selection and reset the scroll position on every pane switch.
  useLayoutEffect(() => {
    applyReader.current?.(
      screenReader && focused && !switching && !finding && status === "Live",
    );
  });
  const footer = focused && (
    <footer>
      {controls}
      <span role="status" data-state={status}>
        {status}
      </span>
      {notice && <span role="alert">{notice}</span>}
      {meters}
      <button
        ref={quit}
        className="quit"
        aria-keyshortcuts="Control+Shift+Q"
        title="Quit Canopy and end all sessions (Ctrl+Shift+Q to focus, Enter to quit)"
        onClick={() =>
          void client({ kind: "quit" }).catch(() => setNotice("Could not quit"))
        }
      >
        Quit
      </button>
    </footer>
  );
  const platform = currentPlatform();
  const findKeys = {
    next: shortcutLabel("terminal.find-next", platform, keys) || "Shift+Enter",
    previous:
      shortcutLabel("terminal.find-previous", platform, keys) || "Enter",
  };
  return (
    <>
      <main
        className={status === "Session ended" ? "ended" : undefined}
        inert={switching}
        aria-label="Terminal"
        aria-keyshortcuts="Control+Shift+F Control+Shift+C Control+Shift+V Control+= Control+- Control+0"
        ref={host}
      >
        <div
          className="terminal-find"
          hidden={!finding}
          // A click on a button must not take the keys from the field: the
          // bar closes when the field loses them.
          onMouseDown={(event) => {
            if (event.target !== find.current) event.preventDefault();
          }}
        >
          <input
            ref={find}
            aria-label="Find terminal"
            placeholder="Find"
            title="A capital letter matches case · Enter previous · Shift+Enter next · Esc close"
            autoComplete="off"
            spellCheck={false}
          />
          <span aria-live="polite">{result}</span>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Previous match"
            title={"Previous match (" + findKeys.previous + ")"}
            onClick={() => findControl.current?.(-1)}
          >
            <svg aria-hidden="true" viewBox="0 0 16 16">
              <path d="m4 10 4-4 4 4" />
            </svg>
          </button>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Next match"
            title={"Next match (" + findKeys.next + ")"}
            onClick={() => findControl.current?.(1)}
          >
            <svg aria-hidden="true" viewBox="0 0 16 16">
              <path d="m4 6 4 4 4-4" />
            </svg>
          </button>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close find"
            title="Close (Esc)"
            onClick={() => findControl.current?.("close")}
          >
            <svg aria-hidden="true" viewBox="0 0 16 16">
              <path d="m4.5 4.5 7 7m0-7-7 7" />
            </svg>
          </button>
        </div>
      </main>
      {footer && (footerHost ? createPortal(footer, footerHost) : footer)}
    </>
  );
}
