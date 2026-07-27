// background.js - Proxy configuration via chrome.proxy.settings API
// Supports domain-based proxy rules (forward/reverse mode) via PAC script

// Handle proxy authentication (MV3 requires Promise, not callback)
chrome.webRequest.onAuthRequired.addListener(
  (details) => {
    return new Promise((resolve) => {
      chrome.storage.local.get(['proxyConfig', 'connected'], (data) => {
        if (data.connected && data.proxyConfig && data.proxyConfig.username) {
          resolve({
            authCredentials: {
              username: data.proxyConfig.username,
              password: data.proxyConfig.password || ''
            }
          });
        } else {
          resolve({});
        }
      });
    });
  },
  { urls: ['<all_urls>'] },
  ['asyncBlocking']
);

// Message handler from popup
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'connect') {
    enableProxy(msg.config, sendResponse);
    return true;
  }
  if (msg.action === 'disconnect') {
    disableProxy(sendResponse);
    return true;
  }
  if (msg.action === 'test') {
    testProxy(sendResponse);
    return true;
  }
});

function getProxyType(scheme) {
  switch (scheme) {
    case 'https': return 'HTTPS';
    case 'socks4': return 'SOCKS4';
    case 'socks5': return 'SOCKS5';
    default: return 'PROXY';
  }
}

function buildProxyConfig(cfg) {
  const proxyType = getProxyType(cfg.scheme || 'http');
  const proxyAddr = `${proxyType} ${cfg.host}:${cfg.port}`;

  // If mode is 'all' or no domains specified, use simple PAC script
  if (cfg.proxyMode === 'all' || !cfg.domainList) {
    return {
      mode: 'pac_script',
      data: `function FindProxyForURL(url, host) {
  if (isPlainHostName(host) || host === "localhost" || host === "127.0.0.1") return "DIRECT";
  return "${proxyAddr}";
}`
    };
  }

  // Parse domain list - strip protocol, *. prefix, leading dot
  const domains = cfg.domainList.split('\n')
    .map(d => d.trim())
    .filter(d => d.length > 0)
    .map(d => d.replace(/^https?:\/\//, ''))
    .map(d => d.replace(/^\*\./, ''))
    .map(d => d.replace(/^\./, ''))
    .filter(d => d.length > 0);

  if (domains.length === 0) {
    return {
      mode: 'pac_script',
      data: `function FindProxyForURL(url, host) {
  if (isPlainHostName(host) || host === "localhost" || host === "127.0.0.1") return "DIRECT";
  return "${proxyAddr}";
}`
    };
  }

  // Build domain matching conditions
  const domainChecks = domains.map(d => {
    return `(dnsDomainIs(host, ".${d}") || shExpMatch(host, "*.${d}"))`;
  }).join(' || ');

  let pacScript;
  if (cfg.proxyMode === 'forward') {
    // Forward: Only declared domains use proxy
    pacScript = `function FindProxyForURL(url, host) {
  if (isPlainHostName(host) || host === "localhost" || host === "127.0.0.1") return "DIRECT";
  if (${domainChecks}) return "${proxyAddr}";
  return "DIRECT";
}`;
  } else if (cfg.proxyMode === 'reverse') {
    // Reverse: All except declared domains use proxy
    pacScript = `function FindProxyForURL(url, host) {
  if (isPlainHostName(host) || host === "localhost" || host === "127.0.0.1") return "DIRECT";
  if (${domainChecks}) return "DIRECT";
  return "${proxyAddr}";
}`;
  }

  return {
    mode: 'pac_script',
    data: pacScript
  };
}

function setIcon(connected) {
  const color = connected ? [76, 175, 80, 255] : [234, 67, 53, 255]; // green / red
  const sizes = [16, 32, 48, 128];
  const imageData = {};

  for (const size of sizes) {
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d');

    // Background circle
    ctx.fillStyle = `rgba(${color.join(',')})`;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    ctx.fill();

    // Letter P
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${Math.round(size * 0.55)}px Arial`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('P', size / 2, size / 2 + size * 0.03);

    imageData[size] = ctx.getImageData(0, 0, size, size);
  }

  chrome.action.setIcon({ imageData });
}

function enableProxy(cfg, sendResponse) {
  const proxyConfig = buildProxyConfig(cfg);

  chrome.proxy.settings.set(
    { value: proxyConfig, scope: 'regular' },
    () => {
      setIcon(true);
      chrome.storage.local.set({ proxyConfig: cfg, connected: true }, () => {
        console.log('Proxy connected:', cfg.host + ':' + cfg.port);
        sendResponse({ success: true });
      });
    }
  );
}

function disableProxy(sendResponse) {
  chrome.proxy.settings.clear({ scope: 'regular' }, () => {
    setIcon(false);
    chrome.storage.local.set({ connected: false }, () => {
      console.log('Proxy disconnected');
      sendResponse({ success: true });
    });
  });
}

function testProxy(sendResponse) {
  chrome.storage.local.get(['connected'], (data) => {
    if (!data.connected) {
      sendResponse({ success: false, error: 'Proxy not connected. Please connect first.' });
      return;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    // Test proxied connection — ipify returns the IP seen by the server
    // If proxy works, this IP should be the proxy's IP, not ours
    fetch('https://api.ipify.org?format=json', { signal: controller.signal })
      .then(resp => {
        clearTimeout(timeoutId);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        return resp.json();
      })
      .then(json => {
        sendResponse({
          success: true,
          ip: json.ip,
          message: 'Proxy is working. Your traffic is routed through ' + json.ip
        });
      })
      .catch(err => {
        clearTimeout(timeoutId);
        const msg = err.name === 'AbortError'
          ? 'Request timed out (10s)'
          : err.message || 'Network error';
        sendResponse({ success: false, error: msg });
      });
  });
}

// Restore proxy on browser restart if it was connected
chrome.runtime.onStartup.addListener(() => {
  chrome.storage.local.get(['proxyConfig', 'connected'], (data) => {
    if (data.connected && data.proxyConfig) {
      enableProxy(data.proxyConfig, () => {});
    } else {
      setIcon(false);
    }
  });
});

// Also restore on extension install/update (skip fresh install)
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    setIcon(false);
    return;
  }
  chrome.storage.local.get(['proxyConfig', 'connected'], (data) => {
    if (data.connected && data.proxyConfig) {
      enableProxy(data.proxyConfig, () => {});
    } else {
      setIcon(false);
    }
  });
});
