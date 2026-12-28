import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { currentPlatform, matchCommand } from "./commands";
import { failed } from "./failures";
import { defaults } from "./keymap";
import type { AgentUsageV1, UsageV1 } from "./usage";
import {
  age,
  agentNames,
  left,
  level,
  resets,
  summary,
  tightest,
  windowName,
} from "./limits";
import { AgentLogo, hasLogo } from "./agent-logos";
import "./usage-meter.css";

const seconds = () => Math.floor(Date.now() / 1000);

export interface Usage {
  usage?: UsageV1;
  /** Unix seconds when the usage was read. */
  now: number;
  refresh: () => void;
  set: (usage: UsageV1) => void;
}

/** Reads the usage once a minute and when the window gets focus. The
 * workspace holds it, so the footer can remount without losing it. */
export function useUsage(read?: () => Promise<UsageV1>): Usage {
  const [state, setState] = useState<{ usage?: UsageV1; now: number }>(() => ({
    now: seconds(),
  }));
  const reader = useRef(read);
  reader.current = read;
  const live = useRef(true);
  const set = useCallback(
    (usage: UsageV1) => live.current && setState({ usage, now: seconds() }),
    [],
  );
  const refresh = useCallback(
    () => void reader.current?.().then(set, () => {}),
    [set],
  );
  useEffect(() => {
    live.current = true;
    refresh();
    const timer = setInterval(refresh, 60_000);
    addEventListener("focus", refresh);
    return () => {
      live.current = false;
      clearInterval(timer);
      removeEventListener("focus", refresh);
    };
  }, [refresh]);
  return { ...state, refresh, set };
}

/** How much of each agent's limit is left: a chip in the footer, and the
 * reset times in a panel above it. */
