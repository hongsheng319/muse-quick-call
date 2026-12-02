const statusBadge = document.getElementById('status-badge');
const msgBox = document.getElementById('msg-box');

function setMsg(text) {
  msgBox.textContent = text || '';
}

function refreshShortcuts() {
  chrome.commands.getAll((commands) => {
    for (const c of commands || []) {
      const el = document.getElementById('key-' + c.name);
      if (el) el.textContent = c.shortcut || '未设置';
    }
  });
}

function forwardToPage(payload, cb) {
  chrome.runtime.sendMessage({ type: 'POPUP_FORWARD', payload }, (res) => {
    if (chrome.runtime.lastError) {
      setMsg('通信失败');
      if (cb) cb(null);
      return;
    }
    if (cb) cb(res);
  });
}

function refreshStatus() {
  forwardToPage({ type: 'GET_STATUS' }, (res) => {
    if (!res || !res.ok) {
      statusBadge.textContent = '未打开网页';
      statusBadge.className = 'badge warn';
      return;
    }
    statusBadge.textContent = res.inCall ? '通话中' : '已连接';
    statusBadge.className = 'badge ok';

    for (const key of ['start_call', 'end_call', 'toggle_mute']) {
      const btn = document.getElementById('bind-' + key);
      if (!btn) continue;
      if (res.bindings && res.bindings[key]) {
        btn.classList.add('bound');
        btn.textContent = '已绑';
      } else {
        btn.classList.remove('bound');
        btn.textContent = '绑定';
      }
    }
  });
}

document.querySelectorAll('[data-action]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const action = btn.getAttribute('data-action');
    setMsg('执行中...');
    chrome.runtime.sendMessage({ type: 'POPUP_ACTION', action }, (res) => {
      if (chrome.runtime.lastError) {
        setMsg('执行失败');
        return;
      }
      setMsg(res && res.message ? res.message : '已执行');
      setTimeout(refreshStatus, 400);
    });
  });
});

document.querySelectorAll('[data-bind]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.getAttribute('data-bind');
    forwardToPage({ type: 'START_BIND', target }, (res) => {
      if (res && res.ok) {
        window.close();
      } else {
        setMsg(res && res.message ? res.message : '请先打开 muse.ai 页面');
      }
    });
  });
});

document.getElementById('btn-shortcuts').addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

document.getElementById('btn-reset').addEventListener('click', () => {
  forwardToPage({ type: 'CLEAR_BINDINGS' }, () => {
    setMsg('已清除绑定');
    refreshStatus();
  });
});

refreshShortcuts();
refreshStatus();
