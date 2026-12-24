import { Schema, model, type HydratedDocument, type InferSchemaType, type Types } from 'mongoose';
import { PLAN_IDS } from '../config/plans.js';
import type { AiResult } from '../services/ai/types.js';
import type { AuditReport } from '../services/audit/types.js';

const DAY = 86_400;

const subscriptionSchema = new Schema(
  {
    plan: { type: String, enum: PLAN_IDS, default: 'free', required: true },
    status: {
      type: String,
      enum: ['none', 'active', 'past_due', 'cancelled'],
      default: 'none',
      required: true,
    },
    provider: { type: String, default: null },
    customerId: { type: String, default: null },
    subscriptionId: { type: String, default: null },
    currentPeriodEnd: { type: Date, default: null },
    cancelAtPeriodEnd: { type: Boolean, default: false, required: true },
    /** Set on the first failed payment; paid features stop when it passes. */
    graceUntil: { type: Date, default: null },
    graceEnforced: { type: Boolean, default: false, required: true },
    /** Time of the newest gateway state applied. Older events are ignored. */
    syncedAt: { type: Date, default: null },
  },
  { _id: false },
);

const userSchema = new Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    passwordChangedAt: { type: Date, default: null },
    role: { type: String, enum: ['user', 'admin'], default: 'user', required: true },
    disabledAt: { type: Date, default: null },
    subscription: { type: subscriptionSchema, required: true, default: () => ({}) },
    /** Short lock that serialises operations which count websites against the plan. */
    quotaLockUntil: { type: Date, default: null },
  },
  { timestamps: true },
);
userSchema.index({ 'subscription.subscriptionId': 1 });
userSchema.index({ 'subscription.customerId': 1 });
userSchema.index({ 'subscription.graceUntil': 1 });
userSchema.index({ createdAt: -1 });

const refreshTokenSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true, index: true },
    /** All tokens rotated from one login share a family. */
    familyId: { type: String, required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    rotatedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const passwordResetSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true, index: true },
  tokenHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true },
});
passwordResetSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const websiteSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    name: { type: String, required: true },
    url: { type: String, required: true },
    intervalMinutes: { type: Number, required: true },
    status: { type: String, enum: ['active', 'paused'], default: 'active', required: true },
    /** `plan_limit` pauses are lifted automatically on upgrade; `user` ones never are. */
    pausedReason: { type: String, enum: ['user', 'plan_limit', null], default: null },
    nextRunAt: { type: Date, required: true },
    lastRunAt: { type: Date, default: null },
    lastRunStatus: { type: String, enum: ['succeeded', 'failed', null], default: null },
    lastScore: { type: Number, default: null },
  },
  { timestamps: true },
);
websiteSchema.index({ userId: 1, url: 1 }, { unique: true });
websiteSchema.index({ status: 1, nextRunAt: 1 });

/** A run is both the history entry the user sees and the queue item the worker leases. */
const runSchema = new Schema(
  {
    websiteId: { type: Schema.Types.ObjectId, required: true },
    userId: { type: Schema.Types.ObjectId, required: true },
    /** Processed-run key: one per website and schedule slot. */
    runKey: { type: String, required: true, unique: true },
    trigger: { type: String, enum: ['schedule', 'manual', 'created'], required: true },
    status: {
      type: String,
      enum: ['queued', 'running', 'succeeded', 'failed'],
      default: 'queued',
      required: true,
    },
    phase: { type: String, enum: ['audit', 'ai', 'done'], default: 'audit', required: true },
    /** True until the run finishes; backs the one-open-run-per-website index. */
    open: { type: Boolean, default: true, required: true },
    priority: { type: Number, default: 0, required: true },
    availableAt: { type: Date, required: true },
    lockedUntil: { type: Date, default: null },
    lockToken: { type: String, default: null },
    /** Attempts in the current phase. */
    attempts: { type: Number, default: 0, required: true },
    attemptLog: {
      type: [{ _id: false, at: Date, phase: String, code: String, message: String }],
      default: [],
    },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    error: {
      type: new Schema({ code: String, message: String }, { _id: false }),
      default: null,
    },
    score: { type: Number, default: null },
    report: { type: Schema.Types.Mixed, default: null },
    aiStatus: {
      type: String,
      enum: ['pending', 'succeeded', 'failed', 'not_in_plan'],
      default: 'pending',
      required: true,
    },
    aiError: { type: String, default: null },
    ai: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true, minimize: false },
);
runSchema.index({ websiteId: 1 }, { unique: true, partialFilterExpression: { open: true }, name: 'one_open_run' });
runSchema.index({ websiteId: 1, createdAt: -1 });
runSchema.index({ status: 1, priority: -1, availableAt: 1 });
runSchema.index({ status: 1, lockedUntil: 1 });

const webhookEventSchema = new Schema(
  {
    provider: { type: String, required: true },
    eventId: { type: String, required: true },
    type: { type: String, required: true },
    processedAt: { type: Date, required: true },
  },
  { timestamps: true },
);
webhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });
webhookEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * DAY });

/** State held by the mock payment gateway. App code never reads this directly. */
const mockCheckoutSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    plan: { type: String, enum: ['pro', 'business'], required: true },
    status: { type: String, enum: ['open', 'paid'], default: 'open', required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
mockCheckoutSchema.index({ expiresAt: 1 }, { expireAfterSeconds: DAY });

const mockSubscriptionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true, index: true },
    plan: { type: String, enum: ['pro', 'business'], required: true },
    status: { type: String, enum: ['active', 'past_due', 'cancelled'], required: true },
    currentPeriodEnd: { type: Date, required: true },
    cancelAtPeriodEnd: { type: Boolean, default: false, required: true },
  },
  { timestamps: true },
);
mockSubscriptionSchema.index({ status: 1, currentPeriodEnd: 1 });

export const User = model('User', userSchema);
export const RefreshToken = model('RefreshToken', refreshTokenSchema);
export const PasswordReset = model('PasswordReset', passwordResetSchema);
export const Website = model('Website', websiteSchema);
export const Run = model('Run', runSchema);
export const WebhookEvent = model('WebhookEvent', webhookEventSchema);
export const MockCheckout = model('MockCheckout', mockCheckoutSchema);
export const MockSubscription = model('MockSubscription', mockSubscriptionSchema);

export const MODELS = [
  User,
  RefreshToken,
  PasswordReset,
  Website,
  Run,
  WebhookEvent,
  MockCheckout,
  MockSubscription,
];

export type UserDoc = HydratedDocument<InferSchemaType<typeof userSchema>>;
export type WebsiteDoc = HydratedDocument<InferSchemaType<typeof websiteSchema>>;
export type RunDoc = HydratedDocument<
  Omit<InferSchemaType<typeof runSchema>, 'report' | 'ai'> & {
    report: AuditReport | null;
    ai: AiResult | null;
  }
>;
export type Id = Types.ObjectId | string;
