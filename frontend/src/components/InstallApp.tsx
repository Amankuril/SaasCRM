import { Download } from 'lucide-react';
import { brandName } from '../lib/branding';
import { t } from '../lib/i18n';
import { isInstalled, useInstall } from '../lib/pwa';
import { Section } from '../pages/settings/shared';
import { Button } from './ui';

/** Settings > Appearance: the app as an icon on the phone or computer. */
export function InstallApp() {
  const install = useInstall();
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent);
  return (
    <Section title={t('Install the app')} description={t('Opens from your home screen, without the browser around it. It still needs the internet.')}>
      {isInstalled() ? (
        <p className="text-sm text-slate-600">{t('You are using the installed app.')}</p>
      ) : install ? (
        <Button variant="secondary" onClick={() => void install()}>
          <Download className="size-4" /> {t('Install {app}', { app: brandName() })}
        </Button>
      ) : (
        <p className="text-sm text-slate-600">{apple ? t('In Safari, tap Share and then Add to Home Screen.') : t('Open the browser menu and choose Install app or Add to Home screen. If it is not there, this browser cannot install it.')}</p>
      )}
    </Section>
  );
}
