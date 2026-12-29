import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { DEFAULT_PRODUCT_NAME } from '@bytecrunch/contracts-domain';
import { api } from './api';

const InstallationContext = createContext<{ productName: string; setProductName: (name: string) => void }>({ productName: '', setProductName: () => undefined });

// The name stays empty until the server answers, so a renamed installation
// never flashes the default product name.
export function InstallationProvider({ children }: { children: ReactNode }) {
  const [productName, setProductName] = useState('');
  useEffect(() => {
    void api.publicInstallation().then((value) => setProductName(value.productName)).catch(() => setProductName((current) => current || DEFAULT_PRODUCT_NAME));
  }, []);
  useEffect(() => { if (productName) document.title = productName; }, [productName]);
  return <InstallationContext.Provider value={{ productName, setProductName }}>{children}</InstallationContext.Provider>;
}

export const useInstallation = () => useContext(InstallationContext);
