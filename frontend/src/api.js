const API_BASE = import.meta.env.VITE_API_BASE || '';

export function getToken() {
  return localStorage.getItem('twiggy_token');
}

export function setToken(token) {
  if (token) {
    localStorage.setItem('twiggy_token', token);
  } else {
    localStorage.removeItem('twiggy_token');
  }
}

async function apiFetch(path, options = {}) {
  const token = getToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const resp = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  if (!resp.ok) {
    let msg = `Request failed (${resp.status})`;
    try {
      const body = await resp.json();
      if (typeof body.detail === 'string') {
        msg = body.detail;
      } else if (body.detail && body.detail.message) {
        msg = body.detail.message;
      } else if (body.message) {
        msg = body.message;
      }
    } catch {
      // ignore parse failure
    }
    throw new Error(msg);
  }

  return resp.json();
}

export const api = {
  signup: (payload) =>
    apiFetch('/api/auth/signup', { method: 'POST', body: JSON.stringify(payload) }),
  login: (email, password) =>
    apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  me: () => apiFetch('/api/auth/me'),
  getProviders: () => apiFetch('/api/providers'),
  startProviderOAuth: (provider) => apiFetch(`/api/oauth/${provider}/start`),
  getProviderStatus: (provider) => apiFetch(`/api/oauth/${provider}/status`),
  disconnectProvider: (provider) => apiFetch(`/api/oauth/${provider}/disconnect`, { method: 'POST' }),
  updateProfile: (payload) =>
    apiFetch('/api/auth/profile', { method: 'PUT', body: JSON.stringify(payload) }),

  getCart: () => apiFetch('/api/cart'),
  updateCartQty: (dishId, quantity) =>
    apiFetch(`/api/cart/${dishId}`, { method: 'PATCH', body: JSON.stringify({ quantity }) }),
  clearCart: () => apiFetch('/api/cart', { method: 'DELETE' }),

  previewOrder: () => apiFetch('/api/orders/preview', { method: 'POST', body: JSON.stringify({}) }),
  placeOrder: (confirmationId, highValueConfirmed = false) =>
    apiFetch('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        confirmation_id: confirmationId,
        high_value_confirmed: highValueConfirmed,
      }),
    }),
  listOrders: () => apiFetch('/api/orders'),
  cancelOrder: (orderId, reason = 'Cancelled by user') =>
    apiFetch(`/api/orders/${orderId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  async streamChat(payload, onEvent) {
    const token = getToken();
    const resp = await fetch(`${API_BASE}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
    });

    if (!resp.ok || !resp.body) {
      throw new Error(`Chat stream failed (${resp.status})`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';
      for (const block of blocks) {
        let eventName = 'message';
        let dataStr = '';
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
        }
        if (dataStr) {
          try {
            onEvent(eventName, JSON.parse(dataStr));
          } catch {
            // ignore partial JSON
          }
        }
      }
    }
  },
};
