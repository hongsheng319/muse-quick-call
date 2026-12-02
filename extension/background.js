// 后台服务 v2.2：全局快捷键路由 + 最小化窗口唤醒 + 图标角标即时反馈

const MUSE_URL_PATTERNS = ['https://muse.ai/*', 'https://*.muse.ai/*'];
let badgeTimer = null;

// 在扩展图标上闪现状态角标，在任意标签页/软件下都能直观确认快捷键已触发
function flashBadge(text, bgColor, duration = 2200) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color: bgColor });
  if (badgeTimer) clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => {
    chrome.action.setBadgeText({ text: '' });
  }, duration);
}

// 查找已打开的 Muse.ai 标签页（优先小窗或当前活动标签）
async function findMuseTab() {
  const tabs = await chrome.tabs.query({ url: MUSE_URL_PATTERNS });
  if (!tabs || tabs.length === 0) return null;

  const miniTab = tabs.find((t) => (t.url || '').includes('mini=1'));
  if (miniTab) return miniTab;

  for (const tab of tabs) {
    try {
      const win = await chrome.windows.get(tab.windowId);
      if (win && win.type === 'popup') return tab;
    } catch (_) {}
  }

  return tabs.find((t) => t.active) || tabs[0];
}

// 热注入最新 content script（扩展刷新后无需手动 F5 刷新网页）
async function ensureInjected(tabId) {
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['mini.css'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    return true;
  } catch (_) {
    return false;
  }
}

async function sendToTabWithRetry(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch (_) {
    const ok = await ensureInjected(tabId);
    if (!ok) return null;
    try {
      return await chrome.tabs.sendMessage(tabId, payload);
    } catch (_) {
      return null;
    }
  }
}

// 执行三大核心动作：start_call / end_call / toggle_mute
async function dispatchAction(action) {
  let tab = await findMuseTab();

  // 如果还没打开 muse.ai，按“开启通话”时自动弹出小窗并拨号
  if (!tab) {
    if (action === 'start_call') {
      const { savedUrl } = await chrome.storage.local.get('savedUrl');
      const base =
        savedUrl && savedUrl.startsWith('https://') ? savedUrl.split('#')[0] : 'https://muse.ai/';
      await chrome.windows.create({
        url: `${base}#mini=1&autocall=1`,
        type: 'popup',
        width: 260,
        height: 400,
        focused: true
      });
      flashBadge('ON', '#16a34a');
      return { ok: true, message: '已打开小窗并准备开启通话' };
    }
    flashBadge('!', '#f59e0b');
    return { ok: false, message: '未找到已打开的 muse.ai 页面' };
  }

  // 如果 muse.ai 所在窗口被最小化了，无焦点恢复它以保证页面布局和音频正常响应
  try {
    const win = await chrome.windows.get(tab.windowId);
    if (win && win.state === 'minimized') {
      await chrome.windows.update(win.id, { state: 'normal', focused: false });
    }
  } catch (_) {}

  const res = await sendToTabWithRetry(tab.id, { type: 'MUSE_ACTION', action });
  if (!res) {
    flashBadge('!', '#ef4444');
    return { ok: false, message: '请刷新一下 muse.ai 网页再试' };
  }

  if (res.ok) {
    if (action === 'start_call') flashBadge('ON', '#16a34a');
    else if (action === 'end_call') flashBadge('OFF', '#ef4444');
    else if (action === 'toggle_mute') flashBadge('M', '#2563eb');
  } else {
    flashBadge('!', '#f59e0b');
  }

  return res;
}

// 监听全局快捷键（在任何软件中按都生效）
chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'start_call' || command === 'end_call' || command === 'toggle_mute') {
    await dispatchAction(command);
  }
});

// 监听来自弹窗与内容脚本的消息
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'POPUP_ACTION') {
    dispatchAction(msg.action).then(sendResponse);
    return true;
  }

  if (msg.type === 'POPUP_FORWARD') {
    findMuseTab().then(async (tab) => {
      if (!tab) {
        sendResponse({ ok: false, message: '未找到 muse.ai 网页' });
        return;
      }
      try {
        if (msg.payload && msg.payload.type === 'START_BIND') {
          await chrome.windows.update(tab.windowId, { focused: true });
          await chrome.tabs.update(tab.id, { active: true });
        }
        const res = await sendToTabWithRetry(tab.id, msg.payload);
        sendResponse(res || { ok: false, message: '请刷新 muse.ai 网页后再试' });
      } catch (_) {
        sendResponse({ ok: false, message: '请刷新 muse.ai 网页后再试' });
      }
    });
    return true;
  }

  if (msg.type === 'GET_COMMANDS') {
    chrome.commands.getAll((commands) => {
      const map = {};
      for (const c of commands || []) {
        if (c.name) map[c.name] = c.shortcut || '未设置';
      }
      sendResponse({ ok: true, commands: map });
    });
    return true;
  }

  if (msg.type === 'SAVE_MUSE_URL' && msg.url) {
    chrome.storage.local.set({ savedUrl: msg.url });
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
