import React from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'destructive'
  | 'destructive-outline'
  | 'success'
  | 'icon'
  | 'icon-dark';

export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg' | 'icon-sm' | 'icon';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'slate-btn slate-btn-primary',
  secondary: 'slate-btn slate-btn-secondary',
  ghost: 'slate-btn slate-btn-ghost',
  destructive: 'slate-btn slate-btn-destructive',
  'destructive-outline': 'slate-btn slate-btn-destructive-outline',
  success: 'slate-btn slate-btn-success',
  icon: 'slate-btn-icon',
  'icon-dark': 'slate-btn-icon-dark',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'px-3 py-1.5 text-[11px] min-h-[30px]',
  sm: 'px-3.5 py-1.5 text-xs min-h-[34px]',
  md: 'px-5 py-2 text-xs min-h-[38px]',
  lg: 'px-6 py-2.5 text-sm min-h-[44px]',
  'icon-sm': 'p-1.5 min-w-[30px] min-h-[30px]',
  icon: 'p-2 min-w-[36px] min-h-[36px]',
};

export function buttonVariants(options?: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string;
}): string {
  const variant = options?.variant ?? 'primary';
  const size =
    options?.size ?? (variant === 'icon' || variant === 'icon-dark' ? 'icon' : 'md');
  const widthClass = options?.fullWidth ? 'w-full' : '';
  return [
    VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
    widthClass,
    options?.className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean;
  loadingText?: string;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
  fullWidth?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'primary',
      size,
      isLoading = false,
      loadingText,
      leftIcon,
      rightIcon,
      fullWidth = false,
      disabled,
      type = 'button',
      className,
      children,
      ...rest
    },
    ref
  ) => {
    const isDisabled = Boolean(disabled || isLoading);
    const resolvedSize: ButtonSize =
      size ?? (variant === 'icon' || variant === 'icon-dark' ? 'icon' : 'md');

    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        aria-busy={isLoading || undefined}
        className={buttonVariants({
          variant,
          size: resolvedSize,
          fullWidth,
          className,
        })}
        {...rest}
      >
        {isLoading ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
            {loadingText ? <span>{loadingText}</span> : children}
          </>
        ) : (
          <>
            {leftIcon ? <span className="inline-flex shrink-0 items-center">{leftIcon}</span> : null}
            {children}
            {rightIcon ? <span className="inline-flex shrink-0 items-center">{rightIcon}</span> : null}
          </>
        )}
      </button>
    );
  }
);

Button.displayName = 'Button';
