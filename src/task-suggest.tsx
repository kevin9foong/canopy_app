import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { SuggestionV1, SuggestionsV1 } from "./board-api";
import { typeAt } from "./task-images";

/** What can come next. The text is the prompt up to the cursor. */
export type Suggest = (
  provider: string,
  cwd: string,
  text: string,
) => Promise<SuggestionsV1>;

type Open = Omit<SuggestionsV1, "folder"> & { at: number };

/** What starts a list of skills or files, by agent. */
export const starts: Record<string, { skill: string; hint: string }> = {
  claude: { skill: "/", hint: "/ for skills and commands, @ for files" },
  codex: { skill: "$", hint: "$ for skills, @ for files" },
  shell: { skill: "", hint: "Tab completes, as in your terminal" },
};

/** The start that all of the texts have in common. */
export function commonStart(texts: string[]) {
  let end = 0;
  while (texts[0][end] && texts.every((text) => text[end] === texts[0][end]))
    end++;
  return texts[0].slice(0, end).trimEnd();
}

/** The list under the prompt. An agent's opens while the person types, as in
 * Claude Code and Codex. A command's opens with Tab, as in a terminal. */
export function useSuggestions(
  field: RefObject<HTMLTextAreaElement | null>,
  provider: string,
  folder: () => string,
  /** Tells what is wrong with the folder, or "" when it can be used. */
  refused: (problem: string) => void,
  suggest?: Suggest,
) {
  const id = useId();
  const [open, setOpen] = useState<Open>();
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const asked = useRef(0);
  // Tab with no match says so once. The next Tab leaves the field.
  const empty = useRef<string>(undefined);
  const shell = provider === "shell";
  const skill = starts[provider]?.skill;

  function close() {
    asked.current++;
    setOpen(undefined);
    setNote("");
    setError("");
  }
  // Starting an agent to read its list takes a second or two.
  useEffect(() => {
    if (skill) suggest?.(provider, folder(), skill).catch(() => {});
    return close;
  }, [provider]);

  const before = () =>
    field.current!.value.slice(0, field.current!.selectionStart);
  function put(word: string, text: string) {
    const { value, selectionStart: to } = field.current!;
    const spaced = text.endsWith(" ") && /\s/.test(value[to] ?? "");
    typeAt(
      field.current!,
      to - word.length,
      to,
      spaced ? text.slice(0, -1) : text,
    );
  }
  function accept({ text }: SuggestionV1) {
    put(open!.word, text);
    close();
  }
  async function ask() {
    close();
    const turn = asked.current;
    const text = before();
    if (!shell && !/(^|\s)[/$@]\S*$/.test(text)) return;
    try {
      const found = await suggest!(provider, folder(), text);
      if (turn !== asked.current || before() !== text) return;
      const { word, items } = found;
      refused(found.folder);
      if (found.folder) {
        empty.current = text;
        return;
      }
      if (!shell) {
        if (items.length) setOpen({ word, items, at: 0 });
        return;
      }
      if (!items.length) {
        empty.current = text;
        setNote("No completions. Press Tab again to leave the field.");
        return;
      }
      const start = commonStart(items.map((item) => item.text));
      if (items.length === 1) put(word, items[0].text);
      else {
        const longer = start.length > word.length && start.startsWith(word);
        if (longer) put(word, start);
        setOpen({ word: longer ? start : word, items, at: 0 });
      }
    } catch (reason) {
      if (turn !== asked.current) return;
      empty.current = text;
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  function onKeyDown(event: KeyboardEvent) {
    const { key } = event;
    if (
      !suggest ||
      event.nativeEvent.isComposing ||
      event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    )
      return;
    if (open) {
      const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
      const count = open.items.length;
      if (step) setOpen({ ...open, at: (open.at + step + count) % count });
      else if (key === "Enter" || key === "Tab") accept(open.items[open.at]);
      else if (key === "Escape") close();
      else return;
    } else if (
      key === "Tab" &&
      shell &&
      before().trim() &&
      before() !== empty.current
    )
      void ask();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  return {
    field: {
      placeholder: suggest && starts[provider]?.hint,
      "aria-autocomplete": "list" as const,
      "aria-controls": open && id,
      "aria-activedescendant": open && `${id}-${open.at}`,
      onKeyDown,
      onBlur() {
        // The person can choose another folder, so the same text asks again.
        empty.current = undefined;
        close();
      },
    },
    /** The person typed. */
    typed() {
      empty.current = undefined;
      if (suggest && !shell) void ask();
      else close();
    },
    list: open ? (
      <ul id={id} role="listbox" aria-label="Suggestions">
        {open.items.map((item, index) => (
          <li
            key={item.text}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === open.at}
            ref={
              index === open.at
                ? (node) => node?.scrollIntoView({ block: "nearest" })
                : undefined
            }
            // The field keeps the focus.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => accept(item)}
          >
            <span>{item.text.trimEnd()}</span>
            {item.detail && <small>{item.detail}</small>}
          </li>
        ))}
      </ul>
    ) : error ? (
      <p role="alert">{error}</p>
    ) : (
      note && <p role="status">{note}</p>
    ),
  };
}
