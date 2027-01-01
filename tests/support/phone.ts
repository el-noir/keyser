// A phone for tests: it speaks the sealed link to a hub exactly as the page a real phone loads does.
import { Channel, fromText, newPair, toText } from "../../packages/phone/src/seal.ts";
import { PHONE_LINK, type ToPhone } from "../../packages/protocol/src/phone.ts";

/** Connects as a new phone ("new" and the scanned code) or as one that was let in (its id and key). */
export async function phone(port: number, as: string, secret: Uint8Array, name = "Chrome on Android") {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/link`);
  socket.binaryType = "arraybuffer";
  const got: ToPhone[] = [];
  const clear: unknown[] = [];
  let channel: Channel | undefined;
  let closed = false;
  const mine = newPair();
  socket.onmessage = (e) => {
    if (typeof e.data === "string") {
      const hello = JSON.parse(e.data) as { pub?: string; error?: string };
      clear.push(hello);
      if (!hello.pub) return;
      channel = new Channel("phone", mine, fromText(hello.pub, 32)!, secret);
      socket.send(channel.seal({ hello: { name } }));
      return;
    }
    const message = channel!.open<ToPhone>(new Uint8Array(e.data as ArrayBuffer));
    if (message) got.push(message);
  };
  socket.onclose = () => (closed = true);
  await new Promise((resolve) => (socket.onopen = resolve));
  socket.send(JSON.stringify({ v: PHONE_LINK, as, pub: toText(mine.publicKey) }));
  const until = async <T>(what: string, look: () => T | undefined | false): Promise<T> => {
    for (let i = 0; i < 200; i++) {
      const found = look();
      if (found) return found;
      await Bun.sleep(10);
    }
    throw new Error(`Never saw ${what}. Got ${JSON.stringify(got)} and ${JSON.stringify(clear)}`);
  };
  let id = 0;
  return {
    got, clear, until, socket,
    closed: () => until("the end of the connection", () => closed),
    sealed: (message: unknown) => socket.send(channel!.seal(message)),
    async call<T>(method: string, params?: unknown): Promise<T> {
      const mine = ++id;
      socket.send(channel!.seal({ id: mine, method, params }));
      const reply = await until(`the answer to ${method}`, () => got.find((m) => "id" in m && m.id === mine)) as { result?: T; error?: string };
      if (reply.error !== undefined) throw new Error(reply.error);
      return reply.result as T;
    },
    chat: () => got.flatMap((m) => ("event" in m && m.event.type === "chat" ? [m.event.event] : [])),
  };
}
