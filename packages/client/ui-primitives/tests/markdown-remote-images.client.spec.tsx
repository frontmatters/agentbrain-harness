// @vitest-environment jsdom
// Remote markdown images (security audit 2026-12, finding ABH-05): an
// untrusted HTTP(S) image renders as a click-to-load placeholder naming its
// host, so model-written image URLs cannot exfiltrate data without a click;
// hosts the owner trusts (and their subdomains) render directly.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MarkdownImagePolicyProvider, MarkdownText, isTrustedImageHost, normalizeTrustedImageHost,
} from '@agentbrain-harness/client-ui-primitives'

afterEach(cleanup)

function renderWith(text: string, trustedHosts: readonly string[] = [], streaming = false) {
  const wrap = (node: ReactNode) => (
    <MarkdownImagePolicyProvider policy={{ trustedHosts }}>{node}</MarkdownImagePolicyProvider>
  )
  const result = render(wrap(<MarkdownText text={text} streaming={streaming} />))
  return {
    ...result,
    rerenderText: (next: string, nextStreaming: boolean) => {
      result.rerender(wrap(<MarkdownText text={next} streaming={nextStreaming} />))
    },
  }
}

function remoteImages(container: HTMLElement): HTMLImageElement[] {
  return [...container.querySelectorAll('img')].filter(image => /^https?:/i.test(image.getAttribute('src') ?? ''))
}

