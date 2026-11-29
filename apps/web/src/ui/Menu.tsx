'use client';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Icon, type IconName } from './Icon';
import s from './ui.module.css';
import { cx } from './cx';

export interface MenuItem {
  key: string;
  label: string;
  icon?: IconName;
  danger?: boolean;
  onSelect: () => void;
}

export interface MenuProps {
  /** Accessible name of the trigger button. */
  label: string;
  items: MenuItem[];
  icon?: IconName;
  align?: 'start' | 'end';
}

/** Menu button (WAI-ARIA menu pattern): ↑/↓/Home/End move, Enter/Space select, Esc closes and restores focus. */
export function Menu({ label, items, icon = 'more', align = 'end' }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const refs = useRef<Array<HTMLLIElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    refs.current[active]?.focus();
  }, [open, active]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!list.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const close = () => {
    setOpen(false);
    btn.current?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (a + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a - 1 + items.length) % items.length);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActive(items.length - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const it = items[active];
      close();
      it?.onSelect();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div className={s.menuWrap}>
      <button
        ref={btn}
        type="button"
        className={s.menuTrigger}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        onClick={() => {
          setActive(0);
          setOpen((o) => !o);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setActive(e.key === 'ArrowUp' ? items.length - 1 : 0);
            setOpen(true);
          }
        }}
      >
        <Icon name={icon} size={22} />
      </button>
      {open && (
        <ul ref={list} id={`${id}-menu`} role="menu" aria-label={label} className={cx(s.menu, align === 'end' ? s.menuEnd : s.menuStart)} onKeyDown={onKey}>
          {items.map((it, i) => (
            <li
              key={it.key}
              ref={(el) => {
                refs.current[i] = el;
              }}
              role="menuitem"
              tabIndex={i === active ? 0 : -1}
              className={cx(s.menuItem, it.danger && s.menuDanger)}
              onClick={() => {
                close();
                it.onSelect();
              }}
              onMouseEnter={() => setActive(i)}
            >
              {it.icon && <Icon name={it.icon} size={18} />}
              {it.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
