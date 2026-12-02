/**
 * Which bound account will cast an action, when more than one may.
 *
 * A native select is enough: the list is short, the names are what the person
 * recognises, and the dialog already explains what the choice will do.
 */
import * as React from 'react';

export type AccountOption = { accountId: string; username: string };

export const AccountChoice: React.FC<{
  options: readonly AccountOption[];
  value: string;
  onChange: (accountId: string) => void;
  label: string;
}> = ({ options, value, onChange, label }) => (
  <label className="mt-2 flex items-center gap-2 typography-meta">
    <span className="text-muted-foreground">{label}</span>
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="rounded-md bg-[var(--surface-subtle)] px-2 py-1 text-foreground"
    >
      {options.map((option) => (
        <option key={option.accountId} value={option.accountId}>@{option.username}</option>
      ))}
    </select>
  </label>
);
