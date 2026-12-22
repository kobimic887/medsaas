import crypto from 'node:crypto';
import { ObjectId } from 'mongodb';
import { validateOptionalOrderAddresses } from './orderAddresses.js';

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 64;
export const EMAIL_MAX_LENGTH = 254;
export const PASSWORD_MAX_LENGTH = 128;
export const ORGANIZATION_MIN_LENGTH = 2;
export const ORGANIZATION_MAX_LENGTH = 120;
export const CONTACT_NAME_MAX_LENGTH = 120;
export const PHONE_MAX_LENGTH = 40;

// Practical username format for new accounts: no whitespace, no '@', no control
// or regex characters, avoiding username-vs-email shadowing during signin.
const USERNAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const EMAIL_PATTERN = /^[^\s@<>",;:\\]+@[^\s@<>",;:\\]+\.[^\s@<>",;:\\]{2,}$/;
// Match ASCII control characters without triggering lint control-regex rules.
function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if ((code >= 0 && code <= 31) || code === 127) return true;
  }
  return false;
}
const HAS_ALNUM_PATTERN = /[A-Za-z0-9\p{L}\p{N}]/u;

export function escapeRegexLiteral(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeDisplayName(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ');
}

export function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim();
}

export function normalizeEmail(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

export function validateUsernameInput(raw) {
  const username = normalizeUsername(raw);
  if (!username) return { error: 'Username is required' };
  if (username.length < USERNAME_MIN_LENGTH || username.length > USERNAME_MAX_LENGTH) {
    return { error: `Username must be between ${USERNAME_MIN_LENGTH} and ${USERNAME_MAX_LENGTH} characters` };
  }
  if (!USERNAME_PATTERN.test(username)) {
    return { error: 'Username may only contain letters, numbers, dots, hyphens, and underscores' };
  }
  return { username, usernameLower: username.toLowerCase() };
}

export function validateEmailInput(raw) {
  if (typeof raw !== 'string') return { error: 'A valid email address is required' };
  const email = normalizeEmail(raw);
  if (!email || email.length > EMAIL_MAX_LENGTH || hasControlChars(email)) {
    return { error: 'A valid email address is required' };
  }
  const atIndex = email.indexOf('@');
  if (atIndex <= 0 || atIndex > 64 || email.indexOf('@', atIndex + 1) !== -1 || !EMAIL_PATTERN.test(email)) {
    return { error: 'A valid email address is required' };
  }
  return { email, emailLower: email };
}

export function validatePasswordInput(raw, passwordPolicy) {
  if (typeof raw !== 'string' || !raw) {
    return { error: 'Password is required' };
  }
  if (raw.length > PASSWORD_MAX_LENGTH) {
    return { error: `Password must be ${PASSWORD_MAX_LENGTH} characters or fewer.` };
  }
  if (!passwordPolicy.test(raw)) {
    return { error: 'Password must be at least 8 characters and include uppercase, lowercase, digit, and special character.' };
  }
  return { password: raw };
}

export function validateOrganizationInput(raw) {
  if (typeof raw !== 'string') return { error: 'A valid company name is required' };
  if (hasControlChars(raw)) return { error: 'Company name contains invalid characters' };
  const name = normalizeDisplayName(raw);
  if (name.length < ORGANIZATION_MIN_LENGTH || name.length > ORGANIZATION_MAX_LENGTH || !HAS_ALNUM_PATTERN.test(name)) {
    return { error: `Company name must be between ${ORGANIZATION_MIN_LENGTH} and ${ORGANIZATION_MAX_LENGTH} characters` };
  }
  return { organization: name };
}

export function validateOptionalText(raw, fieldLabel, maxLength) {
  if (raw === undefined || raw === null || raw === '') return { value: null };
  if (typeof raw !== 'string' || hasControlChars(raw)) {
    return { error: `${fieldLabel} must be a valid string` };
  }
  const normalized = normalizeDisplayName(raw);
  if (!normalized) return { value: null };
  if (normalized.length > maxLength) {
    return { error: `${fieldLabel} must be ${maxLength} characters or fewer` };
  }
  return { value: normalized };
}

export function validatePublicSignupBody(body, passwordPolicy) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Invalid signup payload' };
  }
  const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
  const rawEmail = typeof body.email === 'string' ? body.email.trim() : '';
  const rawOrganization = typeof body.organization === 'string' ? body.organization.trim() : '';
  if (!rawUsername || !body.password || !rawEmail || !rawOrganization) {
    return { error: 'Username, password, email, and company name are required' };
  }

  const userCheck = validateUsernameInput(body.username);
  if (userCheck.error) return { error: userCheck.error };

  const emailCheck = validateEmailInput(body.email);
  if (emailCheck.error) return { error: emailCheck.error };

  const orgCheck = validateOrganizationInput(body.organization);
  if (orgCheck.error) return { error: orgCheck.error };

  const passwordCheck = validatePasswordInput(body.password, passwordPolicy);
  if (passwordCheck.error) return { error: passwordCheck.error };

  const contactNameRaw = Object.hasOwn(body, 'contactName') ? body.contactName : body.fullName;
  const contactNameCheck = validateOptionalText(contactNameRaw, 'Contact name', CONTACT_NAME_MAX_LENGTH);
  if (contactNameCheck.error) return { error: contactNameCheck.error };

  const phoneCheck = validateOptionalText(body.phone, 'Phone', PHONE_MAX_LENGTH);
  if (phoneCheck.error) return { error: phoneCheck.error };

  let orderAddresses = null;
  try {
    orderAddresses = validateOptionalOrderAddresses(body.addresses);
  } catch (error) {
    return { error: error.message };
  }

  return {
    username: userCheck.username,
    usernameLower: userCheck.usernameLower,
    email: emailCheck.email,
    emailLower: emailCheck.emailLower,
    password: passwordCheck.password,
    organization: orgCheck.organization,
    contactName: contactNameCheck.value,
    phone: phoneCheck.value,
    orderAddresses,
  };
}

