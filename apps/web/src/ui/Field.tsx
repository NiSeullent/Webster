'use client';
import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import s from './ui.module.css';
import { cx } from './cx';

interface FieldChrome {
  label: string;
  /** Visually hide the label (still announced). */
  hideLabel?: boolean;
  hint?: ReactNode;
  error?: string | null;
}

function Chrome({ id, label, hideLabel, hint, error, children }: FieldChrome & { id: string; children: ReactNode }) {
  return (
    <div className={s.field}>
      <label htmlFor={id} className={cx(s.fieldLabel, hideLabel && s.srOnly)}>
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className={s.fieldError} role="alert">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className={s.fieldHint}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export type InputProps = FieldChrome & InputHTMLAttributes<HTMLInputElement>;

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ label, hideLabel, hint, error, id, className, ...rest }, ref) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <Chrome id={fid} label={label} hideLabel={hideLabel} hint={hint} error={error}>
      <input
        ref={ref}
        id={fid}
        className={cx(s.input, error && s.invalid, className)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${fid}-error` : hint ? `${fid}-hint` : undefined}
        {...rest}
      />
    </Chrome>
  );
});

export type TextAreaProps = FieldChrome & TextareaHTMLAttributes<HTMLTextAreaElement>;

export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea({ label, hideLabel, hint, error, id, className, rows = 4, ...rest }, ref) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <Chrome id={fid} label={label} hideLabel={hideLabel} hint={hint} error={error}>
      <textarea
        ref={ref}
        id={fid}
        rows={rows}
        className={cx(s.input, s.textarea, error && s.invalid, className)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${fid}-error` : hint ? `${fid}-hint` : undefined}
        {...rest}
      />
    </Chrome>
  );
});
