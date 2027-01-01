import "./Mark.css";

/** What the mark is saying: nothing, that Keyser is thinking, that it is doing something, or that it has just finished. */
export type MarkState = "still" | "thinking" | "doing" | "done";

/**
 * Keyser's K as something alive: the cursor bar blinks while it thinks, and the prompt chevron draws itself again and
 * again while it acts. It is the one place in a chat that always says what Keyser is up to.
 */
export const Mark = ({ state = "still", size = 18 }: { state?: MarkState; size?: number }) => (
  <span className={`k-mark ambient ${state}`} style={{ width: size, height: size }} role="img" aria-label={state === "thinking" ? "Thinking" : state === "doing" ? "Working" : undefined} aria-hidden={state === "still" || state === "done" ? true : undefined}>
    <svg width={size} height={size} viewBox="28 24 74 72">
      <rect className="bar" x="31" y="29" width="16" height="62" rx="3" />
      <path className="chevron" d="M90 29 L59 60 L90 91" pathLength="100" />
    </svg>
  </span>
);
