import type { HttpInstance, HttpRequestOptions } from "@larksuiteoapi/node-sdk";
import { safeLarkTransportError } from "./lark-sdk-logger.js";

/** Per-client decorator. Never mutate the SDK's shared Axios instance or interceptors. */
export function createLarkSdkHttp(http: {
  request(options: HttpRequestOptions<unknown>): Promise<unknown>;
}): HttpInstance {
  function request<T = unknown, R = T, D = unknown>(options: HttpRequestOptions<D>): Promise<R> {
    // The SDK Axios response interceptor already unwraps response.data, unlike Axios's declared type.
    return http.request(options).catch((error: unknown) => {
      throw safeLarkTransportError(error);
    }) as Promise<R>;
  }
  return {
    request,
    get<T = unknown, R = T, D = unknown>(url: string, options?: HttpRequestOptions<D>): Promise<R> {
      return request<T, R, D>({ ...options, method: "GET", url });
    },
    delete<T = unknown, R = T, D = unknown>(
      url: string,
      options?: HttpRequestOptions<D>,
    ): Promise<R> {
      return request<T, R, D>({ ...options, method: "DELETE", url });
    },
    head<T = unknown, R = T, D = unknown>(
      url: string,
      options?: HttpRequestOptions<D>,
    ): Promise<R> {
      return request<T, R, D>({ ...options, method: "HEAD", url });
    },
    options<T = unknown, R = T, D = unknown>(
      url: string,
      options?: HttpRequestOptions<D>,
    ): Promise<R> {
      return request<T, R, D>({ ...options, method: "OPTIONS", url });
    },
    post<T = unknown, R = T, D = unknown>(
      url: string,
      data?: D,
      options?: HttpRequestOptions<D>,
    ): Promise<R> {
      return request<T, R, D>({ ...options, method: "POST", url, data });
    },
    put<T = unknown, R = T, D = unknown>(
      url: string,
      data?: D,
      options?: HttpRequestOptions<D>,
    ): Promise<R> {
      return request<T, R, D>({ ...options, method: "PUT", url, data });
    },
    patch<T = unknown, R = T, D = unknown>(
      url: string,
      data?: D,
      options?: HttpRequestOptions<D>,
    ): Promise<R> {
      return request<T, R, D>({ ...options, method: "PATCH", url, data });
    },
  };
}
