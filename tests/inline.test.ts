/**
 * 行内 Markdown → HTML / 纯文本 / 清洗 / DOM↔Markdown 往返测试（owner: markdown）。
 */

import { describe, expect, it } from 'vitest'
import {
  escapeHtml,
  extractEmbedTargets,
  extractImageRefs,
  htmlToMarkdownInline,
  inlineMarkdownToText,
  isSafeExternalUrl,
  isSafeImageUrl,
  isSafeResourceUrl,
  markdownInlineToHtml,
  normalizeInlineMarkdown,
  parseInlineImage,
  plainTextFromMarkdown,
  renderInlineMarkdown,
  sanitizeInlineHtml,
  sanitizeLoreHtml,
} from '../src/core/inline-markdown'
import { extractBlockId } from '../src/core/block-id'

/* ============================================================================
 * 一、基础工具：转义 / URL 安全 / 图片解析
 * ========================================================================== */

describe('escapeHtml 与 URL 安全判定', () => {
  it('escapeHtml 转义 & < > " \'', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
    expect(escapeHtml('')).toBe('')
  })

  it('isSafeExternalUrl：仅 http(s) 且 hostname 非 file', () => {
    expect(isSafeExternalUrl('https://example.com/a?b=1&c=2')).toBe(true)
    expect(isSafeExternalUrl('http://example.com')).toBe(true)
    expect(isSafeExternalUrl('HTTP://EXAMPLE.COM/path')).toBe(true)
    expect(isSafeExternalUrl('https://file.example.com/x')).toBe(true)
    expect(isSafeExternalUrl('http://file/3bd6d6a6-978a-46db-a3b1-8f2cc2a81256.md')).toBe(false)
    expect(isSafeExternalUrl('https://file:8080/x')).toBe(false)
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeExternalUrl('JaVaScRiPt:alert(1)')).toBe(false)
    expect(isSafeExternalUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
    expect(isSafeExternalUrl('vbscript:msgbox(1)')).toBe(false)
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeExternalUrl('ftp://example.com/x')).toBe(false)
    expect(isSafeExternalUrl('https://example.com/a b')).toBe(false)
    expect(isSafeExternalUrl('https://example.com/"x')).toBe(false)
    expect(isSafeExternalUrl('')).toBe(false)
    expect(isSafeExternalUrl('not a url')).toBe(false)
  })

  it('isSafeImageUrl：安全 http(s) 或 data:image/(png|jpeg|gif|webp);base64', () => {
    expect(isSafeImageUrl('https://api2.mubu.com/v3/document_image/a.png')).toBe(true)
    expect(isSafeImageUrl('http://file/x.png')).toBe(false)
    expect(isSafeImageUrl('data:image/png;base64,AAAA')).toBe(true)
    expect(isSafeImageUrl('data:image/jpeg;base64,AA==')).toBe(true)
    expect(isSafeImageUrl('data:image/gif;base64,AAAA')).toBe(true)
    expect(isSafeImageUrl('data:image/webp;base64,AAAA')).toBe(true)
    expect(isSafeImageUrl('data:image/svg+xml;base64,AAAA')).toBe(false)
    expect(isSafeImageUrl('data:text/html;base64,AAAA')).toBe(false)
    expect(isSafeImageUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeImageUrl('data:image/png;base64,')).toBe(false)
    expect(isSafeImageUrl('')).toBe(false)
  })

  it('isSafeResourceUrl：app:// / capacitor:// / Capacitor 本地文件地址', () => {
    expect(isSafeResourceUrl('app://obsidian.md/attachments/a.png')).toBe(true)
    expect(isSafeResourceUrl('capacitor://localhost/a.png')).toBe(true)
    expect(isSafeResourceUrl('https://localhost/_capacitor_file_/a.png')).toBe(true)
    expect(isSafeResourceUrl('http://127.0.0.1:8080/_capacitor_file_/a.png')).toBe(true)
    expect(isSafeResourceUrl('https://localhost/other/a.png')).toBe(false)
    expect(isSafeResourceUrl('http://example.com/_capacitor_file_/a.png')).toBe(false)
    expect(isSafeResourceUrl('file:///a.png')).toBe(false)
    expect(isSafeResourceUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeResourceUrl('')).toBe(false)
  })
})

describe('parseInlineImage / extractImageRefs / extractEmbedTargets', () => {
  it('parseInlineImage 解析两种图片写法', () => {
    expect(parseInlineImage('![alt](https://example.com/a.png)')).toEqual({
      alt: 'alt',
      target: 'https://example.com/a.png',
      embed: false,
      width: null,
      raw: '![alt](https://example.com/a.png)',
    })
    expect(parseInlineImage('![]()')).toBeNull()
    expect(parseInlineImage('![alt]()')).toBeNull()
    expect(parseInlineImage(' ![alt](https://x/y.png)')).toBeNull()
    expect(parseInlineImage('![alt](https://x/y.png) ')).toBeNull()
    expect(parseInlineImage('![alt](https://x/y.png) tail')).toBeNull()
    expect(parseInlineImage('![alt](url with space)')).toBeNull()

    expect(parseInlineImage('![[a.png]]')).toEqual({
      alt: '',
      target: 'a.png',
      embed: true,
      width: null,
      raw: '![[a.png]]',
    })
    expect(parseInlineImage('![[附件/a.png|300]]')).toEqual({
      alt: '',
      target: '附件/a.png',
      embed: true,
      width: 300,
      raw: '![[附件/a.png|300]]',
    })
    // 末段非纯数字 → 整段作为 target
    expect(parseInlineImage('![[a.png|说明]]')).toEqual({
      alt: '',
      target: 'a.png|说明',
      embed: true,
      width: null,
      raw: '![[a.png|说明]]',
    })
    // 子路径/井号保留原样
    expect(parseInlineImage('![[a/b.png#x|120]]')).toMatchObject({
      target: 'a/b.png#x',
      width: 120,
      embed: true,
    })
    // 表格转义 `\|`
    expect(parseInlineImage('![[a.png\\|200]]')).toMatchObject({ target: 'a.png', width: 200 })
    expect(parseInlineImage('![[|300]]')).toBeNull()
    expect(parseInlineImage('![[a.png]] tail')).toBeNull()
    expect(parseInlineImage('![]')).toBeNull()
  })

  it('extractImageRefs 按出现顺序扫描行内图片，extractEmbedTargets 去重', () => {
    const md = '文字 ![a](https://x/1.png) 中间 [[不是图]] ![[附件/a.png|300]] 和 ![[b.png]] 再 ![[附件/a.png|50]]'
    const refs = extractImageRefs(md)
    expect(refs.map((r) => [r.embed, r.target, r.alt, r.width])).toEqual([
      [false, 'https://x/1.png', 'a', null],
      [true, '附件/a.png', '', 300],
      [true, 'b.png', '', null],
      [true, '附件/a.png', '', 50],
    ])
    expect(extractEmbedTargets(md)).toEqual(['附件/a.png', 'b.png'])
    expect(extractEmbedTargets('![a](https://x/y.png)')).toEqual([])
    expect(extractImageRefs('没有图片')).toEqual([])
    // 反斜杠转义的图片不收录
    expect(extractImageRefs('\\![[a.png]]')).toEqual([])
  })
})

