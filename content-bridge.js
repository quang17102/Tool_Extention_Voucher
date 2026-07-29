// Runs in the ISOLATED world (default), the only world with access to
// chrome.runtime. Relays the event dispatched by content-main.js (MAIN world)
// to the background service worker.
(function () {
  document.addEventListener('__svw_voucher_data', (e) => {
    let payload;
    try {
      payload = JSON.parse(e.detail);
    } catch (err) {
      return;
    }
    chrome.runtime.sendMessage({
      type: 'VOUCHER_DATA',
      payload,
      pageUrl: location.href,
    });
  });
})();
