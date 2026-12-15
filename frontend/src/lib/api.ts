export const API_BASE = '';
export const REALTIME_BASE =
  process.env.NEXT_PUBLIC_REALTIME_URL || process.env.NEXT_PUBLIC_API_URL || '';

const TOKEN_KEY = 'wa_system_jwt';

export function getStoredToken(): string {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setStoredToken(token: string) {
  if (typeof window === 'undefined') return;
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export async function apiFetch<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(options.headers || {});

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (!isFormData && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers
  });

  if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/setup') {
    setStoredToken('');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('wa:unauthorized'));
    }
  }

  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text || 'Invalid server response' };
  }

  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }

  return data as T;
}

export async function uploadMediaAsset(file: File) {
  const { asset, uploadUrl, headers } = await apiFetch<{
    asset: { id: number; filename: string; mime_type: string; size_bytes: number };
    uploadUrl: string;
    headers: Record<string, string>;
  }>('/api/media/presign', {
    method: 'POST',
    body: JSON.stringify({
      filename: file.name,
      mimeType: file.type,
      sizeBytes: file.size
    })
  });

  const uploaded = await fetch(uploadUrl, {
    method: 'PUT',
    headers,
    body: file
  });
  if (!uploaded.ok) {
    throw new Error(`Secure media upload failed (${uploaded.status}).`);
  }

  await apiFetch('/api/media/complete', {
    method: 'POST',
    body: JSON.stringify({ assetId: asset.id })
  });
  return asset;
}

export async function downloadProtectedFile(path: string, filename: string) {
  const token = getStoredToken();
  const res = await fetch(`${API_BASE}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (!res.ok) {
    throw new Error('Failed to download file');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
