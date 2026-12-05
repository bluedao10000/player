import type { ButtonHTMLAttributes } from 'react'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'accent' | 'success' | 'quiet'
export type ButtonSize = 'xs' | 'sm' | 'md'

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant
  size?: ButtonSize
}

/** Pill-shaped tactile button modeled on Beautiful UI Button atom. */
export function Button({
  variant = 'secondary',
  size = 'sm',
  type = 'button',
  className = '',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      data-variant={variant}
      data-size={size}
      className={className ? `ui-btn ${className}` : 'ui-btn'}
      {...props}
    />
  )
}
