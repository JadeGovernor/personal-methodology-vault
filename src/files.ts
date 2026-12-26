import { importPdfStatic, openPdfStatic } from './staticApi'
import type { Attachment } from './types'

const staticApp = import.meta.env.VITE_STATIC_APP === 'true'

export async function importPdfFile(file: File): Promise<Attachment> {
  if (staticApp) return importPdfStatic(file)
  const response = await fetch('/api/files/import', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/pdf',
      'X-File-Name': encodeURIComponent(file.name),
    },
    body: file,
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(data.error || `PDF 导入失败（${response.status}）`)
  }
  return data.attachment as Attachment
}

export async function openAttachment(attachment: Attachment) {
  if (staticApp) return openPdfStatic(attachment.id)
  window.open(attachment.downloadUrl || `/api/files/${attachment.id}`, '_blank', 'noopener')
}
