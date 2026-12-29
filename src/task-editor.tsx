import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CardV1, DraftV1, ImageV1 } from "./board-api";
import { currentPlatform } from "./commands";
import { before, flows, followers, named, onlyWaits } from "./flow";
import { pathWord } from "./drop-paths";
import { FolderField, type ListFolders } from "./folder-field";
import { AgentMark } from "./flow-chart";
import { taskKeys } from "./shortcut-rows";
import { agentName } from "./task-panel";
import { taskFailed } from "./task-failures";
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
import {
  ModelFields,
  useModels,
  withOwn,
  type ListModels,
  type ModelChoice,
} from "./task-model";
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

/** The first line of the prompt is a good name for most tasks. Goals can begin
 * alike, so it is long enough to tell most of them apart. */
export function nameOf(instruction: string) {
  const line = instruction.trim().split("\n")[0].trim();
  return line.length > 120 ? line.slice(0, 119).trimEnd() + "…" : line;
}

/** A command names the file of an image. An agent gets the image itself, at
 * the place of its marker. */
const imageWord = (image: ImageV1, provider: string) =>
  provider === "shell"
    ? pathWord(image.path, currentPlatform())
    : marker(image.number);

/** The name of a task whose name nobody typed. */
export const nameFrom = ({
  instruction,
  images = [],
}: Pick<DraftV1, "instruction" | "images">) =>
  nameOf(
    images.reduce(
      (text, image) =>
        text.replaceAll(imageWord(image, "shell"), marker(image.number)),
      instruction,
    ),
  );

/** Nobody typed this name. An earlier version cut it at another length. */
export function isFromPrompt(draft: DraftV1) {
  const name = nameFrom(draft);
  const [start, cut] = [draft.title.slice(0, -1), draft.title.endsWith("…")];
  return draft.title === name || (cut && name.startsWith(start));
}

/** The whole home folder, and not a folder in it. */
const isHome = (path: string) => /^~[\\/]*$/.test(path.trim());

/** What the form saves. A task starts a fresh session, so the settings of an
 * earlier version that say otherwise go. */
