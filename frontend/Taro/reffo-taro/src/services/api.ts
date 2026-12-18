import * as requestTransport from '@/utils/httpTransport';
import {RequestError} from '@/utils/httpTransport';
import {createTraceId} from '@/utils/trace-id';
import type {RequestConfig as TransportRequestConfig, Response} from '@/utils/httpTransport';
import {retry, type RetryOptions} from '@/utils/retry';
import {redactSensitiveData} from '@/utils/redact';
import {getClientErrorMessage} from '@/utils/client-error';

type RequestConfig = TransportRequestConfig & {omitAuthToken?: boolean; retry?: RetryOptions | false};

/**
 * API 响应格式
 *
 * 后端统一的响应格式
 */
export interface ApiResponse<T> {
  /** 是否成功 */
  success: boolean;
  /** 响应数据 */
  data?: T;
  /** 错误信息 */
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
  /** 可选的消息 */
  message?: string;
}

/**
 * API 配置接口
 */
export interface ApiConfig {
  /** API 基础 URL */
  baseURL: string;
  /** 请求超时时间（毫秒） */
  timeout?: number;
  /** 是否启用日志 */
  enableLog?: boolean;
  /** 重试配置 */
  retry?: RetryOptions | false;
}

type ReffoEnv = 'local' | 'nonprod' | 'prod';

export {redactSensitiveData};

function getApiErrorPayload(data: unknown) {
  if (!data || typeof data !== 'object' || !('success' in data)) return null
  const payload = data as {success?: unknown; error?: {code?: unknown; message?: unknown; details?: unknown}}
  if (payload.success !== false || !payload.error) return null
  return {
    code: typeof payload.error.code === 'string' ? payload.error.code : 'API_ERROR',
    message: typeof payload.error.message === 'string' ? payload.error.message : '请求失败',
    details: payload.error.details,
  }
}

/**
 * API 客户端基类
 *
 * 提供统一的 API 调用接口，封装请求/响应处理逻辑
 *
 * **特性：**
 * - 统一的 baseURL 配置
 * - 自动添加通用请求头
 * - 统一的响应格式处理
 * - 统一的错误处理
 * - 请求/响应日志记录
 * - 支持认证 token
 *
 * **Validates: Requirements 7.1**
 *
 * @example
 * ```typescript
 * // 创建 API 客户端实例
 * const apiClient = new ApiClient({
 *   baseURL: 'http://localhost:3000/api/v1',
 *   timeout: 30000
 * })
 *
 * // 发起 GET 请求
 * const data = await apiClient.get('/mvp/health')
 *
 * // 发起 POST 请求
 * const result = await apiClient.post('/mvp/analyze', {
 *   resume_markdown: '# 张三\n...'
 * })
 * ```
 */
export class ApiClient {
  /** 请求适配器 */
  private adapter: requestTransport.RequestAdapter;

  /** API 基础 URL */
  private baseURL: string;

  /** 请求超时时间 */
  private timeout: number;

  /** 是否启用日志 */
  private enableLog: boolean;

  /** 重试配置 */
  private retryConfig: RetryOptions | false;

  /** 认证 token */
  private authToken: string | null = null;
  private authEpoch = 0;

  /**
   * 创建 API 客户端实例
   *
   * @param config API 配置
   */
  constructor(config: ApiConfig) {
    this.baseURL = config.baseURL;
    this.timeout = config.timeout || 30000;
    this.enableLog = config.enableLog !== false;

    // 配置重试机制
    // 默认启用重试，使用标准配置
    if (config.retry === false) {
      this.retryConfig = false;
    } else {
      this.retryConfig = {
        maxRetries: 3,
        delay: 1000,
        backoff: 'exponential',
        ...config.retry,
      };
    }

    // 创建请求适配器
    this.adapter = new requestTransport.TaroRequestAdapter();
    this.adapter.setDefaultTimeout(this.timeout);
  }

