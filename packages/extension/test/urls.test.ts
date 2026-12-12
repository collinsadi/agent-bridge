import { describe, expect, it } from 'vitest';
import { normalizeUrl, refusedDestination, unusableTab } from '../src/urls.ts';

describe('completing an address', () => {
  it('assumes https for the web and http for this computer and the local network', () => {
    expect(normalizeUrl('example.com')).toBe('https://example.com');
    expect(normalizeUrl('  news.example.org/path?q=1 ')).toBe('https://news.example.org/path?q=1');
    expect(normalizeUrl('localhost:3000')).toBe('http://localhost:3000');
    expect(normalizeUrl('127.0.0.1:8080/app')).toBe('http://127.0.0.1:8080/app');
    expect(normalizeUrl('192.168.1.20')).toBe('http://192.168.1.20');
    expect(normalizeUrl('myapp.test/login')).toBe('http://myapp.test/login');
    expect(normalizeUrl('example.com:8443/x')).toBe('https://example.com:8443/x');
  });

  it('leaves complete addresses alone', () => {
    for (const url of ['https://example.com', 'http://x.y', 'file:///tmp/a.html', 'about:blank', 'data:text/html,hi', 'dia://extensions']) {
      expect(normalizeUrl(url)).toBe(url);
    }
  });
});

describe('where an agent may go', () => {
  it('refuses the browser’s own pages, javascript: and the extension stores', () => {
    expect(refusedDestination('chrome://settings')).toMatch(/browser's own pages/);
    expect(refusedDestination('dia://extensions')).toMatch(/browser's own pages/);
    expect(refusedDestination('chrome-extension://abc/popup.html')).toMatch(/browser's own pages/);
    expect(refusedDestination('about:settings')).toMatch(/browser's own pages/);
    expect(refusedDestination('javascript:alert(1)')).toMatch(/javascript tool/);
    expect(refusedDestination('https://chromewebstore.google.com/detail/x')).toMatch(/stores/);
  });

  it('allows the web, local files and a blank page', () => {
    for (const url of ['https://example.com', 'http://localhost:3000', 'file:///tmp/a.html', 'about:blank', 'data:text/html,hi']) {
      expect(refusedDestination(url)).toBeNull();
    }
  });

  it('will not act in a tab that shows a browser page', () => {
    expect(unusableTab('chrome://newtab/')).toMatch(/Navigate it to a website/);
    expect(unusableTab('https://chrome.google.com/webstore/category/extensions')).toMatch(/store/);
    expect(unusableTab('about:blank')).toBeNull();
    expect(unusableTab('https://example.com')).toBeNull();
  });
});