export function draftFrom(
  form: {
    title: string;
    instruction: string;
    images: ImageV1[];
    provider: string;
    choice?: ModelChoice;
    cwd: string;
    after: number[];
    /** The tasks before it whose result it does not need. */
    ignored: number[];
    /** What the next tasks need from it. */
    passOn: string;
  },
  project: string,
  old?: DraftV1,
): DraftV1 {
  const agent = form.provider !== "shell";
  const ignores = agent
    ? form.ignored.filter((id) => form.after.includes(id))
    : [];
  return {
    title: form.title.trim() || nameFrom(form),
    instruction: form.instruction,
    images: form.images,
    project,
    cwd: form.cwd.trim(),
    provider: form.provider,
    model: (agent && form.choice?.model) || undefined,
    effort: (agent && form.choice?.effort) || undefined,
    mode: "new",
    session: "",
    dependencies: form.after,
    inputs: agent
      ? (old?.inputs ?? []).filter(
          ({ source }) =>
            form.after.includes(source) && !ignores.includes(source),
        )
      : [],
    passOn: (agent && form.passOn.trim()) || undefined,
    ignores: ignores.length ? ignores : undefined,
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

/** What a person just chose, before the next render. */
type Choice = {
  provider?: string;
  choice?: ModelChoice;
  picked?: number[];
  ignored?: number[];
};

/** Run the task, or open the form for the one after it. */
export type Then = "run" | "next";

export type EditorProps = {
  card?: CardV1;
  restored?: DraftV1;
  initialText?: string;
  /** The task that the new one follows. */
  after?: number;
  /** The task that starts after the new one. */
  next?: CardV1;
  /** That task is done, and has to run again after the new one. */
  nextDone: boolean;
  /** The saved task runs now, and that run goes on without the change. */
  live: boolean;
  /** A task after it is in the queue, and starts when this run ends well. */
  leadsOn: boolean;
  /** That run can stop, so that the task runs with the change now. */
  stops: boolean;
  /** The saved task is done, and a change makes it run again. */
  done: boolean;
  /** The saved task ran and did not end well, so it must run again. */
  again: boolean;
  /** The names of the tasks that follow the same one as the new one. */
  beside: string[];
  /** Why the last run of the saved task did not end well. */
  why?: string;
  /** The saved task has a result, so it can run again. */
  ran: boolean;
  /** The tasks before it already run, so this one joins them when saved. */
  joins: (after: number[]) => boolean;
  /** A terminal can become a task while the form is open. */
  idOf: (id: number) => number;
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
  listModels?: ListModels;
  listFolders?: ListFolders;
  localCodex: boolean;
  checkpoint?: (draft: DraftV1 | null) => void;
  /** What happens to the task once it is saved, besides showing it. */
  save: (draft: DraftV1, then?: Then) => Promise<void>;
  cancel: () => void;
  changed: (dirty: boolean) => void;
  /** Why the form stays open, when a person tried to go elsewhere. */
  stays: string;
};

export function TaskEditor({
  card,
  restored,
  initialText,
  after,
  next,
  nextDone,
  live,
  leadsOn,
  stops,
  done,
  again,
  beside,
  why,
  ran,
  joins,
  idOf,
  cards,
  project,
  folders,
  here,
  images,
  choose,
  check,
  suggest,
  listModels,
  listFolders,
  localCodex,
  checkpoint,
  save,
  cancel,
  changed,
  stays,
}: EditorProps) {
  const old = restored ?? card?.draft;
  const source = cards.find((c) => c.id === after)?.draft;
  const agents = agentsHere(localCodex, old?.provider);
  const form = useRef<HTMLFormElement>(null);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const [provider, setProvider] = useState(
    old?.provider ?? agentAfter(after, cards, agents),
  );
  // Each agent has its own models, and keeps the choice while another one is
  // chosen.
  const [choices, setChoices] = useState<Record<string, ModelChoice>>(
    old ? { [old.provider]: { model: old.model, effort: old.effort } } : {},
  );
  const [picks, setPicked] = useState<number[]>(() =>
    old
      ? before(old).filter((id) => cards.some((c) => c.id === id))
      : after === undefined
        ? []
        : [after],
  );
  const picked = picks.map(idOf);
  // It keeps what the person chose while a task or an agent is not chosen.
  const [unused, setUnused] = useState(old?.ignores ?? []);
  const ignored = unused.map(idOf);
  // The run can end while a person types, and it still had the old task.
  const [missed, setMissed] = useState(live);
  if (live && !missed) setMissed(true);
  // A result of the old task does not count, so the likely step is a new run.
  // The key of the form does that step, and never ends a run.
  const rerun = !live && (again || missed);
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
  if (next)
    for (const id of [next.id, ...followers(next.id, cards)]) late.add(id);
  const mine = cards.filter((c) => c.draft.project === project);
  // A task saved by an earlier version can wait for one of another project.
  const [kept] = useState(picked);
  // Chain by chain, because tasks of two chains often have similar names. The
  // chain of this task comes first.
  const near = [card?.id, after, ...kept];
  const chains = flows(mine)
    .map(({ places }) => places.map((p) => mine.find((c) => c.id === p.id)!))
    .map((chain) => ({
      head: chain[0],
      size: chain.length,
      own: chain.some((c) => near.includes(c.id)),
      tasks: chain.filter((c) => c.id !== card?.id && !late.has(c.id)),
    }))
    .filter(({ tasks }) => tasks.length > 0)
    .sort((a, b) => Number(b.own) - Number(a.own));
  const elsewhere = cards.filter(
    (c) => kept.includes(c.id) && !mine.includes(c),
  );
  const choice = ({ id, draft }: CardV1) => (
    <div className="after-task" key={id}>
      <label>
        <input
          type="checkbox"
          checked={picked.includes(id)}
          onChange={(event) => {
            const next = event.target.checked
              ? [...picked, id]
              : picked.filter((other) => other !== id);
            setPicked(next);
            touch({ picked: next });
          }}
        />
        <span id={`after-${id}`} dir="auto" title={draft.title}>
          {draft.title}
        </span>
      </label>
      {agent && picked.includes(id) && (
        <label className="use-result">
          <input
            type="checkbox"
            aria-describedby={`after-${id}`}
            checked={!ignored.includes(id)}
            onChange={(event) => {
              const next = event.target.checked
                ? ignored.filter((other) => other !== id)
                : [...ignored, id];
              setUnused(next);
              touch({ ignored: next });
            }}
          />
          Use result
        </label>
      )}
    </div>
  );
  const places = [
    ...new Set([...folders, ...mine.map((c) => c.draft.cwd)]),
  ].filter(Boolean);
  const start = old?.cwd || source?.cwd || here || places[0] || "~";
  const [home, setHome] = useState(() => isHome(start));

  // The folder that the agent is asked about. It follows the field once the
  // person is done with it.
  const [place, setPlace] = useState(start.trim());
  const picksModel = provider !== "shell" && currentPlatform() === "mac";
  const chosenModel = choices[provider] ?? {};
  const agentModels = useModels(
    picksModel ? listModels : undefined,
    provider,
    place,
    chosenModel.model,
  );
  /** The task keeps the model and the effort that the form shows. A saved task
   * without them goes on without them, until the person chooses one. */
  function withShown(draft: DraftV1): DraftV1 {
    const { model, effort } = card?.draft ?? {};
    const same =
      card?.draft.provider === draft.provider &&
      model === draft.model &&
      effort === draft.effort;
    // Another folder can have other settings, and nobody saw those yet.
    if (same || draft.cwd !== place) return draft;
    return { ...draft, ...withOwn(draft, agentModels.own) };
  }

  // A person who changes a prompt mostly adds to it.
  useLayoutEffect(() => {
    const field = prompt.current!;
    field.setSelectionRange(field.value.length, field.value.length);
    field.focus();
  }, []);

  // The end of a long chain is not in view at first.
  const list = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const box = list.current;
    const one = box?.querySelector(":checked")?.closest("label");
    if (!box || !one) return;
    const under =
      one.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom;
    if (under > 0) box.scrollTop = under + one.offsetHeight / 2;
  }, []);

  const checked = useRef(0);
  function uncheckFolder() {
    checked.current++;
    setFolderError("");
    setHome(isHome(cwd.current!.value));
  }
  async function checkFolder(wait = 0) {
    const turn = ++checked.current;
    await new Promise((done) => setTimeout(done, wait));
    if (turn !== checked.current) return;
    setPlace(cwd.current!.value.trim());
    if (!check) return;
    const problem = await check(cwd.current!.value.trim()).catch(() => "");
    if (turn === checked.current) setFolderError(problem);
  }
  // The folder of an earlier task or terminal can be gone.
  useEffect(() => {
    void checkFolder();
    return () => void checked.current++;
  }, []);

  function read(next: Choice = {}) {
    const data = new FormData(form.current!);
    const get = (name: string) => String(data.get(name) ?? "");
    const runner = next.provider ?? provider;
    return draftFrom(
      {
        title: get("title"),
        instruction: get("instruction"),
        images: pasted.current,
        provider: runner,
        choice: next.choice ?? choices[runner],
        cwd: get("cwd"),
        after: next.picked ?? picked,
        ignored: next.ignored ?? ignored,
        passOn: get("passOn"),
      },
      project,
      old,
    );
  }
  // Text from the terminal stays out of the backup until the person edits it.
  const edited = useRef(!initialText);
  const touched = useRef(!!restored);
  function touch(next?: Choice) {
    touched.current = true;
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
        setError(taskFailed("Could not add the image", reason));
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
    touch({ provider: name });
  }
  function setFolder(path: string) {
    cwd.current!.value = path;
    uncheckFolder();
    setError("");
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
      setError(taskFailed("Could not choose a folder", reason));
    } finally {
      setPicking(false);
      cwd.current?.focus();
    }
  }
  async function submit(then?: Then) {
    if (busy || adding || picking) return;
    const draft = withShown(read());
    if (!draft.instruction.trim()) {
      setError(agent ? "Say what the agent should do." : "Enter a command.");
      prompt.current?.focus();
      return;
    }
    if (textOnly && draft.images?.length) {
      setError(TEXT_ONLY);
      return;
    }
    if (!draft.cwd) {
      setError("Choose the folder to work in.");
      cwd.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    // The next task of a chain gets the same folder, and one wrong folder
    // stops the run of all of them.
    const problem = await check?.(draft.cwd).catch(() => "");
    if (problem) {
      checked.current++;
      setFolderError(problem);
      setBusy(false);
      cwd.current?.focus();
      return;
    }
    try {
      await save(draft, then);
      checkpoint?.(null);
    } catch (reason) {
      setError(taskFailed("Could not save the task", reason));
      // A terminal that was closed is not in the list to clear.
      setPicked((old) => old.filter((id) => cards.some((c) => c.id === id)));
      setBusy(false);
    }
  }
  const title = card ? "Edit task" : "New task";
  const runs = !card && joins(picked);
  // A task that must run again does so as it is saved, or is only saved. Any
  // other one is saved, or saved and run when it ran before, or else saved with
  // a form for the next task.
  const first = rerun ? "run" : undefined;
  const second = rerun ? undefined : ran ? "run" : "next";
  // That run can start later, so the button does not say that the task runs.
  const firstLabel = rerun
    ? "Save and run"
    : live
      ? "Save for next run"
      : runs
        ? "Add to run"
        : taskKeys.save.label;
  const secondLabel = rerun
    ? taskKeys.save.label
    : ran
      ? "Save and run"
      : taskKeys.next.label;
  const platform = currentPlatform();
  const nextKeys =
    platform === "mac" ? "Meta+Shift+Enter" : "Control+Shift+Enter";
  const wait = busy || adding > 0 || picking;
  const follows = named(
    cards.filter((c) => picked.includes(c.id)).map((c) => c.draft.title),
  );
  // Nobody knows yet what comes after the last task, so that one can say.
  const later = next
    ? [next]
    : cards.filter((c) => card && before(c.draft).includes(card.id));
  const unread =
    later.length > 0 &&
    later.every(
      ({ draft }) =>
        draft.provider === "shell" ||
        onlyWaits(
          draft,
          // The new task takes the place of these.
          card
            ? [card.id]
            : draft.dependencies.filter((id) => picked.includes(id)),
        ),
    );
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
          if (event.repeat) return;
          if (!event.shiftKey) return void submit(first);
          // It presses the button, which asks before it ends a run.
          event.currentTarget
            .querySelector<HTMLElement>(`[aria-keyshortcuts="${nextKeys}"]`)
            ?.click();
        }
      }}
    >
      <header className="side-head">
        <h2 tabIndex={-1}>{title}</h2>
      </header>
      <form
        ref={form}
        className="side-body"
        autoComplete="off"
        // The form says itself what is missing, for the keys and the button.
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit(first);
        }}
      >
        {/* The list of these can be out of view, and it covers the chart. */}
        {!card && (follows || next) && (
          <p className="panel-quiet" dir="auto">
            {follows && `After ${follows}`}
            {follows && next && ", before "}
            {!follows && next && "Before "}
            {next && `“${next.draft.title}”`}
          </p>
        )}
        {next && nextDone && (
          <p className="editor-note" dir="auto">
            “{next.draft.title}” is done. It must run again after this task.
          </p>
        )}
        {missed && (
          <p className="run-note" data-ended={!live || undefined}>
            <strong>
              {live
                ? "This run does not get your change."
                : "This run ended without your change."}
            </strong>{" "}
            {live
              ? "When it ends, run the task again" +
                (stops ? ", or stop it now and start over" : "") +
                (stops && agent ? " with a fresh context." : ".")
              : "Save and run to use it."}
            {live &&
              leadsOn &&
              " If you save before this run ends, later tasks that have not started wait for the new run."}
          </p>
        )}
        {done && !missed && (
          <p className="editor-note">
            If you change this task, it must run again. The tasks after it stay
            as they are.
          </p>
        )}
        {beside.length > 0 && picked.includes(after!) && (
          <p className="panel-quiet" dir="auto">
            Runs at the same time as {named(beside)}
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
                setError("");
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
        {picksModel && listModels && (
          <ModelFields
            choice={chosenModel}
            from={agentModels}
            choose={(choice) => {
              setChoices({ ...choices, [provider]: choice });
              touch({ choice });
            }}
          />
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
              defaultValue={start}
              aria-invalid={!!folderError}
              aria-describedby={
                folderError
                  ? "task-cwd-error"
                  : agent && home
                    ? "task-cwd-home"
                    : undefined
              }
              onChange={() => {
                uncheckFolder();
                setError("");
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
          {folderError ? (
            <p id="task-cwd-error" role="alert">
              {folderError}
            </p>
          ) : (
            agent &&
            home && (
              <p id="task-cwd-home" className="panel-quiet">
                This is your whole home folder. The agent can change any file in
                it.
              </p>
            )
          )}
        </div>
        {elsewhere.length + chains.length > 0 && (
          <fieldset className="after" ref={list}>
            <legend>Start after</legend>
            {elsewhere.map(choice)}
            {chains.map(({ head, size, tasks }) =>
              size === 1 ? (
                choice(head)
              ) : (
                <div
                  key={head.id}
                  className="after-chain"
                  role="group"
                  aria-label={`Chain of ${size} tasks`}
                >
                  {/* It names the chain, also when nobody can choose it. */}
                  {tasks[0] !== head && (
                    <p dir="auto" title={head.draft.title}>
                      {head.draft.title}
                    </p>
                  )}
                  {tasks.map(choice)}
                </div>
              ),
            )}
          </fieldset>
        )}
        {card && late.size > 0 && elsewhere.length + chains.length > 0 && (
          <p className="panel-quiet">
            Tasks that wait for this one are not in the list. To start after one
            of them, edit that task first.
          </p>
        )}
        <label hidden={!agent || unread}>
          What should the next task know?
          <textarea
            name="passOn"
            className="one-line"
            rows={1}
            placeholder="Outcome, files changed, decisions, open problems"
            defaultValue={old?.passOn}
            onChange={() => touch()}
          />
        </label>
        <label>
          Name
          <input
            name="title"
            maxLength={200}
            placeholder="From the first line"
            // A name from the prompt goes on following it.
            defaultValue={old && !isFromPrompt(old) ? old.title : ""}
            onChange={() => touch()}
          />
        </label>
        <div className="editor-bar">
          {(error || stays) && <p role="alert">{error || stays}</p>}
          <button
            type="submit"
            className="primary"
            aria-keyshortcuts={
              platform === "mac" ? "Meta+Enter" : "Control+Enter"
            }
            title={`${firstLabel} (${taskKeys.save[platform]})`}
            disabled={wait}
          >
            {firstLabel}
            <kbd aria-hidden="true">{taskKeys.save[platform]}</kbd>
          </button>
          {live && stops ? (
            <SureButton
              label={
                <>
                  Stop and run
                  <kbd aria-hidden="true">{taskKeys.next[platform]}</kbd>
                </>
              }
              sureLabel="Stop and start over"
              aria-keyshortcuts={nextKeys}
              title={`Start over with this change. What the run did in the folder stays. (${taskKeys.next[platform]})`}
              disabled={wait}
              act={() => void submit("run")}
            />
          ) : (
            <button
              type="button"
              aria-keyshortcuts={nextKeys}
              title={`${secondLabel} (${taskKeys.next[platform]})`}
              disabled={wait}
              onClick={() => void submit(second)}
            >
              {secondLabel}
              <kbd aria-hidden="true">{taskKeys.next[platform]}</kbd>
            </button>
          )}
          <SureButton
            label="Cancel"
            sureLabel="Discard"
            disabled={busy}
            loses={() => touched.current}
            act={cancel}
          />
        </div>
      </form>
    </aside>
  );
}