describe('remote markdown images', () => {
  it('renders an untrusted remote image as a placeholder that names the host, with no remote <img>', () => {
    const { container } = render(<MarkdownText text="![chart](https://example.com/a.png?q=1)" />)
    expect(remoteImages(container)).toEqual([])
    const button = screen.getByRole('button', { name: /Load image from example\.com/ })
    expect(button.tagName).toBe('BUTTON')
    expect(button.getAttribute('type')).toBe('button')
    expect(button.getAttribute('title')).toBe('https://example.com/a.png?q=1')
    expect(button.textContent).toContain('chart')
  })

  it('loads exactly the clicked image, keeping the safe image attributes', () => {
    const { container } = render(
      <MarkdownText text={'![one](https://example.com/a.png?q=1)\n\n![two](https://other.test/b.png)'} />,
    )
    fireEvent.click(screen.getByRole('button', { name: /example\.com/ }))
    const images = remoteImages(container)
    expect(images.map(image => image.getAttribute('src'))).toEqual(['https://example.com/a.png?q=1'])
    const [image] = images
    expect(image?.getAttribute('alt')).toBe('one')
    expect(image?.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(image?.getAttribute('loading')).toBe('lazy')
    expect(image?.getAttribute('decoding')).toBe('async')
    expect(screen.getByRole('button', { name: /other\.test/ })).toBeTruthy()
  })

  it('renders trusted hosts and their subdomains directly, never a look-alike suffix', () => {
    const { container } = renderWith([
      '![a](https://cdn.example.com/a.png)',
      '![b](https://EXAMPLE.com/b.png)',
      '![c](https://example.com.evil.net/c.png)',
      '![d](https://notexample.com/d.png)',
    ].join('\n\n'), ['example.com'])
    expect(remoteImages(container).map(image => image.getAttribute('src'))).toEqual([
      'https://cdn.example.com/a.png',
      'https://EXAMPLE.com/b.png',
    ])
    expect(screen.getByRole('button', { name: /Load image from example\.com\.evil\.net/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Load image from notexample\.com/ })).toBeTruthy()
  })

  it('treats image references like inline images', () => {
    const text = '![ref][pic]\n\n[pic]: https://example.com/ref.png?x=1'
    const untrusted = render(<MarkdownText text={text} />)
    expect(remoteImages(untrusted.container)).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: /Load image from example\.com/ }))
    expect(remoteImages(untrusted.container).map(image => image.getAttribute('src')))
      .toEqual(['https://example.com/ref.png?x=1'])
    untrusted.unmount()

    const trusted = renderWith(text, ['example.com'])
    expect(remoteImages(trusted.container).map(image => image.getAttribute('src')))
      .toEqual(['https://example.com/ref.png?x=1'])
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('keeps a loaded image across the streaming-to-settled swap', () => {
    const { container, rerenderText } = renderWith('![a](https://example.com/a.png)\n\nmore', [], true)
    fireEvent.click(screen.getByRole('button', { name: /example\.com/ }))
    rerenderText('![a](https://example.com/a.png)\n\nmore text', false)
    expect(remoteImages(container).map(image => image.getAttribute('src'))).toEqual(['https://example.com/a.png'])
  })

  it('shows the port with the host and uses the localized label', () => {
    render(
      <MarkdownImagePolicyProvider policy={{ trustedHosts: [], loadLabel: host => `Afbeelding laden van ${host}` }}>
        <MarkdownText text="![](http://127.0.0.1:8080/x.png)" />
      </MarkdownImagePolicyProvider>,
    )
    expect(screen.getByRole('button', { name: 'Afbeelding laden van 127.0.0.1:8080' })).toBeTruthy()
  })

  it('keeps non-HTTP(S) images as alt text', () => {
    const { container } = render(
      <MarkdownText text={'![data](data:image/png;base64,AAAA) ![blob](blob:https://x/y) ![rel](a.png)'} />,
    )
    expect(container.querySelector('img')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(container.textContent).toContain('data')
  })
})

describe('trusted image host helpers', () => {
  it('normalizes bare host names and rejects anything else', () => {
    expect(normalizeTrustedImageHost('  Example.COM ')).toBe('example.com')
    expect(normalizeTrustedImageHost('*.example.com')).toBe('example.com')
    expect(normalizeTrustedImageHost('localhost')).toBe('localhost')
    expect(normalizeTrustedImageHost('xn--bcher-kva.de')).toBe('xn--bcher-kva.de')
    for (const bad of ['', '   ', 'https://example.com', 'example.com/path', 'example.com:8080',
      'user@example.com', 'exa mple.com', '*.', '.', 'example.com?x', '*', 'ex%61mple.com', 'bücher.de/x']) {
      expect(normalizeTrustedImageHost(bad), bad).toBeUndefined()
    }
  })

  it('refuses entries too broad to trust or malformed, keeping real hosts and IP literals', () => {
    // Single labels other than localhost, including a wildcard over a TLD.
    for (const broad of ['com', '*.com', 'io', 'uk', '-']) {
      expect(normalizeTrustedImageHost(broad), broad).toBeUndefined()
    }
    // Empty labels and labels that start or end with a hyphen.
    for (const malformed of ['a..b', '.example.com', 'example.com.', '-a.com', 'a-.com', 'x.-b.com']) {
      expect(normalizeTrustedImageHost(malformed), malformed).toBeUndefined()
    }
    // Listed public suffixes, with and without the wildcard.
    for (const suffix of ['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'co.nz', 'co.jp', 'com.br',
      'github.io', 'gitlab.io', 'pages.dev', 'vercel.app', 'netlify.app', 'herokuapp.com', 'appspot.com',
      'cloudfront.net', 'amazonaws.com', 'blogspot.com', 'web.app', 'firebaseapp.com', '*.github.io', 'CO.UK']) {
      expect(normalizeTrustedImageHost(suffix), suffix).toBeUndefined()
    }
    // A site below a public suffix is still a normal host.
    expect(normalizeTrustedImageHost('bbc.co.uk')).toBe('bbc.co.uk')
    expect(normalizeTrustedImageHost('me.github.io')).toBe('me.github.io')
    expect(normalizeTrustedImageHost('my-site.example.com')).toBe('my-site.example.com')
    expect(normalizeTrustedImageHost('192.168.1.10')).toBe('192.168.1.10')
    // Non-canonical IPv4 forms never match what the URL parser produces.
    expect(normalizeTrustedImageHost('1.2')).toBeUndefined()
  })

  it('refuses an entry the URL parser rejects as a host, and it trusts nothing', () => {
    // These pass the delimiter screen but carry forbidden host code points.
    for (const forbidden of ['a<b.com', 'a^b.com', 'a|b.com']) {
      expect(normalizeTrustedImageHost(forbidden), forbidden).toBeUndefined()
    }
    expect(isTrustedImageHost('a.com', ['a|b.com'])).toBe(false)
  })

  it('never lets a refused entry trust anything, and IP literals match exactly', () => {
    expect(isTrustedImageHost('attacker.com', ['com'])).toBe(false)
    expect(isTrustedImageHost('attacker.com', ['*.com'])).toBe(false)
    expect(isTrustedImageHost('evil.github.io', ['github.io'])).toBe(false)
    expect(isTrustedImageHost('shop.co.uk', ['co.uk'])).toBe(false)
    expect(isTrustedImageHost('cdn.example.com', ['example.com'])).toBe(true)
    expect(isTrustedImageHost('192.168.1.10', ['192.168.1.10'])).toBe(true)
    expect(isTrustedImageHost('1.192.168.1.10', ['192.168.1.10'])).toBe(false)
  })

  it('accepts an IDN entry, stores it as punycode, and matches images on that host', () => {
    expect(normalizeTrustedImageHost('bücher.de')).toBe('xn--bcher-kva.de')
    expect(normalizeTrustedImageHost('*.BÜCHER.de')).toBe('xn--bcher-kva.de')
    const imageHost = new URL('https://bücher.de/cover.png').hostname
    expect(isTrustedImageHost(imageHost, ['bücher.de'])).toBe(true)
    expect(isTrustedImageHost(imageHost, ['xn--bcher-kva.de'])).toBe(true)
    const { container } = renderWith('![cover](https://bücher.de/cover.png)', ['bücher.de'])
    // The markdown renderer percent-encodes the authored URL; its parsed
    // hostname is the same punycode host the entry was stored as.
    const sources = remoteImages(container).map(image => image.getAttribute('src') ?? '')
    expect(sources).toEqual(['https://b%C3%BCcher.de/cover.png'])
    expect(new URL(sources[0] ?? '').hostname).toBe('xn--bcher-kva.de')
  })

  it('matches the host itself and its subdomains only', () => {
    expect(isTrustedImageHost('example.com', ['example.com'])).toBe(true)
    expect(isTrustedImageHost('a.b.example.com', ['EXAMPLE.com'])).toBe(true)
    expect(isTrustedImageHost('example.com.evil.net', ['example.com'])).toBe(false)
    expect(isTrustedImageHost('badexample.com', ['example.com'])).toBe(false)
    expect(isTrustedImageHost('example.com', [])).toBe(false)
    expect(isTrustedImageHost('example.com', ['not a host', ''])).toBe(false)
  })
})
