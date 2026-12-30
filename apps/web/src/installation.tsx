import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { DEFAULT_PRODUCT_NAME, InstallationSettingsSchema, effectiveBrand, type EntityBranding, type InstallationSettings } from '@bytecrunch/contracts-domain';
import defaultLogo from './assets/logo.svg';
import { api } from './api';

const defaults = InstallationSettingsSchema.parse({});
type Installation = InstallationSettings & {
  /** False until the server answers, so a rebranded installation never flashes the default brand. */
  ready: boolean;
  environment: string | null;
  update: (settings: InstallationSettings) => void;
  /** The square symbol of the company whose pages are open, for the browser tab. */
  setCompanySymbol: (symbol: string | null) => void;
};
const InstallationContext = createContext<Installation>({ ...defaults, productName: '', ready: false, environment: null, update: () => undefined, setCompanySymbol: () => undefined });

/** The ByteCrunch mark belongs to the stock product only; a renamed one without a logo shows its name instead. */
export const stockLogo = (settings: InstallationSettings) => settings.productName === DEFAULT_PRODUCT_NAME && !settings.logoDataUrl && !settings.iconDataUrl ? defaultLogo : null;

/** A wide logo is unreadable in a browser tab, so it only stands in for a missing symbol when it is about square. */
async function squareOnly(source: string | null): Promise<string | null> {
  if (!source) return null;
  const image = new Image(); image.src = source;
  try { await image.decode(); } catch { return null; }
  const ratio = image.naturalWidth / image.naturalHeight;
  return ratio >= 2 / 3 && ratio <= 3 / 2 ? source : null;
}

function applyColors(colors: { accentColor: string; secondaryColor: string }) {
  document.documentElement.style.setProperty('--bc-orange', colors.accentColor);
  document.documentElement.style.setProperty('--bc-blue', colors.secondaryColor);
}

export function InstallationProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<InstallationSettings>();
  const [environment, setEnvironment] = useState<string | null>(null);
  const [companySymbol, setCompanySymbol] = useState<string | null>(null);
  useEffect(() => {
    void api.publicInstallation().then(({ environment: name, ...value }) => { setSettings((current) => current ?? value); setEnvironment(name); }).catch(() => setSettings((current) => current ?? defaults));
  }, []);
  useEffect(() => {
    if (!settings) return;
    document.title = settings.productName;
  }, [settings]);
  useEffect(() => {
    if (!settings) return;
    let current = true;
    const show = (icon: string | null) => { if (current) document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.href = icon ?? 'data:,'; };
    const symbol = companySymbol ?? settings.iconDataUrl ?? stockLogo(settings);
    if (symbol) show(symbol); else void squareOnly(settings.logoDataUrl).then(show);
    return () => { current = false; };
  }, [settings, companySymbol]);
  return <InstallationContext.Provider value={{ ...(settings ?? { ...defaults, productName: '' }), ready: Boolean(settings), environment, update: setSettings, setCompanySymbol }}>{children}</InstallationContext.Provider>;
}

export const useInstallation = () => useContext(InstallationContext);

/** Brands the whole page, dialogs and browser tab icon included: the company's own colours and symbol if it has them, otherwise the installation's. */
export function usePageBrand(branding?: EntityBranding | null) {
  const installation = useInstallation();
  const { accentColor, secondaryColor } = effectiveBrand(installation, branding);
  useLayoutEffect(() => { if (installation.ready || branding) applyColors({ accentColor, secondaryColor }); }, [accentColor, secondaryColor, installation.ready, Boolean(branding)]);
  const symbol = branding?.logoDataUrl; const { setCompanySymbol } = installation;
  useEffect(() => { if (!symbol) return; setCompanySymbol(symbol); return () => setCompanySymbol(null); }, [symbol, setCompanySymbol]);
}

/** The product's own logo, for pages that belong to no company. `compact` prefers the square symbol. */
export function ProductLogo({ compact = false }: { compact?: boolean }) {
  const installation = useInstallation();
  const { ready, productName, logoDataUrl, iconDataUrl } = installation;
  const source = (compact ? iconDataUrl ?? logoDataUrl : logoDataUrl ?? iconDataUrl) ?? stockLogo(installation);
  if (ready && !source) return compact ? null : <strong className="product-name">{productName}</strong>;
  return <img className={compact ? undefined : 'product-logo'} src={ready && source ? source : 'data:,'} alt={compact ? '' : productName} style={ready ? undefined : { visibility: 'hidden' }} />;
}
