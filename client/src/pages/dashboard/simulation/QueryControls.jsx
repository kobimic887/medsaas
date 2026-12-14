import { useId } from 'react';

export const queryFieldLabel = (catalog, mode) => (catalog ? 'ID, SMILES, or name' : mode === 'id' ? 'Compound IDs' : mode === 'substructure' ? 'Query SMILES or SMARTS' : 'Query SMILES');

// The visible caption sits in the query header next to the Paste/Draw switch.
export function CompoundQueryField({ value, onChange, catalog, mode = 'similarity', describedBy, onSearch }) {
  const id = useId();
  return (
    <div className="flex w-full flex-col gap-1.5">
      <label htmlFor={id} className="sr-only">{queryFieldLabel(catalog, mode)}</label>
      <textarea
        id={id}
        value={value}
        onChange={onChange}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!event.repeat) onSearch();
        }}
        rows={3}
        spellCheck={false}
        autoCapitalize="none"
        aria-describedby={describedBy}
        placeholder={catalog ? 'Paste an identifier or structure here…' : mode === 'id' ? 'One compound ID per line, or separated by commas…' : 'One structure per line, or separated by commas…'}
        className="min-h-[96px] w-full resize-y rounded-xl border border-slate-300 bg-white px-3 py-2.5 font-mono text-sm leading-relaxed text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-600 dark:text-slate-50"
      />
    </div>
  );
}

// Radio group drawn as a segmented control. The inputs stay real radios
// (keyboard arrows, form semantics); only the visuals change.
export function SegmentedControl({ legend, name, value, options, onChange, size = 'md', describedBy }) {
  const pad = size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-2 py-1.5 text-xs sm:px-[0.625rem] sm:text-sm';
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0" aria-describedby={describedBy}>
      <legend className="sr-only">{legend}</legend>
      <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-950">
        {options.map((option) => (
          <label key={option.value} title={option.title} className="relative min-w-0 flex-auto" {...(option.labelProps || {})}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={option.disabled}
              onChange={() => onChange(option.value)}
              className="peer sr-only"
              {...(option.inputProps || {})}
            />
            <span className={`block cursor-pointer whitespace-nowrap rounded-lg text-center font-medium text-slate-600 transition-colors hover:text-slate-900 peer-checked:bg-slate-900 peer-checked:text-white peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 peer-disabled:cursor-not-allowed peer-disabled:opacity-40 peer-disabled:hover:text-slate-600 dark:text-slate-300 dark:hover:text-white dark:peer-checked:bg-brand-500 dark:peer-checked:text-slate-950 ${pad}`}>
              {option.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
