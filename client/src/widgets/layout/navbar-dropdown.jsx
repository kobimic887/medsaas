import { useEffect, useId, useRef, useState } from "react";

/**
 * Lightweight dropdown menu/popover for the dashboard navbar.
 *
 * Replaces Material Tailwind's Floating UI menu stack so the authenticated
 * shell stays free of @material-tailwind/react while preserving keyboard
 * navigation, Escape/outside-click dismissal, focus restoration, and
 * viewport-safe alignment on mobile.
 */
export function NavbarDropdown({
  id,
  triggerId,
  triggerLabel,
  triggerClassName = "",
  panelClassName = "",
  panelRole = "menu",
  align = "right",
  mobilePinRight = false,
  closeOnSelect = true,
  children,
  trigger,
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const generatedId = useId();
  const panelId = id || `navbar-dropdown-${generatedId}`;

  const closeMenu = ({ restoreFocus = false } = {}) => {
    setOpen(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        triggerRef.current?.focus();
      });
    }
  };

  useEffect(() => {
    if (!open) return undefined;

    const handlePointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu({ restoreFocus: true });
      }
    };

    const handleFocusIn = (event) => {
      if (!rootRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("focusin", handleFocusIn);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("focusin", handleFocusIn);
    };
  }, [open]);

  const getMenuItems = () => {
    if (!panelRef.current || panelRole !== "menu") return [];
    return Array.from(
      panelRef.current.querySelectorAll('[role="menuitem"]:not([disabled])')
    );
  };

  const focusMenuItem = (index) => {
    const items = getMenuItems();
    if (!items.length) return;
    const bounded = ((index % items.length) + items.length) % items.length;
    items[bounded]?.focus();
  };

  const handleTriggerKeyDown = (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || (!open && (event.key === "Enter" || event.key === " "))) {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        window.requestAnimationFrame(() => {
          const items = getMenuItems();
          if (items.length) {
            (event.key === "ArrowUp" ? items[items.length - 1] : items[0])?.focus();
          } else {
            panelRef.current?.focus();
          }
        });
      } else {
        const items = getMenuItems();
        if (items.length) {
          (event.key === "ArrowUp" ? items[items.length - 1] : items[0])?.focus();
        }
      }
    }
  };

  const handlePanelKeyDown = (event) => {
    if (panelRole !== "menu") return;
    const items = getMenuItems();
    if (!items.length) return;
    const currentIndex = items.indexOf(document.activeElement);

    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusMenuItem(currentIndex < 0 ? 0 : currentIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusMenuItem(currentIndex < 0 ? items.length - 1 : currentIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusMenuItem(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusMenuItem(items.length - 1);
    }
  };

  const placementClasses = mobilePinRight
    ? "fixed right-4 top-16 sm:absolute sm:right-0 sm:top-full sm:mt-1.5"
    : align === "left"
      ? "absolute left-0 top-full mt-1.5"
      : "absolute right-0 top-full mt-1.5";

  const panelProps = {
    id: panelId,
    ref: panelRef,
    tabIndex: -1,
    className: `${placementClasses} z-[999] min-w-[180px] rounded-md border border-blue-gray-50 bg-white p-3 font-sans text-sm font-normal text-blue-gray-500 shadow-lg shadow-blue-gray-500/10 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 ${panelClassName}`,
  };
  const content = open && (typeof children === "function"
    ? children({
        close: closeMenu,
        select: (callback) => () => {
          if (closeOnSelect) setOpen(false);
          callback?.();
        },
      })
    : children);

  return (
    <div ref={rootRef} className="relative inline-flex">
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        aria-label={triggerLabel}
        aria-haspopup={panelRole === "menu" ? "menu" : "dialog"}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className={triggerClassName}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={handleTriggerKeyDown}
      >
        {trigger}
      </button>

      {open && (panelRole === "menu" ? (
        <div {...panelProps} role="menu" aria-labelledby={triggerId} onKeyDown={handlePanelKeyDown}>{content}</div>
      ) : (
        <div {...panelProps} role="dialog" aria-labelledby={triggerId}>{content}</div>
      ))}
    </div>
  );
}

export default NavbarDropdown;
