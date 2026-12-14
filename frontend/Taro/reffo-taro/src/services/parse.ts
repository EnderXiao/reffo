import Taro from '@tarojs/taro'
import * as FileSystem from 'expo-file-system'
import {apiClient} from './api'
import {getGenerationGuestToken, getGenerationTaskSessionKey, type GenerationTaskPrincipal} from './backgroundGeneration'
import {getPublicRuntimeConfig} from './runtime-config'
import {ensureGuestGenerationSession} from './guestGenerationSession'
import {authApi, type AuthSession} from './auth'
import {getSupabasePublicConfig} from './runtime-config'
import type {BrowserPickedFile} from '@/utils/web-file'
import {track} from '@/utils/analytics'

export interface OcrUsage {
  inputTokens?: number
  outputTokens?: number
  costCny?: number
  latencyMs?: number
}

export interface ParsedJobDescriptionResult {
  companyName: string
  positionName: string
  location?: string
  jdText: string
  responsibilities: string[]
  requirements: string[]
}

export interface ParsedDocumentResult {
  provider: 'glm-ocr'
  fileName: string
  fileType: 'pdf' | 'image'
  rawText: string
  markdown?: string
  structured?: ParsedJobDescriptionResult
  usage?: OcrUsage
  warnings: string[]
  run_id?: string
  parse_id?: string
}

export function documentParseId(result: Pick<ParsedDocumentResult, 'parse_id' | 'run_id'>): string | undefined {
  const value = result.parse_id ?? result.run_id
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value) ? value : undefined
}

async function ensureParsePrincipal() {
  const session = await authApi.restoreSession()
  if (session) return session
  const config = await getPublicRuntimeConfig().catch(() => null)
  if (config?.appEnv !== 'local' && config?.authRequired !== false) {
    await ensureGuestGenerationSession()
  }
  return null
}

function assertParsePrincipal(principal: GenerationTaskPrincipal, expectedKey: string) {
  if (getGenerationTaskSessionKey(principal) !== expectedKey) throw new Error('解析会话已切换，请重试')
}

interface ParseFilePayload {
  file_name: string
  mime_type: string
  content_base64?: string
  bucket?: string
  storage_path?: string
  size_bytes?: number
  landing?: boolean
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()

    reader.onload = () => {
      const result = reader.result
      if (typeof result !== 'string') {
        reject(new Error('文件读取失败'))
        return
      }

      resolve(result.replace(/^data:[^;]+;base64,/, ''))
    }

    reader.onerror = () => reject(new Error('文件读取失败'))
    reader.readAsDataURL(file)
  })
}

function readPathWithTaroFileSystem(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const fileManager = Taro.getFileSystemManager?.()

    if (!fileManager?.readFile) {
      reject(new Error('当前环境暂不支持读取该文件'))
      return
    }

    fileManager.readFile({
      filePath: path,
      encoding: 'base64',
      success: result => resolve(String(result.data ?? '')),
      fail: reject,
    })
  })
}

async function readPickedFileAsBase64(file: BrowserPickedFile) {
  if (file.file) {
    return readFileAsBase64(file.file)
  }

  try {
    return await readPathWithTaroFileSystem(file.path)
  } catch (error) {
    if (typeof FileSystem.readAsStringAsync === 'function') {
      return FileSystem.readAsStringAsync(file.path, {
        encoding: 'base64' as never,
      })
    }

    throw error
  }
}

function sanitizeStorageFileName(fileName: string) {
  return fileName
    .trim()
    .replace(/[^\w.\-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'upload'
}

function base64ToBlob(base64: string, mimeType: string) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }

  return new Blob([bytes], {type: mimeType})
}

