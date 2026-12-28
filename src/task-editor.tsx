import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CardV1, DraftV1, ImageV1 } from "./board-api";
import { currentPlatform } from "./commands";
import { before, followers } from "./flow";
import { pathWord } from "./drop-paths";
import { FolderField, type ListFolders } from "./folder-field";
import { AgentMark } from "./flow-chart";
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
import { SureButton } from "./sure-button";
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

/** The form has what is saved already. */
export const isSaved = (draft: DraftV1, old: DraftV1) =>
  (Object.keys(draft) as (keyof DraftV1)[]).every(
    // Older tasks have no list of images.
    (key) =>
      JSON.stringify(draft[key] ?? []) === JSON.stringify(old[key] ?? []),
  );

/** What happens to the done tasks after one that changes or runs again. */
export const alsoAgain = (count: number) =>
  count > 1
    ? `the ${count} done tasks after it must also run again`
    : "the done task after it must also run again";

export type EditorProps = {
  card?: CardV1;
  restored?: DraftV1;
  initialText?: string;
  /** The task that the new one follows. */
  after?: number;
  /** The saved task runs now, and that run goes on without the change. */
  live: boolean;
  /** That run can stop, so that the task runs with the change now. */
  stops: boolean;
  /** How many tasks after a done one are done as well. */
  doneAfter: number;
  /** The saved task ran and did not end well, so it must run again. */
  again: boolean;
  /** Why the last run of the saved task did not end well. */
  why?: string;
  /** The saved task has a result, so it can run again. */
  ran: boolean;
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
  save: (draft: DraftV1, run: boolean) => Promise<void>;
  cancel: () => void;
  changed: (dirty: boolean) => void;
};

export function TaskEditor({
  card,
  restored,
  initialText,
  after,
  live,
  stops,
  doneAfter,
  again,
  why,
  ran,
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
    old?.provider ??
      (source && agents.includes(source.provider)
        ? source.provider
        : agents[0]),
  );
  const [picked, setPicked] = useState<number[]>(() =>
    old
      ? before(old).filter((id) => cards.some((c) => c.id === id))
      : after === undefined
        ? []
        : [after],
  );
  // The run can end while a person types, and it still had the old task.
  const [missed, setMissed] = useState(live);
  if (live && !missed) setMissed(true);
  // A result of the old task does not count, so the likely step is a new run.
  // The key of the form does that step, and never ends a run.
  const runs = !live && (again || missed);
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

  useLayoutEffect(() => prompt.current?.focus(), []);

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
  async function submit(run: boolean) {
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
      await save(draft, run);
      checkpoint?.(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  }
  const title = card ? "Edit task" : "New task";
  return (
    <aside className="side" aria-label={title}>
      <header className="side-head">
        <h2>{title}</h2>
      </header>
      <form
        ref={form}
        className="side-body"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(runs);
        }}
        onKeyDown={(event) => {
          if (
            (event.ctrlKey || event.metaKey) &&
            event.key === "Enter" &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            void submit(runs);
          }
        }}
      >
        {missed && (
          <p className="editor-note">
            {live
              ? "This run does not get your change. When it ends, run the task again" +
                (stops ? ", or stop it now and start over" : "") +
                (stops && agent ? " with a fresh context." : ".")
              : "This run ended without your change. Save and run to use it."}
            {live && late.size > 0 && " The tasks after it wait for that."}
          </p>
        )}
        {doneAfter > 0 && !missed && (
          <p className="editor-note">
            If you change this task, it must run again, and{" "}
            {alsoAgain(doneAfter)}.
          </p>
        )}
        {why && (
          <p className="panel-quiet editor-why" dir="auto" title={why}>
            {why}
          </p>
        )}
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
            disabled={busy || adding > 0 || picking}
          >
            {runs
              ? "Save and run"
              : live
                ? "Save for next run"
                : !card && joins(picked)
                  ? "Add and run"
                  : "Save task"}
          </button>
          {live && stops ? (
            <SureButton
              label="Stop and run"
              sureLabel="Stop and start over"
              title="Start over with this change. What the run did in the folder stays."
              disabled={busy || adding > 0 || picking}
              act={() => void submit(true)}
            />
          ) : (
            (runs || ran) && (
              <button
                type="button"
                disabled={busy || adding > 0 || picking}
                onClick={() => void submit(!runs)}
              >
                {runs ? "Save task" : "Save and run"}
              </button>
            )
          )}
          <button type="button" disabled={busy} onClick={cancel}>
            Cancel
          </button>
        </div>
      </form>
    </aside>
  );
}
