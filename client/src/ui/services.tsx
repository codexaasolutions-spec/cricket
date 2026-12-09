import { createContext, useContext, type ReactNode } from 'react';
import type { Services } from '../app/services';

const Ctx = createContext<Services>(null as unknown as Services);
export const ServicesProvider = ({ services, children }: { services: Services; children: ReactNode }) => <Ctx.Provider value={services}>{children}</Ctx.Provider>;
export const useServices = () => useContext(Ctx);
