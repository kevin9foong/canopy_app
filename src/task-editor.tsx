import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CardV1, DraftV1, ImageV1 } from "./board-api";
import { currentPlatform } from "./commands";
import { before, followers } from "./flow";
import { pathWord } from "./drop-paths";
import { FolderField, type ListFolders } from "./folder-field";
import { AgentMark } from "./flow-chart";
import { taskKeys } from "./shortcut-rows";
import { agentName } from "./task-panel";
import {
  Thumbnails,
  addMarkers,
  fitImage,
  lastNumber,
  pastedImages,
  marker,
  removeWord,
  swapWord,
  type TaskImages,
} from "./task-images";
import { useSuggestions, type Suggest } from "./task-suggest";

const HOUR = 3600;
// The local Codex server that Canopy uses on Windows gets only text.
const TEXT_ONLY = "On Windows, only a command can use an image.";

/** The agents that this computer can run. A saved task keeps its own. */
export function agentsHere(localCodex: boolean, own?: string): string[] {
  const here =
    currentPlatform() === "mac"
      ? ["claude", "codex", "shell"]
      : localCodex
        ? ["codex", "shell"]
        : ["shell"];
  return own && !here.includes(own) ? [...here, own] : here;
}

/** The agent of the task before, or for a command the last agent before it in
 * the chain, else the last one in the project. A command is mostly a check
 * between the work of agents. */
export function agentAfter(
  id: number | undefined,
  cards: CardV1[],
  agents: string[],
) {
  const usable = ({ draft }: CardV1) =>
    draft.provider !== "shell" && agents.includes(draft.provider);
  const chain = cards.filter((c) => c.id === id);
  for (const { draft } of chain)
    for (const card of cards)
      if (before(draft).includes(card.id) && !chain.includes(card))
        chain.push(card);
  const project = cards.filter(
    (c) => c.draft.project === chain[0]?.draft.project,
  );
  const last = chain.find(usable) ?? project.filter(usable).at(-1);
  return last?.draft.provider ?? agents[0];
}

/** The first line of the prompt is a good name for most tasks. */
export function nameOf(instruction: string) {
  const line = instruction.trim().split("\n")[0].trim();
  return line.length > 60 ? line.slice(0, 59).trimEnd() + "…" : line;
}

/** A command names the file of an image. An agent gets the image itself, at
 * the place of its marker. */
const imageWord = (image: ImageV1, provider: string) =>
  provider === "shell"
    ? pathWord(image.path, currentPlatform())
    : marker(image.number);

/** What the form saves. A task starts a fresh session, so the settings of an
 * earlier version that say otherwise go. */
export function draftFrom(
  form: {
    title: string;
    instruction: string;
    images: ImageV1[];
    provider: string;
    cwd: string;
    after: number[];
  },
  project: string,
  old?: DraftV1,
): DraftV1 {
  const agent = form.provider !== "shell";
  return {
    title:
      form.title.trim() ||
      nameOf(
        form.images.reduce(
          (text, image) =>
            text.replaceAll(imageWord(image, "shell"), marker(image.number)),
          form.instruction,
        ),
      ),
    instruction: form.instruction,
    images: form.images,
    project,
    cwd: form.cwd.trim(),
    provider: form.provider,
    mode: "new",
    session: "",
    dependencies: form.after,
    inputs: agent
      ? (old?.inputs ?? []).filter((i) => form.after.includes(i.source))
      : [],
    workspace: null,
    checks: agent ? [] : (old?.checks ?? []),
    // An agent that fails again is for the person to look at.
    retries: agent ? 0 : (old?.retries ?? 0),
    // Long enough for real work. A person stops a task that hangs.
    timeoutSeconds: Math.max(old?.timeoutSeconds ?? 0, (agent ? 4 : 1) * HOUR),
  };
}