/* ============================================================================
 * 二、renderInlineMarkdown
 * ========================================================================== */

describe('renderInlineMarkdown：强调 / 行内 HTML', () => {
  it('粗体 / 斜体 / 粗斜体 / 下划线 / 删除线 / 兼容 __ 与 <b>', () => {
    expect(renderInlineMarkdown('**粗体**')).toBe('<strong>粗体</strong>')
    expect(renderInlineMarkdown('***现实模版***')).toBe('<strong><em>现实模版</em></strong>')
    expect(renderInlineMarkdown('*堙洪处*会将废弃建筑')).toBe('<em>堙洪处</em>会将废弃建筑')
    expect(renderInlineMarkdown('__加粗__')).toBe('<strong>加粗</strong>')
    expect(renderInlineMarkdown('__a__ 与 **b**')).toBe('<strong>a</strong> 与 <strong>b</strong>')
    expect(renderInlineMarkdown('__a__ b __c__')).toBe('<strong>a</strong> b <strong>c</strong>')
    expect(renderInlineMarkdown('~~删除~~')).toBe('<s>删除</s>')
    expect(renderInlineMarkdown('~~a~~ b ~~c~~')).toBe('<s>a</s> b <s>c</s>')
    expect(renderInlineMarkdown('**a** b **c**')).toBe('<strong>a</strong> b <strong>c</strong>')
    expect(renderInlineMarkdown('**a b**')).toBe('<strong>a b</strong>')
    expect(renderInlineMarkdown('**甲** 和 **乙**')).toBe('<strong>甲</strong> 和 <strong>乙</strong>')
    expect(renderInlineMarkdown('**a** b **c**')).toBe('<strong>a</strong> b <strong>c</strong>')
    expect(renderInlineMarkdown('**a *b* c**')).toBe('<strong>a <em>b</em> c</strong>')
    expect(renderInlineMarkdown('*a* *b*')).toBe('<em>a</em> <em>b</em>')
    expect(renderInlineMarkdown('**a***b*')).toBe('<strong>a</strong><em>b</em>')
    expect(renderInlineMarkdown('<u>下划线</u>')).toBe('<u>下划线</u>')
    expect(renderInlineMarkdown('<u>**粗**</u>')).toBe('<u><strong>粗</strong></u>')
    expect(renderInlineMarkdown('<s>删除</s>')).toBe('<s>删除</s>')
    expect(renderInlineMarkdown('<strong>粗</strong> <em>斜</em> <b>b</b> <i>i</i>')).toBe(
      '<strong>粗</strong> <em>斜</em> <strong>b</strong> <em>i</em>'
    )
    expect(renderInlineMarkdown('')).toBe('')
  })

  it('孤立 * 与 $...$ 保持字面（真实笔记 103 / 933 行）', () => {
    expect(renderInlineMarkdown('**形态描述：** * **外层：** 为正')).toBe(
      '<strong>形态描述：</strong> * <strong>外层：</strong> 为正'
    )
    expect(renderInlineMarkdown('a * b')).toBe('a * b')
    expect(renderInlineMarkdown('$1+1=2$')).toBe('$1+1=2$')
    expect(renderInlineMarkdown('**公式 $1+1=2$**')).toBe('<strong>公式 $1+1=2$</strong>')
    // 371 行三开两闭：沿用桌面端优先级，首个 * 按字面
    expect(renderInlineMarkdown('***组织理念：复古与解放**')).toBe('*<strong>组织理念：复古与解放</strong>')
    // 373 行相邻粗体
    expect(renderInlineMarkdown('**目标：****“重连天通”**')).toBe(
      '<strong>目标：</strong><strong>“重连天通”</strong>'
    )
    // < 在正文中按字面转义
    expect(renderInlineMarkdown('**Hu < 60：** 现实稀薄')).toBe('<strong>Hu &lt; 60：</strong> 现实稀薄')
  })

  it('幕布兼容 span 与样式 span（933 行）', () => {
    const raw933 =
      '<span class="bold">本质：</span><span> 它是**“逻辑的真空”**。在这里， $1+1=2$ 不一定成立，苹果不一定落地。</span>'
    expect(renderInlineMarkdown(raw933)).toBe(
      '<strong>本质：</strong> 它是<strong>“逻辑的真空”</strong>。在这里， $1+1=2$ 不一定成立，苹果不一定落地。'
    )
    expect(renderInlineMarkdown('<span style="color:#c0392b">红</span>')).toBe(
      '<span style="color:#c0392b">红</span>'
    )
    expect(renderInlineMarkdown('<span style="background-color:#fff3a3">底</span>')).toBe(
      '<span style="background-color:#fff3a3">底</span>'
    )
    expect(renderInlineMarkdown('<span style="color: red; background-color: rgb(1, 2, 3)">x</span>')).toBe(
      '<span style="color:red;background-color:rgb(1, 2, 3)">x</span>'
    )
    // 不安全样式 / 未知 span 剥壳
    expect(renderInlineMarkdown('<span style="color:url(javascript:alert(1))">x</span>')).toBe('x')
    expect(renderInlineMarkdown('<span style="color:expression(alert(1))">x</span>')).toBe('x')
    expect(renderInlineMarkdown('<span onclick="alert(1)">x</span>')).toBe('x')
    expect(renderInlineMarkdown('<span>普通</span>')).toBe('普通')
    expect(renderInlineMarkdown('<span style="font-size:20px">x</span>')).toBe('x')
  })

  it('换行 / <br> 与 breaks 选项', () => {
    expect(renderInlineMarkdown('第一行\n第二行')).toBe('第一行<br>第二行')
    expect(renderInlineMarkdown('第一行\n第二行', { breaks: false })).toBe('第一行\n第二行')
    expect(renderInlineMarkdown('a<br>b')).toBe('a<br>b')
    expect(renderInlineMarkdown('a<br/>b')).toBe('a<br>b')
    expect(renderInlineMarkdown('a<BR />b')).toBe('a<br>b')
  })

  it('转义与实体', () => {
    expect(renderInlineMarkdown('\\*not italic\\*')).toBe('*not italic*')
    expect(renderInlineMarkdown('\\\\*italic*')).toBe('\\<em>italic</em>')
    expect(renderInlineMarkdown('\\<b\\>raw\\</b\\>')).toBe('&lt;b&gt;raw&lt;/b&gt;')
    expect(renderInlineMarkdown('a & b < c > d')).toBe('a &amp; b &lt; c &gt; d')
    expect(renderInlineMarkdown('&lt;b&gt; &amp; &#65;')).toBe('&lt;b&gt; &amp; A')
    expect(renderInlineMarkdown('\\[\\[not link\\]\\]')).toBe('[[not link]]')
    expect(renderInlineMarkdown('\\!\\[a\\](b)')).toBe('![a](b)')
  })

  it('XSS：原始标签与脚本一律转义或无法成为可执行 HTML', () => {
    const html = renderInlineMarkdown('**<script>alert(1)</script>** <img src=x onerror=alert(1)>')
    expect(html).toBe(
      '<strong>&lt;script&gt;alert(1)&lt;/script&gt;</strong> &lt;img src=x onerror=alert(1)&gt;'
    )
    expect(renderInlineMarkdown('<iframe src="javascript:alert(1)"></iframe>')).toBe(
      '&lt;iframe src=&quot;javascript:alert(1)&quot;&gt;&lt;/iframe&gt;'
    )
    expect(renderInlineMarkdown('<span style="background-color:url(x)">a</span>')).toBe('a')
    expect(renderInlineMarkdown('[x](javascript:alert(1))')).not.toContain('href')
    expect(renderInlineMarkdown('<a href="javascript:alert(1)">x</a>')).not.toContain('<a ')
  })
})

