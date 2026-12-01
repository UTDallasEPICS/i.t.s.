// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { linkifyChatMessage } from '../../shared/chat-linkify'

const link = (text: string, href = text) => ({ type: 'link', text, href })
const plain = (text: string) => ({ type: 'text', text })

describe('chat message linkify', () => {
  it('leaves messages without links as a single text segment', () => {
    expect(linkifyChatMessage('Plain text, no links in v1.2.')).toEqual([plain('Plain text, no links in v1.2.')])
    expect(linkifyChatMessage('')).toEqual([])
  })

  it('links bare http(s) URLs in the middle of a sentence', () => {
    expect(linkifyChatMessage('see https://example.com/a?b=1 now')).toEqual([
      plain('see '),
      link('https://example.com/a?b=1'),
      plain(' now'),
    ])
  })

  it('gives www. links an https href but keeps the typed text', () => {
    expect(linkifyChatMessage('www.example.com/docs')).toEqual([
      link('www.example.com/docs', 'https://www.example.com/docs'),
    ])
  })

  it('strips trailing sentence punctuation and unbalanced closing brackets', () => {
    expect(linkifyChatMessage('go to https://example.com/x.')).toEqual([
      plain('go to '),
      link('https://example.com/x'),
      plain('.'),
    ])
    expect(linkifyChatMessage('(https://example.com/y)')).toEqual([
      plain('('),
      link('https://example.com/y'),
      plain(')'),
    ])
  })

  it('keeps parentheses that are part of the URL', () => {
    expect(linkifyChatMessage('https://en.wikipedia.org/wiki/Foo_(bar)')).toEqual([
      link('https://en.wikipedia.org/wiki/Foo_(bar)'),
    ])
  })

  it('links every URL in a multi-line message', () => {
    expect(linkifyChatMessage('a https://a.example\nb http://b.example')).toEqual([
      plain('a '),
      link('https://a.example', 'https://a.example/'),
      plain('\nb '),
      link('http://b.example', 'http://b.example/'),
    ])
  })

  it('refuses non-http schemes and hostless candidates', () => {
    expect(linkifyChatMessage('javascript:alert(1)')).toEqual([plain('javascript:alert(1)')])
    expect(linkifyChatMessage('http://localhost:3000')).toEqual([plain('http://localhost:3000')])
    expect(linkifyChatMessage('www.')).toEqual([plain('www.')])
  })
})
