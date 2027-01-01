import * as net from "net";
import { C4iConnection } from "./c4i";

/**
 * A local port that leads, through the SSH connection Code for IBM i already has, to the Debug Service
 * port on IBM i. The debugger then needs no port of its own through the firewall, only SSH.
 *
 * ssh2's forwardOut is what `ssh -L` does: each local connection becomes a channel of the SSH connection
 * to localhost:<port> as seen from IBM i. The SSH server must allow it (AllowTcpForwarding).
 */

interface ForwardingClient {
  forwardOut(srcIP: string, srcPort: number, dstIP: string, dstPort: number,
    callback: (err: Error | undefined, stream: NodeJS.ReadWriteStream & { on(e: string, f: (...a: unknown[]) => void): unknown; destroy?(): void }) => void): unknown;
  once?(event: string, listener: () => void): unknown;
}

interface Tunnel {
  client: ForwardingClient;
  remotePort: number;
  server: net.Server;
  localPort: number;
}

let current: Tunnel | undefined;

function sshClient(connection: C4iConnection): ForwardingClient | undefined {
  const client = (connection as unknown as { client?: { connection?: ForwardingClient } }).client?.connection;
  return client && typeof client.forwardOut === "function" ? client : undefined;
}

export function closeTunnel() {
  current?.server.close();
  current = undefined;
}

/** The local port of a tunnel to remotePort on IBM i, opened on first use and kept for the connection. */
export async function tunnelPort(connection: C4iConnection, remotePort: number): Promise<number> {
  const client = sshClient(connection);
  if (!client) throw new Error("the SSH connection of Code for IBM i cannot be used for a tunnel (no port forwarding in this version).");
  if (current && current.client === client && current.remotePort === remotePort && current.server.listening) return current.localPort;
  closeTunnel();

  const server = net.createServer(socket => {
    client.forwardOut("127.0.0.1", socket.remotePort ?? 0, "localhost", remotePort, (err, stream) => {
      if (err) {
        // Most often the SSH server does not allow forwarding (AllowTcpForwarding no).
        console.error(`Job Debug: SSH tunnel to port ${remotePort} refused: ${err.message}`);
        socket.destroy();
        return;
      }
      // pipe() passes an end on in both directions, so the last bytes (such as the debugger's request to
      // end the session) still reach the other side before it closes. Only an error cuts both at once.
      socket.pipe(stream);
      stream.pipe(socket);
      const abort = () => { socket.destroy(); stream.destroy?.(); };
      socket.on("error", abort);
      stream.on("error", abort);
      stream.on("close", () => socket.end());
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const localPort = (server.address() as net.AddressInfo).port;
  current = { client, remotePort, server, localPort };
  client.once?.("close", closeTunnel);
  return localPort;
}

/**
 * Checks that the SSH server forwards connections (AllowTcpForwarding), by forwarding one to its own SSH port.
 * The Debug Service port is not used for this: a connection opened and closed there without a debug session
 * is kept open by the Debug Service (CLOSE-WAIT) until it restarts.
 */
export function probeTunnel(connection: C4iConnection): Promise<void> {
  const client = sshClient(connection);
  if (!client) return Promise.reject(new Error("the SSH connection of Code for IBM i cannot be used for a tunnel."));
  const sshPort = Number((connection as unknown as { currentPort?: number }).currentPort) || 22;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no answer through SSH within 10 seconds.")), 10_000);
    client.forwardOut("127.0.0.1", 0, "localhost", sshPort, (err, stream) => {
      clearTimeout(timer);
      if (err) {
        reject(new Error(`the SSH server on IBM i does not forward connections (${err.message}). Port forwarding may be off (AllowTcpForwarding in sshd_config).`));
        return;
      }
      stream.on("error", () => undefined);
      stream.end();
      resolve();
    });
  });
}