describe('renderInlineMarkdown：双链 / 嵌入 / 图片 / 外链原子', () => {
  it('页链与块引用输出 rl-link 原子', () => {
    expect(renderInlineMarkdown('[[大静默]]')).toBe(
      '<span class="rl-link" data-rl-link="1" data-md="[[大静默]]" data-linkpath="大静默" data-subpath="" contenteditable="false">大静默</span>'
    )
    expect(renderInlineMarkdown('[[大静默|静默]]')).toContain('>静默</span>')
    expect(renderInlineMarkdown('[[大静默|静默]]')).toContain('data-md="[[大静默|静默]]"')
    expect(renderInlineMarkdown('[[#^lingneng|【灵能】]]')).toBe(
      '<span class="rl-link" data-rl-link="1" data-md="[[#^lingneng|【灵能】]]" data-linkpath="" data-subpath="^lingneng" contenteditable="false">【灵能】</span>'
    )
    expect(renderInlineMarkdown('[[#^lingneng]]')).toContain('>lingneng</span>')
    expect(renderInlineMarkdown('[[笔记#标题|别名]]')).toContain('data-subpath="标题"')
    expect(renderInlineMarkdown('[[笔记#标题|别名]]')).toContain('>别名</span>')
    expect(renderInlineMarkdown('前 [[a]] 后 [[b|c]] 尾')).toContain('前 <span')
    expect(renderInlineMarkdown('[[a|**粗**]]')).toContain('data-md="[[a|**粗**]]"')
    expect(renderInlineMarkdown('[[a|**粗**]]')).toContain('>**粗**</span>')
  })

  it('wikilinkTitle 解析器控制显示文本与 is-unresolved', () => {
    const resolved = renderInlineMarkdown('[[笔记A]]', { wikilinkTitle: (p) => (p === '笔记A' ? '解析标题' : null) })
    expect(resolved).toContain('class="rl-link"')
    expect(resolved).not.toContain('is-unresolved')
    expect(resolved).toContain('>解析标题</span>')

    const unresolved = renderInlineMarkdown('[[不存在]]', { wikilinkTitle: () => null })
    expect(unresolved).toContain('class="rl-link is-unresolved"')
    expect(unresolved).toContain('>不存在</span>')

    // 有别名但目标未解析：仍加 is-unresolved，显示别名
    const aliasUnresolved = renderInlineMarkdown('[[不存在|别名]]', { wikilinkTitle: () => null })
    expect(aliasUnresolved).toContain('class="rl-link is-unresolved"')
    expect(aliasUnresolved).toContain('>别名</span>')

    // 解析器抛错按未解析处理，不冒泡
    const throwing = renderInlineMarkdown('[[x]]', {
      wikilinkTitle: () => {
        throw new Error('boom')
      },
    })
    expect(throwing).toContain('is-unresolved')
  })

  it('外链：http(s) → a.rl-external-link；http://file/ 与 javascript: → 无 href 的 is-unsupported', () => {
    expect(renderInlineMarkdown('[label](https://example.com/a?b=1&c=2)')).toBe(
      '<a class="rl-external-link" href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer" data-md="[label](https://example.com/a?b=1&amp;c=2)">label</a>'
    )
    const file = renderInlineMarkdown('[3](http://file/3bd6d6a6-978a-46db-a3b1-8f2cc2a81256.md)')
    expect(file).toBe(
      '<span class="rl-link is-unsupported" data-rl-link="1" data-md="[3](http://file/3bd6d6a6-978a-46db-a3b1-8f2cc2a81256.md)">3</span>'
    )
    expect(file).not.toContain('<a')
    expect(file).not.toContain('href')
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>x</script>', 'vbscript:x', 'ftp://x/y']) {
      const html = renderInlineMarkdown(`[x](${bad})`)
      expect(html, bad).not.toContain('<a ')
      expect(html, bad).not.toContain('href')
      expect(html, bad).toContain('is-unsupported')
    }
    // 标签中的 HTML 被转义
    expect(renderInlineMarkdown('[<b>x</b>](https://example.com)')).toContain('&lt;b&gt;x&lt;/b&gt;')
  })

  it('外链图片与附件嵌入（resolveEmbed 安全校验）', () => {
    expect(renderInlineMarkdown('![alt](https://example.com/x.png)')).toBe(
      '<img class="rl-image" data-md="![alt](https://example.com/x.png)" src="https://example.com/x.png" alt="alt">'
    )
    expect(renderInlineMarkdown('![alt](https://example.com/x.png)')).not.toContain('onerror')
    const unsafeUrl = renderInlineMarkdown('![alt](javascript:alert(1))')
    expect(unsafeUrl).toContain('<img class="rl-image"')
    expect(unsafeUrl).not.toContain(' src=')
    expect(unsafeUrl).toContain('alt="alt"')
    expect(renderInlineMarkdown('![alt](http://file/x.png)')).not.toContain(' src=')
    expect(renderInlineMarkdown('![alt](data:image/png;base64,AAAA)')).toContain(
      'src="data:image/png;base64,AAAA"'
    )
    expect(renderInlineMarkdown('![alt](data:text/html;base64,AAAA)')).not.toContain(' src=')

    // 未传 resolveEmbed：无 src，保留 data-target
    const noResolve = renderInlineMarkdown('![[附件/a.png]]')
    expect(noResolve).toContain('<img class="rl-image"')
    expect(noResolve).toContain('data-embed="1"')
    expect(noResolve).toContain('data-target="附件/a.png"')
    expect(noResolve).not.toContain(' src=')
    expect(renderInlineMarkdown('![[附件/a.png|300]]')).toContain('width="300"')
    expect(renderInlineMarkdown('![[附件/a.png|300]]')).toContain('data-md="![[附件/a.png|300]]"')

    const resolved = renderInlineMarkdown('![[附件/a.png|300]]', {
      resolveEmbed: () => 'app://local/attachments/a.png',
    })
    expect(resolved).toContain('src="app://local/attachments/a.png"')
    expect(resolved).toContain('width="300"')

    const cdn = renderInlineMarkdown('![[a.png]]', { resolveEmbed: () => 'https://cdn.example.com/a.png' })
    expect(cdn).toContain('src="https://cdn.example.com/a.png"')

    const badResolve = renderInlineMarkdown('![[a.png]]', {
      resolveEmbed: () => 'javascript:alert(1)',
    })
    expect(badResolve).not.toContain(' src=')
    expect(badResolve).toContain('data-target="a.png"')

    // resolveEmbed 抛错不冒泡
    const throwing = renderInlineMarkdown('![[a.png]]', {
      resolveEmbed: () => {
        throw new Error('boom')
      },
    })
    expect(throwing).not.toContain(' src=')
  })
})

