import useAuthStore, { ServerEnvironment } from '../store/authStore';

import Constants from 'expo-constants';

const VENDOR2_API_URL = 'https://fieldwatt.onrender.com';

const getMainApiBaseUrl = (): string => {
  const isDevMode = typeof __DEV__ !== 'undefined' && __DEV__;
  // Running in Expo Go local dev
  if (isDevMode && Constants.expoConfig?.hostUri) {
    const host = Constants.expoConfig.hostUri.split(':')[0];
    return `http://${host}:3000`;
  }
  // Running on web browser (localhost or Vercel)
  if (typeof window !== 'undefined' && window.location) {
    const hostname = window.location?.hostname;
    if (hostname === 'localhost') return 'http://localhost:3000';
    return process.env.EXPO_PUBLIC_API_URL || 'https://fieldwatt-backend.onrender.com';
  }
  // Fallback for production native build
  return process.env.EXPO_PUBLIC_API_URL || 'https://fieldwatt-backend.onrender.com';
};

export const getApiBaseUrl = (serverOverride?: ServerEnvironment): string => {
  const server = serverOverride || useAuthStore.getState().server || 'main';
  if (server === 'vendor2') {
    return VENDOR2_API_URL;
  }
  return getMainApiBaseUrl();
};

export const API_BASE_URL = getApiBaseUrl();

export const apiRequest = async (endpoint: string, options: any = {}) => {
  const token = useAuthStore.getState().token;
  const baseUrl = getApiBaseUrl();

  const headers = {
    'Content-Type': 'application/json',
    ...(token && { Authorization: `Bearer ${token}` }),
    ...options.headers,
  };

  const response = await fetch(`${baseUrl}${endpoint}`, {
    ...options,
    headers,
  });

  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch (e) {
    data = { message: text };
  }

  if (!response.ok) {
    if (response.status === 401) {
      useAuthStore.getState().logout();
    }
    throw new Error(data.error || data.message || 'Network request failed.');
  }

  return data;
};

export default {
  get: (endpoint: string, options?: any) => apiRequest(endpoint, { ...options, method: 'GET' }),
  post: (endpoint: string, body: any, options?: any) => apiRequest(endpoint, { ...options, method: 'POST', body: JSON.stringify(body) }),
  API_BASE_URL,
};
