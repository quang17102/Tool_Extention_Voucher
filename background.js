const STORAGE_KEY = 'svwState';
const CYCLE_ALARM = 'svw_cycle';
const TIMEOUT_ALARM = 'svw_timeout';
const RESPONSE_TIMEOUT_MINUTES = 0.5; // 30s to wait for the page to call the API
const CONFIG_FILE = 'voucher-config.json';

const DEFAULT_STATE = {
  links: [], // [{ url, type }], loaded from voucher-config.json
  supabaseConfig: null, // { url, apiKey }, loaded from voucher-config.json
  configError: null,
  intervalMinutes: 5,
  running: false,
  passInProgress: false,
  watcherTabId: null,
  pending: null, // { url, type, tabId, nextIndex, startedAt }
  results: {}, // url -> { status, voucherCode, promotionId, percentageUsed, title, errorMsg, syncError, lastChecked }
};

function isValidLink(url) {
  return typeof url === 'string' && /^https:\/\/shopee\.vn\//i.test(url.trim());
}

async function getState() {
  const obj = await chrome.storage.local.get(STORAGE_KEY);
  return obj[STORAGE_KEY] || { ...DEFAULT_STATE };
}

async function setState(patch) {
  const cur = await getState();
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  return next;
}

// Reads links + Supabase credentials from voucher-config.json, bundled next
// to this script. Editing that file (no extension reload needed) changes
// what gets checked and where results are synced on the next pass.
async function loadConfigFromFile() {
  const res = await fetch(chrome.runtime.getURL(CONFIG_FILE));
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const cfg = await res.json();
  const links = Array.isArray(cfg.links) ? cfg.links : [];
  const supabase = cfg.supabase || {};
  return {
    links,
    supabaseConfig: { url: supabase.url || '', apiKey: supabase.apiKey || '' },
  };
}

async function refreshConfig() {
  try {
    const { links, supabaseConfig } = await loadConfigFromFile();
    await setState({ links, supabaseConfig, configError: null });
    return true;
  } catch (e) {
    await setState({ configError: 'Không đọc được ' + CONFIG_FILE + ': ' + e.message });
    return false;
  }
}

async function ensureWatcherTab(url) {
  const state = await getState();
  const tabId = state.watcherTabId;
  if (tabId) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.url === url) {
        await chrome.tabs.reload(tabId, { bypassCache: true });
      } else {
        await chrome.tabs.update(tabId, { url });
      }
      return tabId;
    } catch (e) {
      // watcher tab was closed by the user; fall through and create a new one
    }
  }
  const tab = await chrome.tabs.create({ url, active: false });
  await setState({ watcherTabId: tab.id });
  return tab.id;
}