/* ============================================================================
 * 三、inlineMarkdownToText
 * ========================================================================== */

describe('inlineMarkdownToText', () => {
  it('双链 / 嵌入 / 图片 / 链接 → 纯文本', () => {
    expect(inlineMarkdownToText('[[大静默]]')).toBe('大静默')
    expect(inlineMarkdownToText('[[大静默|静默]]')).toBe('静默')
    expect(inlineMarkdownToText('[[#^lingneng|【灵能】]]')).toBe('【灵能】')
    expect(inlineMarkdownToText('[[#^lingneng]]')).toBe('lingneng')
    expect(inlineMarkdownToText('[[笔记#标题]]')).toBe('笔记')
    expect(inlineMarkdownToText('![[附件/a.png|300]]')).toBe('')
    expect(inlineMarkdownToText('前 ![[a.png]] 后')).toBe('前  后')
    expect(inlineMarkdownToText('![alt](https://x/y.png)')).toBe('alt')
    expect(inlineMarkdownToText('[label](https://x/y)')).toBe('label')
    expect(inlineMarkdownToText('[**粗**](https://x/y)')).toBe('粗')
    expect(inlineMarkdownToText('[3](http://file/x.md)')).toBe('3')
  })

  it('格式 / HTML 标签 / 实体 / 换行', () => {
    expect(inlineMarkdownToText('**粗** *斜* ~~删~~ __粗2__')).toBe('粗 斜 删 粗2')
    expect(inlineMarkdownToText('<u>下划线</u> <s>删</s>')).toBe('下划线 删')
    expect(inlineMarkdownToText('<span class="bold">本质：</span><span> 它是**“逻辑的真空”**。</span>')).toBe(
      '本质： 它是“逻辑的真空”。'
    )
    expect(inlineMarkdownToText('a<br>b')).toBe('a\nb')
    expect(inlineMarkdownToText('a\nb')).toBe('a\nb')
    expect(inlineMarkdownToText('a &amp; b &lt; c &#65;')).toBe('a & b < c A')
    expect(inlineMarkdownToText('<div>hi</div>')).toBe('hi')
    expect(inlineMarkdownToText('  首尾空白  ')).toBe('首尾空白')
    expect(inlineMarkdownToText('')).toBe('')
    expect(inlineMarkdownToText('\\*字面星号\\*')).toBe('*字面星号*')
  })

  it('真实笔记关键行纯文本', () => {
    expect(inlineMarkdownToText('**形态描述：** * **外层：** 为正八边形')).toBe(
      '形态描述： * 外层： 为正八边形'
    )
    expect(
      inlineMarkdownToText(
        '<span class="bold">本质：</span><span> 它是**“逻辑的真空”**。在这里， $1+1=2$ 不一定成立，苹果不一定落地。</span>'
      )
    ).toBe('本质： 它是“逻辑的真空”。在这里， $1+1=2$ 不一定成立，苹果不一定落地。')
    expect(inlineMarkdownToText('***组织理念：复古与解放**')).toBe('*组织理念：复古与解放')
    expect(inlineMarkdownToText('***现实模版***')).toBe('现实模版')
    expect(inlineMarkdownToText('**核心理论一：共识现实与观察者效应(Theory of Consensus Reality & Observer Effect)**')).toBe(
      '核心理论一：共识现实与观察者效应(Theory of Consensus Reality & Observer Effect)'
    )
    expect(inlineMarkdownToText('**Hu < 60：** 现实稀薄')).toBe('Hu < 60： 现实稀薄')
  })
})

/* ============================================================================
 * 四、sanitizeInlineHtml（白名单 / XSS）
 * ========================================================================== */

