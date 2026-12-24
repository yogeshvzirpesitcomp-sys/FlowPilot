import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { MODELS } from '../models/index.js';

export async function connectDb(uri: string = env.MONGODB_URI) {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15_000, autoIndex: false });
  // Unique indexes carry the idempotency guarantees, so nothing starts before they exist.
  await Promise.all(MODELS.map((model) => model.createIndexes()));
}
