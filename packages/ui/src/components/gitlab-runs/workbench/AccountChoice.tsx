/**
 * Which bound account will cast an action, when more than one may.
 *
 * A select is enough: the list is short, the names are what the person
 * recognises, and the dialog already explains what the choice will do.
 */
import * as React from 'react';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

export type AccountOption = { accountId: string; username: string };

export const AccountChoice: React.FC<{
  options: readonly AccountOption[];
  value: string;
  onChange: (accountId: string) => void;
  label: string;
}> = ({ options, value, onChange, label }) => (
  <div className="mt-2 flex items-center gap-2 typography-meta">
    <span className="text-muted-foreground">{label}</span>
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-9 w-fit md:h-7" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.accountId} value={option.accountId}>@{option.username}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  </div>
);