export function UsageMeter({
  usage,
  now,
  refresh,
  set,
  connect,
  done,
}: Usage & {
  connect?: (on: boolean) => Promise<UsageV1>;
  /** The panel closed from the keyboard. Focus goes back to the terminal. */
  done: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const finish = useRef(done);
  finish.current = done;

  useEffect(() => {
    if (!open) return;
    refresh();
    const timer = setInterval(refresh, 5_000);
    return () => clearInterval(timer);
  }, [open, refresh]);

  useLayoutEffect(() => {
    if (!open) return;
    const box = button.current!.getBoundingClientRect();
    const node = panel.current!;
    node.style.right = Math.max(4, innerWidth - box.right) + "px";
    node.style.bottom = innerHeight - box.top + 6 + "px";
    node.focus();
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!node.contains(target) && !button.current!.contains(target))
        setOpen(false);
    };
    // Focus leaves the panel when a button in it goes away, so its keys are
    // read from the window. There they come before the commands of the
    // workspace: the key that closes a pane closes this panel first.
    const leave = (event: KeyboardEvent) => {
      // A dialog or a menu that opened over the panel has the keys.
      if (document.querySelector("dialog[open], [role=menu]")) return;
      if (
        event.key !== "Escape" &&
        matchCommand(event, currentPlatform(), defaults) !== "pane.close"
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      // A held key closes one thing.
      if (event.repeat) return;
      setOpen(false);
      finish.current();
    };
    document.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("keydown", leave, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("keydown", leave, true);
    };
  }, [open]);

  if (!usage || (!usage.agents.length && usage.claude === "missing"))
    return null;
  const claude = usage.agents.some((agent) => agent.agent === "claude");
  const change = (on: boolean) =>
    void connect!(on).then(
      (next) => {
        setError("");
        set(next);
      },
      (reason) =>
        setError(failed("Could not change Claude Code's settings", reason)),
    );
  const label = summary(usage.agents, now);
  return (
    <>
      <button
        ref={button}
        className="usage"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          // The panel closes the same way from its button as from Escape:
          // the keys go back to the terminal.
          if (open) finish.current();
          setOpen(!open);
        }}
      >
        {usage.agents.length ? (
          usage.agents.map((agent) => (
            <Chip key={agent.agent} agent={agent} now={now} />
          ))
        ) : (
          <svg aria-hidden="true" viewBox="0 0 16 16">
            <path d="M2.5 11.5a5.5 5.5 0 1 1 11 0M8 11.5l2.5-4" />
          </svg>
        )}
      </button>
      {open &&
        createPortal(
          <div
            ref={panel}
            role="dialog"
            aria-label="Agent usage"
            className="usage-panel"
            tabIndex={-1}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {usage.agents.map((agent) => (
              <section key={agent.agent}>
                <h2>
                  <span>
                    <AgentLogo agent={agent.agent} />
                    {agentNames[agent.agent] ?? agent.agent}
                  </span>
                  <small>{age(agent.updated, now)}</small>
                </h2>
                {agent.limits.map((limit, at) => {
                  const free = left(limit, now);
                  const window = windowName(limit.minutes);
                  const name = [
                    agentNames[agent.agent] ?? agent.agent,
                    limit.model,
                    limit.minutes && window.toLowerCase(),
                  ];
                  return (
                    <Fragment key={at}>
                      {limit.model &&
                        limit.model !== agent.limits[at - 1]?.model && (
                          <h3>{limit.model}</h3>
                        )}
                      <div className="usage-row" data-level={level(free)}>
                        <span>{window}</span>
                        <span
                          className="usage-track"
                          role="meter"
                          aria-label={`${name.filter(Boolean).join(" ")} limit left`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={free}
                        >
                          <i style={{ width: free + "%" }} />
                        </span>
                        <strong>{free}% left</strong>
                        <small>{resets(limit, now)}</small>
                      </div>
                    </Fragment>
                  );
                })}
              </section>
            ))}
            {usage.claude !== "missing" &&
              !(claude && usage.claude !== "connected") && (
                <section>
                  {!claude && (
                    <h2>
                      <span>
                        <AgentLogo agent="claude" />
                        Claude
                      </span>
                    </h2>
                  )}
                  {!claude && (
                    <p>
                      {usage.claude === "connected"
                        ? "Connected. The limits arrive with the next reply in Claude Code."
                        : usage.claude === "custom"
                          ? "Claude Code has a status line of its own, so Canopy cannot read its limits."
                          : usage.claude === "unreadable"
                            ? "Canopy cannot read the Claude Code settings file, so it leaves the file as it is."
                            : "See how much of your Claude limits is left. To read them, Canopy adds one entry to the Claude Code settings file. Claude Code looks the same, and you can stop this here at any time."}
                    </p>
                  )}
                  {connect && usage.claude === "available" && (
                    <button onClick={() => change(true)}>
                      Show Claude usage
                    </button>
                  )}
                  {connect && usage.claude === "connected" && (
                    <button className="quiet" onClick={() => change(false)}>
                      Stop reading Claude usage
                    </button>
                  )}
                  {error && <p role="alert">{error}</p>}
                </section>
              )}
          </div>,
          // Outside the footer, so that footer styles do not reach it.
          document.body,
        )}
    </>
  );
}

function Chip({ agent, now }: { agent: AgentUsageV1; now: number }) {
  const free = left(tightest(agent, now), now);
  return (
    <span className="usage-chip" data-level={level(free)}>
      {hasLogo(agent.agent) ? (
        <AgentLogo agent={agent.agent} />
      ) : (
        (agentNames[agent.agent] ?? agent.agent)
      )}
      <span className="usage-bars" aria-hidden="true">
        {agent.limits.map((limit, at) => (
          <i
            key={at}
            data-level={level(left(limit, now))}
            style={{ "--left": left(limit, now) + "%" } as React.CSSProperties}
          />
        ))}
      </span>
      <b>
        {free}%<span className="usage-left"> left</span>
      </b>
    </span>
  );
}
