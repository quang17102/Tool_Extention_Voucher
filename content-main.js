// Runs in the page's MAIN world so it shares window.fetch / XMLHttpRequest
// with Shopee's own scripts. This lets us read the real API response
// (with all anti-bot headers intact) instead of re-issuing the request.
(function () {
  const TARGET = '/api/v2/voucher_wallet/get_voucher_detail';
  const EVENT_NAME = '__svw_voucher_data';

  function emit(json) {
    try {
      document.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: JSON.stringify(json) }));
    } catch (e) {
      // ignore malformed payloads
    }
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const promise = origFetch.apply(this, arguments);
      if (url.indexOf(TARGET) !== -1) {
        promise
          .then((res) => res.clone().json())
          .then(emit)
          .catch(() => {});
      }
      return promise;
    };
  }

  const OrigXHR = window.XMLHttpRequest;
  if (OrigXHR) {
    const origOpen = OrigXHR.prototype.open;
    const origSend = OrigXHR.prototype.send;

    OrigXHR.prototype.open = function (method, url) {
      this.__svw_url = url;
      return origOpen.apply(this, arguments);
    };

    OrigXHR.prototype.send = function () {
      if (this.__svw_url && String(this.__svw_url).indexOf(TARGET) !== -1) {
        this.addEventListener('load', function () {
          try {
            emit(JSON.parse(this.responseText));
          } catch (e) {
            // ignore malformed payloads
          }
        });
      }
      return origSend.apply(this, arguments);
    };
  }
})();
