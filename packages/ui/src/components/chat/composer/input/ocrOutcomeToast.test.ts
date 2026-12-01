import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { toast } from '@/components/ui';
import type { I18nParams } from '@/lib/i18n';
import { notifyOcrOutcome } from './ocrOutcomeToast';

const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()?.();
});

const translate = (key: string, params?: I18nParams) => `${key}:${JSON.stringify(params)}`;

describe('notifyOcrOutcome', () => {
  test('warns once when OCR is disabled for converted images', () => {
    const info = spyOn(toast, 'info').mockImplementation(() => 1);
    restores.push(() => info.mockRestore());
    notifyOcrOutcome({ attempted: 0, succeeded: 0, failed: 0, disabled: 2 }, translate);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[0]).toContain('ocrDisabledForImages');
  });

  test('warns when some images could not be read', () => {
    const warning = spyOn(toast, 'warning').mockImplementation(() => 1);
    restores.push(() => warning.mockRestore());
    notifyOcrOutcome({ attempted: 3, succeeded: 1, failed: 2, disabled: 0 }, translate);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls[0]?.[0]).toContain('ocrFailed');
  });

  test('stays quiet when every image was read', () => {
    const info = spyOn(toast, 'info').mockImplementation(() => 1);
    const warning = spyOn(toast, 'warning').mockImplementation(() => 1);
    restores.push(() => info.mockRestore(), () => warning.mockRestore());
    notifyOcrOutcome({ attempted: 1, succeeded: 1, failed: 0, disabled: 0 }, translate);
    expect(info).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
  });
});
