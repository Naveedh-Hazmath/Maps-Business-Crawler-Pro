chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Forward messages from content script to popup
  if (['PROGRESS', 'RESULT', 'BATCH_DONE', 'FINISHED', 'LOG', 'NO_WHATSAPP', 'WEB_SCAN_RESULT'].includes(msg.type)) {
    // Re-broadcast to all extension views (popup)
    chrome.runtime.sendMessage(msg).catch(() => {});
  }

  // Fetch a website's HTML
  if (msg.type === 'FETCH_URL') {
    fetchURL(msg.url).then(result => {
      sendResponse(result);
    }).catch(err => {
      sendResponse({ html: null, error: err.message });
    });
    return true; // async
  }
});

async function fetchURL(url) {
  try {
    if (!url.startsWith('http')) url = 'https://' + url;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }
    });

    clearTimeout(timer);
    const html = await resp.text();
    return { html, url: resp.url };
  } catch (e) {
    // Retry with/without www
    try {
      const alt = url.includes('://www.') ? url.replace('://www.', '://') : url.replace('://', '://www.');
      const resp = await fetch(alt, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
      });
      const html = await resp.text();
      return { html, url: resp.url };
    } catch (e2) {
      return { html: null, error: e2.message };
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  console.log('Maps Business Crawler Pro installed');
});