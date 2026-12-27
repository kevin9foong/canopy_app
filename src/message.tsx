import { useEffect, useRef, useState } from "react";

// How long a message stays: long enough to read what failed and what to do.
const life = { alert: 8000, status: 3000 };

/** A message in the footer, on one line, with all of its words in the
 * tooltip. It goes away by itself, but not while the pointer rests on it. */
export function Message({
  text,
  role = "alert",
  over,
}: {
  text: string;
  /** An alert says what failed, and a status what a person just did. */
  role?: "alert" | "status";
  /** Takes the message away. Without it, the message stays. */
  over?: () => void;
}) {
  const [held, setHeld] = useState(false);
  const end = useRef(over);
  end.current = over;
  const stays = held || !over;
  useEffect(() => {
    if (stays) return;
    const timer = setTimeout(() => end.current?.(), life[role]);
    return () => clearTimeout(timer);
  }, [text, role, stays]);
  return (
    <span
      className="message"
      role={role}
      title={text}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
    >
      {text}
    </span>
  );
}
