const TOKEN_STORAGE_KEY = 'cortexkerme_auth_token';

export function getStoredToken() {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export class ApiClientError extends Error {
  constructor(message, statusCode, code, details) {
    super(message);
    this.name = 'ApiClientError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export async function apiRequest(path, { method = 'GET', body, headers = {}, auth = true } = {}) {
  const token = auth ? getStoredToken() : null;
  const reqHeaders = {
    Accept: 'application/json',
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...headers,
  };

  let response;
  try {
    response = await fetch(path, {
      method,
      headers: reqHeaders,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (_networkErr) {
    throw new ApiClientError(
      'Sem conexão com o servidor. Verifique o sinal Wi-Fi / 4G e tente novamente.',
      0,
      'NETWORK_ERROR'
    );
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const errObj = data?.error || {};
    throw new ApiClientError(
      errObj.message || `Erro HTTP ${response.status}`,
      response.status,
      errObj.code || 'API_ERROR',
      errObj.details
    );
  }

  return data;
}

export async function downloadAuthenticatedFile(path, fallbackFilename = 'relatorio.csv') {
  const token = getStoredToken();
  const response = await fetch(path, {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    throw new ApiClientError(
      errData?.error?.message || 'Erro ao baixar arquivo.',
      response.status,
      errData?.error?.code || 'DOWNLOAD_ERROR'
    );
  }

  const blob = await response.blob();
  const disposition = response.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/);
  const filename = match?.[1] || fallbackFilename;

  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}
