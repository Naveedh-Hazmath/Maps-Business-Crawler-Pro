(() => {
  'use strict';
  if (window.__mbc3) return;
  window.__mbc3 = true;

  let running = false, paused = false, batchCount = 0, cfg = {};
  let processedKeys = new Set();
  let actualBatchTarget = 100;
  let logHistory = [];
  let currentClickedLabel = ''; // Store the label of what we clicked
  let originalSearchUrl = ''; // Store original search URL to restore if cleared
  let searchQuery = ''; // Store the search query text
  let lastSearchRestoreTime = 0; // Prevent rapid restoration attempts
  let restoreAttempts = 0; // Track how many times we've tried to restore

  const wait = ms => new Promise(r => setTimeout(r, ms));
  function send(type, extra = {}) {
    try { chrome.runtime.sendMessage({ type, ...extra }); } catch(e) {}
  }
  function log(text, level = '') {
    send('LOG', { text, level });
    console.log('[MBC]', text);
    logHistory.push({ text, level, time: new Date().toLocaleTimeString() });
    if (logHistory.length > 200) logHistory = logHistory.slice(-100);
    saveState();
  }

  function saveState() {
    chrome.storage.local.set({
      crawlState: {
        running, paused, batchCount, actualBatchTarget,
        logHistory: logHistory.slice(-50), timestamp: Date.now()
      }
    }).catch(() => {});
  }

  /* =============== VALIDATORS =============== */
  const FAKE_EMAILS = ['user@domain','name@domain','email@domain','info@domain.com','example@','test@','admin@example','noreply@','wixpress','sentry','webpack','cloudflare','@sentry.io','@wix.com','@2x.','.png','.jpg','.svg','.gif','.webp','.css','.js','schema.org','@change.me','@yoursite','@your-domain','@email.com','donotreply'];
  function isRealEmail(email) {
    if (!email || email.length < 6) return false;
    const l = email.toLowerCase();
    for (const p of FAKE_EMAILS) if (l.includes(p)) return false;
    return /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/.test(email);
  }

  const FAKE_FB = ['facebook.com/tr','facebook.com/2008','facebook.com/sharer','facebook.com/share','facebook.com/dialog','facebook.com/plugins','facebook.com/flx/','facebook.com/privacy','facebook.com/policy','facebook.com/help','facebook.com/login','facebook.com/hashtag','facebook.com/v2.','facebook.com/v3.'];
  function isRealFB(u) {
    if (!u) return false;
    const l = u.toLowerCase();
    for (const p of FAKE_FB) if (l.includes(p)) return false;
    const m = l.match(/facebook\.com\/([a-zA-Z0-9.\-_]+)/);
    return m && !['tr','sharer','share','dialog','plugins','flx','privacy','policy','help','pages','login','watch','events','groups','marketplace','gaming','profile.php'].includes(m[1]);
  }
  function isRealIG(u) {
    if (!u) return false;
    const l = u.toLowerCase();
    if (l.includes('/share')||l.includes('/embed')||l.includes('/p/')||l.includes('squarespace')||l.includes('/reel/')) return false;
    const m = l.match(/instagram\.com\/([a-zA-Z0-9._]+)/);
    return m && !['explore','reels','stories','accounts','about','legal','developer','p'].includes(m[1]);
  }
  function isRealTW(u) {
    if (!u) return false;
    const l = u.toLowerCase();
    if (l.includes('/intent')||l.includes('/share')||l.includes('/hashtag')) return false;
    const m = l.match(/(?:twitter|x)\.com\/([a-zA-Z0-9_]+)/);
    return m && !['share','intent','hashtag','search','home','explore','settings','i','tos','privacy'].includes(m[1]);
  }

  /* =============== CHECK IF SPONSORED =============== */
  function isSponsored(linkElement) {
    let el = linkElement;
    for (let depth = 0; depth < 8 && el; depth++) {
      const parent = el.parentElement;
      if (!parent) break;
      const spans = parent.querySelectorAll('span');
      for (const s of spans) {
        if (s.textContent.trim() === 'Sponsored') {
          const sRect = s.getBoundingClientRect();
          const linkRect = linkElement.getBoundingClientRect();
          if (Math.abs(sRect.top - linkRect.top) < 200) return true;
        }
      }
      el = parent;
    }
    const ariaLabel = linkElement.getAttribute('aria-label') || '';
    if (ariaLabel.includes('Sponsored')) return true;
    if (linkElement.closest('[data-is-ad], [data-ad-type]')) return true;
    return false;
  }

  /* =============== FIND RESULT LINKS =============== */
  function findResultLinks() {
    let links = [...document.querySelectorAll('a.hfpxzc')];
    if (links.length) return links;
    links = [...document.querySelectorAll('a[href*="/maps/place/"]')].filter(a => a.getBoundingClientRect().height > 0);
    if (links.length) return links;
    const feed = document.querySelector('div[role="feed"]');
    if (feed) {
      links = [...feed.querySelectorAll('a[href]')].filter(a =>
        (a.href.includes('/maps/place/') || a.hasAttribute('aria-label')) && a.getBoundingClientRect().height > 0
      );
    }
    return links;
  }

  /* =============== SCROLL =============== */
  function findScrollContainer() {
    const feed = document.querySelector('div[role="feed"]');
    if (feed) {
      if (feed.scrollHeight > feed.clientHeight) return feed;
      if (feed.parentElement?.scrollHeight > feed.parentElement?.clientHeight) return feed.parentElement;
    }
    for (const sel of ['.m6QErb.DxyBCb.kA9KIf.dS8AEf.ecceSd','.m6QErb.DxyBCb.kA9KIf.dS8AEf','.m6QErb.WNBkOb','.m6QErb']) {
      const el = document.querySelector(sel);
      if (el && el.scrollHeight > el.clientHeight + 100) return el;
    }
    return null;
  }

  async function scrollToLoad(target) {
    const c = findScrollContainer();
    if (!c) { log('⚠ No scroll container', 'warn'); return; }
    log('Scrolling...', 'info');
    let stale = 0, last = 0;
    for (let i = 0; i < 80 && running; i++) {
      const n = findResultLinks().length;
      if (n >= target) { log(`Loaded ${n} ✓`, 'ok'); return; }
      if (n === last) {
        stale++;
        const txt = (c.innerText || '').toLowerCase();
        if (stale > 6 && (txt.includes("you've reached the end") || txt.includes("no more results"))) {
          log(`End of list: ${n}`, 'warn'); return;
        }
        if (stale > 12) { log(`Stopped at ${n}`, 'warn'); return; }
      } else { stale = 0; last = n; }
      c.scrollTop = c.scrollHeight + 5000;
      await wait(1200);
    }
  }

  /* =============== SIMULATE CLICK =============== */
  function simulateClick(element) {
    const rect = element.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) {
      element.dispatchEvent(new MouseEvent(type, {
        bubbles: true, cancelable: true, view: window,
        clientX: x, clientY: y, button: 0
      }));
    }
  }

  /* ===============================================================
     FIND BUSINESS NAME — EXHAUSTIVE SEARCH
     This is the critical function. If it fails, we get "No data".
     Uses 10 different strategies for current Google Maps layout.
     =============================================================== */

  function findBusinessName() {
    // Strategy 1: Try all h1 tags with name-like classes or general h1
    for (const sel of [
      'h1.DUwDvf',
      'h1.fontHeadlineLarge',
      'h1.DUwDvf.lfPIob',
      'h1.DUwDvf.fontHeadlineLarge',
      '[data-attrid="title"] h1',
      '.tAiQpe h1',
      'h1[data-text]',
      'div[role="heading"] h1',
      'h1'
    ]) {
      const el = document.querySelector(sel);
      if (el) {
        const t = el.textContent.trim();
        if (t && t !== 'Results' && t.length > 1 && t.length < 200) return t;
      }
    }

    // Strategy 2: Any h1 inside the main detail container
    const mainPanel = document.querySelector('#QA0Szd') || 
                      document.querySelector('[role="main"] > div > div') ||
                      document.querySelector('div[jsname]');
    if (mainPanel) {
      const allH1 = mainPanel.querySelectorAll('h1');
      for (const h of allH1) {
        const t = h.textContent.trim();
        if (t && t !== 'Results' && t.length > 1 && t.length < 200) return t;
      }
    }

    // Strategy 3: Any h1 on the page (broad search)
    const allPageH1 = document.querySelectorAll('h1');
    for (const h of allPageH1) {
      const t = h.textContent.trim();
      if (t && t !== 'Results' && t.length > 1 && t.length < 200) return t;
    }

    // Strategy 4: h2 tags (some layouts use h2)
    for (const sel of ['h2.DUwDvf', 'h2.fontHeadlineLarge', 'h2', 'div[role="heading"] h2']) {
      const el = document.querySelector(sel);
      if (el) {
        const t = el.textContent.trim();
        if (t && t !== 'Results' && t.length > 1 && t.length < 200) return t;
      }
    }

    // Strategy 5: role="heading" elements
    const headings = document.querySelectorAll('[role="heading"]');
    for (const h of headings) {
      const t = h.textContent.trim();
      if (t && t !== 'Results' && t.length > 1 && t.length < 100 &&
          !t.includes('·') && !t.includes('review') && !t.includes('Sponsored')) {
        return t;
      }
    }

    // Strategy 6: Extract from URL (/maps/place/Business+Name/@lat,lng,...)
    const urlMatch = window.location.href.match(/\/maps\/place\/([^/@]+)/);
    if (urlMatch) {
      const decoded = decodeURIComponent(urlMatch[1]).replace(/\+/g, ' ');
      if (decoded && decoded.length > 1 && decoded.length < 200) return decoded;
    }

    // Strategy 7: Use stored label from click
    if (currentClickedLabel) {
      const cleanLabel = currentClickedLabel.split('·')[0].trim();
      if (cleanLabel && cleanLabel.length > 1) return cleanLabel;
    }

    // Strategy 8: Look for largest/most prominent text near top
    if (mainPanel) {
      const candidates = mainPanel.querySelectorAll('span, div, p');
      let bestEl = null, bestSize = 0;
      for (const el of candidates) {
        const style = window.getComputedStyle(el);
        const fontSize = parseFloat(style.fontSize);
        const rect = el.getBoundingClientRect();
        if (fontSize > bestSize && rect.height > 0 && rect.top < 500 && rect.top > 50) {
          const t = el.textContent.trim();
          if (t && t !== 'Results' && t.length > 1 && t.length < 100 &&
              !t.match(/^[\d.]+$/) && !t.includes('review') && !t.includes('Sponsored')) {
            bestEl = el;
            bestSize = fontSize;
          }
        }
      }
      if (bestEl && bestSize >= 18) return bestEl.textContent.trim();
    }

    // Strategy 9: Look for text in aria-label (fallback)
    const allLbls = document.querySelectorAll('[aria-label]');
    for (const el of allLbls) {
      const label = el.getAttribute('aria-label') || '';
      if (label.length > 2 && label.length < 100 && !label.includes('http')) {
        const clean = label.split('·')[0].trim();
        if (clean && clean !== 'Results' && !clean.match(/^[\d.]+$/) && clean.length > 1) {
          return clean;
        }
      }
    }

    // Strategy 10: Last resort - any visible text that looks like a business name  
    const allText = document.body.innerText.split('\n').slice(0, 20);
    for (const line of allText) {
      const t = line.trim();
      if (t && t.length > 2 && t.length < 80 && t !== 'Results' && 
          !t.match(/^[\d.]+/) && !t.includes('http') && !t.includes('•')) {
        return t;
      }
    }

    return null;
  }

  /* =============== DETAIL PANEL LOADED =============== */
  function isDetailLoaded() {
    // Method 1: We can find a business name
    if (findBusinessName()) return true;

    // Method 2: URL has /place/ and look for any detail panel (multiple selector variations)
    if (window.location.href.includes('/place/')) {
      // Try multiple container selectors
      const panel = document.querySelector('#QA0Szd') || 
                   document.querySelector('[role="main"] > div > div') ||
                   document.querySelector('div[jsname]');
      
      if (panel) {
        // Check for data elements
        if (panel.querySelectorAll('[data-item-id]').length >= 1) return true;
        
        // Check for rating/reviews section (multiple selectors)
        if (panel.querySelector('.F7nice, .ceNzKf, .fontBodyMedium')) return true;
        
        // Check for action buttons
        const btnSelectors = [
          'button[aria-label="Directions"]',
          'button[aria-label="Save"]', 
          'button[aria-label="Share"]',
          '[title="Directions"]',
          '[aria-label*="direction"]'
        ];
        for (const sel of btnSelectors) {
          if (panel.querySelector(sel)) return true;
        }
      }
      
      // Method 3: Check if there's an h1 on the page (simpler check)
      const h1 = document.querySelector('h1');
      if (h1 && h1.textContent.trim().length > 2) return true;
    }

    return false;
  }

  /* =============== OPEN RESULT =============== */
  async function openResult(link) {
    link.scrollIntoView({ behavior: 'instant', block: 'center' });
    await wait(400);
    const urlBefore = window.location.href;
    simulateClick(link);
    await wait(2000);

    for (let i = 0; i < 20; i++) {
      if (isDetailLoaded()) { await wait(800); return true; }
      if (window.location.href !== urlBefore) {
        await wait(1200);
        if (isDetailLoaded()) { await wait(800); return true; }
      }
      await wait(600);
    }

    // Retry: direct navigation
    if (link.href && link.href.includes('/maps/place/')) {
      log('  Trying direct URL...', 'warn');
      window.location.href = link.href;
      await wait(3500);
      for (let i = 0; i < 10; i++) {
        if (isDetailLoaded()) { await wait(800); return true; }
        await wait(700);
      }
    }

    return false;
  }

  /* =============== EXTRACT DATA =============== */
  function extractData(isAd = false) {
    const d = {};
    const fields = cfg.fields || [];
    const panel = document.querySelector('#QA0Szd');

    // ──── BUSINESS NAME (exhaustive) ────
    d.businessName = findBusinessName();

    if (!d.businessName) {
      // ABSOLUTE LAST RESORT: use whatever text is at the top
      log('  ⚠ Using fallback name extraction...', 'warn');

      // Try getting from the visible panel header area
      if (panel) {
        // Look for the first large text block that could be a name
        const textEls = panel.querySelectorAll('div, span, h1, h2, h3');
        for (const el of textEls) {
          const rect = el.getBoundingClientRect();
          if (rect.top < 400 && rect.height > 15 && rect.width > 100) {
            const t = el.textContent.trim();
            // Filter: should look like a business name
            if (t && t.length > 2 && t.length < 80 &&
                t !== 'Results' && !t.includes('Sponsored') &&
                !t.includes('review') && !t.includes('·') &&
                !t.match(/^[\d.,\s]+$/) && !t.includes('Open') &&
                !t.includes('Closed') && !t.includes('Directions') &&
                !t.includes('Website') && !t.includes('Save') &&
                !t.includes('Share') && !t.includes('Send') &&
                !t.includes('Nearby') && !t.includes('Search')) {
              // Check this isn't a paragraph (should be short)
              const lines = t.split('\n');
              const firstLine = lines[0].trim();
              if (firstLine.length > 2 && firstLine.length < 80) {
                d.businessName = firstLine;
                log(`  Used fallback name: ${firstLine}`, 'info');
                break;
              }
            }
          }
        }
      }

      // Still nothing? Use the label from click
      if (!d.businessName && currentClickedLabel) {
        d.businessName = currentClickedLabel.split('·')[0].trim();
        log(`  Used click label: ${d.businessName}`, 'info');
      }
    }

    if (!d.businessName) return null;

    // Mark if sponsored
    if (isAd) {
      d.sponsored = 'YES ⭐';
    }

    // The panel might be #QA0Szd or the whole page
    const searchRoot = panel || document;

    // ──── CATEGORY ────
    if (fields.includes('category')) {
      for (const btn of searchRoot.querySelectorAll('button[jsaction*="category"], button.DkEaL, span.DkEaL')) {
        const t = btn.textContent.trim();
        if (t && t.length > 1 && t.length < 60 && !t.match(/^[\d,.\-+]+$/) && !t.includes('review') && !t.includes('http') && t !== 'Sponsored') {
          d.category = t; break;
        }
      }
      // Fallback: text after the business name
      if (!d.category) {
        const nameEl = searchRoot.querySelector('h1.DUwDvf, h1.fontHeadlineLarge, h1');
        if (nameEl) {
          let sib = nameEl.parentElement?.nextElementSibling;
          if (!sib) sib = nameEl.nextElementSibling;
          if (sib) {
            for (const el of sib.querySelectorAll('button, span, a')) {
              const t = el.textContent.trim();
              if (t && t.length > 2 && t.length < 50 && !t.match(/^[\d,.\-+$]+$/) && !t.includes('review') && !t.includes('http') && !t.match(/^\d+\s/) && t !== 'Sponsored') {
                d.category = t; break;
              }
            }
          }
        }
      }
      // Fallback: look for category-like text near rating
      if (!d.category) {
        const ratingArea = searchRoot.querySelector('.F7nice, .ceNzKf');
        if (ratingArea) {
          let next = ratingArea.parentElement?.nextElementSibling || ratingArea.nextElementSibling;
          if (next) {
            const t = next.textContent.trim().split('\n')[0].trim();
            if (t && t.length > 2 && t.length < 50 && !t.match(/^[\d.,]+$/) && !t.includes('review') && t !== 'Sponsored') {
              d.category = t;
            }
          }
        }
      }
    }

    // ──── PHONE ────
    if (fields.includes('phone')) {
      const pe = searchRoot.querySelector('[data-item-id^="phone:"]');
      if (pe) {
        const id = pe.getAttribute('data-item-id') || '';
        let phone = id.replace('phone:tel:', '').replace('phone:', '').trim();
        if (!phone || phone.length < 6) {
          const inner = pe.querySelector('.Io6YTe, .rogA2c, .fontBodyMedium');
          phone = inner ? inner.textContent.trim() : '';
        }
        if (phone && phone.length >= 6) d.phone = phone;
      }

      // Fallback: look for tel: links
      if (!d.phone) {
        const telLinks = searchRoot.querySelectorAll('a[href^="tel:"]');
        for (const a of telLinks) {
          const num = a.href.replace('tel:', '').trim();
          if (num.length >= 6) { d.phone = num; break; }
        }
      }

      // Additional fallback: look in aria-labels for phone patterns
      if (!d.phone) {
        const allEls = searchRoot.querySelectorAll('[aria-label*="phone"], [aria-label*="call"], [aria-label*="number"]');
        for (const el of allEls) {
          const label = el.getAttribute('aria-label') || '';
          const match = label.match(/[\d\s\-\+\(\)]{10,}/);
          if (match) { d.phone = match[0].replace(/[\s\-()]/g, ''); break; }
        }
      }
    }

    // ──── WEBSITE ────
    if (fields.includes('website')) {
      const we = searchRoot.querySelector('a[data-item-id="authority"]') || searchRoot.querySelector('a[data-item-id^="authority"]');
      if (we) d.website = we.href || '';

      // Fallback: look for website link button
      if (!d.website) {
        const btns = searchRoot.querySelectorAll('a[href]');
        for (const a of btns) {
          const ariaLabel = (a.getAttribute('aria-label') || '').toLowerCase();
          if (ariaLabel.includes('website') || ariaLabel.includes('site')) {
            if (a.href && !a.href.includes('google.com') && !a.href.includes('maps')) {
              d.website = a.href;
              break;
            }
          }
        }
      }
    }

    // ──── ADDRESS ────
    if (fields.includes('address')) {
      const ae = searchRoot.querySelector('[data-item-id="address"]') || searchRoot.querySelector('[data-item-id="laddress"]');
      if (ae) {
        const aria = ae.getAttribute('aria-label');
        d.address = aria ? aria.replace(/^Address:\s*/i, '').trim() : '';
        if (!d.address) {
          const inner = ae.querySelector('.Io6YTe, .rogA2c');
          d.address = inner ? inner.textContent.trim() : '';
        }
      }

      // Fallback: look for address in aria-labels
      if (!d.address) {
        const allBtns = searchRoot.querySelectorAll('button[aria-label], div[aria-label]');
        for (const el of allBtns) {
          const label = el.getAttribute('aria-label') || '';
          if (label.toLowerCase().startsWith('address:')) {
            d.address = label.replace(/^address:\s*/i, '').trim();
            break;
          }
        }
      }
    }

    // ──── RATING & REVIEWS ────
    if (fields.includes('rating')) {
      const re = searchRoot.querySelector('.F7nice span[aria-hidden="true"]') || searchRoot.querySelector('span.ceNzKf');
      if (re) {
        const t = re.textContent.trim();
        if (t.match(/^[\d.]+$/) && parseFloat(t) <= 5) d.rating = t;
      }

      // Fallback: aria-label with rating
      if (!d.rating) {
        const ratingEls = searchRoot.querySelectorAll('span[aria-label*="star"], span[aria-label*="rating"]');
        for (const el of ratingEls) {
          const m = el.getAttribute('aria-label').match(/([\d.]+)\s*star/i);
          if (m && parseFloat(m[1]) <= 5) { d.rating = m[1]; break; }
        }
      }

      // Additional fallback: search for rating numbers
      if (!d.rating) {
        const allSpans = searchRoot.querySelectorAll('span');
        for (const s of allSpans) {
          const t = s.textContent.trim();
          if (t.match(/^[\d.]+$/) && parseFloat(t) > 0 && parseFloat(t) <= 5.0) {
            const label = s.getAttribute('aria-label') || '';
            if (label.includes('star') || label.includes('rating') || s.parentElement?.textContent.includes('star')) {
              d.rating = t;
              break;
            }
          }
        }
      }

      // Reviews
      const rc = searchRoot.querySelector('.F7nice');
      if (rc) {
        for (const s of rc.querySelectorAll('span[aria-label]')) {
          const m = (s.getAttribute('aria-label')||'').match(/([\d,]+)\s*review/i);
          if (m) { d.reviews = m[1]; break; }
        }
        if (!d.reviews) {
          for (const s of rc.querySelectorAll('span')) {
            const m = s.textContent.match(/\(([\d,]+)\)/);
            if (m) { d.reviews = m[1]; break; }
          }
        }
      }

      // Fallback for reviews
      if (!d.reviews) {
        const allLabeled = searchRoot.querySelectorAll('[aria-label*="review"]');
        for (const el of allLabeled) {
          const m = (el.getAttribute('aria-label')||'').match(/([\d,]+)\s*review/i);
          if (m) { d.reviews = m[1]; break; }
        }
      }

      // Additional fallback: look for "(123 reviews)" pattern
      if (!d.reviews) {
        const bodyText = searchRoot.innerText;
        const m = bodyText.match(/\(([\d,]+)\s+review/i);
        if (m) d.reviews = m[1];
      }
    }

    // ──── HOURS ────
    if (fields.includes('hours')) {
      const he = searchRoot.querySelector('[data-item-id^="oh"]');
      if (he) {
        d.hours = he.getAttribute('aria-label') || '';
        if (!d.hours) {
          const inner = he.querySelector('.Io6YTe, .rogA2c');
          d.hours = inner ? inner.textContent.trim() : '';
        }
      }
    }

    // ──── SOCIAL MEDIA ────
    if (fields.includes('socialMedia')) {
      searchRoot.querySelectorAll('a[href]').forEach(a => {
        const href = a.href || '', l = href.toLowerCase();
        if ((l.includes('facebook.com/')||l.includes('fb.com/')) && isRealFB(href) && !d.facebook) d.facebook = href.split('?')[0];
        else if (l.includes('instagram.com/') && isRealIG(href) && !d.instagram) d.instagram = href.split('?')[0];
        else if ((l.includes('twitter.com/')||l.includes('x.com/')) && isRealTW(href) && !d.twitter) d.twitter = href.split('?')[0];
        else if (l.includes('linkedin.com/') && !l.includes('/share') && !d.linkedin) d.linkedin = href.split('?')[0];
        else if (l.includes('youtube.com/') && !l.includes('/embed') && !d.youtube) d.youtube = href.split('?')[0];
      });
    }

    // ──── EMAIL ────
    if (fields.includes('email')) {
      const me = searchRoot.querySelector('a[href^="mailto:"]');
      if (me) {
        const em = me.href.replace('mailto:','').split('?')[0].trim();
        if (isRealEmail(em)) d.email = em;
      }
    }

    // ──── WHATSAPP ────
    if (fields.includes('whatsapp')) {
      const wa = searchRoot.querySelector('a[href*="wa.me"], a[href*="whatsapp.com/send"]');
      if (wa) {
        const m = wa.href.match(/(\+?\d[\d]{7,})/);
        d.whatsapp = m ? m[1] : wa.href;
      }
    }

    return d;
  }

  /* =============== DEEP WA SCAN =============== */
  function deepScanWA(html) {
    const nums = new Set();
    (html.match(/wa\.me\/(\+?\d[\d\-\s]{7,})/gi)||[]).forEach(m => { const n=m.replace(/wa\.me\//i,'').replace(/[\s\-]/g,''); if(n.length>=8&&n.length<=16) nums.add(n); });
    (html.match(/whatsapp\.com\/send\?phone=(\+?\d[\d\-\s]{7,})/gi)||[]).forEach(m => { const n=m.replace(/.*phone=/i,'').replace(/[\s\-&"'].*/g,''); if(n.length>=8) nums.add(n); });
    [/"(?:phone|phoneNumber|whatsapp|whatsappNumber|wa_number|waNumber|number|mobile)"[\s]*:[\s]*"(\+?\d[\d\-\s]{7,})"/gi,
     /'(?:phone|phoneNumber|whatsapp|wa_number|waNumber|number)'[\s]*:[\s]*'(\+?\d[\d\-\s]{7,})'/gi
    ].forEach(p => { let m; while((m=p.exec(html))!==null) { const n=m[1].replace(/[\s\-]/g,''); if(n.length>=8&&n.length<=16) nums.add(n); }});
    (html.match(/data-(?:wa|whatsapp|phone|wa-number|whatsapp-number)="(\+?\d[\d\-\s]{7,})"/gi)||[]).forEach(m => { const n=m.match(/(\+?\d[\d\-\s]{7,})/); if(n) nums.add(n[1].replace(/[\s\-]/g,'')); });
    [/whatsapp[\w]*[\s]*=[\s]*['"](\+?\d[\d\-\s]{7,})['"]/gi,/waNumber[\s]*=[\s]*['"](\+?\d[\d\-\s]{7,})['"]/gi].forEach(p => { let m; while((m=p.exec(html))!==null) { const n=m[1].replace(/[\s\-]/g,''); if(n.length>=8) nums.add(n); }});
    const np=/whatsapp[\s\S]{0,200}?(\+?\d[\d\-\s]{8,})/gi; let nm; while((nm=np.exec(html))!==null) { const n=nm[1].replace(/[\s\-]/g,''); if(n.length>=8&&n.length<=16) nums.add(n); }
    return [...nums].filter(n=>{ const d=n.replace(/\+/g,''); return d.length>=8&&d.length<=16; });
  }

  function parseWebHTML(html) {
    const r = { emails:[], whatsapp:[], phones:[], facebook:[], instagram:[], linkedin:[], twitter:[], youtube:[] };
    r.emails=[...new Set((html.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g)||[]).filter(isRealEmail))].slice(0,10);
    r.whatsapp=deepScanWA(html);
    (html.match(/href="tel:([^"]+)"/gi)||[]).forEach(m => { const n=m.replace(/href="tel:/i,'').replace('"','').replace(/[\s\-()]/g,''); if(n.length>=8) r.phones.push(n); });
    r.phones=[...new Set(r.phones)].slice(0,10);
    (html.match(/https?:\/\/(?:www\.)?(?:facebook\.com|fb\.com)\/[a-zA-Z0-9.\-_]+/gi)||[]).forEach(u=>{ if(isRealFB(u)) r.facebook.push(u.split('?')[0]); });
    r.facebook=[...new Set(r.facebook)].slice(0,3);
    (html.match(/https?:\/\/(?:www\.)?instagram\.com\/[a-zA-Z0-9._]+/gi)||[]).forEach(u=>{ if(isRealIG(u)) r.instagram.push(u.split('?')[0]); });
    r.instagram=[...new Set(r.instagram)].slice(0,3);
    (html.match(/https?:\/\/(?:www\.)?linkedin\.com\/(?:company|in)\/[a-zA-Z0-9\-_]+/gi)||[]).forEach(u=>r.linkedin.push(u.split('?')[0]));
    r.linkedin=[...new Set(r.linkedin)].slice(0,3);
    (html.match(/https?:\/\/(?:www\.)?(?:twitter|x)\.com\/[a-zA-Z0-9_]+/gi)||[]).forEach(u=>{ if(isRealTW(u)) r.twitter.push(u.split('?')[0]); });
    r.twitter=[...new Set(r.twitter)].slice(0,3);
    (html.match(/https?:\/\/(?:www\.)?youtube\.com\/(?:channel|c|@|user)\/[a-zA-Z0-9\-_]+/gi)||[]).forEach(u=>r.youtube.push(u.split('?')[0]));
    r.youtube=[...new Set(r.youtube)].slice(0,3);
    return r;
  }

  async function scanWebsite(url) {
    if (!url) return null;
    try { const r = await chrome.runtime.sendMessage({ type:'FETCH_URL', url }); return r?.html ? parseWebHTML(r.html) : null; }
    catch(e) { return null; }
  }

  async function verifyViaWAWeb(phone) {
    try { return await chrome.runtime.sendMessage({ type:'VERIFY_WA', phone }); }
    catch(e) { return { verified:false, reason:'error' }; }
  }

  /* =============== CLOSE DETAIL PANEL - ROBUST METHOD =============== */
  async function closeDetailPanel() {
    const maxAttempts = 5;
    
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      // Check if we're still showing the detail panel
      if (!window.location.href.includes('/maps/place/')) {
        // URL already changed, we might be back
        await wait(800);
        if (findResultLinks().length > 0) {
          return true;
        }
      }

      // Strategy 1: Find and click any close-like button in the detail panel
      const closeButtons = document.querySelectorAll(
        'button[aria-label*="close"], button[aria-label*="Close"], ' +
        'button[jsaction*="back"], button[title*="Close"], button[title*="Back"], ' +
        '[role="button"][aria-label*="close"]'
      );
      
      for (const btn of closeButtons) {
        if (btn.offsetParent !== null) { // Visible button
          const label = btn.getAttribute('aria-label') || btn.getAttribute('title') || '';
          if (label.toLowerCase().includes('close') || label.toLowerCase().includes('back')) {
            simulateClick(btn);
            await wait(1200);
            if (findResultLinks().length > 0) {
              return true;
            }
          }
        }
      }

      // Strategy 2: Try ESC key
      if (attempt === 1) {
        const e = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true });
        document.dispatchEvent(e);
        await wait(1200);
        if (findResultLinks().length > 0) {
          return true;
        }
      }

      // Strategy 3: Try clicking on the map/background to close panel
      if (attempt === 2) {
        const sidePanel = document.querySelector('[role="main"]');
        if (sidePanel) {
          simulateClick(document.body);
          await wait(1200);
          if (findResultLinks().length > 0) {
            return true;
          }
        }
      }

      // Strategy 4: Look for the "Back" text button
      if (attempt === 3) {
        const allButtons = document.querySelectorAll('button, [role="button"]');
        for (const btn of allButtons) {
          if ((btn.textContent.includes('Back') || btn.textContent.includes('←')) && btn.offsetParent !== null) {
            simulateClick(btn);
            await wait(1200);
            if (findResultLinks().length > 0) {
              return true;
            }
          }
        }
      }

      await wait(300);
    }

    // If we reach here, detail panel didn't close properly
    if (window.location.href.includes('/maps/place/')) {
      log('⚠ Could not close detail panel using UI methods', 'warn');
    }

    return findResultLinks().length > 0;
  }

  /* =============== GO BACK =============== */
  async function goBack() {
    // Try to close the detail panel using UI methods only
    const closed = await closeDetailPanel();
    
    if (!closed && window.location.href.includes('/maps/place/')) {
      // Only use history.back as ABSOLUTE last resort
      log('⚠ Using browser back (last resort)...', 'warn');
      
      // Save current URL to detect if we went too far
      const detailUrl = window.location.href;
      
      window.history.back();
      await wait(2000);
      
      // Check where we are now
      if (window.location.href === detailUrl) {
        // We didn't go back, we're stuck on detail page
        log('❌ Back button didn\'t work, stuck on detail page', 'err');
        return;
      }
      
      // We backed up - wait a bit for page to settle
      await wait(1000);
    }
  }

  function makeKey(name, addr) {
    return (name + '||' + (addr||'')).toLowerCase().replace(/\s+/g,' ').trim();
  }

  /* =============== DETECT & RESTORE SEARCH =============== */
  function isSearchCleared() {
    // Check if we're still on a search results page
    if (!window.location.href.includes('/maps/search/')) {
      return true;
    }
    
    // Check if there are no results
    const links = findResultLinks();
    if (links.length === 0) {
      return true;
    }

    return false;
  }

  async function restoreSearchIfCleared() {
    const now = Date.now();
    
    // Don't attempt restore more than once every 20 seconds
    if (now - lastSearchRestoreTime < 20000) {
      return false;
    }

    // Max 1 restoration attempt per crawl session - if it fails once, accept it
    if (restoreAttempts >= 1) {
      log('⚠ Search restoration not possible. Continuing with current data.', 'warn');
      return false;
    }

    // Wait a moment for page to stabilize
    await wait(3000);

    // Check if search is still active
    if (!isSearchCleared()) {
      return true; // Search is still active
    }

    restoreAttempts++;
    lastSearchRestoreTime = now;
    log(`🔄 Attempting to return to search results...`, 'info');

    // Try multiple back presses (3 times max, not 5)
    for (let i = 0; i < 3; i++) {
      window.history.back();
      await wait(2500);
      
      if (findResultLinks().length > 0) {
        log('✅ Returned to search results', 'ok');
        await wait(2000);
        return true;
      }
    }

    // Restoration failed - just log and continue gracefully
    log('⚠ Could not return to search. Continuing with remaining businesses.', 'warn');
    return false;
  }

  /* =============== MAIN CRAWL - HIDDEN TAB APPROACH =============== */
  async function crawl() {
    // Save the original search URL
    originalSearchUrl = window.location.href;
    
    batchCount = 0;
    log('📍 Starting crawl...', 'ok');
    log(`🔒 Main search tab will stay open - using hidden tabs for details`, 'info');
    saveState();

    let links = findResultLinks();
    log(`Found ${links.length} results`, 'info');

    if (!links.length) {
      log('❌ No results! Search first.', 'err');
      send('FINISHED'); running = false; saveState(); return;
    }

    const desired = cfg.batchSize + (cfg.startIndex || 0);
    if (links.length < desired) {
      await scrollToLoad(desired);
      links = findResultLinks();
    }

    // Count sponsored vs organic
    let sponsoredCount = 0;
    for (const link of links) {
      if (isSponsored(link)) sponsoredCount++;
    }
    if (sponsoredCount > 0) {
      log(`📢 Found ${sponsoredCount} sponsored + ${links.length - sponsoredCount} organic results`, 'info');
    }

    actualBatchTarget = Math.min(cfg.batchSize, links.length);
    log(`Total: ${links.length}. Will crawl: ${actualBatchTarget}`, 'info');
    saveState();

    if (actualBatchTarget === 0) {
      log('❌ No results to crawl', 'err');
      send('FINISHED'); running = false; saveState(); return;
    }

    let globalIndex = 0;

    while (batchCount < actualBatchTarget && running) {
      if (!running) break;
      while (paused && running) await wait(500);
      if (!running) break;

      // Refresh links in case new ones loaded
      links = findResultLinks();
      if (globalIndex >= links.length) {
        log('Loading more results...', 'info');
        await scrollToLoad(globalIndex + 20);
        links = findResultLinks();
        if (globalIndex >= links.length) {
          log(`No more results. Got ${batchCount}`, 'warn'); 
          break;
        }
      }

      const link = links[globalIndex];
      if (!link) { globalIndex++; continue; }

      const rawLabel = link.getAttribute('aria-label') || '';
      const displayName = rawLabel.split('·')[0].trim() || `#${globalIndex + 1}`;
      const sponsored = isSponsored(link);
      const businessDetailUrl = link.href;

      if (rawLabel && processedKeys.has(rawLabel.toLowerCase())) {
        globalIndex++; 
        continue;
      }

      const adTag = sponsored ? ' 📢' : '';
      send('PROGRESS', { current: batchCount, total: actualBatchTarget, name: `Opening: ${displayName}${adTag}` });
      saveState();

      try {
        // Extract data using hidden tab approach
        log(`🔍 Extracting: ${displayName}${adTag}`, 'info');
        
        const result = await new Promise((resolve) => {
          chrome.runtime.sendMessage({
            type: 'OPEN_BUSINESS_TAB',
            url: businessDetailUrl,
            config: cfg
          }, resolve);
        });

        if (result?.error) {
          log(`⚠ Failed to extract ${displayName}: ${result.error}`, 'warn');
          globalIndex++;
          continue;
        }

        const data = result?.data || {};
        if (!data.businessName) {
          // Try to use the label as name
          data.businessName = displayName;
        }

        if (data.businessName) {
          // Mark as processed
          const key = (data.businessName + '||' + (data.address || '')).toLowerCase().replace(/\s+/g, ' ').trim();
          if (!processedKeys.has(key)) {
            processedKeys.add(key);
            
            if (sponsored) {
              data.sponsored = 'YES ⭐';
            }

            // Process website scan if enabled and we have a website URL
            if (cfg.scanWebsite && data.website && !result?.website_scanned) {
              log(`  🌐 Scanning website...`, 'info');
              const wd = await scanWebsite(data.website);
              if (wd) {
                if (!data.email && wd.emails.length) { 
                  const v = wd.emails.find(e => isRealEmail(e)); 
                  if (v) data.email = v; 
                }
                if (!data.whatsapp && wd.whatsapp.length) data.whatsapp = wd.whatsapp[0];
                if (!data.facebook && wd.facebook.length) data.facebook = wd.facebook[0];
                if (!data.instagram && wd.instagram.length) data.instagram = wd.instagram[0];
                if (!data.linkedin && wd.linkedin.length) data.linkedin = wd.linkedin[0];
                if (!data.twitter && wd.twitter.length) data.twitter = wd.twitter[0];
                if (!data.youtube && wd.youtube.length) data.youtube = wd.youtube[0];
              }
            }

            batchCount++;
            send('RESULT', { data });
            send('PROGRESS', { current: batchCount, total: actualBatchTarget, name: `✓ ${data.businessName}${adTag}` });
            log(`[${batchCount}/${actualBatchTarget}] ${data.businessName}${adTag} ✅`, 'ok');

            if (cfg.fields.includes('whatsapp') && !data.whatsapp) {
              send('NO_WHATSAPP', { name: data.businessName, website: data.website || '', phone: data.phone || '' });
            }
          }
        }

      } catch (err) {
        log(`  ❌ Error: ${err.message}`, 'err');
      }

      await wait(cfg.delay || 2500);
      globalIndex++;
    }

    running = false;
    if (batchCount >= cfg.batchSize) {
      log(`✅ Batch of ${cfg.batchSize} complete!`, 'ok');
      send('BATCH_DONE');
    } else {
      log(`✅ Done: ${batchCount} businesses collected!`, 'ok');
      send('FINISHED');
    }
    saveState();
  }

  /* ---- Process a successfully extracted result ---- */
  async function processResult(data, rawLabel, sponsored, displayName) {
    const key = makeKey(data.businessName, data.address);
    if (processedKeys.has(key)) return;
    processedKeys.add(key);
    if (rawLabel) processedKeys.add(rawLabel.toLowerCase());

    const adTag = sponsored ? ' 📢' : '';
    log(`[${batchCount + 1}/${actualBatchTarget}] ${data.businessName}${adTag}`);

    // Website scan
    if (cfg.scanWebsite && data.website) {
      const needsMore = (cfg.fields.includes('whatsapp') && !data.whatsapp) ||
                        (cfg.fields.includes('email') && !data.email) ||
                        cfg.fields.includes('socialMedia');
      if (needsMore) {
        log(`  🌐 Scanning website...`);
        const wd = await scanWebsite(data.website);
        if (wd) {
          if (!data.email && wd.emails.length) { const v = wd.emails.find(isRealEmail); if (v) data.email = v; }
          if (!data.whatsapp && wd.whatsapp.length) data.whatsapp = wd.whatsapp[0];
          if (!data.facebook && wd.facebook.length) data.facebook = wd.facebook[0];
          if (!data.instagram && wd.instagram.length) data.instagram = wd.instagram[0];
          if (!data.linkedin && wd.linkedin.length) data.linkedin = wd.linkedin[0];
          if (!data.twitter && wd.twitter.length) data.twitter = wd.twitter[0];
          if (!data.youtube && wd.youtube.length) data.youtube = wd.youtube[0];
        }
      }
    }

    // WA verify
    if (cfg.waVerify && cfg.fields.includes('whatsapp')) {
      const num = data.whatsapp || data.phone;
      if (num && num !== 'NOT FOUND') {
        log(`  📱 WA verify: ${num}`);
        const r = await verifyViaWAWeb(num);
        data.whatsappVerified = r?.verified ? 'YES' : ('NO - '+(r?.reason||'unknown'));
        if (r?.verified) { data.whatsapp = num; log(`  ✅ Confirmed`, 'ok'); }
        else log(`  ❌ ${r?.reason}`, 'warn');
      }
    }

    if (cfg.fields.includes('whatsapp') && !data.whatsapp) {
      data.whatsapp = 'NOT FOUND';
      send('NO_WHATSAPP', { name: data.businessName, website: data.website||'', phone: data.phone||'' });
    }

    batchCount++;
    send('RESULT', { data });
    send('PROGRESS', { current: batchCount, total: actualBatchTarget, name: `✓ ${data.businessName}${adTag}` });
    log(`  ✅ Done`, 'ok');
    saveState();
  }

  /* =============== MESSAGE HANDLER =============== */
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    switch (msg.action) {
      case 'PING':
        sendResponse({ alive: true, count: findResultLinks().length });
        return true;
      case 'START_CRAWL':
        cfg = msg.config; running = true; paused = false;
        crawl();
        sendResponse({ status: 'started' });
        return true;
      case 'TOGGLE_PAUSE':
        paused = !paused; saveState();
        sendResponse({ paused });
        return true;
      case 'STOP_CRAWL':
        running = false; paused = false; saveState();
        sendResponse({ status: 'stopped' });
        return true;
      case 'GET_STATE':
        sendResponse({ running, paused, batchCount, actualBatchTarget, logHistory: logHistory.slice(-50) });
        return true;
      case 'SCAN_WEBSITE': {
        const html = document.documentElement.outerHTML;
        const result = parseWebHTML(html);
        document.querySelectorAll('a[href^="mailto:"]').forEach(a => {
          const e = a.href.replace('mailto:','').split('?')[0];
          if (isRealEmail(e) && !result.emails.includes(e)) result.emails.push(e);
        });
        document.querySelectorAll('a[href^="tel:"]').forEach(a => {
          const p = a.href.replace('tel:','');
          if (!result.phones.includes(p)) result.phones.push(p);
        });
        document.querySelectorAll('[data-phone],[data-wa],[data-whatsapp]').forEach(el => {
          const v = el.getAttribute('data-phone')||el.getAttribute('data-wa')||el.getAttribute('data-whatsapp');
          if (v?.match(/\+?\d{8,}/)) { const c = v.replace(/[\s\-]/g,''); if (!result.whatsapp.includes(c)) result.whatsapp.push(c); }
        });
        send('WEB_SCAN_RESULT', { data: result });
        sendResponse({ status: 'done' });
        return true;
      }
    }
  });

  console.log('[MBC v3] ✅ Content script loaded');
  log('Content script ready', 'ok');
})();