import type { SupabaseClient } from '@supabase/supabase-js';
import type { ProjectFile } from '../types/latex';

export interface CloudProject {
  id: string;
  title: string;
  files: ProjectFile[];
  updatedAt: string;
}

/**
 * Credentials come from build-time environment only.
 *
 * `@supabase/supabase-js` is loaded dynamically only when both environment
 * variables are configured, keeping local-first and serverless P2P bundles
 * free of unused cloud SDK weight on startup.
 */
function readEnv(name: 'VITE_SUPABASE_URL' | 'VITE_SUPABASE_ANON_KEY'): string {
  const value = typeof import.meta.env !== 'undefined' ? import.meta.env[name] : undefined;
  return typeof value === 'string' ? value.trim() : '';
}

function getConfiguredCredentials(): { url: string; anonKey: string } | null {
  const url = readEnv('VITE_SUPABASE_URL');
  const anonKey = readEnv('VITE_SUPABASE_ANON_KEY');

  // A placeholder copied out of .env.example is a misconfiguration, not a
  // credential; treat it as absent rather than letting createClient fail later.
  if (!url || !anonKey || url.includes('your-project-id') || anonKey.includes('your-anon-public-key')) {
    return null;
  }
  return { url, anonKey };
}

type CreateClientFn = typeof import('@supabase/supabase-js')['createClient'];

let createClientImpl: CreateClientFn | null = null;
let sdkLoadPromise: Promise<CreateClientFn | null> | null = null;
const clientCache = new Map<string, SupabaseClient>();

async function loadSupabaseSdk(): Promise<CreateClientFn | null> {
  if (createClientImpl) return createClientImpl;
  if (!getConfiguredCredentials()) return null;

  if (!sdkLoadPromise) {
    sdkLoadPromise = import('@supabase/supabase-js')
      .then((mod) => {
        createClientImpl = mod.createClient;
        return mod.createClient;
      })
      .catch((cause) => {
        console.warn('Supabase SDK could not be loaded; running local-only.', cause);
        return null;
      });
  }
  return sdkLoadPromise;
}

if (typeof window !== 'undefined' && getConfiguredCredentials()) {
  void loadSupabaseSdk();
}

export async function ensureSupabaseReady(): Promise<boolean> {
  const fn = await loadSupabaseSdk();
  return fn !== null;
}

export function getSupabaseClient(shareToken?: string | null): SupabaseClient | null {
  const tokenKey = shareToken?.trim() || '';
  if (clientCache.has(tokenKey)) {
    return clientCache.get(tokenKey)!;
  }

  const creds = getConfiguredCredentials();
  if (!creds) {
    return null;
  }

  if (!createClientImpl) {
    void loadSupabaseSdk();
    return null;
  }

  try {
    const client = createClientImpl(creds.url, creds.anonKey, {
      auth: {
        persistSession: !tokenKey,
        autoRefreshToken: !tokenKey,
      },
      global: tokenKey
        ? {
            headers: {
              'x-share-token': tokenKey,
            },
          }
        : undefined,
    });
    clientCache.set(tokenKey, client);
    return client;
  } catch (cause) {
    console.warn('Supabase client could not be created; running local-only.', cause);
    return null;
  }
}

export function isSupabaseConnected(): boolean {
  return getConfiguredCredentials() !== null && getSupabaseClient() !== null;
}

/** The authenticated user's id, or null when signed out or running local-only. */
export async function getAuthUid(): Promise<string | null> {
  await ensureSupabaseReady();
  const supabase = getSupabaseClient();
  if (!supabase) return null;
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) return null;
    return data.session?.user?.id ?? null;
  } catch {
    return null;
  }
}
