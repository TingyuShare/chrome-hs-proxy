const $ = (id) => document.getElementById(id);

// Load saved settings on popup open
document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.local.get(['proxyConfig', 'connected'], (data) => {
    if (data.proxyConfig) {
      $('scheme').value = data.proxyConfig.scheme || 'http';
      $('host').value = data.proxyConfig.host || '';
      $('port').value = data.proxyConfig.port || '';
      $('username').value = data.proxyConfig.username || '';
      $('password').value = data.proxyConfig.password || '';
      $('proxyMode').value = data.proxyConfig.proxyMode || 'all';
      $('domainList').value = data.proxyConfig.domainList || '';
    }
    updateStatus(data.connected === true);
  });
});

function updateStatus(connected) {
  const el = $('status');
  if (connected) {
    el.textContent = 'Proxy: Connected';
    el.className = 'status-bar on';
  } else {
    el.textContent = 'Proxy: Disconnected';
    el.className = 'status-bar off';
  }
}

function getConfig() {
  return {
    scheme: $('scheme').value,
    host: $('host').value.trim(),
    port: parseInt($('port').value, 10),
    username: $('username').value.trim(),
    password: $('password').value,
    proxyMode: $('proxyMode').value,
    domainList: $('domainList').value.trim()
  };
}

function validate(cfg) {
  if (!cfg.host) return 'Host is required';
  if (!cfg.port || cfg.port < 1 || cfg.port > 65535) return 'Valid port (1-65535) is required';
  return null;
}

function setButtonsDisabled(disabled) {
  ['btnConnect', 'btnDisconnect', 'btnSave', 'btnTest'].forEach(id => {
    $(id).disabled = disabled;
    $(id).style.opacity = disabled ? '0.5' : '1';
    $(id).style.cursor = disabled ? 'not-allowed' : 'pointer';
  });
}

// Connect (auto-saves config)
$('btnConnect').addEventListener('click', () => {
  const cfg = getConfig();
  const err = validate(cfg);
  if (err) { alert(err); return; }

  setButtonsDisabled(true);
  chrome.storage.local.set({ proxyConfig: cfg }, () => {
    chrome.runtime.sendMessage({ action: 'connect', config: cfg }, (res) => {
      setButtonsDisabled(false);
      if (chrome.runtime.lastError) {
        alert('Error: ' + chrome.runtime.lastError.message);
        return;
      }
      if (res && res.success) {
        updateStatus(true);
      }
    });
  });
});

// Disconnect
$('btnDisconnect').addEventListener('click', () => {
  setButtonsDisabled(true);
  chrome.runtime.sendMessage({ action: 'disconnect' }, (res) => {
    setButtonsDisabled(false);
    if (res && res.success) {
      updateStatus(false);
    }
  });
});

// Save settings only (without connecting)
$('btnSave').addEventListener('click', () => {
  const cfg = getConfig();
  chrome.storage.local.set({ proxyConfig: cfg }, () => {
    $('testResult').textContent = 'Settings saved';
    $('testResult').className = 'success';
  });
});

// Test connection
$('btnTest').addEventListener('click', () => {
  const result = $('testResult');
  result.textContent = 'Testing...';
  result.className = 'testing';
  setButtonsDisabled(true);

  chrome.runtime.sendMessage({ action: 'test' }, (res) => {
    setButtonsDisabled(false);
    if (chrome.runtime.lastError) {
      result.textContent = 'Error: ' + chrome.runtime.lastError.message;
      result.className = 'fail';
      return;
    }
    if (res && res.success) {
      result.innerHTML = res.message + '<br>IP: <strong>' + res.ip + '</strong>';
      result.className = 'success';
    } else {
      result.textContent = 'Test failed: ' + (res ? res.error : 'Unknown error');
      result.className = 'fail';
    }
  });
});
