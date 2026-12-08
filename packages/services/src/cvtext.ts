// Text out of an attached CV (PDF, Word .docx, or plain text), as lib/extract.js did. First 6 PDF pages only.
export const READABLE_CV = /\.(pdf|docx|txt)$/i;

export async function cvText(filename: string, data: Buffer): Promise<string> {
  const fn = filename.toLowerCase();
  try {
    if (fn.endsWith('.pdf')) {
      // the package's index file runs a self-test on import; the inner module does not
      const { default: pdf } = (await import('pdf-parse/lib/pdf-parse.js')) as { default: (b: Buffer, o?: { max?: number }) => Promise<{ text?: string }> };
      return String((await pdf(data, { max: 6 })).text ?? '');
    }
    if (fn.endsWith('.docx')) {
      const mammoth = (await import('mammoth')).default;
      return String((await mammoth.extractRawText({ buffer: data })).value ?? '');
    }
    if (fn.endsWith('.txt')) return data.toString('utf8');
    return '';
  } catch (e) {
    return `[could not read ${filename}: ${String((e as Error).message).slice(0, 80)}]`;
  }
}

/** What a CV file can be shown as in the browser, by its name: the type the sender claimed is not trusted. */
export function previewKind(filename: string): 'pdf' | 'docx' | 'text' | 'image' | null {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx') return 'docx';
  if (ext === 'txt') return 'text';
  if (ext === 'png' || ext === 'jpg' || ext === 'jpeg') return 'image';
  return null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A Word .docx as one readable HTML page, to show in a sandboxed frame. Images stay inside as data: URLs. */
export async function docxPreviewHtml(filename: string, data: Buffer): Promise<string> {
  let body: string;
  try {
    const mammoth = (await import('mammoth')).default;
    body = String((await mammoth.convertToHtml({ buffer: data }, { styleMap: ["p[style-name='Title'] => h1.title:fresh", "p[style-name='Subtitle'] => p.subtitle:fresh"] })).value ?? '');
    if (!body.trim()) body = '<p class="none">This document has no text to show. Download it to open it in Word.</p>';
  } catch {
    body = '<p class="none">This Word file could not be read for a preview. Download it to open it in Word.</p>';
  }
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(filename)}</title><style>
html{background:#f5f8f6}body{margin:24px auto;max-width:760px;background:#fff;border:1px solid #e2e8e4;border-radius:8px;padding:48px 56px;
font:14px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1e4034;overflow-wrap:anywhere}
h1,h2,h3,h4{color:#163027;line-height:1.3;margin:1.2em 0 .4em}h1{font-size:22px}h2{font-size:18px}h3{font-size:15px}
p{margin:0 0 .6em}ul,ol{padding-left:22px;margin:0 0 .8em}table{border-collapse:collapse;margin:0 0 1em;max-width:100%}
td,th{border:1px solid #e2e8e4;padding:4px 8px;vertical-align:top}img{max-width:100%;height:auto}a{color:#163027}
.title{font-size:28px;margin-top:0}.subtitle{color:#6f8279}.none{color:#6f8279;text-align:center;margin:40px 0}@media (max-width:640px){body{margin:0;border:0;border-radius:0;padding:20px}}
</style></head><body>${body}</body></html>`;
}
