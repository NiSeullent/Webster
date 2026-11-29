import Link from 'next/link';
import { forwardRef, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { Spinner } from './Spinner';
import s from './Button.module.css';
import { cx } from './cx';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

interface CommonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  /** Icon after the label. */
  trailingIcon?: IconName;
  loading?: boolean;
  block?: boolean;
  children?: ReactNode;
}

export type ButtonProps = CommonProps & ButtonHTMLAttributes<HTMLButtonElement>;

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, trailingIcon, loading, block, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(s.button, s[variant], s[size], block && s.block, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Spinner size={16} /> : icon ? <Icon name={icon} size={size === 'sm' ? 16 : 18} /> : null}
      {children !== undefined && <span className={s.label}>{children}</span>}
      {trailingIcon && <Icon name={trailingIcon} size={16} />}
    </button>
  );
});

export type ButtonLinkProps = CommonProps & AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

/** A link styled as a button (navigation, not an action). */
export function ButtonLink({ variant = 'secondary', size = 'md', icon, trailingIcon, block, className, children, href, ...rest }: ButtonLinkProps) {
  return (
    <Link href={href} className={cx(s.button, s[variant], s[size], block && s.block, className)} {...rest}>
      {icon && <Icon name={icon} size={size === 'sm' ? 16 : 18} />}
      {children !== undefined && <span className={s.label}>{children}</span>}
      {trailingIcon && <Icon name={trailingIcon} size={16} />}
    </Link>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName;
  /** Required accessible name. */
  label: string;
  variant?: 'ghost' | 'secondary' | 'primary';
  size?: ButtonSize;
  badge?: number | null;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, label, variant = 'ghost', size = 'md', badge, className, type = 'button', ...rest },
  ref,
) {
  return (
    <button ref={ref} type={type} aria-label={label} title={label} className={cx(s.iconButton, s[variant], s[`icon-${size}`], className)} {...rest}>
      <Icon name={icon} size={size === 'sm' ? 18 : 22} />
      {badge ? <span className={s.badge} aria-hidden>{badge > 99 ? '99+' : badge}</span> : null}
    </button>
  );
});
