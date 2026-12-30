import { describe, expect, test } from 'bun:test';

import { dict as enDict } from './en';
import { forkI18n } from './fork.i18n';
import { dict as zhCnDict } from './zh-CN';

describe('fork locale messages', () => {
  test('extensionless fork.i18n loads through the test loader and keeps every locale merged', () => {
    expect(Object.keys(forkI18n.en).length).toBeGreaterThan(0);
    for (const [key, value] of Object.entries(forkI18n.en)) {
      expect(enDict[key as keyof typeof enDict]).toBe(value);
    }
    for (const [key, value] of Object.entries(forkI18n['zh-CN'])) {
      expect(zhCnDict[key as keyof typeof zhCnDict]).toBe(value);
    }
  });
});
