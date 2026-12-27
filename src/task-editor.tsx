import { useLayoutEffect, useRef, useState } from "react";
import type { CardV1, DraftV1 } from "./board-api";
import { currentPlatform } from "./commands";
import { before, followers } from "./flow";
import { AgentMark } from "./flow-chart";
import { agentName } from "./task-panel";

const HOUR = 3600;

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

/** What the form saves. A task starts a fresh session, so the settings of an
 * earlier version that say otherwise go. */
export function draftFrom(
  form: {
    title: string;
    instruction: string;
    provider: string;
    cwd: string;
    after: number[];
  },
  project: string,
  old?: DraftV1,
): DraftV1 {
  const agent = form.provider !== "shell";
  return {
    title: form.title.trim() || nameOf(form.instruction),
    instruction: form.instruction,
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
  localCodex: boolean;
  checkpoint?: (draft: DraftV1 | null) => void;
  save: (draft: DraftV1) => Promise<void>;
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const agent = provider !== "shell";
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

  function read(next = { provider, picked }) {
    const data = new FormData(form.current!);
    const get = (name: string) => String(data.get(name) ?? "");
    return draftFrom(
      {
        title: get("title"),
        instruction: get("instruction"),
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
  async function submit() {
    if (busy) return;
    const draft = read();
    if (!draft.instruction.trim()) {
      setError(agent ? "Say what the agent should do." : "Enter a command.");
      prompt.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await save(draft);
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
          void submit();
        }}
        onKeyDown={(event) => {
          if (
            (event.ctrlKey || event.metaKey) &&
            event.key === "Enter" &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            void submit();
          }
        }}
      >
        <label>
          {agent ? "What should the agent do?" : "Which command should run?"}
          <textarea
            ref={prompt}
            name="instruction"
            rows={agent ? 8 : 3}
            spellCheck={false}
            defaultValue={old?.instruction ?? initialText}
            onChange={() => {
              edited.current = true;
              touch();
            }}
          />
        </label>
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
                  onChange={() => {
                    setProvider(name);
                    touch({ provider: name, picked });
                  }}
                />
                <AgentMark provider={name} />
                {agentName(name)}
              </label>
            ))}
          </fieldset>
        )}
        <label>
          Folder
          <input
            name="cwd"
            placeholder="Full path of the folder to work in"
            list="task-folders"
            required
            spellCheck={false}
            defaultValue={old?.cwd ?? source?.cwd ?? places[0] ?? ""}
            onChange={() => touch()}
          />
          <datalist id="task-folders">
            {places.map((path) => (
              <option key={path} value={path} />
            ))}
          </datalist>
        </label>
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
          <button type="submit" className="primary" disabled={busy}>
            {!card && joins(picked) ? "Add and run" : "Save task"}
          </button>
          <button type="button" disabled={busy} onClick={cancel}>
            Cancel
          </button>
        </div>
      </form>
    </aside>
  );
}
