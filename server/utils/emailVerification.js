import jwt from 'jsonwebtoken';

// Verification links for accounts created before signup stopped sending them. New
// accounts are created verified; sign-in still refuses the older unverified ones.

const PURPOSE = 'verify-email';
const COOLDOWN_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// Keep the lifetime equal to the "24 hours" written in generateVerificationEmailHTML.
const LINK_LIFETIME = '24h';

/** One account gets at most this many links a day, whoever asks and from wherever. */
export const VERIFICATION_EMAILS_PER_DAY = 5;

export function signVerificationToken(user, secret) {
  return jwt.sign(
    { purpose: PURPOSE, userId: String(user._id), email: user.email },
    secret,
    { expiresIn: LINK_LIFETIME }
  );
}

/** True for tokens minted here. They sit in mail logs, so they must never be a session. */
export function isVerificationToken(decoded) {
  return decoded?.purpose === PURPOSE;
}

/**
 * The account a link was issued for, or null. Sessions and reset links share the signing
 * secret, so the purpose must match: neither of them may verify an address.
 */
export function readVerificationToken(token, secret) {
  try {
    const decoded = jwt.verify(token, secret);
    if (!isVerificationToken(decoded)) return null;
    if (typeof decoded.userId !== 'string' || typeof decoded.email !== 'string') return null;
    return { userId: decoded.userId, email: decoded.email };
  } catch {
    return null;
  }
}

/**
 * Reserve one send for this account. A single conditional update, so concurrent requests
 * and restarts cannot get past the cooldown or the daily limit.
 */
export async function claimVerificationEmail(users, userId, now = new Date()) {
  const result = await users.updateOne(
    {
      _id: userId,
      verified: { $ne: true },
      active: { $ne: false },
      $nor: [
        { verificationEmailSends: { $gt: new Date(now.getTime() - COOLDOWN_MS) } },
        // The list holds the newest sends only, so a full list with a recent first entry
        // means the daily limit is used up.
        {
          [`verificationEmailSends.${VERIFICATION_EMAILS_PER_DAY - 1}`]: { $exists: true },
          'verificationEmailSends.0': { $gt: new Date(now.getTime() - DAY_MS) },
        },
      ],
    },
    { $push: { verificationEmailSends: { $each: [now], $slice: -VERIFICATION_EMAILS_PER_DAY } } }
  );
  return result.modifiedCount === 1;
}

/** Give the reservation back when the mail could not be sent, so the user can retry. */
export function releaseVerificationEmail(users, userId, claimedAt) {
  return users.updateOne({ _id: userId }, { $pull: { verificationEmailSends: claimedAt } });
}
