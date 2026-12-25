import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';

/**
 * Fork seam for the tree-row menus: renders the fork's open-with submenu for
 * runtimes upstream's desktop-only menu does not cover (browser/server open).
 */
export const ForkTreeRowOpenWithMenu: React.FC<{
  canOpenWith: boolean;
  desktopAppShown: boolean;
  path: string;
  Item: React.ElementType;
  Separator: React.ElementType;
  submenu: (label: string, icon: React.ComponentProps<typeof Icon>['name'], items: React.ReactNode) => React.ReactNode;
  renderOpenWithItems: (targetPath: string, components: { Item: React.ElementType; Separator: React.ElementType }) => React.ReactNode;
}> = ({ canOpenWith, desktopAppShown, path, Item, Separator, submenu, renderOpenWithItems }) => {
  const { t } = useI18n();
  if (!canOpenWith || desktopAppShown) return null;
  return (
    <>
      {submenu(t('filesView.menu.openWith'), 'external-link', renderOpenWithItems(path, { Item, Separator }))}
    </>
  );
};
