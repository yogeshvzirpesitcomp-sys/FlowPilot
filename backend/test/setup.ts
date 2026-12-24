import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { afterAll, beforeAll, inject } from 'vitest';
import { connectDb } from '../src/lib/db.js';

// One server for the whole suite, one database per test file.
beforeAll(async () => {
  await connectDb(`${inject('mongoUri')}test-${randomUUID()}`);
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
