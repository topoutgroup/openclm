import type { Agreement } from './types.js';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export class OpenClmClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string | undefined,
    private readonly entityId: string | undefined = undefined,
    private readonly fetcher: Fetch = fetch,
  ) {}

  forEntity(entityId: string | undefined): OpenClmClient {
    return entityId ? new OpenClmClient(this.baseUrl, this.token, entityId, this.fetcher) : this;
  }

  async raw(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'openclm-mcp' };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (this.entityId) headers['x-bytecrunch-entity-id'] = this.entityId;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => ({})) as { message?: string; issues?: string[] };
      const detail = [failure.message ?? `OpenCLM returned ${response.status}.`, ...(failure.issues ?? [])].join(' ');
      throw new ApiError(response.status, detail);
    }
    return response;
  }

  async get<T>(path: string): Promise<T> { return await (await this.raw('GET', path)).json() as T; }
  async post<T>(path: string, body?: unknown): Promise<T> { return await (await this.raw('POST', path, body ?? {})).json() as T; }
  async put<T>(path: string, body: unknown): Promise<T> { return await (await this.raw('PUT', path, body)).json() as T; }
  async patch<T>(path: string, body: unknown): Promise<T> { return await (await this.raw('PATCH', path, body)).json() as T; }
  async delete<T>(path: string): Promise<T> { return await (await this.raw('DELETE', path)).json() as T; }

  agreement(id: string): Promise<Agreement> { return this.get<Agreement>(`/v1/agreements/${segment(id)}`); }
}

/** Ids come from the model, so they are never allowed to change which route is called. */
export function segment(value: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new ApiError(400, `"${value}" is not a valid id.`);
  return value;
}
