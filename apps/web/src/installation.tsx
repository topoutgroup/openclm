import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { DEFAULT_PRODUCT_NAME } from '@bytecrunch/contracts-domain';
import { api } from './api';

const InstallationContext = createContext<{ productName: string; logoDataUrl: string | null; environment: string | null; setProductName: (name: string) => void }>({ productName: '', logoDataUrl: null, environment: null, setProductName: () => undefined });

// The name stays empty until the server answers, so a renamed installation
// never flashes the default product name.
export function InstallationProvider({ children }: { children: ReactNode }) {
  const [productName, setProductName] = useState('');
  const [environment, setEnvironment] = useState<string | null>(null);
  const [logoDataUrl, setLogo] = useState<string | null>(null);
  useEffect(() => {
    void api.publicInstallation().then((value) => { setProductName(value.productName); setLogo(value.logoDataUrl); setEnvironment(value.environment); }).catch(() => setProductName((current) => current || DEFAULT_PRODUCT_NAME));
  }, []);
  useEffect(() => { if (productName) document.title = productName; }, [productName]);
  return <InstallationContext.Provider value={{ productName, logoDataUrl, environment, setProductName }}>{children}</InstallationContext.Provider>;
}

export const useInstallation = () => useContext(InstallationContext);
