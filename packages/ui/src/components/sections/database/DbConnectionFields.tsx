import React from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DisclosureSummary } from '@/components/ui/disclosure-summary';
import { Icon } from '@/components/icon/Icon';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useI18n } from '@/lib/i18n';
import {
  DB_ENGINES,
  DEFAULT_DBHUB_VERSION,
  DEFAULT_SSH_KEY_PATH,
  defaultDbPortFor,
  dbSslModesForEngine,
  isDefaultDbPortFor,
  isValidBindingAlias,
  type DbBindingSpec,
  type DbEngine,
  type DbSshAuthKind,
  type DbSslMode,
} from '@/lib/db-bindings/dsn';

import { ENGINE_LABELS, SSL_DEFAULT } from './bindingSpec';

interface DbConnectionFieldsProps {
  draft: DbBindingSpec;
  patch: (changes: Partial<DbBindingSpec>) => void;
  dsnText: string;
  onDsnChange: (raw: string) => void;
  parseNote: string | null;
  dsnInvalid: boolean;
  revealPassword: boolean;
  onToggleReveal: () => void;
  showReadonly?: boolean;
  aliasLocked?: boolean;
  showPrimary?: boolean;
  makePrimary?: boolean;
  onMakePrimaryChange?: (value: boolean) => void;
  showVersion?: boolean;
  npmRegistry: string;
}

