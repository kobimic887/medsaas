import { useId, useState } from "react";

export const EMPTY_ORDER_CONTACT = Object.freeze({
  name: "",
  line1: "",
  line2: "",
  city: "",
  state: "",
  postal_code: "",
  country: "",
});

const FIELDS = [
  { key: "name", label: "Full name", autoComplete: "name", required: true, maxLength: 120 },
  { key: "line1", label: "Address line 1", autoComplete: "address-line1", required: true, maxLength: 200 },
  { key: "line2", label: "Address line 2", autoComplete: "address-line2", required: false, maxLength: 200 },
  { key: "city", label: "City", autoComplete: "address-level2", required: true, maxLength: 100 },
  { key: "state", label: "State / region", autoComplete: "address-level1", required: false, maxLength: 100 },
  { key: "postal_code", label: "Postal code", autoComplete: "postal-code", required: true, maxLength: 20 },
  { key: "country", label: "Country (2-letter code)", autoComplete: "country", required: true, maxLength: 2, placeholder: "NL" },
];

const contactOf = (contact) => ({ ...EMPTY_ORDER_CONTACT, ...(contact || {}) });
const sameContact = (a, b) => FIELDS.every(({ key }) => (a[key] || "") === (b[key] || ""));

export function isOrderContactBlank(contact) {
  const c = contactOf(contact);
  return FIELDS.every(({ key }) => !String(c[key] || "").trim());
}

export function isOrderAddressesBlank(value) {
  return isOrderContactBlank(value?.billing) && isOrderContactBlank(value?.shipping);
}

function ContactFields({ idPrefix, legend, contact, required, appearance, onChange }) {
  const isApp = appearance === "app";
  return (
    <fieldset className="cb-auth-field" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className={isApp ? "block mb-1 text-sm font-medium" : "cb-auth-label"}>{legend}</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {FIELDS.map((field) => (
          <div key={field.key} className={field.key === "name" || field.key === "line1" || field.key === "line2" ? "sm:col-span-2" : ""}>
            <label className={isApp ? "block mb-1 text-sm font-medium" : "cb-auth-label"} htmlFor={`${idPrefix}-${field.key}`}>
              {field.label}{isApp && !field.required ? " (optional)" : ""}
            </label>
            <input
              id={`${idPrefix}-${field.key}`}
              className={isApp ? "w-full rounded-lg border border-slate-400 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 dark:border-slate-600 dark:bg-slate-800 dark:text-white" : "cb-auth-input"}
              type="text"
              autoComplete={`${legend.toLowerCase().startsWith("ship") ? "shipping" : "billing"} ${field.autoComplete}`}
              maxLength={field.maxLength}
              placeholder={field.placeholder}
              required={required && field.required}
              value={contact[field.key]}
              onChange={(event) => {
                const next = field.key === "country" ? event.target.value.toUpperCase() : event.target.value;
                onChange({ ...contact, [field.key]: next });
              }}
            />
          </div>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Billing + shipping contact form.
 * `value` is `{ billing, shipping }` (flat contacts, country ISO2). `onChange(next)`
 * always receives the effective pair: while "Shipping same as billing" is ticked,
 * `next.shipping` is a copy of `next.billing`.
 * `appearance` picks dashboard ("app") or sign-up ("auth") styling; it follows
 * `required` unless a dashboard form takes optional addresses.
 */
export function OrderAddresses({ value, onChange, required = true, appearance = required ? "app" : "auth" }) {
  const baseId = useId();
  const billing = contactOf(value?.billing);
  const shipping = contactOf(value?.shipping);
  // Starts ticked when the pair already matches (including both empty).
  const [sameAsBilling, setSameAsBilling] = useState(() => sameContact(billing, shipping));

  const emit = (nextBilling, nextShipping) => onChange?.({ billing: nextBilling, shipping: nextShipping });

  return (
    <div className="space-y-4">
      <ContactFields
        idPrefix={`${baseId}-billing`}
        legend="Billing address"
        contact={billing}
        required={required}
        appearance={appearance}
        onChange={(next) => emit(next, sameAsBilling ? { ...next } : shipping)}
      />
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={sameAsBilling}
          onChange={(event) => {
            const checked = event.target.checked;
            setSameAsBilling(checked);
            if (checked) emit(billing, { ...billing });
          }}
        />
        Shipping address is the same as billing
      </label>
      {!sameAsBilling && (
        <ContactFields
          idPrefix={`${baseId}-shipping`}
          legend="Shipping address"
          contact={shipping}
          required={required}
          appearance={appearance}
          onChange={(next) => emit(billing, next)}
        />
      )}
    </div>
  );
}

export default OrderAddresses;
