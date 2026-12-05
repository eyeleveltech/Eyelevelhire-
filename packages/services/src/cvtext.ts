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