  private buildRequestConfig(config: RequestConfig): TransportRequestConfig {
    const {omitAuthToken, ...transportConfig} = config
    const url = config.url.startsWith('http') ? config.url : `${this.baseURL}${config.url}`
    const header: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Request-Id': createTraceId(),
      ...config.header,
    }
    if (omitAuthToken) {
      Object.keys(header).forEach(key => { if (key.toLowerCase() === 'authorization') delete header[key] })
    } else if (this.authToken) {
      header.Authorization = `Bearer ${this.authToken}`
    }
    return {...transportConfig, url, header}
  }

  private async send<T>(config: RequestConfig, unwrap = true): Promise<T | Response<T>> {
    const requestConfig = this.buildRequestConfig(config)
    if (this.enableLog) {
      console.log('[API Request]', {
        method: requestConfig.method || 'GET',
        url: requestConfig.url,
        data: redactSensitiveData(requestConfig.data),
        timestamp: new Date().toISOString(),
      })
    }

    try {
      const response = await this.adapter.request<ApiResponse<T> | T>(requestConfig)
      if (this.enableLog) {
        console.log('[API Response]', {
          url: requestConfig.url,
          statusCode: response.statusCode,
          success: response.success,
          timestamp: new Date().toISOString(),
        })
      }
      const apiError = getApiErrorPayload(response.data)
      if (apiError) {
        throw new RequestError(
          getClientErrorMessage(apiError.code, response.statusCode, apiError.message),
          apiError.code,
          response.statusCode,
          apiError.details,
        )
      }
      return unwrap ? (response.data as ApiResponse<T>).data as T : response as Response<T>
    } catch (error) {
      let requestError = error
      if (error instanceof RequestError && error.code === 'HTTP_ERROR') {
        const apiError = getApiErrorPayload(error.response)
        if (apiError) {
          requestError = new RequestError(
            getClientErrorMessage(apiError.code, error.statusCode, apiError.message),
            apiError.code,
            error.statusCode,
            apiError.details,
          )
        }
      }
      if (this.enableLog && requestError instanceof RequestError) {
        console.error('[API Error]', {
          code: requestError.code,
          statusCode: requestError.statusCode,
          traceId: requestConfig.header?.['X-Request-Id'],
          timestamp: new Date().toISOString(),
        })
      }
      throw requestError
    }
  }

  /**
   * 设置认证 token
   *
   * @param token 认证 token
   *
   * @example
   * ```typescript
   * apiClient.setAuthToken('your-token-here')
   * ```
   */
  setAuthToken(token: string | null): void {
    if (this.authToken !== token) this.authEpoch += 1;
    this.authToken = token;
  }

  /**
   * 获取认证 token
   *
   * @returns 当前的认证 token
   */
  getAuthToken(): string | null {
    return this.authToken;
  }

  getBaseURL(): string {
    return this.baseURL;
  }

  /**
   * 执行带重试的请求
   *
   * 如果启用了重试配置，自动对请求进行重试
   *
   * @param requestFn 请求函数
   * @returns Promise<T> 请求结果
   */
  private async executeWithRetry<T>(requestFn: () => Promise<T>, omitAuthToken = false, requestRetry?: RetryOptions | false): Promise<T> {
    const authEpoch = this.authEpoch;
    const sendForPrincipal = () => {
      if (!omitAuthToken && authEpoch !== this.authEpoch) throw new RequestError('登录会话已切换，请重试', 'SESSION_CHANGED');
      return requestFn();
    };
    const effectiveRetry = requestRetry === undefined ? this.retryConfig : requestRetry;
    if (effectiveRetry === false) return sendForPrincipal();
    return retry(sendForPrincipal, effectiveRetry);
  }

  /**
   * 发起 GET 请求
   *
   * @param url 请求路径（相对于 baseURL）
   * @param config 额外配置
   * @returns Promise<T> 响应数据
   * @throws {RequestError} 当请求失败时抛出错误
   *
   * @example
   * ```typescript
   * const data = await apiClient.get('/mvp/health')
   * ```
   */
  async get<T = unknown>(
    url: string,
    config?: Omit<RequestConfig, 'url' | 'method'>,
  ): Promise<T> {
    return this.executeWithRetry(() => this.send<T>({...config, url, method: 'GET'} as RequestConfig) as Promise<T>, config?.omitAuthToken);
  }

  /**
   * 发起 POST 请求
   *
   * @param url 请求路径（相对于 baseURL）
   * @param data 请求数据
   * @param config 额外配置
   * @returns Promise<T> 响应数据
   * @throws {RequestError} 当请求失败时抛出错误
   *
   * @example
   * ```typescript
   * const result = await apiClient.post('/mvp/analyze', {
   *   resume_markdown: '# 张三\n...'
   * })
   * ```
   */
  async post<T = unknown>(
    url: string,
    data?: unknown,
    config?: Omit<RequestConfig, 'url' | 'method' | 'data'> & {omitAuthToken?: boolean},
  ): Promise<T> {
    return this.executeWithRetry(() => this.send<T>({...config, url, method: 'POST', data} as RequestConfig) as Promise<T>, config?.omitAuthToken, config?.retry);
  }

  /**
   * 发起 PUT 请求
   *
   * @param url 请求路径（相对于 baseURL）
   * @param data 请求数据
   * @param config 额外配置
   * @returns Promise<T> 响应数据
   * @throws {RequestError} 当请求失败时抛出错误
   *
   * @example
   * ```typescript
   * const result = await apiClient.put('/users/1', {
   *   name: '李四'
   * })
   * ```
   */
  async put<T = unknown>(
    url: string,
    data?: unknown,
    config?: Omit<RequestConfig, 'url' | 'method' | 'data'>,
  ): Promise<T> {
    return this.executeWithRetry(() => this.send<T>({...config, url, method: 'PUT', data} as RequestConfig) as Promise<T>, config?.omitAuthToken);
  }

  /**
   * 发起 DELETE 请求
   *
   * @param url 请求路径（相对于 baseURL）
   * @param config 额外配置
   * @returns Promise<T> 响应数据
   * @throws {RequestError} 当请求失败时抛出错误
   *
   * @example
   * ```typescript
   * await apiClient.delete('/users/1')
   * ```
   */
  async delete<T = unknown>(
    url: string,
    config?: Omit<RequestConfig, 'url' | 'method'>,
  ): Promise<T> {
    return this.executeWithRetry(() => this.send<T>({...config, url, method: 'DELETE'} as RequestConfig) as Promise<T>, config?.omitAuthToken);
  }

  /**
   * 发起原始请求（不处理响应格式）
   *
   * 用于特殊场景，直接返回原始响应
   *
   * @param config 请求配置
   * @returns Promise<Response<T>> 原始响应
   *
   * @example
   * ```typescript
   * const response = await apiClient.request({
   *   url: '/custom-endpoint',
   *   method: 'POST',
   *   data: { key: 'value' }
   * })
   * ```
   */
  async request<T = unknown>(config: RequestConfig): Promise<Response<T>> {
    return this.send<T>(config, false) as Promise<Response<T>>;
  }
}