// Sends the fetched percentage_used to Supabase. Returns null on success,
// or an error message string on failure.
async function upsertVoucher(voucherCode, percentageUsed, type) {
  if (!type) {
    return 'Chưa cấu hình p_type cho link này';
  }
  const state = await getState();
  const supa = state.supabaseConfig || {};
  if (!supa.url || !supa.apiKey) {
    return `Chưa có cấu hình Supabase (kiểm tra ${CONFIG_FILE})`;
  }
  const endpoint = `${supa.url.replace(/\/$/, '')}/rest/v1/rpc/fn_upsert_voucher`;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apikey: supa.apiKey,
        Authorization: `Bearer ${supa.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_voucher: voucherCode,
        p_used: String(percentageUsed),
        p_type: type,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return `Supabase trả lỗi ${res.status}: ${text}`.slice(0, 300);
    }
    return null;
  } catch (e) {
    return 'Lỗi gọi Supabase: ' + e.message;
  }
}

// Checks links[idx], links[idx+1], ... in order, skipping invalid ones,
// until one is opened for checking or the list is exhausted (end of pass).
async function checkFromIndex(idx) {
  const state = await getState();
  if (!state.running) {
    await setState({ passInProgress: false });
    return;
  }
  const links = state.links || [];

  let i = idx;
  while (i < links.length && !isValidLink(links[i] && links[i].url)) {
    i++;
  }

  if (i >= links.length) {
    // Pass finished; wait for the next periodic cycle alarm.
    await setState({ passInProgress: false, pending: null });
    return;
  }

  const url = links[i].url.trim();
  const type = links[i].type || '';
  const nextIndex = i + 1;

  let tabId;
  try {
    tabId = await ensureWatcherTab(url);
  } catch (e) {
    const results = {
      ...state.results,
      [url]: { status: 'error', errorMsg: 'Không mở được tab: ' + e.message, lastChecked: Date.now() },
    };
    await setState({ results });
    await checkFromIndex(nextIndex);
    return;
  }

  await setState({
    passInProgress: true,
    pending: { url, type, tabId, nextIndex, startedAt: Date.now() },
  });

  chrome.alarms.create(TIMEOUT_ALARM, { delayInMinutes: RESPONSE_TIMEOUT_MINUTES });
}

async function startPass() {
  const state = await getState();
  if (!state.running) return;
  if (state.passInProgress) return; // previous pass still running, don't overlap

  const ok = await refreshConfig(); // pick up latest links/Supabase config from the file
  if (!ok) return;

  await setState({ passInProgress: true });
  await checkFromIndex(0);
}

function extractResult(payload) {
  const info = payload && payload.data && payload.data.voucher_basic_info;
  if (info) {
    return {
      status: 'ok',
      voucherCode: info.voucher_code,
      promotionId: info.promotionid,
      percentageUsed: info.percentage_used,
      title: info.icon_text || info.title || null,
      lastChecked: Date.now(),
    };
  }
  return {
    status: 'error',
    errorMsg: (payload && payload.error_msg) || 'Không đọc được dữ liệu voucher',
    lastChecked: Date.now(),
  };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (msg.type === 'VOUCHER_DATA') {
      const state = await getState();
      const pending = state.pending;
      if (pending && sender.tab && sender.tab.id === pending.tabId) {
        const result = extractResult(msg.payload);

        if (result.status === 'ok' && result.voucherCode) {
          result.syncError = await upsertVoucher(result.voucherCode.trim(), result.percentageUsed, pending.type);
        }

        const results = { ...state.results, [pending.url]: result };
        await chrome.alarms.clear(TIMEOUT_ALARM);
        await setState({ results, pending: null });
        await checkFromIndex(pending.nextIndex);
      }
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'GET_STATE') {
      sendResponse(await getState());
      return;
    }

    if (msg.type === 'RELOAD_LINKS') {
      await refreshConfig();
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'START') {
      const intervalMinutes = Math.max(1, Number(msg.intervalMinutes) || 1);
      await setState({ intervalMinutes, running: true, passInProgress: false, pending: null });
      chrome.alarms.create(CYCLE_ALARM, { periodInMinutes: intervalMinutes });
      await startPass();
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'STOP') {
      await setState({ running: false, passInProgress: false, pending: null });
      chrome.alarms.clear(CYCLE_ALARM);
      chrome.alarms.clear(TIMEOUT_ALARM);
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'CHECK_NOW') {
      const state = await getState();
      if (state.running) {
        chrome.alarms.create(CYCLE_ALARM, { periodInMinutes: state.intervalMinutes });
        await setState({ passInProgress: false, pending: null });
        await chrome.alarms.clear(TIMEOUT_ALARM);
        await startPass();
      }
      sendResponse({ ok: true });
      return;
    }
  })();
  return true; // keep the message channel open for the async sendResponse above
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === CYCLE_ALARM) {
    startPass();
  } else if (alarm.name === TIMEOUT_ALARM) {
    (async () => {
      const state = await getState();
      if (state.pending) {
        const results = {
          ...state.results,
          [state.pending.url]: {
            status: 'error',
            errorMsg: 'Hết thời gian chờ phản hồi từ Shopee',
            lastChecked: Date.now(),
          },
        };
        const nextIndex = state.pending.nextIndex;
        await setState({ results, pending: null });
        await checkFromIndex(nextIndex);
      }
    })();
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  const obj = await chrome.storage.local.get(STORAGE_KEY);
  if (!obj[STORAGE_KEY]) {
    await chrome.storage.local.set({ [STORAGE_KEY]: { ...DEFAULT_STATE } });
  }
  await refreshConfig();
});
