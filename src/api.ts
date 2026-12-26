import { StaticHttpError, staticRequest } from './staticApi'

export class ApiError extends Error {
  status: number
  data: unknown

  constructor(message: string, status: number, data: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.data = data
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  if (import.meta.env.VITE_STATIC_APP === 'true') {
    try {
      return await staticRequest<T>(path, init)
    } catch (error) {
      if (error instanceof StaticHttpError) {
        throw new ApiError(error.message, error.status, error.data)
      }
      throw new ApiError(
        error instanceof Error ? error.message : '请求失败',
        500,
        {},
      )
    }
  }
  const response = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...init?.headers,
    },
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message =
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: unknown }).error)
        : `请求失败（${response.status}）`
    throw new ApiError(message, response.status, data)
  }
  return data as T
}
