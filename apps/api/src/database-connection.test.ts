import { createServer, type AddressInfo, type Socket } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { PostgresRepository } from './repository.js';

/** Just enough of PostgreSQL's protocol to answer statements without parameters, and to cut connections on demand. */
async function fakePostgres() {
  const message = (type: string, body: Buffer) => { const head = Buffer.alloc(5); head.write(type); head.writeInt32BE(body.length + 4, 1); return Buffer.concat([head, body]); };
  const ready = message('Z', Buffer.from('I')); const sockets = new Set<Socket>(); const state = { connections: 0, dropOn: '' };
  const server = createServer((socket) => {
    let started = false; state.connections += 1; sockets.add(socket); socket.on('error', () => undefined); socket.on('close', () => sockets.delete(socket));
    socket.on('data', (data) => {
      if (!started) { started = true; socket.write(Buffer.concat([message('R', Buffer.alloc(4)), ready])); return; }
      if (data.toString('latin1', 0, 1) !== 'Q') return;
      if (state.dropOn && data.includes(state.dropOn)) { socket.destroy(); return; }
      socket.write(Buffer.concat([message('C', Buffer.from('SELECT 0\0')), ready]));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const cut = () => { for (const socket of sockets) socket.destroy(); };
  return { state, cut, url: `postgresql://test:test@127.0.0.1:${(server.address() as AddressInfo).port}/test`, close: () => { cut(); server.close(); } };
}

let database: Awaited<ReturnType<typeof fakePostgres>> | undefined;
afterEach(() => { database?.close(); database = undefined; vi.restoreAllMocks(); });

// An unhandled connection error ends the process, and Vitest fails the run when one happens.
it('reconnects after an idle database connection is lost', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  database = await fakePostgres(); const repository = new PostgresRepository(database.url);
  expect(await repository.healthCheck()).toBe(true);
  database.cut();
  await vi.waitFor(() => expect(logged).toHaveBeenCalledWith(expect.stringContaining('Database connection lost')));
  expect(await repository.healthCheck()).toBe(true);
  expect(database.state.connections).toBe(2);
});

it('fails only the current request when the connection is lost during a transaction', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  database = await fakePostgres(); const repository = new PostgresRepository(database.url);
  database.state.dropOn = 'BEGIN';
  await expect(repository.claimPendingOutbox(1)).rejects.toThrow();
  await vi.waitFor(() => expect(logged).toHaveBeenCalledWith(expect.stringContaining('Database connection lost')));
  expect(await repository.healthCheck()).toBe(true);
  expect(database.state.connections).toBe(2);
});