describe('sanitizeInlineHtml 白名单清洗', () => {
  it('保留允许的格式标签与安全 span/br', () => {
    expect(sanitizeInlineHtml('<strong>a</strong><em>b</em><b>c</b><i>d</i><u>e</u><s>f</s>')).toBe(
      '<strong>a</strong><em>b</em><b>c</b><i>d</i><u>e</u><s>f</s>'
    )
    expect(sanitizeInlineHtml('a<br>b<br/>c')).toBe('a<br>b<br>c')
    expect(sanitizeInlineHtml('<span style="color:#c0392b">红</span>')).toBe(
      '<span style="color:#c0392b">红</span>'
    )
    expect(sanitizeInlineHtml('<span style="background-color:rgb(1, 2, 3)">x</span>')).toBe(
      '<span style="background-color:rgb(1, 2, 3)">x</span>'
    )
    expect(sanitizeInlineHtml('<span>plain</span>')).toBe('<span>plain</span>')
    expect(sanitizeInlineHtml('<div><p>文本</p></div>')).toBe('文本')
  })

  it('删除未列出属性（on* / id / class / 未知样式）', () => {
    expect(
      sanitizeInlineHtml('<span onclick="alert(1)" id="x" class="evil" style="position:fixed;color:red">hi</span>')
    ).toBe('<span style="color:red">hi</span>')
    expect(sanitizeInlineHtml('<strong onclick="x" id="y">a</strong>')).toBe('<strong>a</strong>')
    expect(sanitizeInlineHtml('<span style="color:red;font-size:20px">x</span>')).toBe(
      '<span style="color:red">x</span>'
    )
    expect(sanitizeInlineHtml('<span style="background-color:url(javascript:alert(1))">x</span>')).toBe(
      '<span>x</span>'
    )
    expect(sanitizeInlineHtml('<span style="color:expression(alert(1))">x</span>')).toBe('<span>x</span>')
    expect(sanitizeInlineHtml('<span style="color:rgb(300,0,0)">x</span>')).toBe('<span>x</span>')
    expect(sanitizeInlineHtml('<span style="color:red;background-color:#fff">x</span>')).toBe(
      '<span style="color:red;background-color:#fff">x</span>'
    )
  })

  it('危险标签及其内容整体移除', () => {
    expect(sanitizeInlineHtml('<script>alert(1)</script>')).toBe('')
    expect(sanitizeInlineHtml('前<script>alert("<b>")</script>后')).toBe('前后')
    expect(sanitizeInlineHtml('<iframe src="https://evil">fallback</iframe>')).toBe('')
    expect(sanitizeInlineHtml('<object data="x"><param name="a">fallback</object>')).toBe('')
    expect(sanitizeInlineHtml('<embed src="x">')).toBe('')
    expect(sanitizeInlineHtml('<style>body{background:url(x)}</style>ok')).toBe('ok')
    expect(sanitizeInlineHtml('<svg onload="alert(1)"><script>alert(1)</script></svg>ok')).toBe('ok')
    expect(sanitizeInlineHtml('<link rel="stylesheet" href="x"><meta http-equiv="refresh" content="0">ok')).toBe('ok')
    expect(sanitizeInlineHtml('<form action="x"><input value="a">fallback</form>ok')).toBe('ok')
    expect(sanitizeInlineHtml('a<!-- 注释 -->b<!DOCTYPE html>c')).toBe('abc')
    expect(sanitizeInlineHtml('<SCRIPT>bad()</SCRIPT>ok')).toBe('ok')
  })

  it('img：仅 rl-image + 安全 src + 白名单属性', () => {
    expect(
      sanitizeInlineHtml(
        '<img class="rl-image" src="https://example.com/a.png" alt="a" width="300" data-md="![a](https://example.com/a.png)" onerror="alert(1)">'
      )
    ).toBe(
      '<img class="rl-image" src="https://example.com/a.png" alt="a" width="300" data-md="![a](https://example.com/a.png)" contenteditable="false">'
    )
    // 没有 rl-image 类的 img 直接丢弃
    expect(sanitizeInlineHtml('<img src="https://example.com/x.png" onerror="alert(1)">')).toBe('')
    // 危险 src 剥离，但不是 onerror
    const xss = sanitizeInlineHtml('<img class="rl-image" src="javascript:alert(1)" onerror="alert(1)">')
    expect(xss).toBe('<img class="rl-image" alt="" contenteditable="false">')
    expect(xss).not.toContain('javascript')
    expect(xss).not.toContain('onerror')
    // 宿主资源 URL 与 data:image 保留；http://file 不保留
    expect(sanitizeInlineHtml('<img class="rl-image" src="app://local/a.png">')).toContain(
      'src="app://local/a.png"'
    )
    expect(sanitizeInlineHtml('<img class="rl-image" src="data:image/png;base64,AAAA">')).toContain(
      'src="data:image/png;base64,AAAA"'
    )
    expect(sanitizeInlineHtml('<img class="rl-image" src="http://file/a.png">')).not.toContain(' src=')
    expect(sanitizeInlineHtml('<img class="rl-image" src="data:text/html;base64,AAAA">')).not.toContain(' src=')
    // 非法 width / 非法 data-md / data-embed
    const attrs = sanitizeInlineHtml(
      '<img class="rl-image" width="10px" data-md="<img onerror=alert(1)>" data-embed="yes" data-target="a.png">'
    )
    expect(attrs).toBe('<img class="rl-image" alt="" data-target="a.png" contenteditable="false">')
    expect(attrs).not.toContain('data-md')
    expect(attrs).not.toContain('width')
    expect(attrs).not.toContain('data-embed')
  })

  it('a：仅允许 rl-external-link + 安全 href + 一致 data-md', () => {
    const valid =
      '<a class="rl-external-link" href="https://example.com" target="_blank" rel="noopener noreferrer" data-md="[x](https://example.com)">x</a>'
    expect(sanitizeInlineHtml(valid)).toBe(
      '<a class="rl-external-link" href="https://example.com" target="_blank" rel="noopener noreferrer" data-md="[x](https://example.com)" contenteditable="false">x</a>'
    )
    expect(sanitizeInlineHtml('<a href="https://example.com">x</a>')).toBe('x')
    expect(sanitizeInlineHtml('<a class="rl-external-link" href="javascript:alert(1)" data-md="[x](javascript:alert(1))">x</a>')).toBe('x')
    expect(sanitizeInlineHtml('<a class="rl-external-link" href="http://file/x.md" data-md="[x](http://file/x.md)">x</a>')).toBe('x')
    expect(sanitizeInlineHtml('<a class="rl-external-link" href="https://a.com" data-md="[x](https://b.com)">x</a>')).toBe('x')
    expect(sanitizeInlineHtml('<a class="rl-external-link" href="https://a.com">x</a>')).toBe('x')
    expect(sanitizeInlineHtml('<a class="rl-external-link" href="https://a.com" data-md="[x](https://a.com)" onclick="alert(1)">x</a>')).not.toContain('onclick')
    // 实体混淆的 javascript: URL 解码后再判定
    expect(sanitizeInlineHtml('<a class="rl-external-link" href="java&#x73;cript:alert(1)" data-md="[x](java&#x73;cript:alert(1))">x</a>')).toBe('x')
  })

  it('span.rl-link 原子：合法保留；伪造降级为普通 span', () => {
    const link = renderInlineMarkdown('[[大静默|静默]]')
    expect(sanitizeInlineHtml(link)).toBe(link)
    expect(sanitizeInlineHtml(link)).toContain('data-rl-link="1"')
    expect(sanitizeInlineHtml(link)).toContain('data-md="[[大静默|静默]]"')
    expect(sanitizeInlineHtml(link)).toContain('data-linkpath="大静默"')
    expect(sanitizeInlineHtml(link)).toContain('data-subpath=""')
    expect(sanitizeInlineHtml(link)).toContain('contenteditable="false"')

    const block = renderInlineMarkdown('[[#^lingneng|【灵能】]]')
    expect(sanitizeInlineHtml(block)).toBe(block)
    expect(sanitizeInlineHtml(block)).toContain('data-subpath="^lingneng"')

    const unresolved = renderInlineMarkdown('[[不存在]]', { wikilinkTitle: () => null })
    expect(sanitizeInlineHtml(unresolved)).toBe(unresolved)
    expect(sanitizeInlineHtml(unresolved)).toContain('class="rl-link is-unresolved"')

    const unsupported = renderInlineMarkdown('[3](http://file/x.md)')
    expect(sanitizeInlineHtml(unsupported)).toBe(
      '<span class="rl-link is-unsupported" data-rl-link="1" data-md="[3](http://file/x.md)" contenteditable="false">3</span>'
    )

    // 伪造：data-md 为 HTML → 原子属性全部剥离，降级为普通 span
    const forged = sanitizeInlineHtml('<span class="rl-link" data-md="<img onerror=alert(1)>">x</span>')
    expect(forged).toBe('<span>x</span>')
    expect(forged).not.toContain('data-')
    expect(forged).not.toContain('onerror')
    expect(forged).not.toContain('rl-link')

    // 有 data-md 合法但缺 class rl-link → 普通 span（不视为原子）
    const noClass = sanitizeInlineHtml('<span data-rl-link="1" data-md="[[x]]" onclick="alert(1)">y</span>')
    expect(noClass).toBe('<span>y</span>')

    // 伪造 class + 合法 data-md 但带危险 data-linkpath → linkpath 由 data-md 重新派生
    const mismatch = sanitizeInlineHtml(
      '<span class="rl-link" data-rl-link="1" data-md="[[a#^id1|别名]]" data-linkpath="evil" data-subpath="#x">别名</span>'
    )
    expect(mismatch).toContain('data-linkpath="a"')
    expect(mismatch).toContain('data-subpath="^id1"')
    expect(mismatch).not.toContain('evil')
  })

  it('纯文本中的裸 < 转义；幂等性；别名函数一致', () => {
    expect(sanitizeInlineHtml('1 < 2')).toBe('1 &lt; 2')
    expect(sanitizeInlineHtml('a <script')).toBe('a &lt;script')
    const nasty =
      '<div onclick="x"><b>粗</b><script>alert(1)</script><span style="color:red;position:fixed" onmouseover="x">红</span>' +
      '<img class="rl-image" src="https://x/y.png" onerror="x"><a class="rl-external-link" href="https://x" data-md="[x](https://x)">x</a></div>'
    const once = sanitizeInlineHtml(nasty)
    expect(sanitizeInlineHtml(once)).toBe(once)
    expect(once).not.toContain('script')
    expect(once).not.toContain('onclick')
    expect(once).not.toContain('onmouseover')
    expect(once).not.toContain('position')
    expect(sanitizeLoreHtml(nasty)).toBe(once)
  })
})

