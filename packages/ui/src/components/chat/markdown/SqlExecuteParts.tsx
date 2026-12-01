import React from 'react';

import {
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import {
  SQL_DISPLAY_ROW_LIMIT,
  sqlCellText,
  sqlColumnsOf,
  type SqlStatementResult,
} from '@/lib/db-bindings/sql-execute';

export const StatementTable = ({ statement, emptyLabel }: { statement: SqlStatementResult; emptyLabel: string }) => {
  const columns = sqlColumnsOf(statement.rows);
  if (columns.length === 0) {
    return <div className="px-3 py-2 typography-meta text-muted-foreground">{emptyLabel}</div>;
  }
  const rows = statement.rows.slice(0, SQL_DISPLAY_ROW_LIMIT);
  return (
    <div className="max-h-72 overflow-auto">
      <table className="w-full border-collapse text-[length:var(--text-code)]">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} className="sticky top-0 border-b border-[color-mix(in_srgb,var(--border)_70%,transparent)] bg-[var(--surface-background)] px-2 py-1 text-start font-medium">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {columns.map((column) => {
                const text = sqlCellText(row[column]);
                return (
                  <td key={column} className="max-w-64 truncate border-b border-[color-mix(in_srgb,var(--border)_40%,transparent)] px-2 py-1 align-top" title={text}>
                    {text}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export const CopyMenuItem = ({ label, onSelect }: { label: string; onSelect: () => void }) => (
  <DropdownMenuItem className="typography-meta" onSelect={onSelect}>{label}</DropdownMenuItem>
);
