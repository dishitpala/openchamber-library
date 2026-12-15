import { connectHost, HostRequestError } from '@openchamber/sdk';

export const host = connectHost();

// ================================================================== service calls

export class ServiceError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

export async function svc<T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, query?: Record<string, string>): Promise<T> {
  const res = await host.serviceRequest({ method, path, ...(query ? { query } : {}), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  let data: any = null;
  try {
    data = res.body ? JSON.parse(res.body) : null;
  } catch {
    data = null;
  }
  if (res.status >= 400) throw new ServiceError(res.status, data?.error ?? `Service error ${res.status}`, data?.code);
  return data as T;
}

export async function svcBytes(path: string, query?: Record<string, string>): Promise<Uint8Array> {
  const res = await host.serviceRequest({ method: 'GET', path, ...(query ? { query } : {}), responseType: 'bytes' });
  if (res.status >= 400) {
    let message = `Service error ${res.status}`;
    try {
      message = JSON.parse(new TextDecoder().decode(res.bytes)).error ?? message;
    } catch {}
    throw new ServiceError(res.status, message);
  }
  return res.bytes;
}

export async function svcPutBytes(path: string, bytes: Uint8Array, query?: Record<string, string>) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const res = await host.serviceRequest({ method: 'PUT', path, ...(query ? { query } : {}), bytes: copy });
  if (res.status >= 400) throw new ServiceError(res.status, `Could not save (${res.status})`);
}

export function errText(e: unknown) {
  if (e instanceof HostRequestError) {
    if (e.code === 'HOST_TIMEOUT') return 'This is taking longer than expected. It may still finish; the page refreshes when it does.';
    if (e.code === 'NOT_GRANTED' || e.code === 'NO_SERVICE') return 'The Library service is not allowed to run. Approve it in Settings → Extensions → Library.';
    if (e.code === 'DISCONNECTED' || e.code === 'HOST_UNAVAILABLE') return 'Lost the connection to OpenChamber. Try again in a moment.';
    return e.message;
  }
  if (e instanceof ServiceError && e.status === 429) return 'The agent message limit was reached (60 messages an hour for extensions). Try again later, or continue in OpenChamber.';
  return e instanceof Error ? e.message : String(e);
}
export const toastError = (e: unknown) => void host.toast({ kind: 'error', message: errText(e).slice(0, 480) });
export const toastOk = (message: string) => void host.toast({ kind: 'success', message });

