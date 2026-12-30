// Runs inside the command sandbox, where there is no network at all. It listens on a local port and passes every
// connection to the scope proxy's socket outside, which is the only way out.
import { connect, createServer } from "node:net";

const [socketPath, port] = [process.argv[2]!, Number(process.argv[3])];
createServer((client) => {
  const out = connect(socketPath);
  const drop = () => { client.destroy(); out.destroy(); };
  client.on("error", drop);
  out.on("error", drop);
  client.pipe(out);
  out.pipe(client);
}).listen(port, "127.0.0.1");
