// The lock on the phone link: both sides come to the same key only with the same secret, and nothing is read twice.
import { expect, test } from "bun:test";
import { Channel, fromText, newPair, randomKey, toText } from "../src/seal.ts";

function both(secret = randomKey(), other = secret) {
  const phone = newPair();
  const hub = newPair();
  return { phone: new Channel("phone", phone, hub.publicKey, secret), hub: new Channel("hub", hub, phone.publicKey, other) };
}

test("what one side seals the other opens, in order and once", () => {
  const { phone, hub } = both();
  const first = phone.seal({ n: 1 });
  const second = phone.seal({ n: 2, text: "héllo ✓" });
  expect(hub.open<unknown>(second)).toBeNull();
  expect(hub.open<unknown>(first)).toEqual({ n: 1 });
  expect(hub.open<unknown>(first)).toBeNull();
  expect(hub.open<unknown>(second)).toEqual({ n: 2, text: "héllo ✓" });
  // Its own message sent back to it is not taken for the other side's.
  const reply = hub.seal("ok");
  expect(hub.open<unknown>(reply)).toBeNull();
  expect(phone.open<unknown>(reply)).toBe("ok");
});

test("a different secret, a changed byte or another connection opens nothing", () => {
  const wrong = both(randomKey(), randomKey());
  expect(wrong.hub.open<unknown>(wrong.phone.seal("x"))).toBeNull();
  const { phone, hub } = both();
  const sealed = phone.seal("x");
  const changed = sealed.slice();
  changed[changed.length - 1]! ^= 1;
  expect(hub.open<unknown>(changed)).toBeNull();
  expect(both().hub.open<unknown>(sealed)).toBeNull();
  expect(hub.open<unknown>(sealed)).toBe("x");
  // What is sealed does not show what it says.
  expect(new TextDecoder().decode(phone.seal({ secret: "npm test" }))).not.toContain("npm test");
});

test("keys travel as text that is safe in a link", () => {
  const key = randomKey();
  expect(toText(key)).toMatch(/^[\w-]{43}$/);
  expect(fromText(toText(key), 32)).toEqual(key);
  expect(fromText(toText(key), 16)).toBeNull();
  expect(fromText("not a key!")).toBeNull();
  expect(fromText(undefined)).toBeNull();
  const long = crypto.getRandomValues(new Uint8Array(50_000));
  expect(fromText(toText(long))).toEqual(long);
});
