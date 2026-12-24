// Zero-install MongoDB for local development: downloads a mongod binary once and
// keeps its data in backend/.data/db. Skips itself when MONGODB_URI points elsewhere.
import { mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const PORT = 27017;
const uri = process.env.MONGODB_URI ?? '';
const idle = () => setInterval(() => {}, 1 << 30);
const portInUse = () =>
  new Promise((resolve) => {
    const socket = net.connect(PORT, '127.0.0.1');
    socket.once('connect', () => (socket.destroy(), resolve(true)));
    socket.once('error', () => resolve(false));
  });

if (uri && !/(127\.0\.0\.1|localhost):27017/.test(uri)) {
  console.log('MONGODB_URI points to another server; embedded MongoDB not started.');
  idle();
} else if (await portInUse()) {
  console.log(`Something already listens on ${PORT}; using that MongoDB.`);
  idle();
} else {
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const dbPath = fileURLToPath(new URL('../.data/db', import.meta.url));
  mkdirSync(dbPath, { recursive: true });
  const server = await MongoMemoryServer.create({
    instance: { port: PORT, ip: '127.0.0.1', dbPath, storageEngine: 'wiredTiger' },
  });
  console.log(`Embedded MongoDB ready on mongodb://127.0.0.1:${PORT} (data in backend/.data/db)`);
  const stop = async () => {
    await server.stop({ doCleanup: false });
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