export const DbConnectionFields: React.FC<DbConnectionFieldsProps> = ({
  draft,
  patch,
  dsnText,
  onDsnChange,
  parseNote,
  dsnInvalid,
  revealPassword,
  onToggleReveal,
  showReadonly = true,
  aliasLocked = false,
  showPrimary = false,
  makePrimary = false,
  onMakePrimaryChange,
  showVersion = true,
  npmRegistry,
}) => {
  const { t } = useI18n();
  const sqlite = draft.engine === 'sqlite';
  const aliasError = draft.alias.trim() !== '' && !isValidBindingAlias(draft.alias);

  const portInvalid = (() => {
    if (sqlite) return false;
    const port = draft.port.trim();
    if (port === '') return false;
    if (!/^\d{1,5}$/.test(port)) return true;
    const value = Number(port);
    return value < 1 || value > 65535;
  })();

  /**
   * Each SSL option is one localized string "名称 — 说明"; the dropdown splits it
   * so the list still reads as short names, and the selected one shows the full
   * sentence underneath.
   */
  const sslOptionText = (value: string): string => {
    switch (value) {
      case 'disable': return t('settings.db.dialog.sslOption.disable');
      case 'prefer': return t('settings.db.dialog.sslOption.prefer');
      case 'require': return t('settings.db.dialog.sslOption.require');
      case 'verify-ca': return t('settings.db.dialog.sslOption.verify-ca');
      case 'verify-full': return t('settings.db.dialog.sslOption.verify-full');
      default: return t('settings.db.dialog.sslOption.default');
    }
  };
  const splitSslOption = (text: string): { name: string; description: string } => {
    const at = text.indexOf('—');
    return at < 0
      ? { name: text.trim(), description: '' }
      : { name: text.slice(0, at).trim(), description: text.slice(at + 1).trim() };
  };
  // Mirror the backend's supportedSslModesFor: dbhub rejects verify-ca for
  // SQL Server, Oracle and ClickHouse, and prefers are rejected everywhere.
  const supportedSslModes = (engine: DbEngine): readonly string[] =>
    [SSL_DEFAULT, ...dbSslModesForEngine(engine).filter((mode) => mode !== '')];
  const isSslModeSupported = (engine: DbEngine, mode: DbSslMode): boolean =>
    dbSslModesForEngine(engine).includes(mode);
  const sslValues = supportedSslModes(draft.engine);
  const selectedSsl = draft.sslMode === '' ? SSL_DEFAULT : draft.sslMode;

  const changeEngine = (engine: DbEngine) => {
    if (engine === draft.engine) return;
    if (engine === 'sqlite') {
      patch({ engine, host: '', port: '', username: '', password: '', sslMode: '', sslRootCert: '', sslCert: '', sslKey: '', ssh: null });
      return;
    }
    const sslMode: DbSslMode = isSslModeSupported(engine, draft.sslMode) ? draft.sslMode : '';
    const port = isDefaultDbPortFor(draft.engine, draft.port, draft.sslMode)
      ? defaultDbPortFor(engine, sslMode)
      : draft.port;
    if (engine !== 'postgresql') {
      patch({ engine, port, sslMode, sslRootCert: '', sslCert: '', sslKey: '' });
      return;
    }
    patch({ engine, port, sslMode });
  };

  const changeSslMode = (value: string) => {
    const sslMode: DbSslMode = value === SSL_DEFAULT
      ? ''
      : (dbSslModesForEngine(draft.engine).find((mode) => mode === value) ?? '');
    if (isDefaultDbPortFor(draft.engine, draft.port, draft.sslMode)) {
      patch({ sslMode, port: defaultDbPortFor(draft.engine, sslMode) });
      return;
    }
    patch({ sslMode });
  };

  const patchTools = (changes: { explainSql?: boolean; healthCheck?: boolean }) => {
    patch({ tools: { ...(draft.tools ?? {}), ...changes } });
  };

  const patchMaxRows = (raw: string) => {
    if (raw.trim() === '') {
      patch({ maxRows: null });
      return;
    }
    const value = Number(raw);
    if (Number.isInteger(value) && value >= 0) patch({ maxRows: value });
  };

  const patchQueryTimeout = (raw: string) => {
    const value = Number(raw);
    if (Number.isInteger(value) && value >= 1 && value <= 300) patch({ queryTimeout: value });
  };

  const patchSsh = (changes: Partial<NonNullable<DbBindingSpec['ssh']>>) => {
    if (!draft.ssh) return;
    patch({ ssh: { ...draft.ssh, ...changes } });
  };

  const toggleSsh = (enabled: boolean) => {
    patch({ ssh: enabled ? { host: '', port: 22, user: '', auth: 'key' } : null });
  };

  const sshAuthLabel = (kind: DbSshAuthKind): string => {
    switch (kind) {
      case 'password': return t('settings.db.dialog.sshAuth.password');
      case 'agent': return t('settings.db.dialog.sshAuth.agent');
      default: return t('settings.db.dialog.sshAuth.key');
    }
  };

  return (
    <div className="space-y-3">
      <label className="block space-y-1">
        <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.dsnPasteLabel')}</span>
        <Textarea
          value={dsnText}
          onChange={(e) => onDsnChange(e.target.value)}
          placeholder={t('settings.db.dialog.dsnPastePlaceholder')}
          rows={2}
          className="font-mono typography-meta"
          spellCheck={false}
        />
      </label>
      {parseNote ? (
        <p className="typography-micro text-emerald-600 dark:text-emerald-400">{parseNote}</p>
      ) : dsnInvalid ? (
        <p className="typography-micro text-destructive">{t('settings.db.dialog.dsnUnrecognized')}</p>
      ) : null}

      <div className="flex flex-wrap gap-2" role="group" aria-label={t('settings.db.dialog.engineLabel')}>
        {DB_ENGINES.map((engine) => (
          <Button
            key={engine}
            type="button"
            size="sm"
            variant={draft.engine === engine ? 'default' : 'outline'}
            aria-pressed={draft.engine === engine}
            onClick={() => changeEngine(engine)}
          >
            {ENGINE_LABELS[engine]}
          </Button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="sm:col-span-2 space-y-1">
          <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.aliasLabel')}</span>
          <Input
            value={draft.alias}
            onChange={(e) => patch({ alias: e.target.value })}
            placeholder="orders-db"
            aria-invalid={aliasError}
            disabled={aliasLocked}
          />
          {aliasError ? (
            <span className="typography-micro text-destructive">{t('settings.db.dialog.aliasInvalid')}</span>
          ) : null}
        </label>

        {sqlite ? (
          <label className="sm:col-span-2 space-y-1">
            <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sqlitePathLabel')}</span>
            <Input
              value={draft.database}
              onChange={(e) => patch({ database: e.target.value })}
              placeholder="/data/orders.db"
              spellCheck={false}
            />
          </label>
        ) : (
          <>
            <label className="space-y-1">
              <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.hostLabel')}</span>
              <Input value={draft.host} onChange={(e) => patch({ host: e.target.value })} placeholder="db-internal.local" spellCheck={false} />
            </label>
            <label className="space-y-1">
              <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.portLabel')}</span>
              <Input value={draft.port} onChange={(e) => patch({ port: e.target.value })} placeholder={defaultDbPortFor(draft.engine, draft.sslMode)} spellCheck={false} aria-invalid={portInvalid} />
              {portInvalid ? (
                <span className="block typography-micro text-destructive">{t('settings.db.dialog.portInvalid')}</span>
              ) : null}
            </label>
            <label className="space-y-1">
              <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.databaseLabel')}</span>
              <Input value={draft.database} onChange={(e) => patch({ database: e.target.value })} placeholder="orders" spellCheck={false} />
            </label>
            <label className="space-y-1">
              <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.userLabel')}</span>
              <Input value={draft.username} onChange={(e) => patch({ username: e.target.value })} placeholder="svc_agent" spellCheck={false} autoComplete="off" />
            </label>
            <label className="space-y-1">
              <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.passwordLabel')}</span>
              <span className="relative block">
                <Input
                  type={revealPassword ? 'text' : 'password'}
                  value={draft.password}
                  onChange={(e) => patch({ password: e.target.value })}
                  placeholder={draft.hasPassword ? t('settings.db.dialog.passwordUnchangedPlaceholder') : undefined}
                  autoComplete="new-password"
                  className="pe-8"
                  data-bwignore="true"
                  data-1p-ignore="true"
                  data-lpignore="true"
                />
                <button
                  type="button"
                  onClick={onToggleReveal}
                  className="absolute inset-e-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  title={revealPassword ? t('settings.db.dialog.passwordHide') : t('settings.db.dialog.passwordShow')}
                  aria-label={revealPassword ? t('settings.db.dialog.passwordHide') : t('settings.db.dialog.passwordShow')}
                >
                  <Icon name={revealPassword ? 'eye-off' : 'eye'} className="h-3.5 w-3.5" />
                </button>
              </span>
            </label>
            <label className="space-y-1">
              <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sslLabel')}</span>
              <Select
                value={selectedSsl}
                onValueChange={changeSslMode}
              >
                <SelectTrigger className="w-full">
                  <SelectValue>{splitSslOption(sslOptionText(selectedSsl)).name}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {sslValues.map((value) => {
                    const option = splitSslOption(sslOptionText(value));
                    return (
                      <SelectItem key={value} value={value}>
                        <span className="flex flex-col">
                          <span>{option.name}</span>
                          <span className="typography-micro text-muted-foreground">{option.description}</span>
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              <span className="block typography-micro text-muted-foreground">
                {splitSslOption(sslOptionText(selectedSsl)).description || t('settings.db.dialog.sslHint')}
              </span>
            </label>
            {draft.engine === 'postgresql' ? (
              <>
                <label className="sm:col-span-2 space-y-1">
                  <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sslRootCertLabel')}</span>
                  <Input
                    value={draft.sslRootCert ?? ''}
                    onChange={(e) => patch({ sslRootCert: e.target.value })}
                    placeholder="~/.config/openchamber/certs/ca.pem"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
                <label className="space-y-1">
                  <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sslCertLabel')}</span>
                  <Input
                    value={draft.sslCert ?? ''}
                    onChange={(e) => patch({ sslCert: e.target.value })}
                    placeholder="~/.config/openchamber/certs/client.crt"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
                <label className="space-y-1">
                  <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sslKeyLabel')}</span>
                  <Input
                    value={draft.sslKey ?? ''}
                    onChange={(e) => patch({ sslKey: e.target.value })}
                    placeholder="~/.config/openchamber/certs/client.key"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
              </>
            ) : null}
          </>
        )}
      </div>

      {showReadonly ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
          <div className="min-w-0">
            <div className="text-sm font-medium">{t('settings.db.dialog.readonlyLabel')}</div>
            <div className="typography-micro text-muted-foreground">{t('settings.db.dialog.readonlyHint')}</div>
            {!draft.readonly ? (
              <div className="mt-1 typography-micro text-amber-600 dark:text-amber-400">
                {t('settings.db.dialog.readonlyWarning')}
              </div>
            ) : null}
          </div>
          <Switch
            checked={draft.readonly}
            onCheckedChange={(checked) => patch({ readonly: checked })}
            aria-label={t('settings.db.dialog.readonlyLabel')}
          />
        </div>
      ) : null}

      {showPrimary ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
          <div className="min-w-0">
            <div className="text-sm font-medium">{t('settings.db.dialog.primaryLabel')}</div>
            <div className="typography-micro text-muted-foreground">{t('settings.db.dialog.primaryHint')}</div>
          </div>
          <Switch
            checked={makePrimary}
            onCheckedChange={(value) => onMakePrimaryChange?.(value)}
            aria-label={t('settings.db.dialog.primaryLabel')}
          />
        </div>
      ) : null}

      {!sqlite ? (
        <details className="group">
          <DisclosureSummary className="typography-micro text-muted-foreground hover:text-foreground">
            {t('settings.db.dialog.sshSummary')}
          </DisclosureSummary>
          <div className="mt-2 space-y-3">
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
              <div className="min-w-0">
                <div className="text-sm font-medium">{t('settings.db.dialog.sshEnable')}</div>
                <div className="typography-micro text-muted-foreground">{t('settings.db.dialog.sshEnableHint')}</div>
              </div>
              <Switch
                checked={draft.ssh !== null}
                onCheckedChange={toggleSsh}
                aria-label={t('settings.db.dialog.sshEnable')}
              />
            </div>
            {draft.ssh ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sshHostLabel')}</span>
                  <Input
                    value={draft.ssh.host}
                    onChange={(e) => patchSsh({ host: e.target.value })}
                    placeholder="jump.example.com"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
                <label className="space-y-1">
                  <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sshPortLabel')}</span>
                  <Input
                    type="number"
                    min={1}
                    max={65535}
                    value={String(draft.ssh.port)}
                    onChange={(e) => {
                      const value = Number(e.target.value);
                      if (Number.isInteger(value) && value >= 1 && value <= 65535) patchSsh({ port: value });
                    }}
                    placeholder="22"
                    spellCheck={false}
                  />
                </label>
                <label className="space-y-1">
                  <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sshUserLabel')}</span>
                  <Input
                    value={draft.ssh.user}
                    onChange={(e) => patchSsh({ user: e.target.value })}
                    placeholder="ops"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
                <label className="space-y-1">
                  <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sshAuthLabel')}</span>
                  <Select
                    value={draft.ssh.auth}
                    onValueChange={(value) => patchSsh({ auth: value as DbSshAuthKind })}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue>{sshAuthLabel(draft.ssh.auth)}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {(['key', 'password', 'agent'] as const).map((kind) => (
                        <SelectItem key={kind} value={kind}>{sshAuthLabel(kind)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
                {draft.ssh.auth !== 'agent' ? (
                  <label className="sm:col-span-2 space-y-1">
                    <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sshKeyPathLabel')}</span>
                    <Input
                      value={draft.ssh.keyPath ?? ''}
                      onChange={(e) => patchSsh({ keyPath: e.target.value })}
                      placeholder={DEFAULT_SSH_KEY_PATH}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <span className="block typography-micro text-muted-foreground">
                      {t('settings.db.dialog.sshKeyPathHint')}
                    </span>
                  </label>
                ) : null}
                {draft.ssh.auth === 'password' ? (
                  <label className="sm:col-span-2 space-y-1">
                    <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sshPasswordLabel')}</span>
                    <Input
                      type="password"
                      value={draft.ssh.password ?? ''}
                      onChange={(e) => patchSsh({ password: e.target.value })}
                      placeholder={draft.hasSshPassword ? t('settings.db.dialog.passwordUnchangedPlaceholder') : undefined}
                      autoComplete="new-password"
                      data-bwignore="true"
                      data-1p-ignore="true"
                      data-lpignore="true"
                    />
                  </label>
                ) : null}
                {draft.ssh.auth === 'key' ? (
                  <label className="sm:col-span-2 space-y-1">
                    <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sshPassphraseLabel')}</span>
                    <Input
                      type="password"
                      value={draft.ssh.passphrase ?? ''}
                      onChange={(e) => patchSsh({ passphrase: e.target.value })}
                      placeholder={draft.hasSshPassphrase ? t('settings.db.dialog.passwordUnchangedPlaceholder') : undefined}
                      autoComplete="new-password"
                      data-bwignore="true"
                      data-1p-ignore="true"
                      data-lpignore="true"
                    />
                  </label>
                ) : null}
                <label className="space-y-1">
                  <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sshProxyJumpLabel')}</span>
                  <Input
                    value={draft.ssh.proxyJump ?? ''}
                    onChange={(e) => patchSsh({ proxyJump: e.target.value })}
                    placeholder="bastion.example.com"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
                <label className="space-y-1">
                  <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.sshHostKeyLabel')}</span>
                  <Input
                    value={draft.ssh.hostKeyFingerprint ?? ''}
                    onChange={(e) => patchSsh({ hostKeyFingerprint: e.target.value })}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
              </div>
            ) : null}
          </div>
        </details>
      ) : null}

      <details className="group">
        <DisclosureSummary className="typography-micro text-muted-foreground hover:text-foreground">
          {t('settings.db.dialog.advancedSummary')}
        </DisclosureSummary>
        {showVersion ? (
          <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.versionLabel')}</span>
              <Input
                value={draft.dbhubVersion}
                onChange={(e) => patch({ dbhubVersion: e.target.value })}
                placeholder={DEFAULT_DBHUB_VERSION}
                spellCheck={false}
              />
              <span className="block typography-micro text-muted-foreground">
                {t('settings.db.dialog.versionHint')}
              </span>
            </label>
            <label className="space-y-1">
              <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.maxRowsLabel')}</span>
              <Input
                type="number"
                min={0}
                value={draft.maxRows === null ? '' : String(draft.maxRows)}
                onChange={(e) => patchMaxRows(e.target.value)}
                placeholder="200"
                spellCheck={false}
              />
              <span className="block typography-micro text-muted-foreground">
                {t('settings.db.dialog.maxRowsHint')}
              </span>
            </label>
            <label className="space-y-1">
              <span className="typography-meta text-muted-foreground">{t('settings.db.dialog.queryTimeoutLabel')}</span>
              <Input
                type="number"
                min={1}
                max={300}
                value={String(draft.queryTimeout)}
                onChange={(e) => patchQueryTimeout(e.target.value)}
                spellCheck={false}
              />
              <span className="block typography-micro text-muted-foreground">
                {t('settings.db.dialog.queryTimeoutHint')}
              </span>
            </label>
          </div>
        ) : null}
        <div className="mt-3 space-y-2">
          <label className="flex cursor-pointer items-start gap-2">
            <Checkbox
              checked={draft.tools?.explainSql === true}
              onChange={(checked) => patchTools({ explainSql: checked })}
              ariaLabel={t('settings.db.dialog.toolsExplainLabel')}
            />
            <span className="min-w-0">
              <span className="block typography-meta">{t('settings.db.dialog.toolsExplainLabel')}</span>
              <span className="block typography-micro text-muted-foreground">{t('settings.db.dialog.toolsExplainHint')}</span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2">
            <Checkbox
              checked={draft.tools?.healthCheck === true}
              onChange={(checked) => patchTools({ healthCheck: checked })}
              ariaLabel={t('settings.db.dialog.toolsHealthLabel')}
            />
            <span className="min-w-0">
              <span className="block typography-meta">{t('settings.db.dialog.toolsHealthLabel')}</span>
              <span className="block typography-micro text-muted-foreground">{t('settings.db.dialog.toolsHealthHint')}</span>
            </span>
          </label>
        </div>
        {showVersion && npmRegistry.trim() ? (
          <div className="mt-2 typography-micro text-muted-foreground">
            {t('settings.db.dialog.registryNote', { registry: npmRegistry.trim() })}
          </div>
        ) : null}
      </details>
    </div>
  );
};
