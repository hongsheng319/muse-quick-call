(() => {
  'use strict';

  if (window.__PEPPA_WIDGET_V22__) return;
  window.__PEPPA_WIDGET_V22__ = true;

  const STORAGE_KEY_BINDINGS = 'peppa_v2_bindings';
  const LEGACY_STORAGE_KEY = 'peppa_custom_selectors';

  let bindings = {};
  let isMiniMode = false;
  let currentCardEl = null;
  let toastTimer = null;
  let autoCallDone = false;

  // 点选绑定状态
  let bindingKey = null;
  let hoveredEl = null;

  const KEY_LABELS = {
    start_call: '开启通话按钮（右上角电话图标）',
    end_call: '挂断通话按钮（红框右下红色电话）',
    toggle_mute: '静音通话按钮（红框底部中间麦克风）'
  };

  // ==================== 异步加载并自动继承旧版绑定 ====================

  const readyPromise = (async () => {
    try {
      const data = await chrome.storage.local.get([STORAGE_KEY_BINDINGS, LEGACY_STORAGE_KEY]);
      const v2 = data[STORAGE_KEY_BINDINGS] || {};
      const legacy = data[LEGACY_STORAGE_KEY] || {};

      bindings = { ...v2 };
      // 自动继承 v1.0 校准成功的拨号按钮，避免升级后丢绑定
      let migrated = false;
      if (!bindings.start_call && legacy.callStart) {
        bindings.start_call = legacy.callStart;
        migrated = true;
      }
      if (!bindings.end_call && legacy.hangup) {
        bindings.end_call = legacy.hangup;
        migrated = true;
      }
      if (!bindings.toggle_mute && legacy.mute) {
        bindings.toggle_mute = legacy.mute;
        migrated = true;
      }
      if (migrated) {
        await chrome.storage.local.set({ [STORAGE_KEY_BINDINGS]: bindings });
      }
    } catch (_) {}
  })();

  // ==================== 工具函数 ====================

  function showToast(text, duration = 1600) {
    let el = document.getElementById('peppa-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'peppa-toast';
      document.documentElement.appendChild(el);
    }
    el.textContent = text;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), duration);
  }

  function isOwnOverlay(el) {
    return Boolean(
      el.closest('#peppa-standby-overlay') ||
        el.closest('#peppa-mini-toolbar') ||
        el.closest('#peppa-toast') ||
        el.closest('#peppa-calibrate-banner')
    );
  }

  function isStyleVisible(el) {
    if (!el || !el.isConnected || isOwnOverlay(el)) return false;
    const st = window.getComputedStyle(el);
    return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
  }

  function isVisible(el) {
    if (!isStyleVisible(el)) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 8 && r.height >= 8;
  }

  function isRedColor(colorStr) {
    if (!colorStr) return false;
    const m = colorStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
    if (!m) return false;
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    return r >= 170 && g <= 95 && b <= 95 && r - g >= 80;
  }

  function hasRedVisual(el) {
    if (!el) return false;
    const nodes = [el, ...el.querySelectorAll('svg, path, circle, rect, span')];
    for (const n of nodes) {
      const st = window.getComputedStyle(n);
      if (
        isRedColor(st.color) ||
        isRedColor(st.backgroundColor) ||
        isRedColor(st.fill) ||
        isRedColor(st.stroke)
      ) {
        return true;
      }
      const fill = (n.getAttribute('fill') || '').toLowerCase();
      const stroke = (n.getAttribute('stroke') || '').toLowerCase();
      if (/^#([def][0-9a-f][0-5][0-9a-f][0-5][0-9a-f]|[def][0-4][0-4])$/i.test(fill) || fill === 'red') {
        return true;
      }
      if (/^#([def][0-9a-f][0-5][0-9a-f][0-5][0-9a-f]|[def][0-4][0-4])$/i.test(stroke) || stroke === 'red') {
        return true;
      }
    }
    return false;
  }

  function getLabelText(el) {
    if (!el) return '';
    return [
      el.getAttribute('aria-label') || '',
      el.getAttribute('title') || '',
      el.getAttribute('data-testid') || '',
      el.textContent || ''
    ]
      .join(' ')
      .trim();
  }

  function triggerClick(el) {
    if (!el) return false;
    try {
      el.focus({ preventScroll: true });
    } catch (_) {}
    const opts = { bubbles: true, cancelable: true, view: window };
    el.dispatchEvent(new PointerEvent('pointerdown', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    el.dispatchEvent(new PointerEvent('pointerup', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    el.click();
    return true;
  }

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    const testId = el.getAttribute('data-testid');
    if (testId) return `[data-testid="${CSS.escape(testId)}"]`;
    const aria = el.getAttribute('aria-label');
    if (aria) {
      const sel = `${el.tagName.toLowerCase()}[aria-label="${CSS.escape(aria)}"]`;
      if (document.querySelectorAll(sel).length === 1) return sel;
    }
    if (el.id && !/^\d|:/.test(el.id)) return `#${CSS.escape(el.id)}`;

    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && cur !== document.body && depth < 6) {
      let part = cur.tagName.toLowerCase();
      const parent = cur.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (siblings.length > 1) {
          part += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
        }
      }
      parts.unshift(part);
      cur = parent;
      depth++;
    }
    return parts.join(' > ');
  }

  // ==================== 精准按钮查找（兼容后台标签页与已绑定选择器） ====================

  function queryBound(key) {
    const sel = bindings[key];
    if (!sel) return null;
    try {
      const el = document.querySelector(sel);
      // 已手动绑定的按钮在后台/非聚焦标签页下也直接生效，不因 rect 暂为 0 拒绝
      if (el && isStyleVisible(el)) return el;
    } catch (_) {}
    return null;
  }

  // 严格识别通话卡片底部 3 按钮：必须均为图标按钮 + 同行紧邻 + 最右侧必须是红色挂断键
  function detectActiveCallTrio() {
    const iconBtns = Array.from(document.querySelectorAll('button, [role="button"]')).filter((el) => {
      if (!isVisible(el)) return false;
      const r = el.getBoundingClientRect();
      const txt = (el.textContent || '').trim();
      return (
        r.width >= 22 &&
        r.width <= 76 &&
        r.height >= 22 &&
        r.height <= 76 &&
        txt.length <= 4 &&
        Boolean(el.querySelector('svg'))
      );
    });

    for (let i = 0; i < iconBtns.length; i++) {
      const base = iconBtns[i];
      const rb = base.getBoundingClientRect();
      const yb = rb.top + rb.height / 2;

      const row = iconBtns
        .filter((b) => {
          const r = b.getBoundingClientRect();
          const y = r.top + r.height / 2;
          return Math.abs(y - yb) <= 14 && Math.abs(r.left - rb.left) <= 200;
        })
        .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);

      if (row.length === 3) {
        const [leftBtn, midBtn, rightBtn] = row;
        const span = rightBtn.getBoundingClientRect().right - leftBtn.getBoundingClientRect().left;
        if (span < 70 || span > 280) continue;

        if (hasRedVisual(rightBtn)) {
          return { speaker: leftBtn, mute: midBtn, hangup: rightBtn };
        }
      }
    }
    return null;
  }

  function findCallCardFromHangup(hangupBtn) {
    if (!hangupBtn) return null;
    let cur = hangupBtn.parentElement;
    let best = null;
    let depth = 0;
    while (cur && cur !== document.body && depth < 8) {
      const r = cur.getBoundingClientRect();
      const isPage = r.width > window.innerWidth * 0.85 && r.height > window.innerHeight * 0.85;
      if (!isPage && r.width >= 150 && r.width <= 480 && r.height >= 200 && r.height <= 640) {
        best = cur;
        const st = window.getComputedStyle(cur);
        if (st.position === 'fixed' || st.position === 'absolute' || (st.boxShadow && st.boxShadow !== 'none')) {
          return cur;
        }
      }
      cur = cur.parentElement;
      depth++;
    }
    return best;
  }

  function findStartCallBtn() {
    const bound = queryBound('start_call');
    if (bound) return bound;

    const btns = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isStyleVisible);

    // 1. 关键词匹配（严格排除礼物、邀请、关闭、挂断）
    const byLabel = btns.find((b) => {
      const txt = getLabelText(b);
      if (/gift|invite|reward|close|end|hang|礼物|邀请|关闭|挂断|结束/i.test(txt)) return false;
      return /call|phone|voice|audio\s*chat|通话|打电话|语音|拨号/i.test(txt);
    });
    if (byLabel) return byLabel;

    // 2. 顶部栏紧密相邻的一对圆形图标按钮：[电话听筒, 礼物盒]，取左边那个
    const topBtns = btns
      .filter((b) => {
        if (!isVisible(b)) return false;
        const r = b.getBoundingClientRect();
        return (
          r.top >= 0 &&
          r.top < 150 &&
          r.width >= 22 &&
          r.width <= 64 &&
          r.height >= 22 &&
          r.height <= 64 &&
          Boolean(b.querySelector('svg')) &&
          !/gift|invite|reward|close|礼物|邀请|关闭/i.test(getLabelText(b))
        );
      })
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);

    for (let i = 0; i < topBtns.length - 1; i++) {
      const rL = topBtns[i].getBoundingClientRect();
      const rR = topBtns[i + 1].getBoundingClientRect();
      const gap = rR.left - rL.right;
      if (Math.abs(rR.top - rL.top) <= 16 && gap >= 0 && gap <= 44) {
        return topBtns[i];
      }
    }
    return null;
  }

  function findEndCallBtn() {
    const bound = queryBound('end_call');
    if (bound) return bound;

    const trio = detectActiveCallTrio();
    if (trio && trio.hangup) return trio.hangup;

    const btns = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isStyleVisible);
    return (
      btns.find((b) => /hang\s?up|end\s?call|disconnect|挂断|结束通话/i.test(getLabelText(b))) || null
    );
  }

  function findMuteBtn() {
    const bound = queryBound('toggle_mute');
    if (bound) return bound;

    const trio = detectActiveCallTrio();
    if (trio && trio.mute) return trio.mute;

    const btns = Array.from(document.querySelectorAll('button, [role="button"]')).filter((b) => {
      if (!isVisible(b)) return false;
      const r = b.getBoundingClientRect();
      if (r.bottom > window.innerHeight - 110) return false;
      return /mute|unmute|静音/i.test(getLabelText(b));
    });
    return btns[0] || null;
  }

  // ==================== 执行三大核心动作 ====================

  async function executeAction(action) {
    await readyPromise;

    if (action === 'start_call') {
      if (detectActiveCallTrio()) {
        showToast('📞 当前已经在通话中');
        return { ok: true, message: '当前已在通话中' };
      }
      const btn = findStartCallBtn();
      if (btn) {
        triggerClick(btn);
        showToast('📞 正在开启通话...');
        return { ok: true, message: '已触发开启通话' };
      }
      showToast('⚠️ 未找到电话图标，请点插件里的「绑定」', 2500);
      return { ok: false, message: '未找到开启通话按钮，请点插件里的“绑定”选一下电话图标' };
    }

    if (action === 'end_call') {
      const btn = findEndCallBtn();
      if (btn) {
        triggerClick(btn);
        showToast('📴 已挂断通话');
        return { ok: true, message: '已挂断通话' };
      }
      showToast('ℹ️ 未找到挂断按钮（确认通话中或点绑定）', 2200);
      return { ok: false, message: '未检测到挂断按钮（请确认正在通话中，或通话时点“绑定”）' };
    }

    if (action === 'toggle_mute') {
      const btn = findMuteBtn();
      if (btn) {
        triggerClick(btn);
        showToast('🎙️ 已切换静音');
        return { ok: true, message: '已切换静音' };
      }
      showToast('ℹ️ 未找到静音按钮（确认通话中或点绑定）', 2200);
      return { ok: false, message: '未检测到静音按钮（请确认正在通话中，或通话时点“绑定”）' };
    }

    return { ok: false, message: '未知指令' };
  }

  // ==================== 桌面小窗精简模式 ====================

  function checkIsMiniWindow() {
    if (location.hash.includes('mini=1') || location.search.includes('mini=1')) return true;
    return window.innerWidth <= 380 && window.innerHeight <= 560;
  }

  function ensureMiniStandbyUI() {
    if (!document.getElementById('peppa-standby-overlay')) {
      const overlay = document.createElement('div');
      overlay.id = 'peppa-standby-overlay';
      overlay.innerHTML = `
        <div class="peppa-avatar" id="peppa-standby-avatar">📞</div>
        <div class="peppa-title">Muse 快捷通话助手</div>
        <div class="peppa-subtitle">已置顶 · 点击直接通话</div>
        <button id="peppa-standby-call-btn" type="button">📞 开启通话</button>
        <div class="peppa-hints">
          <div><kbd id="peppa-hint-start">Ctrl+Shift+1</kbd> 开启通话</div>
          <div><kbd id="peppa-hint-end">Ctrl+Shift+2</kbd> 挂断通话</div>
          <div><kbd id="peppa-hint-mute">Ctrl+Shift+3</kbd> 静音通话</div>
        </div>
      `;
      document.documentElement.appendChild(overlay);
      overlay.querySelector('#peppa-standby-call-btn').addEventListener('click', () => {
        executeAction('start_call');
      });

      try {
        chrome.runtime.sendMessage({ type: 'GET_COMMANDS' }, (res) => {
          void chrome.runtime.lastError;
          if (!res || !res.ok || !res.commands) return;
          const setK = (id, v) => {
            const el = document.getElementById(id);
            if (el && v) el.textContent = v;
          };
          setK('peppa-hint-start', res.commands.start_call);
          setK('peppa-hint-end', res.commands.end_call);
          setK('peppa-hint-mute', res.commands.toggle_mute);
        });
      } catch (_) {}
    }

    const avatarBox = document.getElementById('peppa-standby-avatar');
    if (avatarBox && !avatarBox.dataset.synced) {
      const logoUrl = chrome.runtime.getURL('icons/icon128.png');
      avatarBox.innerHTML = `<img src="${logoUrl}" alt="Logo" />`;
      avatarBox.dataset.synced = '1';
    }

    if (!document.getElementById('peppa-mini-toolbar')) {
      const bar = document.createElement('div');
      bar.id = 'peppa-mini-toolbar';
      bar.innerHTML = `<button type="button" id="peppa-toggle-full-btn">完整页</button>`;
      document.documentElement.appendChild(bar);
      bar.querySelector('#peppa-toggle-full-btn').addEventListener('click', () => {
        isMiniMode = !isMiniMode;
        syncMiniView();
        bar.querySelector('#peppa-toggle-full-btn').textContent = isMiniMode ? '完整页' : '小窗模式';
      });
    }
  }

  function syncMiniView() {
    const html = document.documentElement;
    if (!isMiniMode) {
      html.classList.remove('peppa-mini-active', 'peppa-in-call');
      if (currentCardEl) {
        currentCardEl.classList.remove('peppa-mini-card');
        currentCardEl = null;
      }
      return;
    }

    ensureMiniStandbyUI();
    html.classList.add('peppa-mini-active');

    const trio = detectActiveCallTrio();
    const card = trio ? findCallCardFromHangup(trio.hangup) : null;
    if (card) {
      if (currentCardEl && currentCardEl !== card) {
        currentCardEl.classList.remove('peppa-mini-card');
      }
      currentCardEl = card;
      card.classList.add('peppa-mini-card');
      html.classList.add('peppa-in-call');
    } else {
      if (currentCardEl) {
        currentCardEl.classList.remove('peppa-mini-card');
        currentCardEl = null;
      }
      html.classList.remove('peppa-in-call');
    }
  }

  // ==================== 一键点选绑定（免 F12） ====================

  function stopBind() {
    bindingKey = null;
    document.documentElement.classList.remove('peppa-calibrating');
    if (hoveredEl) {
      hoveredEl.classList.remove('peppa-calibrate-hover');
      hoveredEl = null;
    }
    const b = document.getElementById('peppa-calibrate-banner');
    if (b) b.remove();
    document.removeEventListener('mousemove', onBindMove, true);
    document.removeEventListener('click', onBindClick, true);
    document.removeEventListener('keydown', onBindEsc, true);
  }

  function onBindMove(e) {
    if (!bindingKey) return;
    let target = e.target;
    if (!target || target.closest('#peppa-calibrate-banner')) return;
    const btn = target.closest('button, [role="button"]');
    if (btn) target = btn;
    if (hoveredEl !== target) {
      if (hoveredEl) hoveredEl.classList.remove('peppa-calibrate-hover');
      hoveredEl = target;
      hoveredEl.classList.add('peppa-calibrate-hover');
    }
  }

  function onBindClick(e) {
    if (!bindingKey) return;
    if (e.target.closest('#peppa-calibrate-banner')) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    let target = hoveredEl || e.target;
    const btn = target.closest('button, [role="button"]');
    if (btn) target = btn;

    const key = bindingKey;
    bindings[key] = buildSelector(target);
    chrome.storage.local.set({ [STORAGE_KEY_BINDINGS]: bindings });

    stopBind();
    showToast(`✅ 已绑定：${KEY_LABELS[key]}`, 2000);
  }

  function onBindEsc(e) {
    if (e.key === 'Escape') {
      stopBind();
      showToast('已取消绑定');
    }
  }

  function startBind(key) {
    stopBind();
    bindingKey = key;
    document.documentElement.classList.add('peppa-calibrating');

    const banner = document.createElement('div');
    banner.id = 'peppa-calibrate-banner';
    banner.innerHTML = `
      <span>请用鼠标点击网页上的：<b>${KEY_LABELS[key] || key}</b></span>
      <button type="button" id="peppa-cancel-cal">取消</button>
    `;
    document.documentElement.appendChild(banner);
    banner.querySelector('#peppa-cancel-cal').addEventListener('click', stopBind);

    document.addEventListener('mousemove', onBindMove, true);
    document.addEventListener('click', onBindClick, true);
    document.addEventListener('keydown', onBindEsc, true);
  }

  // ==================== 初始化与消息监听 ====================

  async function init() {
    await readyPromise;

    if (location.href.startsWith('https://')) {
      try {
        chrome.runtime.sendMessage({ type: 'SAVE_MUSE_URL', url: location.href }, () => {
          void chrome.runtime.lastError;
        });
      } catch (_) {}
    }

    isMiniMode = checkIsMiniWindow();
    syncMiniView();

    const observer = new MutationObserver(() => {
      if (isMiniMode) syncMiniView();
    });
    observer.observe(document.body, { childList: true, subtree: true });

    window.addEventListener('resize', () => {
      const next = checkIsMiniWindow();
      if (next !== isMiniMode) {
        isMiniMode = next;
        syncMiniView();
      }
    });

    if (location.hash.includes('autocall=1') && !autoCallDone) {
      let tries = 0;
      const timer = setInterval(() => {
        tries++;
        if (detectActiveCallTrio()) {
          autoCallDone = true;
          clearInterval(timer);
          return;
        }
        const btn = findStartCallBtn();
        if (btn) {
          autoCallDone = true;
          clearInterval(timer);
          triggerClick(btn);
          showToast('📞 已自动开启通话');
        } else if (tries >= 18) {
          clearInterval(timer);
        }
      }, 800);
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === 'MUSE_ACTION') {
      executeAction(msg.action).then(sendResponse);
      return true;
    }

    if (msg.type === 'GET_STATUS') {
      readyPromise.then(() => {
        sendResponse({
          ok: true,
          inCall: Boolean(detectActiveCallTrio()),
          bindings
        });
      });
      return true;
    }

    if (msg.type === 'START_BIND') {
      startBind(msg.target);
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'CLEAR_BINDINGS') {
      bindings = {};
      chrome.storage.local.remove([STORAGE_KEY_BINDINGS, LEGACY_STORAGE_KEY]);
      showToast('已重置绑定');
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  init();
})();
