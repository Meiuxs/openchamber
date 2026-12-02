import { describe, expect, test } from 'bun:test';

import { makeRun } from '../../../components/gitlab-runs/workbench/runFixture';
import { ageKeyOf, nextStepOf } from '../../../components/gitlab-runs/workbench/runCopy';
import { gitlabRunsI18n } from './gitlab-runs.i18n';
import { sourceBoardI18n } from './source-board.i18n';

const LOCALES = ['en', 'de', 'fr', 'nl', 'es', 'ja', 'pt-BR', 'uk', 'ko', 'pl', 'zh-CN', 'zh-TW', 'tr', 'ar', 'he'] as const;

/**
 * The workbench copy speaks to the person on duty: what they see and what they
 * press. Implementation words that only the server uses must not leak into it.
 */
const SCANNED_GROUPS = [
  'gitlabRuns.workbench.', 'gitlabRuns.caption.', 'gitlabRuns.phase.',
  'gitlabRuns.action.', 'gitlabRuns.guide.', 'gitlabRuns.page.',
  'gitlabRuns.filter.', 'gitlabRuns.archive.delete.', 'gitlabRuns.detail.',
  'sourceBoard.gitlabRun.',
];

// English technical terms are often copied verbatim into other languages, so
// the English words are scanned in every locale, not only in `en`.
const BANNED = [/worktree/i, /ledger/i, /triggerer/i, /label[ -]events?/i, /instance/i];
const BANNED_CJK = [/运行台账/, /触发者/, /实例/, /标签事件/];

const isScanned = (key: string): boolean => SCANNED_GROUPS.some((group) => key.startsWith(group));

describe('workbench terms', () => {
  test('never names an implementation detail the person cannot act on', () => {
    const dictionaries = [
      ['gitlabRuns', gitlabRunsI18n],
      ['sourceBoard', sourceBoardI18n],
    ] as const;
    for (const [name, dictionary] of dictionaries) {
      for (const locale of LOCALES) {
        const entries = dictionary[locale] as Record<string, string>;
        for (const [key, value] of Object.entries(entries)) {
          if (!isScanned(key)) continue;
          // The key may legitimately name the server's concept; only the copy
          // a person reads is scanned.
          const patterns = locale === 'zh-CN' || locale === 'zh-TW' ? [...BANNED, ...BANNED_CJK] : BANNED;
          for (const pattern of patterns) {
            const hit = pattern.test(value) ? `${name}/${locale} ${key}: ${value}` : '';
            expect(hit).toBe('');
          }
        }
      }
    }
  });

  test('provides every workbench key in every locale, translated', () => {
    const english = gitlabRunsI18n.en as Record<string, string>;
    const keys = Object.keys(english).filter((key) => key.startsWith('gitlabRuns.workbench.'));
    // The 43 workbench keys plus `gitlabRuns.guide.unknown` make the 44 new keys.
    expect(keys.length).toBe(43);
    expect(english['gitlabRuns.guide.unknown']).toBeTruthy();
    for (const locale of LOCALES) {
      const translated: Record<string, string> = gitlabRunsI18n[locale];
      for (const key of keys) {
        expect(translated[key]).toBeTruthy();
        if (locale !== 'en') expect(translated[key]).not.toBe(english[key]);
      }
    }
  });

  test('names every key the model hands to the view', () => {
    const english: Record<string, string> = gitlabRunsI18n.en;
    for (const state of ['waiting', 'blocked', 'active', 'done'] as const) {
      expect(english[ageKeyOf(state)]).toBeTruthy();
    }
    const inputs = [
      makeRun({ phase: 'waiting-approval' }),
      makeRun({ phase: 'implementing' }),
      makeRun({ phase: 'blocked', blockedReason: 'timeout' }),
      makeRun({ phase: 'blocked', blockedReason: 'record-write-failed' }),
      makeRun({ phase: 'blocked', blockedReason: 'never-seen' }),
    ];
    for (const run of inputs) {
      const step = nextStepOf(run);
      expect(step).not.toBeNull();
      expect(english[step!.key]).toBeTruthy();
    }
  });
});
