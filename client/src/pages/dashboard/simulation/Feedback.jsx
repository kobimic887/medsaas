const tones = {
  amber: 'bg-amber-50 text-amber-950 dark:bg-amber-950 dark:text-amber-100',
  red: 'bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-100',
  green: 'bg-green-50 text-green-900 dark:bg-green-950 dark:text-green-100',
};

export function Alert({ color, onClose, children, className = '' }) {
  return (
    <div role={color === 'green' ? 'status' : 'alert'}
      className={`flex items-start justify-between gap-2 rounded-xl p-[1rem] text-sm shadow-sm ${tones[color]} ${className}`}>
      <div>{children}</div>
      {onClose && <button type="button" aria-label="Dismiss message" onClick={onClose} className="px-2 text-lg leading-none">×</button>}
    </div>
  );
}

export function Spinner({ className }) {
  return <span aria-hidden="true" className={`inline-block shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none ${className}`} />;
}
