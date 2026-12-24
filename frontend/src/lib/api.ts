export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

interface Options {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
}

async function send(path: string, { method = 'GET', body }: Options) {
  try {
    return await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach FlowPilot. Check your connection and try again.');
  }
}

async function toError(response: Response) {
  const payload = await response.json().catch(() => null);
  const error = payload?.error;
  return new ApiError(
    response.status,
    error?.code ?? 'UNKNOWN',
    error?.message ?? 'The server is not responding properly. Please try again in a moment.',
    error?.details,
  );
}

// Refresh tokens work once, so parallel requests must share a single refresh.
let refreshing: Promise<Response> | null = null;
const refresh = () =>
  (refreshing ??= send('/auth/refresh', { method: 'POST' }).finally(() => {
    refreshing = null;
  }));

/** Calls the API; renews an expired access token once and retries. */
export async function api<T = void>(path: string, options: Options = {}): Promise<T> {
  let response = await send(path, options);
  if (response.status === 401 && !path.startsWith('/auth/login')) {
    const renewed = await refresh();
    if (renewed.ok) {
      response = await send(path, options);
    } else if (renewed.status === 401 || renewed.status === 403) {
      const here = window.location.pathname + window.location.search;
      window.location.assign(`/login?next=${encodeURIComponent(here)}`);
      throw new ApiError(401, 'UNAUTHORIZED', 'Your session has ended. Please log in again.');
    } else {
      throw await toError(renewed);
    }
  }
  if (!response.ok) throw await toError(response);
  return (response.status === 204 ? undefined : await response.json()) as T;
}
