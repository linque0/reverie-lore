/** 只识别插件写入的完整后缀。正文里现有的 <br>、普通 <small> 仍属正文。 */
const NOTE_OPEN = '<br><small data-rl-note>'
const NOTE_CLOSE = '</small>'
// 空标题、引用、裸文本直接写空行会改变 Markdown 树，使用不可见的 HTML 注释占位。
const EMPTY_BODY = '<!--rl:empty-->'

export function encodeNodeBody(markdown: string, annotation?: string, listItem = false): string {
  const body = markdown || (listItem ? '' : EMPTY_BODY)
  if (!annotation) return body
  const escaped = annotation.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\r\n?|\n/g, '<br>')
  return body + NOTE_OPEN + escaped + NOTE_CLOSE
}

export function decodeNodeBody(body: string): { markdown: string; annotation?: string } {
  const start = body.endsWith(NOTE_CLOSE) ? body.lastIndexOf(NOTE_OPEN) : -1
  if (start !== -1) {
    const encoded = body.slice(start + NOTE_OPEN.length, -NOTE_CLOSE.length)
    if (!/[<>]/.test(encoded.replace(/<br>/g, ''))) {
      const markdown = body.slice(0, start)
      const annotation = encoded.replace(/<br>/g, '\n')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
      return { markdown: markdown === EMPTY_BODY ? '' : markdown, annotation }
    }
  }
  return { markdown: body === EMPTY_BODY ? '' : body }
}
