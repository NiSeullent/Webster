'use client';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { IconButton } from './Button';
import s from './ui.module.css';
import { cx } from './cx';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  /** Footer actions. */
  actions?: ReactNode;
  /** `sheet`: bottom sheet on phones, centered on larger screens. `dialog`: always centered. */
  variant?: 'sheet' | 'dialog';
}

/**
 * Modal sheet / dialog on the native <dialog> element: focus is trapped and restored, Esc closes, the backdrop click
 * closes. Service UI only (design.md D-2.3): sites can open sheets through platform actions but never style them.
 */
export function Sheet({ open, onClose, title, description, children, actions, variant = 'sheet' }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={cx(s.sheet, variant === 'dialog' && s.sheetDialog)}
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-desc` : undefined}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {open && (
        <div className={s.sheetInner}>
          <div className={s.sheetHandle} aria-hidden />
          <header className={s.sheetHeader}>
            <h2 id={`${id}-title`} className={s.sheetTitle}>
              {title}
            </h2>
            <IconButton icon="close" label="Close" size="sm" onClick={onClose} />
          </header>
          {description && (
            <p id={`${id}-desc`} className={s.sheetDesc}>
              {description}
            </p>
          )}
          <div className={s.sheetBody}>{children}</div>
          {actions && <footer className={s.sheetActions}>{actions}</footer>}
        </div>
      )}
    </dialog>
  );
}
