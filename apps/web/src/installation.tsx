import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { InstallationSettingsSchema, effectiveBrand, type EntityBranding, type InstallationSettings } from '@bytecrunch/contracts-domain';
import defaultLogo from './assets/logo.svg';
import { api } from './api';

const defaults = InstallationSettingsSchema.parse({});
type Installation = InstallationSettings & {
  /** False until the server answers, so a rebranded installation never flashes the default brand. */
  ready: boolean;
  environment: string | null;
  update: (settings: InstallationSettings) => void;
};
const InstallationContext = createContext<Installation>({ ...defaults, productName: '', ready: false, environment: null, update: () => undefined });

function applyColors(colors: { accentColor: string; secondaryColor: string }) {
  document.documentElement.style.setProperty('--bc-orange', colors.accentColor);
  document.documentElement.style.setProperty('--bc-blue', colors.secondaryColor);
}

export function InstallationProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<InstallationSettings>();
  const [environment, setEnvironment] = useState<string | null>(null);
  useEffect(() => {
    void api.publicInstallation().then(({ environment: name, ...value }) => { setSettings((current) => current ?? value); setEnvironment(name); }).catch(() => setSettings((current) => current ?? defaults));
  }, []);
  useEffect(() => {
    if (!settings) return;
    document.title = settings.productName;
    document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.href = settings.iconDataUrl ?? settings.logoDataUrl ?? defaultLogo;
  }, [settings]);
  return <InstallationContext.Provider value={{ ...(settings ?? { ...defaults, productName: '' }), ready: Boolean(settings), environment, update: setSettings }}>{children}</InstallationContext.Provider>;
}

export const useInstallation = () => useContext(InstallationContext);

/** Colours the whole page, dialogs included: the company's own colours if it has them, otherwise the installation's. */
export function useBrandColors(branding?: EntityBranding | null) {
  const installation = useInstallation();
  const { accentColor, secondaryColor } = effectiveBrand(installation, branding);
  useLayoutEffect(() => { if (installation.ready || branding) applyColors({ accentColor, secondaryColor }); }, [accentColor, secondaryColor, installation.ready, Boolean(branding)]);
}

/** The product's own logo, for pages that belong to no company. `compact` prefers the square symbol. */
export function ProductLogo({ compact = false }: { compact?: boolean }) {
  const { ready, productName, logoDataUrl, iconDataUrl } = useInstallation();
  const source = (compact ? iconDataUrl ?? logoDataUrl : logoDataUrl ?? iconDataUrl) ?? defaultLogo;
  return <img className={compact ? undefined : 'product-logo'} src={ready ? source : 'data:,'} alt={compact ? '' : productName} style={ready ? undefined : { visibility: 'hidden' }} />;
}
