import { create } from 'zustand';
import { setStoredAuth, clearStoredAuth } from '../db/sqlite';

export type ServerEnvironment = 'main' | 'vendor2';

interface User {
  id: string;
  name: string;
  phone: string;
}

interface AuthState {
  user: User | null;
  token: string | null;
  server: ServerEnvironment;
  setServer: (server: ServerEnvironment) => void;
  login: (user: User, token: string, server?: ServerEnvironment) => void;
  logout: () => void;
}

const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  token: null,
  server: 'main',
  setServer: (server) => set({ server }),
  login: (user, token, server) => {
    const activeServer = server || get().server || 'main';
    // Persist to SQLite meta table automatically on every login
    setStoredAuth(user, token, activeServer).catch(e => console.warn('Failed to persist auth:', e));
    set({ user, token, server: activeServer });
  },
  logout: () => {
    // Clear from SQLite meta table automatically on every logout
    clearStoredAuth().catch(e => console.warn('Failed to clear auth:', e));
    set({ user: null, token: null });
  },
}));

export default useAuthStore;
