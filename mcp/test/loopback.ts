import { afterAll, expect } from "vitest";
import net from "node:net";

// Only numeric loopback is permitted for TCP in the HTTP test worker.
const connect = net.Socket.prototype.connect;
let blocked = 0;
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  const target = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof target === "object" && target !== null && "host" in target ? target.host : args[1];
  if (host !== "127.0.0.1") {
    blocked++;
    throw new Error("External network disabled");
  }
  return Reflect.apply(connect, this, args);
} as typeof connect;
afterAll(() => {
  net.Socket.prototype.connect = connect;
  expect(blocked).toBe(0);
});
