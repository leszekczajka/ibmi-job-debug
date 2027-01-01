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
      socket.pipe(stream);
      stream.pipe(socket);
      const end = () => { socket.destroy(); stream.destroy?.(); };
      socket.on("error", end);
      stream.on("error", end);
      stream.on("close", end);
      socket.on("close", end);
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

/** Checks that the tunnel reaches the Debug Service: SSH forwards a channel, and the port answers. */
export function probeTunnel(connection: C4iConnection, remotePort: number): Promise<void> {
  const client = sshClient(connection);
  if (!client) return Promise.reject(new Error("the SSH connection of Code for IBM i cannot be used for a tunnel."));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no answer through the SSH tunnel within 10 seconds.")), 10_000);
    client.forwardOut("127.0.0.1", 0, "localhost", remotePort, (err, stream) => {
      clearTimeout(timer);
      if (err) {
        reject(new Error(`the SSH server refused to forward to port ${remotePort} (${err.message}). Port forwarding may be off on IBM i (AllowTcpForwarding in sshd_config), or nothing listens on that port.`));
        return;
      }
      stream.destroy?.();
      resolve();
    });
  });
}
