import { describe, expect, it } from 'vitest'
import { escapeHtml, htmlToMd, inlineMdToHtml, mdToHtml } from './docFormat'

describe('escapeHtml', () => {
  it('escapes the dangerous characters', () => {
    expect(escapeHtml('a <b> & c')).toBe('a &lt;b&gt; &amp; c')
  })
})

describe('inlineMdToHtml', () => {
  it('converts bold, italic and code', () => {
    expect(inlineMdToHtml('**x**')).toBe('<strong>x</strong>')
    expect(inlineMdToHtml('a *y* b')).toBe('a <em>y</em> b')
    expect(inlineMdToHtml('`z`')).toBe('<code>z</code>')
  })
})

describe('mdToHtml', () => {
  it('renders headings', () => {
    expect(mdToHtml('# Title')).toBe('<h1>Title</h1>')
    expect(mdToHtml('## Sub')).toBe('<h2>Sub</h2>')
    expect(mdToHtml('### Small')).toBe('<h3>Small</h3>')
  })

  it('renders bullet and numbered lists as one wrapped list', () => {
    expect(mdToHtml('- a\n- b')).toBe('<ul><li>a</li><li>b</li></ul>')
    expect(mdToHtml('1. a\n2. b')).toBe('<ol><li>a</li><li>b</li></ol>')
  })

  it('renders blockquotes and paragraphs', () => {
    expect(mdToHtml('> quote')).toBe('<blockquote>quote</blockquote>')
    expect(mdToHtml('hello')).toBe('<p>hello</p>')
  })

  it('escapes html in the source so it cannot inject markup', () => {
    expect(mdToHtml('a <script>x</script>')).toBe('<p>a &lt;script&gt;x&lt;/script&gt;</p>')
  })

  it('separates blocks on blank lines', () => {
    expect(mdToHtml('one\n\ntwo')).toBe('<p>one</p><p>two</p>')
  })
})

describe('htmlToMd', () => {
  it('converts headings, lists, quotes and paragraphs back', () => {
    expect(htmlToMd('<h1>Title</h1>')).toBe('# Title')
    expect(htmlToMd('<ul><li>a</li><li>b</li></ul>')).toBe('- a\n\n- b')
    expect(htmlToMd('<ol><li>a</li><li>b</li></ol>')).toBe('1. a\n\n2. b')
    expect(htmlToMd('<blockquote>q</blockquote>')).toBe('> q')
    expect(htmlToMd('<p>hello</p>')).toBe('hello')
  })

  it('converts inline bold/italic/code back to markdown', () => {
    expect(htmlToMd('<p><strong>x</strong> <em>y</em> <code>z</code></p>')).toBe('**x** *y* `z`')
  })

  it('handles a contentEditable that uses <div> blocks', () => {
    expect(htmlToMd('<div>one</div><div>two</div>')).toBe('one\n\ntwo')
  })

  it('bare text with no tags becomes a single line', () => {
    expect(htmlToMd('just text')).toBe('just text')
  })
})

describe('round-trip', () => {
  it('markdown survives md → html → md for the common formats', () => {
    const md = '# Heading\n\nA paragraph with **bold** and *italic*.\n\n- one\n\n- two\n\n> a quote'
    const back = htmlToMd(mdToHtml(md))
    expect(back).toBe(md)
  })
})
