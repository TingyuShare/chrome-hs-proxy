// background.js - Proxy Manager v2
// Proxy URL: http://user:pass@host:port or http://host:port
// Domain list: semicolon-separated, supports regex patterns

// ─── Auth ───────────────────────────────────────────────────────────────────
chrome.webRequest.onAuthRequired.addListener(
  (details) => {
    return new Promise((resolve) => {
      chrome.storage.local.get(['proxyConfig'], (data) => {
        if (data.proxyConfig?.credentials) {
          resolve({ authCredentials: data.proxyConfig.credentials });
        } else {
          resolve({});
        }
      });
    });
  },
  { urls: ['<all_urls>'] },
  ['asyncBlocking']
);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.action === 'apply') return applyProxy(msg);
  if (msg.action === 'setIcon') setIcon(msg.connected);
});

// ─── Icon ────────────────────────────────────────────────────────────────────
function setIcon(connected) {
  const color = connected ? [76, 175, 80] : [234, 67, 53];
  const sizes = [16, 32, 48, 128];
  const imageData = {};
  for (const size of sizes) {
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = `rgb(${color.join(',')})`;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${Math.round(size * 0.55)}px Arial`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('P', size / 2, size / 2 + size * 0.03);
    imageData[size] = ctx.getImageData(0, 0, size, size);
  }
  chrome.action.setIcon({ imageData });
}

// ─── Proxy URL parsing ───────────────────────────────────────────────────────
// http://user:pass@host:port  →  PROXY host:port  (+ credentials for auth)
// https://host:port           →  HTTPS host:port
// socks5://host:port          →  SOCKS5 host:port

function parseProxyUrl(url) {
  // Remove trailing slash if present
  url = url.replace(/\/+$/, '');
  try {
    const u = new URL(url);
    const host = u.hostname;
    const port = u.port;
    const scheme = u.protocol.replace(':', '').toLowerCase();

    if (!host || !port) return null;

    const proxyType = getProxyType(scheme);
    const proxyAddr = `${proxyType} ${host}:${port}`;

    let credentials = null;
    if (u.username || u.password) {
      credentials = { username: u.username, password: u.password };
    }

    return { proxyAddr, scheme, credentials };
  } catch {
    return null;
  }
}

function getProxyType(scheme) {
  switch (scheme) {
    case 'https': return 'HTTPS';
    case 'socks4': return 'SOCKS4';
    case 'socks5': return 'SOCKS5';
    default: return 'PROXY';
  }
}

// ─── Domain pattern → PAC condition ─────────────────────────────────────────
// Supports:
//   youtube.com          → exact domain match
//   *.com                → wildcard (matches all .com subdomains)
//   ^.*\.google\.com$    → regex pattern
//   *.cn                 → wildcard
function patternToPacCondition(pattern) {
  const p = pattern.trim();
  if (!p) return null;

  // Regex pattern (starts with ^ or contains regex metacharacters)
  if (p.startsWith('^') || /[.*+?^${}()|[\]\\]/.test(p)) {
    // Escape for PAC script string
    const escaped = p.replace(/"/g, '\\"');
    return `shExpMatch(host, "${escaped}")`;
  }

  // Wildcard pattern
  if (p.startsWith('*.') || p.startsWith('*')) {
    const domain = p.replace(/^\*\.?/, '');
    return `(dnsDomainIs(host, ".${domain}") || shExpMatch(host, "*.${domain}"))`;
  }

  // Plain domain
  return `(host === "${p}" || dnsDomainIs(host, ".${p}") || shExpMatch(host, "*.${p}"))`;
}

function buildProxyConfig(proxyAddr, domainPatterns) {
  // Build conditions for domains that should use proxy
  const conditions = domainPatterns
    .map(patternToPacCondition)
    .filter(Boolean);

  const conditionStr = conditions.join(' || ');

  if (conditions.length === 0) {
    // No domain rules — use DIRECT (no proxy)
    return {
      mode: 'pac_script',
      pacScript: {
        data: `function FindProxyForURL(url, host) {
  return "DIRECT";
}`
      }
    };
  }

  // Forward mode: only matching domains use proxy
  return {
    mode: 'pac_script',
    pacScript: {
      data: `function FindProxyForURL(url, host) {
  if (isPlainHostName(host) || host === "localhost" || host === "127.0.0.1") return "DIRECT";
  if (${conditionStr}) return "${proxyAddr}";
  return "DIRECT";
}`
    }
  };
}

// ─── Chrome proxy API ───────────────────────────────────────────────────────
function setProxy(pacConfig) {
  return new Promise((resolve, reject) =>
    chrome.proxy.settings.set({ value: pacConfig, scope: 'regular' }, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    })
  );
}

function clearProxy() {
  return new Promise((resolve, reject) =>
    chrome.proxy.settings.clear({ scope: 'regular' }, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    })
  );
}

// ─── Test connection ────────────────────────────────────────────────────────
async function testProxy() {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  try {
    const resp = await fetch('https://api.ipify.org?format=json', { signal: controller.signal });
    clearTimeout(timeoutId);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const json = await resp.json();
    return { success: true, ip: json.ip };
  } catch (err) {
    clearTimeout(timeoutId);
    const msg = err?.name === 'AbortError'
      ? 'Request timed out (10s)'
      : (err?.message || 'Network error');
    return { success: false, error: msg };
  }
}

// ─── Apply proxy ────────────────────────────────────────────────────────────
async function applyProxy(msg) {
  const proxyUrl = msg.proxyUrl || '';
  const domainList = msg.domainList || '';

  const prev = await new Promise((resolve) =>
    chrome.storage.local.get(['proxyConfig', 'connected'], resolve)
  );
  const prevCfg = prev.proxyConfig;
  const prevConnected = !!prev.connected;

  // Parse proxy URL
  const parsed = parseProxyUrl(proxyUrl);
  if (!parsed) {
    // Empty URL → disconnect
    await clearProxy();
    await chrome.storage.local.set({ connected: false });
    setIcon(false);
    return { success: true, disconnected: true };
  }

  // Get domain patterns from message (user input)
  const domainPatterns = domainList.split('\n')
    .map(s => s.trim())
    .filter(Boolean);

  // No domains specified → disconnect
  if (domainPatterns.length === 0) {
    await clearProxy();
    await chrome.storage.local.set({
      connected: false,
      proxyConfig: { ...(prevCfg || {}), domainList: '' }
    });
    setIcon(false);
    return { success: true, disconnected: true, noDomains: true };
  }

  const pacConfig = buildProxyConfig(parsed.proxyAddr, domainPatterns);

  try {
    await setProxy(pacConfig);

    // Skip external test if proxy has credentials (would trigger auth popup)
    let testResult = { success: true, ip: 'N/A (auth proxy)' };
    if (!parsed.credentials) {
      testResult = await testProxy();
      if (!testResult.success) throw new Error(testResult.error);
    }

    const config = {
      proxyUrl: proxyUrl,
      domainList: domainPatterns.join('\n'),
      credentials: parsed.credentials
    };
    await chrome.storage.local.set({ proxyConfig: config, connected: true });
    setIcon(true);
    return { success: true, ip: testResult.ip };
  } catch (err) {
    // Revert to previous config on failure
    try {
      if (prevConnected && prevCfg?.proxyUrl) {
        const prevParsed = parseProxyUrl(prevCfg.proxyUrl);
        if (prevParsed) {
          const prevPatterns = (prevCfg.domainList || '').split('\n')
            .map(s => s.trim()).filter(Boolean);
          await setProxy(buildProxyConfig(prevParsed.proxyAddr, prevPatterns));
          await chrome.storage.local.set({ proxyConfig: prevCfg, connected: true });
          setIcon(true);
          return {
            success: false,
            error: (err.message || 'Failed') + ' Reverted to previous config.'
          };
        }
      }
      await clearProxy();
      await chrome.storage.local.set({ connected: false });
      setIcon(false);
      return { success: false, error: err.message || 'Failed' };
    } catch (_) {
      return { success: false, error: err.message || 'Failed' };
    }
  }
}

// ─── Restore on startup / install ───────────────────────────────────────────
chrome.runtime.onStartup.addListener(() => {
  chrome.storage.local.get(['proxyConfig', 'connected'], (data) => {
    if (data.connected && data.proxyConfig?.proxyUrl) {
      setProxy(buildProxyConfig(
        parseProxyUrl(data.proxyConfig.proxyUrl).proxyAddr,
        (data.proxyConfig.domainList || '').split('\n').map(s => s.trim()).filter(Boolean)
      )).catch(() => {});
      setIcon(true);
    } else {
      setIcon(false);
    }
  });
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    setIcon(false);
    return;
  }
  chrome.storage.local.get(['proxyConfig', 'connected'], (data) => {
    if (data.connected && data.proxyConfig?.proxyUrl) {
      setProxy(buildProxyConfig(
        parseProxyUrl(data.proxyConfig.proxyUrl).proxyAddr,
        (data.proxyConfig.domainList || '').split('\n').map(s => s.trim()).filter(Boolean)
      )).catch(() => {});
      setIcon(true);
    } else {
      setIcon(false);
    }
  });
});
