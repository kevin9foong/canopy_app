import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { currentPlatform } from "./commands";
import type { FolderV1 } from "./projects";
import { typeAt } from "./task-images";
import { commonStart } from "./task-suggest";
import "./suggestions.css";

/** The folders inside one that the person types, such as `~/code/`. */
export type ListFolders = (path: string) => Promise<FolderV1[]>;

/** A list this long says to type more of the name. */
const MOST = 200;

/** Where a typed path is: the folder that has the names, the start of a name,
 * and what goes after it. Without a parent the path is only its root. */
export function typedPath(text: string, windows: boolean) {
  const path = text.trimStart();
  const separator = windows ? "\\" : "/";
  if (path === "~" || (windows && /^[a-z]:$/i.test(path)))
    return { parent: "", word: path, separator };
  if (!(windows ? /^(~|[a-z]:)[\\/]/i : /^~?\//).test(path)) return;
  const end = windows
    ? Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
    : path.lastIndexOf("/");
  return {
    parent: path.slice(0, end + 1),
    word: path.slice(end + 1),
    separator: path[end],
  };
}

// macOS can keep an accent apart from its letter, and both systems find a
// folder without its capitals.
const plain = (name: string) => name.normalize("NFC").toLowerCase();

/** The names that a typed start can become. */
export function namesFrom(word: string, folders: FolderV1[]) {
  return folders
    .filter(({ hidden }) => word || !hidden)
    .map(({ name }) => name)
    .filter((name) => plain(name).startsWith(plain(word)));
}

type Open = {
  word: string;
  separator: string;
  names: string[];
  /** The chosen name. None is until Tab or an arrow key, so that Enter still
   * takes a path that is whole. */
  at: number;
  /** Tab found nothing. The next one leaves the field. */
  told?: boolean;
};

/** A field for the path of a folder. It completes as `cd` does in a terminal,
 * and shows what can come next while the person types. */
export function FolderField({
  field,
  folders,
  onChange,
  onKeyDown,
  onBlur,
  ...input
}: Omit<ComponentProps<"input">, "ref"> & {
  field: RefObject<HTMLInputElement | null>;
  folders?: ListFolders;
}) {
  const id = useId();
  const [open, setOpen] = useState<Open>();
  const asked = useRef(0);
  // A Tab that comes before the answer waits for it.
  const waiting = useRef(false);
  const tabbed = useRef(false);
  const known = useRef<{ parent: string; answer: Promise<FolderV1[]> }>(
    undefined,
  );
  const popup = useRef<HTMLElement>(null);
  const names = open?.names ?? [];
  const listed = names.length > 0;
  const told = open?.told;

  function close() {
    waiting.current = tabbed.current = false;
    setOpen(undefined);
    return ++asked.current;
  }
  /** One folder is read one time while the field has the focus. */
  function read(parent: string) {
    if (known.current?.parent !== parent)
      known.current = { parent, answer: folders!(parent).catch(() => []) };
    return known.current.answer;
  }
  function put(word: string, text: string) {
    const end = field.current!.value.length;
    typeAt(field.current!, end - word.length, end, text);
  }
  const accept = ({ word, separator }: Open, name: string) =>
    put(word, name + separator);
  function complete(found: Open) {
    const { word, names } = found;
    if (names.length === 1) return accept(found, names[0]);
    const start = names.length ? commonStart(names) : "";
    if (start.length > word.length) put(word, start);
    else if (names.length) setOpen({ ...found, at: 0 });
    else if (word) setOpen({ ...found, told: true });
  }
  async function ask() {
    const turn = close();
    const { value, selectionStart } = field.current!;
    const path = typedPath(value, currentPlatform() !== "mac");
    if (!folders || !path || selectionStart !== value.length) return;
    waiting.current = true;
    const { parent, word, separator } = path;
    const names = parent ? namesFrom(word, await read(parent)) : [word];
    if (turn !== asked.current || field.current?.value !== value) return;
    const tab = tabbed.current;
    waiting.current = tabbed.current = false;
    const found = { word, separator, names, at: -1 };
    if (tab) complete(found);
    else setOpen(found);
  }
  /** True when the key is for the list. */
  function press(key: string) {
    if (key === "Tab") {
      if (open && open.at >= 0) accept(open, names[open.at]);
      else if (listed) complete(open!);
      else if (waiting.current && !tabbed.current) tabbed.current = true;
      else if (open?.word && !told) complete(open);
      else return false;
    } else if (key === "ArrowDown" || key === "ArrowUp") {
      const count = Math.min(names.length, MOST);
      if (listed && key === "ArrowDown")
        setOpen({ ...open!, at: (open!.at + 1) % count });
      else if (listed)
        setOpen({ ...open!, at: open!.at > 0 ? open!.at - 1 : count - 1 });
      else if (key === "ArrowDown" && folders) void ask();
      else return false;
    } else if (key === "Enter" && open && open.at >= 0)
      accept(open, names[open.at]);
    else if (key === "Escape" && (listed || told)) close();
    else {
      if (key === "Enter") close();
      return false;
    }
    return true;
  }
  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    const { nativeEvent, shiftKey, ctrlKey, altKey, metaKey } = event;
    const plainKey = !(shiftKey || ctrlKey || altKey || metaKey);
    if (plainKey && !nativeEvent.isComposing && press(event.key)) {
      event.preventDefault();
      event.stopPropagation();
    } else onKeyDown?.(event);
  }

  // The list goes under the field, or above it where there is more room.
  useLayoutEffect(() => {
    const node = popup.current;
    if (!node) return;
    const place = () => {
      const box = field.current!.getBoundingClientRect();
      const [above, below] = [box.top - 12, innerHeight - box.bottom - 12];
      const up = below < Math.min(node.scrollHeight, 160) && above > below;
      Object.assign(node.style, {
        left: `${box.left}px`,
        width: `${box.width}px`,
        top: up ? "auto" : `${box.bottom + 4}px`,
        bottom: up ? `${innerHeight - box.top + 4}px` : "auto",
        maxHeight: `${Math.min(264, up ? above : below)}px`,
      });
    };
    place();
    addEventListener("resize", place);
    addEventListener("scroll", place, true);
    return () => {
      removeEventListener("resize", place);
      removeEventListener("scroll", place, true);
    };
  }, [open]);

  return (
    <>
      <input
        {...input}
        ref={field}
        spellCheck={false}
        autoComplete="off"
        role={folders && "combobox"}
        aria-autocomplete={folders && "list"}
        aria-expanded={folders && listed}
        aria-controls={listed ? id : undefined}
        aria-activedescendant={
          open && open.at >= 0 ? `${id}-${open.at}` : undefined
        }
        onChange={(event) => {
          onChange?.(event);
          void ask();
        }}
        onKeyDown={keyDown}
        onBlur={(event) => {
          known.current = undefined;
          close();
          onBlur?.(event);
        }}
      />
      {listed && (
        <ul
          ref={popup as RefObject<HTMLUListElement | null>}
          className="suggestions folder-suggestions"
          id={id}
          role="listbox"
          aria-label="Suggestions"
          // The field keeps the focus, also for a press on the scrollbar.
          onMouseDown={(event) => event.preventDefault()}
        >
          {names.slice(0, MOST).map((name, index) => (
            <li
              key={name}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === open!.at}
              ref={
                index === open!.at
                  ? (node) => node?.scrollIntoView({ block: "nearest" })
                  : undefined
              }
              onClick={() => accept(open!, name)}
            >
              <span>{name}</span>
            </li>
          ))}
        </ul>
      )}
      {told && (
        <p
          ref={popup as RefObject<HTMLParagraphElement | null>}
          className="suggestions folder-suggestions"
          role="status"
        >
          No matching folder. Press Tab again to leave the field.
        </p>
      )}
    </>
  );
}
