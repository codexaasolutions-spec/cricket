import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import './styles.css';
import { Services } from './app/services';
import { I18nProvider } from './i18n';
import { RouterProvider } from './ui/router';
import { ServicesProvider } from './ui/services';
import { useObservable } from './ui/hooks';
import { App } from './App';

let applyUpdate: (() => void) | null = null;
const updateListeners = new Set<() => void>();
let updateReady = false;

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  const update = registerSW({
    onNeedRefresh() { updateReady = true; updateListeners.forEach((f) => f()); },
  });
  applyUpdate = () => void update(true);
}

function Root({ services }: { services: Services }) {
  const lang = useObservable(services.settings.app).language;
  const [ready, setReady] = useState(updateReady);
  useEffect(() => { const f = () => setReady(true); updateListeners.add(f); return () => { updateListeners.delete(f); }; }, []);
  return (
    <ServicesProvider services={services}>
      <I18nProvider lang={lang}>
        <RouterProvider>
          <App updateReady={ready} onUpdate={() => (applyUpdate ? applyUpdate() : location.reload())} />
        </RouterProvider>
      </I18nProvider>
    </ServicesProvider>
  );
}

function fatal(message: string) {
  const el = document.getElementById('root')!;
  el.innerHTML = '';
  const box = document.createElement('div');
  box.style.cssText = 'padding:24px;color:#e8edf3;font:16px system-ui;max-width:560px;margin:auto';
  const h = document.createElement('h1');
  h.textContent = 'Pocket Cricket could not start';
  h.style.cssText = 'font-size:20px;margin-bottom:12px';
  const p = document.createElement('p');
  p.textContent = message;
  box.append(h, p);
  el.append(box);
}

Services.create().then(
  (services) => {
    createRoot(document.getElementById('root')!).render(<StrictMode><Root services={services} /></StrictMode>);
  },
  (e: unknown) => fatal(`Local storage (IndexedDB) is not available: ${(e as Error)?.message ?? e}. Private browsing modes can block it.`),
);
