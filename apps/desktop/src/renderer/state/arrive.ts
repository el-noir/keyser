// What the conversations say, on its way to the screen. Work that goes fast says hundreds of things a second, and the
// window would be drawn again for each. Here they are taken in together, a few dozen times a second. The first one
// after a pause is never held back, so nothing feels slower.
import type { ChatEvent } from "@protocol/messages.ts";

/** About two pictures of a screen. */
const EVERY_MS = 32;

export function together(use: (chat: string, event: ChatEvent) => void, every = EVERY_MS) {
  let held: [chat: string, event: ChatEvent][] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const take = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!held.length) return;
    const now = held;
    held = [];
    timer = setTimeout(take, every);
    for (const [chat, event] of now) {
      try {
        use(chat, event);
      } catch (e) {
        reportError(e);
      }
    }
  };
  // A window out of sight gets its timers late, up to a minute, and draws nothing that holding back could save.
  const hidden = () => globalThis.document?.hidden === true;
  globalThis.document?.addEventListener("visibilitychange", () => hidden() && take());
  return (chat: string, event: ChatEvent) => {
    held.push([chat, event]);
    if (timer === undefined || hidden()) take();
  };
}
