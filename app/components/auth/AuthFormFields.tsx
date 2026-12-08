import { forwardRef, useId, useState } from 'react';
import { Input } from '~/components/ui/Input';
import { Label } from '~/components/ui/Label';
import { classNames } from '~/utils/classNames';

const BASE_INPUT_CLASSES =
  'min-h-12 h-12 rounded-lg border border-[#2B414B] bg-[#0B1420] px-3.5 py-2.5 text-base text-[#F8FFFE] placeholder:text-[#6c8c92] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7DB7B0] focus-visible:ring-offset-0 focus-visible:border-[#7DB7B0]';

interface EmailFieldProps {
  id?: string;
  name?: string;
  label?: string;
  defaultValue?: string;
  value?: string;
  error?: string;
  onChange?: (value: string) => void;
  onBlur?: (value: string) => void;
}

export const EmailField = forwardRef<HTMLInputElement, EmailFieldProps>(
  ({ id = 'email', name = 'email', label = 'Email address', defaultValue, value, error, onChange, onBlur }, ref) => {
    const errorId = useId();
    const describedBy = error ? errorId : undefined;

    return (
      <div className="space-y-1.5">
        <Label htmlFor={id} className="block text-sm font-medium text-[#D4ECDD]">
          {label}
        </Label>
        <Input
          ref={ref}
          id={id}
          name={name}
          type="email"
          autoComplete="username"
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          enterKeyHint="next"
          required
          defaultValue={value === undefined ? defaultValue : undefined}
          value={value}
          aria-invalid={error ? 'true' : 'false'}
          aria-describedby={describedBy}
          placeholder="you@example.com"
          onChange={(event) => onChange?.(event.target.value)}
          onBlur={(event) => onBlur?.(event.target.value)}
          className={classNames(BASE_INPUT_CLASSES, error ? 'border-red-500/70 focus-visible:ring-red-500' : '')}
        />
        {error && (
          <p id={errorId} className="text-xs text-red-400">
            {error}
          </p>
        )}
      </div>
    );
  },
);
EmailField.displayName = 'EmailField';

interface PasswordFieldProps {
  id: string;
  name: string;
  label: string;
  autoComplete: 'current-password' | 'new-password';
  enterKeyHint?: 'next' | 'done';
  minLength?: number;
  helperText?: string;
  value?: string;
  error?: string;
  onChange?: (value: string) => void;
  onBlur?: (value: string) => void;
}

export const PasswordField = forwardRef<HTMLInputElement, PasswordFieldProps>(
  (
    {
      id,
      name,
      label,
      autoComplete,
      enterKeyHint = 'done',
      minLength,
      helperText,
      value,
      error,
      onChange,
      onBlur,
    },
    ref,
  ) => {
    const [visible, setVisible] = useState(false);
    const errorId = useId();
    const helperId = useId();

    const describedByParts: string[] = [];
    if (helperText) {
      describedByParts.push(helperId);
    }
    if (error) {
      describedByParts.push(errorId);
    }

    return (
      <div className="space-y-1.5">
        <Label htmlFor={id} className="block text-sm font-medium text-[#D4ECDD]">
          {label}
        </Label>
        <div className="relative">
          <Input
            ref={ref}
            id={id}
            name={name}
            type={visible ? 'text' : 'password'}
            autoComplete={autoComplete}
            enterKeyHint={enterKeyHint}
            minLength={minLength}
            required
            value={value}
            aria-invalid={error ? 'true' : 'false'}
            aria-describedby={describedByParts.length > 0 ? describedByParts.join(' ') : undefined}
            placeholder="••••••••"
            onChange={(event) => onChange?.(event.target.value)}
            onBlur={(event) => onBlur?.(event.target.value)}
            className={classNames(
              BASE_INPUT_CLASSES,
              'pr-12',
              error ? 'border-red-500/70 focus-visible:ring-red-500' : '',
            )}
          />
          <button
            type="button"
            aria-pressed={visible}
            aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
            onClick={() => setVisible((prev) => !prev)}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-9 w-9 items-center justify-center rounded-md !bg-transparent border-0 text-[#A9BBC2] hover:!bg-[#152D35] hover:text-[#F8FFFE] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7DB7B0]"
          >
            <span className={visible ? 'i-ph:eye-slash text-lg' : 'i-ph:eye text-lg'} aria-hidden="true" />
          </button>
        </div>
        {helperText && (
          <p id={helperId} className="text-xs text-[#8f8a9c]">
            {helperText}
          </p>
        )}
        {error && (
          <p id={errorId} className="text-xs text-red-400">
            {error}
          </p>
        )}
      </div>
    );
  },
);
PasswordField.displayName = 'PasswordField';
