'use client';
import { useId, useRef, type KeyboardEvent } from 'react';
import s from './ui.module.css';
import { cx } from './cx';

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}

/** On/off switch (role="switch"), with its label as the accessible name. */
export function Switch({ checked, onChange, label, description, disabled }: SwitchProps) {
  const id = useId();
  return (
    <div className={s.switchRow}>
      <span className={s.switchText}>
        <span id={`${id}-l`} className={s.switchLabel}>
          {label}
        </span>
        {description && (
          <span id={`${id}-d`} className={s.switchDesc}>
            {description}
          </span>
        )}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-l`}
        aria-describedby={description ? `${id}-d` : undefined}
        disabled={disabled}
        className={cx(s.switch, checked && s.switchOn)}
        onClick={() => onChange(!checked)}
      >
        <span className={s.switchThumb} />
      </button>
    </div>
  );
}

export interface SegmentedControlProps<K extends string> {
  options: ReadonlyArray<{ value: K; label: string }>;
  value: K;
  onChange: (v: K) => void;
  label: string;
}

/** Single-choice segmented control (radiogroup with roving focus). */
export function SegmentedControl<K extends string>({ options, value, onChange, label }: SegmentedControlProps<K>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKey = (e: KeyboardEvent) => {
    const i = options.findIndex((o) => o.value === value);
    let n = i;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = (i + 1) % options.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = (i - 1 + options.length) % options.length;
    else return;
    e.preventDefault();
    onChange(options[n]!.value);
    refs.current[n]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className={s.segmented} onKeyDown={onKey}>
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          className={cx(s.segment, o.value === value && s.segmentActive)}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
