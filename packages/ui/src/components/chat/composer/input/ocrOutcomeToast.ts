import { toast } from '@/components/ui';
import type { I18nKey, I18nParams } from '@/lib/i18n';
import type { OcrRunSummary } from '@/sync/model-attachment-paths';

type Translate = (key: I18nKey, params?: I18nParams) => string;

export const notifyOcrOutcome = (summary: OcrRunSummary, t: Translate): void => {
  if (summary.attempted === 0 && summary.disabled > 0) {
    toast.info(t('chat.chatInput.toast.ocrDisabledForImages', { count: summary.disabled }), { id: 'ocr-disabled' });
    return;
  }
  if (summary.failed > 0) {
    toast.warning(t('chat.chatInput.toast.ocrFailed', {
      failed: summary.failed,
      attempted: summary.attempted,
    }), { id: 'ocr-failed' });
  }
};

export const ocrSummaryHandler = (t: Translate) => (summary: OcrRunSummary): void => {
  notifyOcrOutcome(summary, t);
};
