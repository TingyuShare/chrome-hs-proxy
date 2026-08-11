const $ = (id) => document.getElementById(id);

document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.local.get(['proxyConfig', 'connected'], (data) => {
    if (data.proxyConfig) {
      $('proxyUrl').value = data.proxyConfig.proxyUrl || '';
      $('domainList').value = data.proxyConfig.domainList || '';
    }
    updateStatus(data.connected === true, !data.proxyConfig?.domainList);
    chrome.runtime.sendMessage({ action: 'setIcon', connected: data.connected === true && !!data.proxyConfig?.domainList });
  });
});

function updateStatus(connected, noDomains) {
  const el = $('status');
  if (connected) {
    el.textContent = 'Proxy: Connected';
    el.className = 'status-bar on';
  } else if (noDomains) {
    el.textContent = 'Proxy: No domains configured';
    el.className = 'status-bar off';
  } else {
    el.textContent = 'Proxy: Disconnected';
    el.className = 'status-bar off';
  }
}

$('btnApply').addEventListener('click', () => {
  const proxyUrl = $('proxyUrl').value.trim();
  const domainList = $('domainList').value.trim();

  const btn = $('btnApply');
  const result = $('testResult');
  const connecting = !!proxyUrl;

  btn.disabled = true;
  btn.textContent = connecting ? 'Applying...' : 'Disconnecting...';
  result.textContent = connecting ? 'Testing connection...' : 'Disconnecting...';
  result.className = 'testing';

  chrome.runtime.sendMessage(
    { action: 'apply', proxyUrl: proxyUrl, domainList: domainList },
    (res) => {
      btn.disabled = false;
      btn.textContent = 'Apply';
      if (chrome.runtime.lastError) {
        result.textContent = 'Error: ' + chrome.runtime.lastError.message;
        result.className = 'fail';
        return;
      }
      if (res && res.success) {
        if (res.disconnected) {
          updateStatus(false, res.noDomains);
          if (res.noDomains) {
            result.textContent = 'No domains specified. Proxy disabled.';
          } else {
            result.textContent = 'Proxy disconnected';
          }
          result.className = 'success';
        } else {
          updateStatus(true);
          if (res.ip === 'N/A (auth proxy)') {
            result.textContent = 'Proxy configured with auth. IP test skipped.';
          } else {
            result.innerHTML = 'Connected. IP: <strong>' + res.ip + '</strong>';
          }
          result.className = 'success';
        }
      } else {
        result.textContent = 'Failed: ' + (res ? res.error : 'Unknown error');
        result.className = 'fail';
      }
    }
  );
});
