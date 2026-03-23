(() => {
  'use strict';

  if (window.__mbc_loaded) return;
  window.__mbc_loaded = true;

  let running = false;
  let paused = false;
  let batchCount = 0;
  let processedNames = new Set();
  let cfg = {};

  /* ===========================================================
     HELPERS
     =========================================================== */

  const wait = ms => new Promise(r => setTimeout(r, ms));

  function send(type, extra = {}) {
    chrome.runtime.sendMessage({ type, ...extra }).catch(() => {});
  }

  function log(text, level = '') {
    send('LOG', { text, level });
    console.log(`[MBC] ${text}`);
  }

  /* ===========================================================
     FIND RESULT ITEMS  (multiple strategies)
     =========================================================== */

  function findResultLinks() {
    // Strategy 1: <a> with aria-label inside the results panel and class hfpxzc
    let links = [...document.querySelectorAll('a.hfpxzc')];
    if (links.length) return links;

    // Strategy 2: <a> tags whose href contains /maps/place/
    links = [...document.querySelectorAll('a[href*="/maps/place/"]')];
    if (links.length) return links;

    // Strategy 3: divs inside role="feed"
    const feed = document.querySelector('div[role="feed"]');
    if (feed) {
      links = [...feed.querySelectorAll('a[href]')].filter(a =>
        a.href.includes('/maps/place/') || a.hasAttribute('aria-label')
      );
      if (links.length) return links;
    }

    // Strategy 4: All links with aria-label inside the side panel
    const panel = document.querySelector('#QA0Szd');
    if (panel) {
      links = [...panel.querySelectorAll('a[aria-label]')].filter(a =>
        a.href && a.href.includes('/maps/')
      );
      if (links.length) return links;
    }

    return [];
  }

  /* ===========================================================
     FIND SCROLLABLE CONTAINER
     =========================================================== */

  function findScrollContainer() {
    // Strategy 1: role="feed" parent
    const feed = document.querySelector('div[role="feed"]');
    if (feed) {
      // The scrollable is either the feed itself or its parent
      if (feed.scrollHeight > feed.clientHeight) return feed;
      if (feed.parentElement && feed.parentElement.scrollHeight > feed.parentElement.clientHeight) {
        return feed.parentElement;
      }
    }

    // Strategy 2: known class patterns
    const candidates = [
      '.m6QErb.DxyBCb.kA9KIf.dS8AEf.ecceSd',
      '.m6QErb.DxyBCb.kA9KIf.dS8AEf',
      '.m6QErb.WNBkOb',
      '.m6QErb',
      '#QA0Szd .m6QErb'
    ];
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el && el.scrollHeight > el.clientHeight + 100) return el;
    }

    // Strategy 3: find the scrollable ancestor of a result link
    const firstLink = findResultLinks()[0];
    if (firstLink) {
      let parent = firstLink.parentElement;
      for (let i = 0; i < 10 && parent; i++) {
        if (parent.scrollHeight > parent.clientHeight + 200 &&
            parent.clientHeight > 200) {
          return parent;
        }
        parent = parent.parentElement;
      }
    }

    return null;
  }

  /* ===========================================================
     SCROLL TO LOAD MORE RESULTS
     =========================================================== */

  async function scrollToLoad(target) {
    const container = findScrollContainer();
    if (!container) {
      log('⚠ Could not find scrollable container', 'warn');
      return;
    }

    log(`Scrolling to load ${target} results...`, 'info');
    let staleCount = 0;
    let lastCount = 0;

    for (let attempt = 0; attempt < 60; attempt++) {
      if (!running) break;

      const items = findResultLinks();
      if (items.length >= target) {
        log(`Loaded ${items.length} results ✓`, 'ok');
        break;
      }

      if (items.length === lastCount) {
        staleCount++;
        if (staleCount > 8) {
          // Check for end-of-list markers
          const texts = container.innerText.toLowerCase();
          if (texts.includes("you've reached the end") || texts.includes('no more results')) {
            log(`End of list reached at ${items.length} results`, 'warn');
            break;
          }
          if (staleCount > 15) {
            log(`Stuck at ${items.length} results, proceeding...`, 'warn');
            break;
          }
        }
      } else {
        staleCount = 0;
        lastCount = items.length;
        log(`Loaded ${items.length} results so far...`);
      }

      container.scrollTop = container.scrollHeight + 5000;
      await wait(1200);
    }
  }

  /* ===========================================================
     CLICK A RESULT AND WAIT FOR DETAIL PANEL
     =========================================================== */

  async function openResult(link) {
    // Scroll into view
    link.scrollIntoView({ behavior: 'instant', block: 'center' });
    await wait(300);

    // Click
    link.click();
    await wait(2000);

    // Wait for a <h1> to appear (business name)
    for (let i = 0; i < 15; i++) {
      const h1 = document.querySelector('h1');
      if (h1 && h1.textContent.trim().length > 1) return true;
      await wait(500);
    }

    log('⚠ Detail panel did not load', 'warn');
    return false;
  }

  /* ===========================================================
     EXTRACT DATA FROM DETAIL PANEL
     =========================================================== */

  function extractData() {
    const d = {};
    const fields = cfg.fields || [];

    // Business Name
    const h1 = document.querySelector('h1');
    d.businessName = h1 ? h1.textContent.trim() : '';
    if (!d.businessName) return null;

    // Category
    if (fields.includes('category')) {
      // Look for the category button/text below the name
      const catEl = document.querySelector('button[jsaction*="category"]') ||
                    document.querySelector('.DkEaL') ||
                    document.querySelector('button.DkEaL');
      d.category = catEl ? catEl.textContent.trim() : '';

      // Fallback: spans near the title
      if (!d.category) {
        const spans = document.querySelectorAll('.fontBodyMedium span');
        for (const s of spans) {
          const t = s.textContent.trim();
          if (t.length > 2 && t.length < 50 && !t.includes('·') && !t.match(/^\d/)) {
            d.category = t;
            break;
          }
        }
      }
    }

    // Phone — data-item-id starts with "phone:"
    if (fields.includes('phone')) {
      const phoneEl = document.querySelector('[data-item-id^="phone:"]');
      if (phoneEl) {
        const id = phoneEl.getAttribute('data-item-id');
        d.phone = id ? id.replace('phone:tel:', '').replace('phone:', '') : '';
        if (!d.phone) {
          const inner = phoneEl.querySelector('.Io6YTe, .rogA2c, .fontBodyMedium');
          d.phone = inner ? inner.textContent.trim() : phoneEl.textContent.trim();
        }
      }
    }

    // Website
    if (fields.includes('website')) {
      const webEl = document.querySelector('a[data-item-id="authority"]') ||
                    document.querySelector('a[data-item-id^="authority"]');
      d.website = webEl ? webEl.href : '';
    }

    // Address
    if (fields.includes('address')) {
      const addrEl = document.querySelector('[data-item-id="address"]') ||
                     document.querySelector('[data-item-id="laddress"]') ||
                     document.querySelector('button[data-item-id="address"]');
      if (addrEl) {
        const aria = addrEl.getAttribute('aria-label');
        if (aria) {
          d.address = aria.replace(/^Address:\s*/i, '');
        } else {
          const inner = addrEl.querySelector('.Io6YTe, .rogA2c, .fontBodyMedium');
          d.address = inner ? inner.textContent.trim() : addrEl.textContent.trim();
        }
      }
    }

    // Rating
    if (fields.includes('rating')) {
      const ratingEl = document.querySelector('.F7nice span[aria-hidden="true"]') ||
                       document.querySelector('.ceNzKf') ||
                       document.querySelector('span.ceNzKf');
      d.rating = ratingEl ? ratingEl.textContent.trim() : '';

      // Reviews count
      const allSpans = document.querySelectorAll('span[aria-label]');
      for (const s of allSpans) {
        const label = s.getAttribute('aria-label') || '';
        const m = label.match(/([\d,]+)\s*review/i);
        if (m) { d.reviews = m[1]; break; }
      }
    }

    // Hours
    if (fields.includes('hours')) {
      const hoursEl = document.querySelector('[data-item-id^="oh"]');
      if (hoursEl) {
        const aria = hoursEl.getAttribute('aria-label');
        const inner = hoursEl.querySelector('.Io6YTe, .rogA2c, .fontBodyMedium');
        d.hours = aria || (inner ? inner.textContent.trim() : '');
      }
    }

    // Social Media from Maps profile
    if (fields.includes('socialMedia')) {
      const allAnchors = document.querySelectorAll('#QA0Szd a[href], .m6QErb a[href]');
      allAnchors.forEach(a => {
        const h = (a.href || '').toLowerCase();
        if (h.includes('facebook.com/') || h.includes('fb.com/')) d.facebook = a.href;
        else if (h.includes('instagram.com/')) d.instagram = a.href;
        else if (h.includes('linkedin.com/')) d.linkedin = a.href;
        else if (h.includes('twitter.com/') || h.includes('x.com/')) d.twitter = a.href;
        else if (h.includes('youtube.com/')) d.youtube = a.href;
      });
    }

    // Email from Maps profile
    if (fields.includes('email')) {
      const mailto = document.querySelector('#QA0Szd a[href^="mailto:"]');
      if (mailto) d.email = mailto.href.replace('mailto:', '').split('?')[0];
    }

    // WhatsApp from Maps profile
    if (fields.includes('whatsapp')) {
      const waLink = document.querySelector('#QA0Szd a[href*="wa.me"], #QA0Szd a[href*="whatsapp"]');
      if (waLink) {
        const m = waLink.href.match(/(\+?\d[\d\-\s]{7,})/);
        d.whatsapp = m ? m[1].replace(/[\s\-]/g, '') : waLink.href;
      }
    }

    return d;
  }

  /* ===========================================================
     SCAN BUSINESS WEBSITE FOR WHATSAPP / EMAIL / SOCIAL
     =========================================================== */

  async function scanWebsite(url) {
    if (!url) return null;
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'FETCH_URL', url });
      if (!resp || !resp.html) return null;
      return parseHTML(resp.html);
    } catch (e) {
      return null;
    }
  }

  function parseHTML(html) {
    const r = { emails: [], whatsapp: [], phones: [], facebook: [], instagram: [], linkedin: [], twitter: [], youtube: [] };

    // Emails
    const em = html.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g) || [];
    r.emails = [...new Set(em.filter(e => !e.match(/\.(png|jpg|svg|gif|webp)$/i) && !e.includes('example') && !e.includes('sentry') && !e.includes('wixpress') && !e.includes('webpack')))].slice(0, 5);

    // WhatsApp
    const waLinks = html.match(/wa\.me\/\+?[\d]+/gi) || [];
    waLinks.forEach(l => r.whatsapp.push(l.replace(/wa\.me\//i, '')));
    const apiWa = html.match(/whatsapp\.com\/send\?phone=\+?[\d]+/gi) || [];
    apiWa.forEach(l => r.whatsapp.push(l.replace(/.*phone=/i, '')));
    r.whatsapp = [...new Set(r.whatsapp)];

    // Social
    (html.match(/https?:\/\/(?:www\.)?facebook\.com\/[a-zA-Z0-9.\-_]+/gi) || []).forEach(l => r.facebook.push(l.split('?')[0]));
    (html.match(/https?:\/\/(?:www\.)?instagram\.com\/[a-zA-Z0-9._]+/gi) || []).forEach(l => r.instagram.push(l.split('?')[0]));
    (html.match(/https?:\/\/(?:www\.)?linkedin\.com\/(?:company|in)\/[a-zA-Z0-9\-_]+/gi) || []).forEach(l => r.linkedin.push(l.split('?')[0]));
    (html.match(/https?:\/\/(?:www\.)?(?:twitter|x)\.com\/[a-zA-Z0-9_]+/gi) || []).forEach(l => { if (!l.includes('/share') && !l.includes('/intent')) r.twitter.push(l.split('?')[0]); });
    (html.match(/https?:\/\/(?:www\.)?youtube\.com\/(?:channel|c|@|user)\/[a-zA-Z0-9\-_]+/gi) || []).forEach(l => r.youtube.push(l.split('?')[0]));

    r.facebook = [...new Set(r.facebook)].slice(0, 3);
    r.instagram = [...new Set(r.instagram)].slice(0, 3);
    r.linkedin = [...new Set(r.linkedin)].slice(0, 3);
    r.twitter = [...new Set(r.twitter)].slice(0, 3);
    r.youtube = [...new Set(r.youtube)].slice(0, 3);

    return r;
  }

  /* ===========================================================
     GO BACK TO RESULTS LIST
     =========================================================== */

  async function goBack() {
    // Method 1: back button
    const backBtns = document.querySelectorAll('button[aria-label="Back"], button[jsaction*="back"]');
    for (const btn of backBtns) {
      if (btn.offsetParent !== null) { // visible
        btn.click();
        await wait(1200);
        return;
      }
    }

    // Method 2: find any visible back button by icon
    const allBtns = document.querySelectorAll('#QA0Szd button, .bJzME button');
    for (const btn of allBtns) {
      const label = (btn.getAttribute('aria-label') || '').toLowerCase();
      if (label.includes('back') || label.includes('close')) {
        btn.click();
        await wait(1200);
        return;
      }
    }

    // Method 3: history back
    window.history.back();
    await wait(1500);
  }

  /* ===========================================================
     MAIN CRAWL LOOP
     =========================================================== */

  async function crawl() {
    batchCount = 0;
    log('📍 Crawl started', 'ok');

    // Step 1: Find current results
    let links = findResultLinks();
    log(`Found ${links.length} initial results`, 'info');

    if (links.length === 0) {
      log('❌ No results found on page! Make sure you searched for a niche.', 'err');
      send('FINISHED');
      return;
    }

    // Step 2: Scroll to load more if needed
    const needed = cfg.batchSize + (cfg.startIndex || 0);
    if (links.length < needed) {
      await scrollToLoad(needed);
      links = findResultLinks();
    }

    log(`Total results available: ${links.length}`, 'info');

    // Step 3: Process each result
    for (let i = 0; i < links.length && batchCount < cfg.batchSize; i++) {
      if (!running) break;
      while (paused && running) await wait(500);
      if (!running) break;

      const link = links[i];
      const label = link.getAttribute('aria-label') || `Business #${i + 1}`;

      // Skip if already processed
      if (processedNames.has(label)) continue;

      send('PROGRESS', { current: batchCount, total: cfg.batchSize, name: `Opening: ${label}` });
      log(`[${batchCount + 1}/${cfg.batchSize}] Opening: ${label}`);

      try {
        const loaded = await openResult(link);
        if (!loaded) {
          log(`⚠ Could not load: ${label}`, 'warn');
          await goBack();
          await wait(500);
          links = findResultLinks();
          continue;
        }

        // Extract data
        const data = extractData();
        if (!data || !data.businessName) {
          log(`⚠ No data extracted for: ${label}`, 'warn');
          await goBack();
          await wait(500);
          links = findResultLinks();
          continue;
        }

        processedNames.add(label);

        // Scan website if enabled
        if (cfg.scanWebsite && data.website) {
          const needsMore =
            (cfg.fields.includes('whatsapp') && !data.whatsapp) ||
            (cfg.fields.includes('email') && !data.email) ||
            cfg.fields.includes('socialMedia');

          if (needsMore) {
            log(`  🌐 Scanning website: ${data.website}`);
            const webData = await scanWebsite(data.website);
            if (webData) {
              if (!data.email && webData.emails.length) data.email = webData.emails[0];
              if (!data.whatsapp && webData.whatsapp.length) data.whatsapp = webData.whatsapp[0];
              if (!data.facebook && webData.facebook.length) data.facebook = webData.facebook[0];
              if (!data.instagram && webData.instagram.length) data.instagram = webData.instagram[0];
              if (!data.linkedin && webData.linkedin.length) data.linkedin = webData.linkedin[0];
              if (!data.twitter && webData.twitter.length) data.twitter = webData.twitter[0];
              if (!data.youtube && webData.youtube.length) data.youtube = webData.youtube[0];
            }
          }
        }

        // Flag missing WhatsApp
        if (cfg.fields.includes('whatsapp') && !data.whatsapp) {
          data.whatsapp = 'NOT FOUND';
          send('NO_WHATSAPP', { name: data.businessName, website: data.website || '' });
        }

        batchCount++;
        send('RESULT', { data });
        send('PROGRESS', { current: batchCount, total: cfg.batchSize, name: `✓ ${data.businessName}` });
        log(`  ✅ ${data.businessName}`, 'ok');

      } catch (err) {
        log(`  ❌ Error: ${err.message}`, 'err');
      }

      // Go back to results
      await goBack();
      await wait(800);

      // Re-find links (DOM may have changed)
      links = findResultLinks();

      // Safety: if we can't find links anymore, scroll again
      if (links.length === 0) {
        log('Links lost, waiting for DOM...', 'warn');
        await wait(2000);
        links = findResultLinks();
        if (links.length === 0) {
          log('❌ Could not recover results list', 'err');
          break;
        }
      }
    }

    // Done
    if (running && batchCount >= cfg.batchSize) {
      log(`✅ Batch of ${cfg.batchSize} complete!`, 'ok');
      send('BATCH_DONE');
    } else {
      log(`Finished with ${batchCount} results`, 'info');
      send('FINISHED');
    }
  }

  /* ===========================================================
     MESSAGE HANDLER
     =========================================================== */

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    switch (msg.action) {
      case 'PING': {
        const count = findResultLinks().length;
        const container = findScrollContainer();
        sendResponse({
          alive: true,
          resultCount: count,
          hasContainer: !!container
        });
        return true;
      }

      case 'START_CRAWL':
        cfg = msg.config;
        running = true;
        paused = false;
        crawl();
        sendResponse({ status: 'started' });
        return true;

      case 'TOGGLE_PAUSE':
        paused = !paused;
        sendResponse({ paused });
        return true;

      case 'STOP_CRAWL':
        running = false;
        paused = false;
        sendResponse({ status: 'stopped' });
        return true;

      case 'SCAN_WEBSITE': {
        const html = document.documentElement.outerHTML;
        const result = parseHTML(html);
        // Also get emails from mailto links
        document.querySelectorAll('a[href^="mailto:"]').forEach(a => {
          const e = a.href.replace('mailto:', '').split('?')[0];
          if (!result.emails.includes(e)) result.emails.push(e);
        });
        // Phones from tel links
        document.querySelectorAll('a[href^="tel:"]').forEach(a => {
          result.phones.push(a.href.replace('tel:', ''));
        });
        result.phones = [...new Set(result.phones)];
        send('WEB_SCAN_RESULT', { data: result });
        sendResponse({ status: 'done' });
        return true;
      }
    }
  });

  console.log('[MBC] ✅ Content script loaded. URL:', window.location.href);
  log('Content script ready on: ' + window.location.href, 'ok');
})();