import { useEffect, useLayoutEffect, useRef, useState } from "react";

// How long a message stays: long enough to read what failed and what to do. A
// status is as short as "Moved to Atlas", or says what to do next.
const life = (role: "alert" | "status", text: string) =>
  role === "alert" ? 8000 : Math.max(3000, text.length * 100);

/** A message in the footer. One that does not fit on its line stands over the
 * first rows of the panes with all of its words, and stays twice as long. It goes away by
 * itself, but not while the pointer or the keyboard is on it. */
export function Message({
  text,
  role = "alert",
  over,
  back,
}: {
  text: string;
  /** An alert says what failed, and a status what a person just did. */
  role?: "alert" | "status";
  /** Takes the message away. Without it, the message stays. */
  over?: () => void;
  /** Gives the keyboard back after the button that takes it away. */
  back?: () => void;
}) {
  const [held, setHeld] = useState(false);
  const words = useRef<HTMLSpanElement>(null);
  // The message that did not fit. Another one starts in the footer again.
  const [cut, setCut] = useState<string>();
  const whole = cut === text;
  // Where the panes start. An agent asks its question in the last rows, so
  // the message does not go there.
  const [top, setTop] = useState(0);
  useLayoutEffect(() => {
    if (whole) return;
    const node = words.current!;
    const measure = () => {
      if (node.scrollWidth <= node.clientWidth) return;
      setTop(
        document.querySelector(".pane-area")?.getBoundingClientRect().top ?? 0,
      );
      setCut(text);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, whole]);
  const end = useRef(over);
  end.current = over;
  const stays = held || !over;
  useEffect(() => {
    if (stays) return;
    const timer = setTimeout(
      () => end.current?.(),
      life(role, text) * (whole ? 2 : 1),
    );
    return () => clearTimeout(timer);
  }, [text, role, stays, whole]);
  return (
    <span
      className="message"
      data-whole={whole || undefined}
      style={whole ? { top: top + 8 } : undefined}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span ref={words} role={role}>
        {text}
      </span>
      {whole && over && (
        <button
          aria-label="Dismiss message"
          title="Dismiss message"
          onClick={() => {
            over();
            back?.();
          }}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16">
            <path d="m4.5 4.5 7 7m0-7-7 7" />
          </svg>
        </button>
      )}
    </span>
  );
}