/* ============================================================================
 * 五、normalizeInlineMarkdown
 * ========================================================================== */

describe('normalizeInlineMarkdown', () => {
  it('合并相邻同格式、去空标签、统一 *** 为外粗内斜', () => {
    expect(normalizeInlineMarkdown('**a****b**')).toBe('**ab**')
    expect(normalizeInlineMarkdown('~~a~~~~b~~')).toBe('~~ab~~')
    expect(normalizeInlineMarkdown('****')).toBe('')
    expect(normalizeInlineMarkdown('~~~~')).toBe('')
    expect(normalizeInlineMarkdown('<u></u>')).toBe('')
    expect(normalizeInlineMarkdown('<span style="color:#fff"></span>')).toBe('')
    expect(normalizeInlineMarkdown('<span class="bold">本质：</span>')).toBe('**本质：**')
    expect(normalizeInlineMarkdown('<strong><em>现实模版</em></strong>')).toBe('***现实模版***')
    expect(normalizeInlineMarkdown('<em><strong>现实模版</strong></em>')).toBe('***现实模版***')
    expect(normalizeInlineMarkdown('<b><i>x</i></b>')).toBe('***x***')
    expect(normalizeInlineMarkdown('<strong>x</strong>')).toBe('**x**')
    expect(normalizeInlineMarkdown('<b>x</b>')).toBe('**x**')
    expect(normalizeInlineMarkdown('<em>x</em>')).toBe('*x*')
    expect(normalizeInlineMarkdown('<s>x</s>')).toBe('~~x~~')
    expect(normalizeInlineMarkdown('<strong> x </strong>')).toBe(' **x** ')
    expect(normalizeInlineMarkdown('<u>a</u><u>b</u>')).toBe('<u>ab</u>')
    // 不吞掉标签之间的空格
    expect(normalizeInlineMarkdown('<u>a</u> <u>b</u>')).toBe('<u>a</u> <u>b</u>')
    expect(normalizeInlineMarkdown('<span style="color:#f00">a</span><span style="color:#f00">b</span>')).toBe(
      '<span style="color:#f00">ab</span>'
    )
    expect(normalizeInlineMarkdown('<span style="color:#f00">a</span> <span style="color:#f00">b</span>')).toBe(
      '<span style="color:#f00">a</span> <span style="color:#f00">b</span>'
    )
    expect(normalizeInlineMarkdown('<span style="color: red; font-size: 10px">x</span>')).toBe(
      '<span style="color:red">x</span>'
    )
    expect(normalizeInlineMarkdown('<span style="color:url(x)">x</span>')).toBe('x')
  })

  it('保留 $...$、孤立 *、原子与转义', () => {
    expect(normalizeInlineMarkdown('$1+1=2$')).toBe('$1+1=2$')
    expect(normalizeInlineMarkdown('**形态描述：** * **外层：** 为正')).toBe(
      '**形态描述：** * **外层：** 为正'
    )
    expect(normalizeInlineMarkdown('a * b')).toBe('a * b')
    expect(normalizeInlineMarkdown('[[a|**b**]]')).toBe('[[a|**b**]]')
    expect(normalizeInlineMarkdown('![[a.png|300]]')).toBe('![[a.png|300]]')
    expect(normalizeInlineMarkdown('![alt](https://x/y.png)')).toBe('![alt](https://x/y.png)')
    expect(normalizeInlineMarkdown('[label](https://x/y)')).toBe('[label](https://x/y)')
    expect(normalizeInlineMarkdown('\\*not italic\\*')).toBe('\\*not italic\\*')
    expect(normalizeInlineMarkdown('***现实模版***')).toBe('***现实模版***')
    expect(normalizeInlineMarkdown('')).toBe('')
  })

  it('幂等性：normalize(normalize(x)) === normalize(x)', () => {
    const samples = [
      '<span class="bold">本质：</span><span> 它是**“逻辑的真空”**。</span>',
      '**a****b** ~~c~~~~d~~ <u>e</u><u>f</u>',
      '<strong><em>x</em></strong> <em><strong>y</strong></em>',
      '<span style="color: #f00">a</span><span style="color: #f00">b</span>',
      '[[a|b]] <b>c</b> *d* $e$ \\*f\\*',
      '<span style="color:url(x)">x</span><u></u>****',
    ]
    for (const sample of samples) {
      const once = normalizeInlineMarkdown(sample)
      expect(normalizeInlineMarkdown(once), sample).toBe(once)
    }
  })
})