async function uploadToSupabaseStorage(input: {
  file: BrowserPickedFile
  base64: string
  mimeType: string
  purpose: 'resume' | 'jobDescription'
  session: AuthSession
}) {
  let config

  try {
    config = await getSupabasePublicConfig()
  } catch (error) {
    return null
  }

  const safeName = sanitizeStorageFileName(input.file.name)
  const storagePath = `${input.session.user.id}/${input.purpose}/${Date.now()}-${safeName}`
  const response = await fetch(
    `${config.url}/storage/v1/object/${config.storageBucket}/${storagePath}`,
    {
      method: 'POST',
      headers: {
        apikey: config.publishableKey,
        Authorization: `Bearer ${input.session.accessToken}`,
        'Content-Type': input.mimeType,
        'x-upsert': 'false',
      },
      body: base64ToBlob(input.base64, input.mimeType),
    },
  )

  if (!response.ok) {
    throw new Error('上传文件失败')
  }

  return {
    bucket: config.storageBucket,
    storage_path: storagePath,
    size_bytes: Math.ceil(input.base64.length * 0.75),
  }
}

function getMimeType(file: BrowserPickedFile, fallbackMimeType: string) {
  return file.file?.type || fallbackMimeType
}

async function buildPayload(
  file: BrowserPickedFile,
  fallbackMimeType: string,
  purpose: 'resume' | 'jobDescription',
  session: AuthSession | null,
  assertActive: () => void,
): Promise<ParseFilePayload> {
  const mimeType = getMimeType(file, fallbackMimeType)
  const contentBase64 = await readPickedFileAsBase64(file)
  assertActive()
  const storageFile = session
    ? await uploadToSupabaseStorage({
      file,
      base64: contentBase64,
      mimeType,
      purpose,
      session,
    })
    : null

  if (storageFile) {
    return {
      file_name: file.name,
      mime_type: mimeType,
      ...storageFile,
    }
  }

  return {
    file_name: file.name,
    mime_type: mimeType,
    content_base64: contentBase64,
  }
}

export class ParseApi {
  async parseResumeFile(file: BrowserPickedFile, options: {landing?: boolean} = {}): Promise<ParsedDocumentResult> {
    try {
      const session = await ensureParsePrincipal()
      const guestToken = session ? null : getGenerationGuestToken()
      const principal: GenerationTaskPrincipal = guestToken ? 'guest' : 'user'
      const principalKey = getGenerationTaskSessionKey(principal)
      const payload = await buildPayload(file, 'application/pdf', 'resume', session, () => assertParsePrincipal(principal, principalKey))
      assertParsePrincipal(principal, principalKey)
      if (options.landing) payload.landing = true
      const result = await apiClient.post<ParsedDocumentResult>('/parse/resume-file', payload, {
        timeout: 180000,
        ...(guestToken ? {header: {'X-Reffo-Guest-Token': guestToken}, omitAuthToken: true} : {}),
      })
      assertParsePrincipal(principal, principalKey)
      track('resume_parse_success', {parse_id: documentParseId(result), file_type: result.fileType})
      return result
    } catch (error) {
      track('resume_parse_failed', {error: error instanceof Error ? error.message : String(error)})
      throw error
    }
  }

  async parseJobDescriptionImage(file: BrowserPickedFile): Promise<ParsedDocumentResult> {
    try {
      const session = await ensureParsePrincipal()
      const guestToken = session ? null : getGenerationGuestToken()
      const principal: GenerationTaskPrincipal = guestToken ? 'guest' : 'user'
      const principalKey = getGenerationTaskSessionKey(principal)
      const payload = await buildPayload(file, 'image/png', 'jobDescription', session, () => assertParsePrincipal(principal, principalKey))
      assertParsePrincipal(principal, principalKey)
      const result = await apiClient.post<ParsedDocumentResult>('/parse/jd-image', payload, {
        timeout: 60000,
        ...(guestToken ? {header: {'X-Reffo-Guest-Token': guestToken}, omitAuthToken: true} : {}),
      })
      assertParsePrincipal(principal, principalKey)
      track('jd_parse_success', {parse_id: documentParseId(result)})
      return result
    } catch (error) {
      track('jd_parse_failed', {error: error instanceof Error ? error.message : String(error)})
      throw error
    }
  }
}

export const parseApi = new ParseApi()
