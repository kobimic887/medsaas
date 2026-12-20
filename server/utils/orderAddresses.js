// Billing + shipping contacts for compound orders. Shared by public signup
// (optional) and any caller that requires them (checkout). Errors carry safe,
// user-presentable messages and never echo the submitted values.

export const ORDER_ADDRESS_FIELDS = ['name', 'line1', 'line2', 'city', 'state', 'postal_code', 'country'];
const REQUIRED_FIELDS = ['name', 'line1', 'city', 'postal_code', 'country'];
const FIELD_LABELS = {
  name: 'name',
  line1: 'address line 1',
  line2: 'address line 2',
  city: 'city',
  state: 'state / region',
  postal_code: 'postal code',
  country: 'country',
};
const MAX_LENGTH = { name: 120, line1: 200, line2: 200, city: 100, state: 100, postal_code: 20, country: 2 };

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateContact(raw, kind) {
  const label = kind === 'billing' ? 'Billing' : 'Shipping';
  if (!isPlainObject(raw)) throw new Error(`${label} address is required`);
  const out = {};
  for (const field of ORDER_ADDRESS_FIELDS) {
    const value = raw[field];
    if (value !== undefined && value !== null && typeof value !== 'string') {
      throw new Error(`${label} ${FIELD_LABELS[field]} is invalid`);
    }
    let text = typeof value === 'string' ? value : '';
    if (hasControlChars(text)) throw new Error(`${label} ${FIELD_LABELS[field]} is invalid`);
    text = text.trim().replace(/\s+/g, ' ');
    if (!text && REQUIRED_FIELDS.includes(field)) {
      throw new Error(`${label} ${FIELD_LABELS[field]} is required`);
    }
    if (field !== 'country' && text.length > MAX_LENGTH[field]) {
      throw new Error(`${label} ${FIELD_LABELS[field]} must be ${MAX_LENGTH[field]} characters or fewer`);
    }
    out[field] = text;
  }
  out.country = out.country.toUpperCase();
  if (!/^[A-Z]{2}$/.test(out.country)) {
    throw new Error(`${label} country must be a two-letter ISO country code`);
  }
  return out;
}

export function validateOrderAddresses({ billing, shipping } = {}) {
  return {
    billing: validateContact(billing, 'billing'),
    shipping: validateContact(shipping, 'shipping'),
  };
}

function isBlankContact(contact) {
  if (contact === undefined || contact === null) return true;
  if (!isPlainObject(contact)) return false;
  return ORDER_ADDRESS_FIELDS.every((field) => {
    const value = contact[field];
    return value === undefined || value === null || (typeof value === 'string' && !value.trim());
  });
}

// Signup helper: both blank/absent -> null (addresses are optional there);
// anything else must be a complete, valid pair.
export function validateOptionalOrderAddresses(input) {
  if (input === undefined || input === null) return null;
  if (!isPlainObject(input)) throw new Error('Addresses are invalid');
  if (isBlankContact(input.billing) && isBlankContact(input.shipping)) return null;
  return validateOrderAddresses(input);
}

// Staff can save just one default. Checkout still requires the full pair.
export function validateAddressDefaults({ billing, shipping }) {
  return {
    billing: isBlankContact(billing) ? null : validateContact(billing, 'billing'),
    shipping: isBlankContact(shipping) ? null : validateContact(shipping, 'shipping'),
  };
}

export function serializeOrderAddresses(stored) {
  const pick = (contact) => isPlainObject(contact)
    ? Object.fromEntries(ORDER_ADDRESS_FIELDS.map((f) => [f, typeof contact[f] === 'string' ? contact[f] : '']))
    : null;
  return { billing: pick(stored?.billing), shipping: pick(stored?.shipping) };
}
