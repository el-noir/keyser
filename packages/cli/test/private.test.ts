import { expect, test } from "bun:test";
import { PrivateError, guardEgress, hostOf, isLocalUrl, isThisMachine } from "../src/session/private.ts";

test("only this machine's own addresses count as local", () => {
  for (const host of ["localhost", "LOCALHOST", "app.localhost", "127.0.0.1", "127.8.9.1", "::1", "[::1]"]) expect(isThisMachine(host)).toBe(true);
  for (const host of ["192.168.1.5", "10.0.0.2", "localhost.example.com", "127.0.0.1.example.com", "example.com", "0.0.0.0", "1270.0.0.1", ""]) expect(isThisMachine(host)).toBe(false);
  expect(isLocalUrl("http://localhost:11434/v1")).toBe(true);
  expect(isLocalUrl("http://[::1]:1234/v1")).toBe(true);
  expect(isLocalUrl("https://api.example.com/v1")).toBe(false);
  expect(isLocalUrl("http://localhost@evil.example.com/")).toBe(false);
  expect(isLocalUrl(undefined)).toBe(false);
  expect(isLocalUrl("not an address")).toBe(false);
  expect(hostOf("http://127.0.0.1:8080/x")).toBe("127.0.0.1:8080");
});

test("a request for anywhere else is refused before it leaves, and every request is counted", async () => {
  const reached: string[] = [];
  const scope = { fetch: (async (input: Parameters<typeof fetch>[0]) => { reached.push(String(input instanceof Request ? input.url : input)); return new Response("ok"); }) as typeof fetch };
  const original = scope.fetch;
  const egress = guardEgress(scope);
  expect(egress.summary()).toBe("Private: 0 requests made, all to this machine. Nothing was sent anywhere else.");
  expect(await (await scope.fetch("http://127.0.0.1:11434/v1/chat")).text()).toBe("ok");
  await scope.fetch(new URL("http://localhost:11434/v1/models"));
  await scope.fetch(new Request("http://127.0.0.1:11434/v1/chat", { method: "POST", body: "{}" }));
  await expect(scope.fetch("https://api.example.com/v1/chat", { method: "POST", body: "secret code" })).rejects.toThrow(PrivateError);
  await expect(scope.fetch(new Request("https://telemetry.example.com/ping"))).rejects.toThrow("this request was for telemetry.example.com. It was not sent.");
  await expect(scope.fetch("https://api.example.com/again")).rejects.toThrow("Private mode");
  // Nothing for another place ever reached the real fetch.
  expect(reached).toEqual(["http://127.0.0.1:11434/v1/chat", "http://localhost:11434/v1/models", "http://127.0.0.1:11434/v1/chat"]);
  expect(egress.summary()).toBe("Private: 3 requests made, all to this machine (127.0.0.1:11434 (2), localhost:11434 (1)). 3 requests for somewhere else were refused and not sent: api.example.com (2), telemetry.example.com (1).");
  expect(egress.lines()).toEqual(["sent      127.0.0.1:11434 (2), localhost:11434 (1)", "refused   api.example.com (2), telemetry.example.com (1); not sent"]);
  egress.restore();
  expect(scope.fetch).toBe(original);
});