/**
 * 获取 API 基础 URL
 *
 * 根据环境变量或默认配置返回 API 基础 URL
 *
 * @returns API 基础 URL
 */
function getConfiguredApiBaseURL(): string | undefined {
  return process.env.API_BASE_URL?.trim() || undefined;
}

export function hasConfiguredApiBaseURL(): boolean {
  return Boolean(getConfiguredApiBaseURL());
}

function isLocalPreviewHost(hostname: string): boolean {
  return hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0' ||
    hostname === '[::1]' ||
    hostname === '::1';
}

function isLanHostname(hostname: string): boolean {
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname);
}

function getLocalPreviewApiBaseURL(): string | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }

  const hostname = window.location.hostname;

  // 本机访问预览服务：直连本机后端。
  if (isLocalPreviewHost(hostname)) {
    return 'http://127.0.0.1:3000/api/v1';
  }

  // 手机真机通过局域网 IP 访问 dev/预览服务：必须走同源 /api 代理，
  // 不能打手机本机的 127.0.0.1。
  if (isLanHostname(hostname)) {
    return '/api/v1';
  }

  return undefined;
}

function getH5DevServerApiBaseURL(): string | undefined {
  if (typeof window === 'undefined' || process.env.NODE_ENV !== 'development') {
    return undefined;
  }

  return '/api/v1';
}

export function getReffoEnv(): ReffoEnv {
  const env = process.env.REFFO_ENV?.trim().toLowerCase();

  if (env === 'nonprod' || env === 'prod') {
    return env;
  }

  const configuredBaseURL = getConfiguredApiBaseURL()?.toLowerCase();
  if (configuredBaseURL?.includes('api-nonprod.reffo.app')) {
    return 'nonprod';
  }

  if (configuredBaseURL?.includes('api.reffo.app')) {
    return 'prod';
  }

  return 'local';
}

export function isLocalApiEnvironment(): boolean {
  return getReffoEnv() === 'local';
}

function getApiBaseURLByReffoEnv(reffoEnv: ReffoEnv): string {
  if (reffoEnv === 'nonprod') {
    return 'https://reffo-api-nonprod.onrender.com/api/v1';
  }

  if (reffoEnv === 'prod') {
    return 'https://api.reffo.app/api/v1';
  }

  return 'http://127.0.0.1:3000/api/v1';
}

function getApiBaseURL(): string {
  // 优先使用环境变量
  const configuredBaseURL = getConfiguredApiBaseURL();
  if (configuredBaseURL) {
    return configuredBaseURL;
  }

  const reffoEnv = getReffoEnv();

  // H5 dev server 通过 config/dev.ts 的 proxy 转发，保持浏览器请求同源，避免 CORS。
  const h5DevServerBaseURL = getH5DevServerApiBaseURL();
  if (h5DevServerBaseURL) {
    return h5DevServerBaseURL;
  }

  // 本地预览生产构建时，避免误打不可用的线上 API 域名
  const localPreviewBaseURL = reffoEnv === 'local' ? getLocalPreviewApiBaseURL() : undefined;
  if (localPreviewBaseURL) {
    return localPreviewBaseURL;
  }

  return getApiBaseURLByReffoEnv(reffoEnv);
}

/**
 * 默认 API 客户端实例
 *
 * 提供一个全局单例，方便在应用中直接使用
 *
 * @example
 * ```typescript
 * import { apiClient } from '@/services/api'
 *
 * // 直接使用
 * const data = await apiClient.get('/mvp/health')
 * ```
 */
export const apiClient = new ApiClient({
  baseURL: getApiBaseURL(),
  timeout: 30000,
  enableLog: process.env.NODE_ENV === 'development',
});