/* ============================================================================
 * 六、htmlToMarkdownInline（contenteditable DOM → Markdown）
 * ========================================================================== */

describe('htmlToMarkdownInline：格式 / DOM 噪声 / 原子 / 往返', () => {
  it('强调与格式标签 → Markdown', () => {
    expect(htmlToMarkdownInline('<b>bold</b> and <i>italic</i>')).toBe('**bold** and *italic*')
    expect(htmlToMarkdownInline('<strong><em>both</em></strong>')).toBe('***both***')
    expect(htmlToMarkdownInline('<em><strong>both</strong></em>')).toBe('***both***')
    expect(htmlToMarkdownInline('<b><i>both</i></b>')).toBe('***both***')
    expect(htmlToMarkdownInline('<u>下划线</u>')).toBe('<u>下划线</u>')
    expect(htmlToMarkdownInline('<s>删除</s>')).toBe('~~删除~~')
    expect(htmlToMarkdownInline('<del>删除</del>')).toBe('~~删除~~')
    expect(htmlToMarkdownInline('<span style="color: rgb(192, 57, 43)">红</span>')).toBe(
      '<span style="color:rgb(192, 57, 43)">红</span>'
    )
    expect(
      htmlToMarkdownInline('<span style="color: rgb(192, 57, 43); background-color: #fff3a3">字</span>')
    ).toBe('<span style="color:rgb(192, 57, 43);background-color:#fff3a3">字</span>')
    expect(htmlToMarkdownInline('<span style="position:fixed;color:red;font-size:20px">x</span>')).toBe(
      '<span style="color:red">x</span>'
    )
    expect(htmlToMarkdownInline('<span class="bold">本质：</span> 它是内容')).toBe('**本质：** 它是内容')
    expect(htmlToMarkdownInline('<strong></strong>')).toBe('')
    expect(htmlToMarkdownInline('<b> </b>')).toBe('')
    expect(htmlToMarkdownInline('<b>a</b><b>b</b>')).toBe('**ab**')
  })

  it('contenteditable 常见 DOM 噪声：div/br/&nbsp;/零宽字符/属性/注释', () => {
    expect(htmlToMarkdownInline('<div>a</div><div>b</div>')).toBe('a<br>b')
    expect(htmlToMarkdownInline('<div><span data-lexical-text="true">第一行</span></div><div><span>第二行</span></div>')).toBe(
      '第一行<br>第二行'
    )
    expect(htmlToMarkdownInline('<div>a</div><div><br></div><div>b</div>')).toBe('a<br><br>b')
    expect(htmlToMarkdownInline('a<br><br>b')).toBe('a<br><br>b')
    expect(htmlToMarkdownInline('<div>a</div><div><br></div>')).toBe('a')
    expect(htmlToMarkdownInline('<p>a</p><p>b</p>')).toBe('a<br>b')
    expect(htmlToMarkdownInline('<p>a</p>\n<p>b</p>')).toBe('a<br>b')
    expect(htmlToMarkdownInline('a<br class="x" data-x="1">b')).toBe('a<br>b')
    expect(htmlToMarkdownInline('<b>a</b>&nbsp;<i>b</i>')).toBe('**a** *b*')
    expect(htmlToMarkdownInline('a\u200bb\u200c\ufeff')).toBe('ab')
    expect(htmlToMarkdownInline('a<!-- comment -->b')).toBe('ab')
    expect(htmlToMarkdownInline('<span contenteditable="true" data-foo="bar">纯文本</span>')).toBe('纯文本')
    expect(htmlToMarkdownInline('<meta charset="utf-8"><style>.x{color:red}</style><script>alert(1)</script><b>x</b>')).toBe('**x**')
    expect(htmlToMarkdownInline('  <b> trimmed </b>  ')).toBe('**trimmed**')
    expect(htmlToMarkdownInline('')).toBe('')
  })

  it('原子元素：双链 / 块引用 / 嵌入 / 外链 / 图片直接输出 data-md', () => {
    const link = renderInlineMarkdown('[[大静默|静默]]')
    expect(htmlToMarkdownInline(link)).toBe('[[大静默|静默]]')
    expect(htmlToMarkdownInline(renderInlineMarkdown('[[#^lingneng|【灵能】]]'))).toBe('[[#^lingneng|【灵能】]]')
    expect(htmlToMarkdownInline(renderInlineMarkdown('[[大静默]]'))).toBe('[[大静默]]')
    expect(htmlToMarkdownInline(renderInlineMarkdown('![[图片.png|300]]'))).toBe('![[图片.png|300]]')
    expect(htmlToMarkdownInline(renderInlineMarkdown('![image-1](https://api2.mubu.com/x.png)'))).toBe(
      '![image-1](https://api2.mubu.com/x.png)'
    )
    expect(htmlToMarkdownInline(renderInlineMarkdown('[label](https://example.com)'))).toBe(
      '[label](https://example.com)'
    )
    expect(htmlToMarkdownInline(renderInlineMarkdown('[3](http://file/x.md)'))).toBe('[3](http://file/x.md)')
    expect(htmlToMarkdownInline(renderInlineMarkdown('[[不存在]]', { wikilinkTitle: () => null }))).toBe('[[不存在]]')

    // 无 data-md 时的回退
    expect(htmlToMarkdownInline('<span class="rl-link" data-linkpath="笔记" data-subpath="^abc">显示</span>')).toBe(
      '[[笔记#^abc|显示]]'
    )
    expect(htmlToMarkdownInline('<span data-wikilink="[[a|b]]">x</span>')).toBe('[[a|b]]')
    expect(htmlToMarkdownInline('<img class="rl-image" data-embed="1" data-target="a.png" width="300">')).toBe(
      '![[a.png|300]]'
    )
    expect(htmlToMarkdownInline('<img class="rl-image" src="https://x/y.png" alt="x">')).toBe(
      '![x](https://x/y.png)'
    )
    expect(htmlToMarkdownInline('<img class="rl-image" src="javascript:alert(1)">')).toBe('')
    expect(htmlToMarkdownInline('<a class="rl-external-link" href="https://example.com">hello</a>')).toBe(
      '[hello](https://example.com)'
    )
    expect(htmlToMarkdownInline('<a href="javascript:alert(1)">hello</a>')).toBe('hello')
    // 伪造 data-md（含 HTML）不会作为原子输出
    expect(htmlToMarkdownInline('<span class="rl-link" data-md="<img onerror=alert(1)>">x</span>')).toBe('x')
    expect(htmlToMarkdownInline('<a class="rl-external-link" href="https://a.com" data-md="[x](https://b.com)">x</a>')).toBe(
      '[x](https://a.com)'
    )
  })

  it('文本节点最小必要转义与行首块语法转义', () => {
    expect(htmlToMarkdownInline('<b>2 * 3</b>')).toBe('**2 * 3**')
    expect(htmlToMarkdownInline('<b>2*3</b>')).toBe('**2\\*3**')
    expect(htmlToMarkdownInline('<span>a < b &amp; c</span>')).toBe('a < b & c')
    expect(htmlToMarkdownInline('<span>&lt;b&gt;literal&lt;/b&gt;</span>')).toBe('\\<b>literal\\</b>')
    expect(htmlToMarkdownInline('<span>[[not-a-link]]</span>')).toBe('\\[[not-a-link]]')
    expect(htmlToMarkdownInline('<span>![not-image](x)</span>')).toBe('!\\[not-image](x)')
    expect(htmlToMarkdownInline('<div># 标题</div>')).toBe('\\# 标题')
    expect(htmlToMarkdownInline('<div>- 列表形态</div>')).toBe('\\- 列表形态')
    expect(htmlToMarkdownInline('<div>&gt; 引用形态</div>')).toBe('\\> 引用形态')
    expect(htmlToMarkdownInline('<div>a\\b</div>')).toBe('a\\\\b')
    // 行尾 ` ^id` 形态转义为 `\^id`，不会被解析成块 ID
    const withId = htmlToMarkdownInline('<b>文本</b> ^abc123')
    expect(withId).toBe('**文本** \\^abc123')
    expect(extractBlockId(withId).blockId).toBeNull()
    // 转义后的文本经渲染后仍显示原文
    expect(renderInlineMarkdown(withId)).toBe('<strong>文本</strong> ^abc123')
    expect(renderInlineMarkdown('\\# 标题')).toBe('# 标题')
    expect(renderInlineMarkdown('\\- 列表形态')).toBe('- 列表形态')
    expect(renderInlineMarkdown('!\\[not-image](x)')).toBe('![not-image](x)')
    expect(renderInlineMarkdown('**2\\*3**')).toBe('<strong>2*3</strong>')
  })

  it('往返：render → htmlToMarkdownInline 还原契约映射表样例', () => {
    const exact: Array<[string, string]> = [
      ['**粗体**', '**粗体**'],
      ['***现实模版***', '***现实模版***'],
      ['*堙洪处*会将废弃建筑', '*堙洪处*会将废弃建筑'],
      ['**形态描述：** * **外层：** 为正八边形', '**形态描述：** * **外层：** 为正八边形'],
      ['[[#^lingneng|【灵能】]]', '[[#^lingneng|【灵能】]]'],
      ['[[大静默]]', '[[大静默]]'],
      ['[[笔记#标题|别名]]', '[[笔记#标题|别名]]'],
      ['![[图片.png|300]]', '![[图片.png|300]]'],
      ['![image-1](https://api2.mubu.com/v3/document_image/x.png)', '![image-1](https://api2.mubu.com/v3/document_image/x.png)'],
      ['[3](http://file/3bd6d6a6.md)', '[3](http://file/3bd6d6a6.md)'],
      ['[label](https://example.com/a?b=1&c=2)', '[label](https://example.com/a?b=1&c=2)'],
      ['$1+1=2$', '$1+1=2$'],
      ['<u>下划线</u>', '<u>下划线</u>'],
      ['<span style="color:#c0392b">红</span>', '<span style="color:#c0392b">红</span>'],
      ['~~删除~~', '~~删除~~'],
      ['**Hu < 60：** 现实稀薄（如废弃医院）', '**Hu < 60：** 现实稀薄（如废弃医院）'],
      ['**目标：** 撕开现实的帷幕，让灵气回归', '**目标：** 撕开现实的帷幕，让灵气回归'],
    ]
    for (const [md, expected] of exact) {
      const html = renderInlineMarkdown(md)
      const back = htmlToMarkdownInline(html)
      expect(back, md).toBe(expected)
      // 再次渲染得到同一 HTML（渲染语义稳定）
      expect(renderInlineMarkdown(back), md).toBe(html)
    }

    // 933 行：渲染后回写为规范化 Markdown（幕布 span 被消除）
    const raw933 =
      '<span class="bold">本质：</span><span> 它是**“逻辑的真空”**。在这里， $1+1=2$ 不一定成立，苹果不一定落地。</span>'
    const back933 = htmlToMarkdownInline(renderInlineMarkdown(raw933))
    expect(back933).toBe('**本质：** 它是**“逻辑的真空”**。在这里， $1+1=2$ 不一定成立，苹果不一定落地。')
    expect(back933).toBe(normalizeInlineMarkdown(raw933))
  })

  it('往返：含格式混排与块 ID 的节点行内容可重解析且不改变语义', () => {
    const samples = [
      '**粗体** 与 *斜体* 和 ~~删除~~',
      '<u>下划</u>**粗**<span style="background-color:#fff3a3">高亮</span>',
      '前 [[大静默]] 后 [[#^lingneng|【灵能】]]',
      '图 ![[a.png|200]] 与 ![alt](https://example.com/x.png)',
      '链接 [label](https://example.com) 和 [3](http://file/x.md)',
      '第一行<br>第二行',
      '<span style="color:#c0392b">**红粗**</span>',
    ]
    for (const md of samples) {
      const html = renderInlineMarkdown(md)
      const back = htmlToMarkdownInline(html)
      expect(htmlToMarkdownInline(renderInlineMarkdown(back)), md).toBe(back)
      expect(normalizeInlineMarkdown(back), md).toBe(back)
      expect(extractBlockId(back).blockId, md).toBeNull()
      expect(renderInlineMarkdown(back), md).toBe(html)
    }
  })
})

/* ============================================================================
 * 七、兼容别名
 * ========================================================================== */

describe('兼容导出别名', () => {
  it('markdownInlineToHtml / plainTextFromMarkdown / sanitizeLoreHtml', () => {
    expect(markdownInlineToHtml('**x**')).toBe(renderInlineMarkdown('**x**'))
    expect(plainTextFromMarkdown('**x** [[a|b]]')).toBe(inlineMarkdownToText('**x** [[a|b]]'))
    expect(sanitizeLoreHtml('<span onclick="x">a</span>')).toBe(sanitizeInlineHtml('<span onclick="x">a</span>'))
  })
})
