// A TCP link to a test server that can be cut like a phone's network: open sockets die and new ones get no answer until mend().
import { once } from "node:events";
import { connect, createServer } from "node:net";

export async function cutLink(url) {
  const target = new URL(url);
  const sockets = new Set();
  let whole = true;
  const server = createServer(socket => {
    if (!whole) return socket.destroy();
    const far = connect(Number(target.port), target.hostname);
    for (const end of [socket, far]) {
      sockets.add(end);
      end.on("error", () => end.destroy());
      end.on("close", () => { sockets.delete(end); (end === socket ? far : socket).destroy(); });
    }
    socket.pipe(far).pipe(socket);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const cut = () => { whole = false; for (const socket of sockets) socket.destroy(); };
  return {
    url: `http://${target.hostname}:${server.address().port}`,
    cut,
    mend() { whole = true; },
    async close() { cut(); server.close(); await once(server, "close"); },
  };
}
