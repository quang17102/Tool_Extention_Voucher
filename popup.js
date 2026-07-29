const intervalEl = document.getElementById('interval');
const statusEl = document.getElementById('status');
const resultsBody = document.getElementById('resultsBody');
const btnStart = document.getElementById('btnStart');
const btnStop = document.getElementById('btnStop');
const btnCheckNow = document.getElementById('btnCheckNow');
const btnReload = document.getElementById('btnReload');

function isValidLink(url) {
  return typeof url === 'string' && /^https:\/\/shopee\.vn\//i.test(url.trim());
}

function fmtPercent(v) {
  return v === null || v === undefined ? '-' : String(v);
}

function fmtTime(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function sendMessage(msg) {
  return chrome.runtime.sendMessage(msg);
}

function render(state) {
  if (state.configError) {
    statusEl.textContent = state.configError;
  } else if (!state.running) {
    statusEl.textContent = `Đang dừng — ${(state.links || []).length} link đã nạp từ file`;
  } else if (state.pending) {
    statusEl.textContent = `Đang quét danh sách — link hiện tại: ${state.pending.url}`;
  } else if (state.passInProgress) {
    statusEl.textContent = 'Đang quét danh sách...';
  } else {
    statusEl.textContent = `Đang chạy — cứ mỗi ${state.intervalMinutes} phút sẽ quét lại toàn bộ danh sách. Đang chờ chu kỳ tiếp theo.`;
  }

  resultsBody.innerHTML = '';
  const links = state.links || [];
  links.forEach((item, i) => {
    const url = (item.url || '').trim();
    const type = item.type || '';
    const row = document.createElement('tr');
    const result = state.results ? state.results[url] : null;
    const isPending = state.pending && state.pending.url === url;

    let badge, voucherCell, usedCell, timeCell;

    if (!isValidLink(url)) {
      badge = '<span class="badge badge-invalid">Link không hợp lệ</span>';
      voucherCell = '-';
      usedCell = '-';
      timeCell = '-';
    } else if (isPending) {
      badge = '<span class="badge badge-pending">Đang kiểm tra...</span>';
      voucherCell = result ? (result.voucherCode || '-') : '-';
      usedCell = result ? fmtPercent(result.percentageUsed) : '-';
      timeCell = result ? fmtTime(result.lastChecked) : '-';
    } else if (result && result.status === 'ok') {
      voucherCell = result.voucherCode || '-';
      usedCell = fmtPercent(result.percentageUsed);
      timeCell = fmtTime(result.lastChecked);
      if (result.syncError) {
        badge = `<span class="badge badge-error" title="${result.syncError.replace(/"/g, '&quot;')}">OK, lỗi đồng bộ</span>`;
      } else {
        badge = '<span class="badge badge-ok">Đã đồng bộ</span>';
      }
    } else if (result && result.status === 'error') {
      badge = `<span class="badge badge-error" title="${(result.errorMsg || '').replace(/"/g, '&quot;')}">Lỗi</span>`;
      voucherCell = '-';
      usedCell = '-';
      timeCell = fmtTime(result.lastChecked);
    } else {
      badge = '<span class="badge">Chưa kiểm tra</span>';
      voucherCell = '-';
      usedCell = '-';
      timeCell = '-';
    }

    const linkText = url.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const linkTitle = url.replace(/"/g, '&quot;');
    const typeText = (type || '-').replace(/&/g, '&amp;').replace(/</g, '&lt;');
    row.innerHTML = `
      <td>${i + 1}<span class="link-cell" title="${linkTitle}">${linkText}</span></td>
      <td>${voucherCell}</td>
      <td>${typeText}</td>
      <td>${usedCell}</td>
      <td>${badge}</td>
      <td>${timeCell}</td>
    `;
    resultsBody.appendChild(row);
  });
}

async function refresh() {
  const state = await sendMessage({ type: 'GET_STATE' });
  if (!state) return;
  if (document.activeElement !== intervalEl) {
    intervalEl.value = state.intervalMinutes || 5;
  }
  render(state);
}

btnStart.addEventListener('click', async () => {
  const intervalMinutes = Math.max(1, Number(intervalEl.value) || 1);
  await sendMessage({ type: 'START', intervalMinutes });
  refresh();
});

btnStop.addEventListener('click', async () => {
  await sendMessage({ type: 'STOP' });
  refresh();
});

btnCheckNow.addEventListener('click', async () => {
  await sendMessage({ type: 'CHECK_NOW' });
  refresh();
});

btnReload.addEventListener('click', async () => {
  await sendMessage({ type: 'RELOAD_LINKS' });
  refresh();
});

refresh();
setInterval(refresh, 2000);
