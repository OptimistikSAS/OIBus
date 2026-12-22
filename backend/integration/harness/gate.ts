import { once } from 'node:events';
import net from 'node:net';

/**
 * A server which can be reached only once the gate is open: until then, the connections to its port are closed at once.
 * The port is taken from the start, so that nothing else answers on it.
 */
export default class Gate {
  private readonly server: net.Server;
  private readonly sockets = new Set<net.Socket>();
  private isOpen = false;

  private constructor(target: { host: string; port: number }) {
    this.server = net.createServer(client => {
      if (!this.isOpen) {
        client.destroy();
        return;
      }
      const upstream = net.connect(target.port, target.host);
      for (const [socket, other] of [
        [client, upstream],
        [upstream, client]
      ]) {
        this.sockets.add(socket);
        socket.pipe(other);
        socket.once('error', () => other.destroy());
        socket.once('close', () => {
          this.sockets.delete(socket);
          other.destroy();
        });
      }
    });
  }

  static async before(target: { host: string; port: number }): Promise<Gate> {
    const gate = new Gate(target);
    gate.server.listen(0, '127.0.0.1');
    await once(gate.server, 'listening');
    return gate;
  }

  get port(): number {
    return (this.server.address() as net.AddressInfo).port;
  }

  open(): void {
    this.isOpen = true;
  }

  async close(): Promise<void> {
    const closed = once(this.server, 'close');
    this.server.close();
    this.sockets.forEach(socket => socket.destroy());
    await closed;
  }
}
