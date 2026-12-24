import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
import { env } from '../config/env.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { AppError, badRequest, conflict, isDuplicateKey, unauthorized } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { PasswordReset, RefreshToken, User, type Id, type UserDoc } from '../models/index.js';
import { sendMail } from './mail.js';

export const ACCESS_TTL_S = 15 * 60;
export const REFRESH_TTL_S = 30 * 24 * 60 * 60;
export const RESET_TTL_S = 30 * 60;
/** Two tabs may refresh with the same cookie at once; that is not theft. */
const ROTATION_GRACE_MS = 10_000;
const BCRYPT_ROUNDS = env.NODE_ENV === 'test' ? 4 : 12;

const jwtKey = new TextEncoder().encode(env.JWT_SECRET);
// Compared against when the email is unknown, so response time does not reveal accounts.
const dummyHash = bcrypt.hash(randomToken(), BCRYPT_ROUNDS);

export interface Session {
  user: UserDoc;
  accessToken: string;
  refreshToken: string;
}

const disabledError = () =>
  new AppError(403, 'ACCOUNT_DISABLED', 'This account has been disabled. Contact support.');

export const hashPassword = (password: string) => bcrypt.hash(password, BCRYPT_ROUNDS);

const signAccessToken = (userId: string) =>
  new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuedAt()
    .setIssuer('flowpilot')
    .setExpirationTime(`${ACCESS_TTL_S}s`)
    .sign(jwtKey);

async function issueRefreshToken(userId: Id, familyId: string) {
  const token = randomToken();
  await RefreshToken.create({
    userId,
    familyId,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + REFRESH_TTL_S * 1000),
  });
  return token;
}

const revokeFamily = (familyId: string) =>
  RefreshToken.updateMany({ familyId, revokedAt: null }, { revokedAt: new Date() });

export const revokeAllSessions = (userId: Id) =>
  RefreshToken.updateMany({ userId, revokedAt: null }, { revokedAt: new Date() });

async function startSession(user: UserDoc): Promise<Session> {
  return {
    user,
    accessToken: await signAccessToken(user.id),
    refreshToken: await issueRefreshToken(user._id, randomUUID()),
  };
}

export async function signup(input: { name: string; email: string; password: string }) {
  const passwordHash = await hashPassword(input.password);
  try {
    const user = await User.create({ name: input.name, email: input.email, passwordHash });
    return await startSession(user);
  } catch (err) {
    if (isDuplicateKey(err)) {
      throw conflict('EMAIL_TAKEN', 'An account with this email already exists. Try logging in.');
    }
    throw err;
  }
}

export async function login(email: string, password: string) {
  const user = await User.findOne({ email });
  const matches = await bcrypt.compare(password, user?.passwordHash ?? (await dummyHash));
  if (!user || !matches) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
  }
  if (user.disabledAt) throw disabledError();
  return startSession(user);
}

/** Resolves an access token to a live user. Loading the user makes disabling instant. */
export async function authenticate(accessToken: string | undefined): Promise<UserDoc> {
  if (!accessToken) throw unauthorized();
  const payload = await jwtVerify(accessToken, jwtKey, { issuer: 'flowpilot', algorithms: ['HS256'] })
    .then((result) => result.payload)
    .catch(() => null);
  if (!payload?.sub || !payload.iat) throw unauthorized();
  const user = await User.findById(payload.sub);
  if (!user) throw unauthorized();
  if (user.disabledAt) throw disabledError();
  if (user.passwordChangedAt && payload.iat * 1000 < user.passwordChangedAt.getTime() - 1000) {
    throw unauthorized();
  }
  return user;
}

/** Exchanges a refresh token for a new pair. Each token works once. */
export async function rotate(refreshToken: string | undefined): Promise<Session> {
  if (!refreshToken) throw unauthorized();
  const tokenHash = sha256(refreshToken);
  const now = new Date();

  let current = await RefreshToken.findOneAndUpdate(
    { tokenHash, rotatedAt: null, revokedAt: null, expiresAt: { $gt: now } },
    { rotatedAt: now },
  );
  if (!current) {
    const seen = await RefreshToken.findOne({ tokenHash });
    if (!seen || seen.revokedAt || !seen.rotatedAt || seen.expiresAt <= now) throw unauthorized();
    if (now.getTime() - seen.rotatedAt.getTime() > ROTATION_GRACE_MS) {
      // A used token came back: assume it was stolen and end the whole login.
      await revokeFamily(seen.familyId);
      logger.warn({ userId: String(seen.userId) }, 'Refresh token reuse detected');
      throw unauthorized('Your session was ended for safety. Please log in again.');
    }
    current = seen;
  }

  const user = await User.findById(current.userId);
  if (!user) throw unauthorized();
  if (user.disabledAt) throw disabledError();

  const next = await issueRefreshToken(user._id, current.familyId);
  // A logout may have revoked the family while we were issuing; it wins.
  if (await RefreshToken.exists({ familyId: current.familyId, revokedAt: { $ne: null } })) {
    await revokeFamily(current.familyId);
    throw unauthorized();
  }
  return { user, accessToken: await signAccessToken(user.id), refreshToken: next };
}

export async function logout(refreshToken: string | undefined) {
  if (!refreshToken) return;
  const token = await RefreshToken.findOne({ tokenHash: sha256(refreshToken) });
  if (token) await revokeFamily(token.familyId);
}

/** Always resolves the same way, so callers cannot learn which emails exist. */
export async function requestPasswordReset(email: string) {
  const user = await User.findOne({ email, disabledAt: null });
  if (!user) return;
  const token = randomToken();
  await PasswordReset.deleteMany({ userId: user._id });
  await PasswordReset.create({
    userId: user._id,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + RESET_TTL_S * 1000),
  });
  await sendMail({
    to: user.email,
    subject: 'Reset your FlowPilot password',
    // The token sits in the fragment so it never reaches server logs or Referer headers.
    text: `Open this link within 30 minutes to choose a new password:\n${env.FRONTEND_URL}/reset-password#token=${token}\n\nIf you did not ask for this, ignore this email.`,
  });
}

export async function resetPassword(token: string, password: string) {
  // Find-and-delete is atomic: the token can only ever be spent once.
  const reset = await PasswordReset.findOneAndDelete({
    tokenHash: sha256(token),
    expiresAt: { $gt: new Date() },
  });
  if (!reset) {
    throw badRequest('INVALID_RESET_TOKEN', 'This reset link is invalid or has expired. Request a new one.');
  }
  await User.updateOne(
    { _id: reset.userId },
    { passwordHash: await hashPassword(password), passwordChangedAt: new Date() },
  );
  await revokeAllSessions(reset.userId);
}
