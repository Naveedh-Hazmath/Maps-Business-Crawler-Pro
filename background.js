chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fwdTypes = ['PROGRESS','RESULT','BATCH_DONE','FINISHED','LOG','NO_WHATSAPP','WEB_SCAN_RESULT'];
  if (fwdTypes.includes(msg.type)) {
    chrome.runtime.sendMessage(msg).catch(() => {});
  }

  if (msg.type === 'FETCH_URL') {
    fetchURL(msg.url).then(r => sendResponse(r)).catch(e => sendResponse({ html: null, error: e.message }));
    return true;
  }

  if (msg.type === 'VERIFY_WA') {
    verifyWhatsApp(msg.phone).then(r => sendResponse(r)).catch(e => sendResponse({ verified: false, reason: e.message }));
    return true;
  }

  if (msg.type === 'OPEN_BUSINESS_TAB') {
    openBusinessTab(msg.url, msg.config).then(r => sendResponse(r)).catch(e => sendResponse({ error: e.message }));
    return true;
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
        'Accept': 'text/html,application/xhtml+xml'
      }
    });
    clearTimeout(timer);
    const html = await resp.text();
    return { html, url: resp.url };
  } catch (e) {
    try {
      const alt = url.includes('://www.') ? url.replace('://www.', '://') : url.replace('://', '://www.');
      const resp = await fetch(alt);
      return { html: await resp.text(), url: resp.url };
    } catch (e2) {
      return { html: null, error: e2.message };
    }
  }
}

/* =============== WHATSAPP WEB VERIFICATION =============== */
async function verifyWhatsApp(phone) {
  let clean = phone.replace(/[\s\-()]/g, '');
  if (!clean.startsWith('+') && clean.length < 10) {
    return { phone, verified: false, reason: 'needs_country_code' };
  }
  const urlPhone = clean.replace('+', '');

  return new Promise((resolve) => {
    const waURL = `https://web.whatsapp.com/send?phone=${urlPhone}`;
    let resolved = false;
    let checks = 0;

    chrome.tabs.create({ url: waURL, active: false }, (tab) => {
      if (!tab) {
        resolve({ phone, verified: false, reason: 'tab_failed' });
        return;
      }
      const tabId = tab.id;

      const timeout = setTimeout(() => {
        if (!resolved) { resolved = true; chrome.tabs.remove(tabId).catch(()=>{}); resolve({ phone, verified: false, reason: 'timeout' }); }
      }, 20000);

      const interval = setInterval(() => {
        if (resolved || ++checks > 25) { clearInterval(interval); return; }

        chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            const body = document.body?.innerText || '';
            const html = document.body?.innerHTML || '';

            if (body.includes('Phone number shared via url is invalid') ||
                body.includes('invalid') || html.includes('invalid_phone')) {
              return 'invalid';
            }
            if (html.includes('landing-wrapper') || body.includes('Use WhatsApp on your computer') ||
                body.includes('Log in to WhatsApp')) {
              return 'not_logged_in';
            }
            if (document.querySelector('[data-tab="1"]') ||
                document.querySelector('footer [contenteditable]') ||
                document.querySelector('[title="Type a message"]')) {
              return 'valid';
            }
            return 'loading';
          }
        }).then(results => {
          if (resolved) return;
          const r = results?.[0]?.result;
          if (r === 'valid' || r === 'invalid' || r === 'not_logged_in') {
            resolved = true;
            clearInterval(interval);
            clearTimeout(timeout);
            chrome.tabs.remove(tabId).catch(()=>{});
            resolve({
              phone,
              verified: r === 'valid',
              reason: r === 'valid' ? 'on_whatsapp' : r
            });
          }
        }).catch(() => {});
      }, 2000);
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  console.log('Maps Business Crawler Pro v3 installed');
});

/* =============== OPEN BUSINESS IN HIDDEN TAB =============== */
async function openBusinessTab(businessUrl, config) {
  return new Promise((resolve) => {
    // Create hidden tab with the business URL
    chrome.tabs.create({ url: businessUrl, active: false }, async (tab) => {
      if (!tab) {
        resolve({ error: 'Failed to create tab' });
        return;
      }

      const tabId = tab.id;
      let resolved = false;

      // Wait max 15 seconds for page to load and extraction to complete
      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          chrome.tabs.remove(tabId).catch(() => {});
          resolve({ error: 'timeout', data: null });
        }
      }, 15000);

      // Wait for tab to load then extract data
      setTimeout(() => {
        if (resolved) return;

        chrome.scripting.executeScript({
          target: { tabId },
          func: (extractConfig) => {
            // Run extraction logic in the hidden tab
            const data = {};

            // Extract business name
            for (const sel of ['h1', 'h2', '[role="heading"] h1', '[data-text]']) {
              const el = document.querySelector(sel);
              if (el) {
                const t = el.textContent.trim();
                if (t && t.length > 2 && t.length < 100) {
                  data.businessName = t;
                  break;
                }
              }
            }

            // Extract phone (simplified)
            const telLinks = document.querySelectorAll('a[href^="tel:"]');
            if (telLinks.length > 0) {
              data.phone = telLinks[0].href.replace('tel:', '').trim();
            }

            // Extract address (simplified)
            const addresses = document.querySelectorAll('[data-item-id*="address"]');
            if (addresses.length > 0) {
              data.address = addresses[0].textContent.trim();
            }

            // Extract website
            const links = document.querySelectorAll('a[href]');
            for (const link of links) {
              const href = link.href;
              if (href && !href.includes('google.com') && !href.includes('maps') && !href.includes('tel:') && !href.includes('mailto:')) {
                if (!data.website) {
                  data.website = href;
                  break;
                }
              }
            }

            return data;
          },
          args: [config]
        }).then(results => {
          if (resolved) return;
          resolved = true;

          clearTimeout(timeout);
          const extractedData = results?.[0]?.result || {};

          // Close the tab
          chrome.tabs.remove(tabId).catch(() => {});

          // Return the extracted data
          resolve({ data: extractedData, url: businessUrl });
        }).catch(() => {
          if (!resolved) {
            resolved = true;
            clearTimeout(timeout);
            chrome.tabs.remove(tabId).catch(() => {});
            resolve({ error: 'extraction_failed', data: null });
          }
        });
      }, 3000); // Wait 3 seconds for page to fully load before extracting
    });
  });
}