export type EditorProps = {
  card?: CardV1;
  restored?: DraftV1;
  initialText?: string;
  /** The task that the new one follows. */
  after?: number;
  /** The tasks before it already run, so this one joins them when saved. */
  joins: (after: number[]) => boolean;
  cards: CardV1[];
  project: string;
  folders: string[];
  /** The folder that the terminal in use is in. */
  here?: string;
  images?: TaskImages;
  choose?: (one: boolean) => Promise<string[]>;
  /** What is wrong with a folder, or "" when it can be used. */
  check?: (path: string) => Promise<string>;
  suggest?: Suggest;
  listFolders?: ListFolders;
  localCodex: boolean;
  checkpoint?: (draft: DraftV1 | null) => void;
  /** With `next`, a new form for the task after this one takes its place. */
  save: (draft: DraftV1, next: boolean) => Promise<void>;
  cancel: () => void;
  changed: (dirty: boolean) => void;
};

export function TaskEditor({
  card,
  restored,
  initialText,
  after,
  joins,
  cards,
  project,
  folders,
  here,
  images,
  choose,
  check,
  suggest,
  listFolders,
  localCodex,
  checkpoint,
  save,
  cancel,
  changed,
}: EditorProps) {
  const old = restored ?? card?.draft;
  const source = cards.find((c) => c.id === after)?.draft;
  const agents = agentsHere(localCodex, old?.provider);
  const form = useRef<HTMLFormElement>(null);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const [provider, setProvider] = useState(
    old?.provider ?? agentAfter(after, cards, agents),
  );
  const [picked, setPicked] = useState<number[]>(() =>
    old
      ? before(old).filter((id) => cards.some((c) => c.id === id))
      : after === undefined
        ? []
        : [after],
  );
  const [busy, setBusy] = useState(false);
  const cwd = useRef<HTMLInputElement>(null);
  // The ref has the images before the next render, for a backup.
  const pasted = useRef(old?.images ?? []);
  const [shown, setShown] = useState(pasted.current);
  const [adding, setAdding] = useState(0);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const [folderError, setFolderError] = useState("");
  // The last choice, for an image that is ready before the next render.
  const chosen = useRef(provider);
  const agent = provider !== "shell";
  const textOnly = agent && currentPlatform() !== "mac";
  const suggestions = useSuggestions(
    prompt,
    provider,
    () => cwd.current!.value.trim(),
    currentPlatform() === "mac" ? suggest : undefined,
  );
  const late = card ? followers(card.id, cards) : new Set<number>();
  const mine = cards.filter((c) => c.draft.project === project);
  // A task saved by an earlier version can wait for one of another project.
  const [kept] = useState(picked);
  const others = cards.filter(
    (c) =>
      c.id !== card?.id &&
      !late.has(c.id) &&
      (c.draft.project === project || kept.includes(c.id)),
  );
  const places = [
    ...new Set([...folders, ...mine.map((c) => c.draft.cwd)]),
  ].filter(Boolean);

  // A person who changes a prompt mostly adds to it.
  useLayoutEffect(() => {
    const field = prompt.current!;
    field.setSelectionRange(field.value.length, field.value.length);
    field.focus();
  }, []);

  const checked = useRef(0);
  function uncheckFolder() {
    checked.current++;
    setFolderError("");
  }
  async function checkFolder(wait = 0) {
    const turn = ++checked.current;
    await new Promise((done) => setTimeout(done, wait));
    if (turn !== checked.current || !check) return;
    const problem = await check(cwd.current!.value.trim()).catch(() => "");
    if (turn === checked.current) setFolderError(problem);
  }
  // The folder of an earlier task or terminal can be gone.
  useEffect(() => {
    void checkFolder();
    return () => void checked.current++;
  }, []);

  function read(next = { provider, picked }) {
    const data = new FormData(form.current!);
    const get = (name: string) => String(data.get(name) ?? "");
    return draftFrom(
      {
        title: get("title"),
        instruction: get("instruction"),
        images: pasted.current,
        provider: next.provider,
        cwd: get("cwd"),
        after: next.picked,
      },
      project,
      old,
    );
  }
  // Text from the terminal stays out of the backup until the person edits it.
  const edited = useRef(!initialText);
  function touch(next?: { provider: string; picked: number[] }) {
    changed(true);
    const draft = read(next);
    checkpoint?.(edited.current ? draft : { ...draft, instruction: "" });
  }
  function keepImages(next: ImageV1[]) {
    pasted.current = [...next].sort((a, b) => a.number - b.number);
    setShown(pasted.current);
    touch();
  }
  function removeImage(number: number) {
    const image = pasted.current.find((image) => image.number === number);
    removeWord(prompt.current!, marker(number));
    if (image) removeWord(prompt.current!, imageWord(image, "shell"));
    keepImages(pasted.current.filter((other) => other !== image));
  }
  async function addImages(files: File[]) {
    if (!images) return;
    if (textOnly) {
      setError(TEXT_ONLY);
      return;
    }
    const field = prompt.current!;
    const first = lastNumber(field.value, pasted.current) + 1;
    const added = files.map((file, index) => ({ file, number: first + index }));
    // The markers go in before the files are ready, while the cursor is
    // still at the place of the paste.
    addMarkers(
      field,
      added.map(({ number }) => number),
    );
    setAdding((count) => count + 1);
    setError("");
    for (const { file, number } of added)
      try {
        const path = await images.save(await fitImage(file));
        const image = { number, path };
        if (chosen.current === "shell")
          swapWord(field, marker(number), imageWord(image, "shell"));
        keepImages([...pasted.current, image]);
      } catch (reason) {
        removeImage(number);
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    setAdding((count) => count - 1);
  }
  function runWith(name: string) {
    for (const image of pasted.current)
      swapWord(
        prompt.current!,
        imageWord(image, chosen.current),
        imageWord(image, name),
      );
    chosen.current = name;
    setProvider(name);
    touch({ provider: name, picked });
  }
  function setFolder(path: string) {
    cwd.current!.value = path;
    uncheckFolder();
    touch();
    void checkFolder();
  }
  async function pickFolder() {
    setPicking(true);
    setError("");
    try {
      const [path] = await choose!(true);
      if (path) setFolder(path);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setPicking(false);
      cwd.current?.focus();
    }
  }
  async function submit(next = false) {
    if (busy || adding || picking) return;
    const draft = read();
    if (!draft.instruction.trim()) {
      setError(agent ? "Say what the agent should do." : "Enter a command.");
      prompt.current?.focus();
      return;
    }
    if (textOnly && draft.images?.length) {
      setError(TEXT_ONLY);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await save(draft, next);
      checkpoint?.(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  }
  const title = card ? "Edit task" : "New task";
  const runs = !card && joins(picked);
  // That run can start later, so the button does not say that the task runs.
  const saveLabel = runs ? "Add to run" : taskKeys.save.label;
  const nextLabel = taskKeys.next.label;
  const platform = currentPlatform();
  const wait = busy || adding > 0 || picking;
  return (
    <aside
      className="side"
      aria-label={title}
      // A click beside the fields leaves the keyboard here, and its keys work.
      tabIndex={-1}
      onKeyDown={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key === "Enter" &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          if (!event.repeat) void submit(event.shiftKey);
        }
      }}
    >
      <header className="side-head">
        <h2>{title}</h2>
      </header>
      <form
        ref={form}
        className="side-body"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="prompt-field">
          <label>
            {agent ? "What should the agent do?" : "Which command should run?"}
            <textarea
              ref={prompt}
              name="instruction"
              rows={agent ? 8 : 3}
              spellCheck={false}
              defaultValue={old?.instruction ?? initialText}
              {...suggestions.field}
              onChange={() => {
                edited.current = true;
                touch();
                suggestions.typed();
              }}
              onPaste={(event) => {
                const files = pastedImages(event.clipboardData);
                if (!files.length) return;
                event.preventDefault();
                if (!busy) void addImages(files);
              }}
            />
          </label>
          {suggestions.list}
        </div>
        {images && (
          <Thumbnails images={shown} read={images.read} remove={removeImage} />
        )}
        {agents.length > 1 && (
          <fieldset className="agents">
            <legend>Runs with</legend>
            {agents.map((name) => (
              <label key={name}>
                <input
                  type="radio"
                  name="provider"
                  value={name}
                  checked={provider === name}
                  onChange={() => runWith(name)}
                />
                <AgentMark provider={name} />
                {agentName(name)}
              </label>
            ))}
          </fieldset>
        )}
        <div className="task-folder">
          <label htmlFor="task-cwd">Folder</label>
          <div>
            <FolderField
              id="task-cwd"
              field={cwd}
              folders={listFolders}
              name="cwd"
              placeholder="Full path of the folder to work in"
              required
              defaultValue={old?.cwd || source?.cwd || here || places[0] || "~"}
              aria-invalid={!!folderError}
              aria-describedby={folderError ? "task-cwd-error" : undefined}
              onChange={() => {
                uncheckFolder();
                touch();
              }}
              // The message moves what is under it, so a click ends first.
              onBlur={() => void checkFolder(300)}
            />
            {places.length > 0 && (
              <span className="folder-list">
                {/* It only fills the field, so it never shows a choice. */}
                <select
                  aria-label="From this project"
                  title="From this project"
                  value=""
                  onChange={(event) => setFolder(event.target.value)}
                >
                  <option value="" disabled hidden />
                  {places.map((path) => (
                    <option key={path} value={path}>
                      {path}
                    </option>
                  ))}
                </select>
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="m4 6 4 4 4-4" />
                </svg>
              </span>
            )}
          </div>
          {choose && (
            <button
              type="button"
              disabled={picking}
              onClick={() => void pickFolder()}
            >
              Choose…
            </button>
          )}
          {folderError && (
            <p id="task-cwd-error" role="alert">
              {folderError}
            </p>
          )}
        </div>
        {others.length > 0 && (
          <fieldset className="after">
            <legend>Start after</legend>
            {others.map((other) => (
              <label key={other.id}>
                <input
                  type="checkbox"
                  checked={picked.includes(other.id)}
                  onChange={(event) => {
                    const next = event.target.checked
                      ? [...picked, other.id]
                      : picked.filter((id) => id !== other.id);
                    setPicked(next);
                    touch({ provider, picked: next });
                  }}
                />
                <span dir="auto">{other.draft.title}</span>
              </label>
            ))}
          </fieldset>
        )}
        <label>
          Name
          <input
            name="title"
            maxLength={200}
            placeholder="From the first line"
            defaultValue={old?.title}
            onChange={() => touch()}
          />
        </label>
        {agent && picked.length > 0 && (
          <p className="panel-quiet">
            It starts with a fresh context and gets the results of the tasks
            before it.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="editor-bar">
          <button
            type="submit"
            className="primary"
            aria-keyshortcuts={
              platform === "mac" ? "Meta+Enter" : "Control+Enter"
            }
            title={`${saveLabel} (${taskKeys.save[platform]})`}
            disabled={wait}
          >
            {saveLabel}
            <kbd aria-hidden="true">{taskKeys.save[platform]}</kbd>
          </button>
          <button
            type="button"
            aria-keyshortcuts={
              platform === "mac" ? "Meta+Shift+Enter" : "Control+Shift+Enter"
            }
            title={`${nextLabel} (${taskKeys.next[platform]})`}
            disabled={wait}
            onClick={() => void submit(true)}
          >
            {nextLabel}
            <kbd aria-hidden="true">{taskKeys.next[platform]}</kbd>
          </button>
          <button type="button" disabled={busy} onClick={cancel}>
            Cancel
          </button>
        </div>
      </form>
    </aside>
  );
}