/**
 * Case-insensitive identity collision query covering both normalized new records
 * (`usernameLower`, `emailLower`) and legacy records without those fields, plus
 * cross-field shadowing against /api/signin's combined identifier lookup.
 */
export function buildIdentityConflictFilter({ username, email }) {
  const normalizedUsername = normalizeUsername(username);
  const usernameLower = normalizedUsername.toLowerCase();
  const emailLower = normalizeEmail(email);
  const usernameRegex = { $regex: `^\\s*${escapeRegexLiteral(normalizedUsername)}\\s*$`, $options: 'i' };
  const emailRegex = { $regex: `^\\s*${escapeRegexLiteral(emailLower)}\\s*$`, $options: 'i' };

  return {
    $or: [
      { username: normalizedUsername },
      { usernameLower },
      { username: usernameRegex },
      { email: emailLower },
      { emailLower },
      { email: emailRegex },
      { email: usernameRegex },
      { username: emailRegex },
    ],
  };
}

/**
 * Build an isolated single-customer tenant and member user pair.
 * Never reuses an existing company or slug; company display names may coincide
 * across distinct customer accounts without ever linking tenants.
 */
export function buildIsolatedCustomerRecords({
  username,
  usernameLower,
  email,
  emailLower,
  passwordHash,
  organization,
  contactName = null,
  phone = null,
  orderAddresses = null,
  defaultUsagePolicy,
  monthKey,
  now = new Date(),
}) {
  const companyObjectId = new ObjectId();
  const userObjectId = new ObjectId();
  const tenantHex = companyObjectId.toHexString();
  const companyId = `cust_${tenantHex}`;
  const slug = `cust-${tenantHex}`;

  const companyDoc = {
    _id: companyObjectId,
    companyId,
    name: organization,
    slug,
    tenantType: 'isolated_customer',
    isolatedCustomer: true,
    allowMemberInvites: false,
    maxUsers: 1,
    customerUserId: userObjectId.toHexString(),
    ligandServiceConfig: {},
    active: true,
    usagePolicy: { ...defaultUsagePolicy },
    monthlyUsage: {
      monthKey,
      simulationsRun: 0,
      updatedAt: now,
    },
    createdAt: now,
    updatedAt: now,
  };

  const userDoc = {
    _id: userObjectId,
    username,
    usernameLower,
    email,
    emailLower,
    password: passwordHash,
    verified: true,
    companyId,
    companyName: organization,
    role: 'member',
    accountType: 'customer',
    signupSource: 'public_signup',
    isolatedTenant: true,
    simulationTokens: defaultUsagePolicy.defaultSimulationTokensPerUser,
    active: true,
    createdAt: now,
    updatedAt: now,
  };
  if (contactName) userDoc.contactName = contactName;
  if (phone) userDoc.phone = phone;
  // Private: never returned by auth/session responses (see GET /api/compound-shop/addresses).
  if (orderAddresses) userDoc.orderAddresses = { ...orderAddresses, updatedAt: now };

  return { companyObjectId, userObjectId, companyId, companyDoc, userDoc };
}

/**
 * Short non-reversible version tag derived from the current password hash so
 * password-reset JWTs become single-use once the password changes.
 */
export function passwordVersionTag(passwordHash) {
  if (typeof passwordHash !== 'string' || !passwordHash) return '';
  return crypto.createHash('sha256').update(passwordHash).digest('hex').slice(0, 16);
}

/**
 * A session ends when the account's password changes. Sessions carry the tag of the
 * password they were issued for (`pwv`). Sessions without one (issued by an older
 * build) are compared by issue time instead, so shipping this signs nobody out.
 * `account` must be read with `password` and `passwordChangedAt`.
 */
export function sessionPasswordIsCurrent(session, account) {
  if (typeof session.pwv === 'string') return session.pwv === passwordVersionTag(account.password);
  if (!account.passwordChangedAt) return true;
  return (session.iat || 0) * 1000 >= new Date(account.passwordChangedAt).getTime();
}
