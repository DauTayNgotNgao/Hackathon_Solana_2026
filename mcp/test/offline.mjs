import net from "node:net";
import { syncBuiltinESMExports } from "node:module";

// Fail the integration test even if a networking error is caught by the server.
function blockNetwork() {
  console.error("Unexpected network request");
  throw new Error("Offline test");
}
net.Socket.prototype.connect = blockNetwork;
net.Server.prototype.listen = blockNetwork;
globalThis.fetch = blockNetwork;
syncBuiltinESMExports();
