(() => {
  'use strict';
  if (window.__mbc3) return;
  window.__mbc3 = true;

  let running = false, paused = false, batchCount = 0, cfg = {};
  let processedKeys = new Set();

  const wait = ms => new Promise(r => setTimeout(r, ms));
  function send(type, extra = {}) {
    try { chrome.runtime.sendMessage({ type, ...extra }); } catch(e) {}
  }
  function log(text, level = '') {
    send('LOG', { text, level });
    console.log('[MBC]', text);
  }

  /* =============== FAKE EMAIL FILTER =============== */
  const FAKE_EMAIL_PATTERNS = [
    'user@domain', 'name@domain', 'email@domain', 'info@domain.com',
    'example@', 'test@', 'admin@example', 'noreply@',
    'wixpress', 'sentry', 'webpack', 'cloudflare',
    '@sentry.io', '@wix.com', '@2x.', '.png', '.jpg', '.svg',
    '.gif', '.webp', '.css', '.js', 'schema.org',
    '@change.me', '@yoursite', '@your-domain', '@email.com'
  ];

  function isRealEmail(email) {
    if (!email || email.length < 6) return false;
    const lower = email.toLowerCase();
    for (const pattern of FAKE_EMAIL_PATTERNS) {
      if (lower.includes(pattern)) return false;
    }
    if (!/^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/.test(email)) return false;
    return true;
  }

  /* =============== FAKE SOCIAL LINK FILTER =============== */
  const FAKE_FB_PATTERNS = [
    'facebook.com/tr', 'facebook.com/2008', 'facebook.com/sharer',
    'facebook.com/share', 'facebook.com/dialog', 'facebook.com/plugins',
    'facebook.com/v2', 'facebook.com/v3', 'facebook.com/hashtag',
    'facebook.com/flx/', 'facebook.com/privacy', 'facebook.com/policy',
    'facebook.com/help', 'facebook.com/login', 'facebook.com/pages'
  ];

  function isRealFacebookLink(url) {
    if (!url) return false;
    const lower = url.toLowerCase();
    for (const p of FAKE_FB_PATTERNS) {
      if (lower.includes(p)) return false;
    }
    // Must have a profile/page name after facebook.com/
    const match = lower.match(/facebook\.com\/([a-zA-Z0-9.\-_]+)/);
    if (!match) return false;
    const name = match[1];
    // Filter out generic paths
    if (['tr','sharer','share','dialog','plugins','flx','privacy','policy','help','pages','login','watch','events','groups','marketplace','gaming'].includes(name)) return false;
    return true;
  }

  function isRealInstagramLink(url) {
    if (!url) return false;
    const lower = url.toLowerCase();
    if (lower.includes('/share') || lower.includes('/embed') || lower.includes('/p/') ||
        lower.includes('squarespace') || lower.includes('/reel/')) return false;
    const match = lower.match(/instagram\.com\/([a-zA-Z0-9._]+)/);
    if (!match) return false;
    const name = match[1];
    if (['explore','reels','stories','accounts','about','legal','developer','p'].includes(name)) return false;
    return true;
  }

  function isRealTwitterLink(url) {
    if (!url) return false;
    const lower = url.toLowerCase();
    if (lower.includes('/intent') || lower.includes('/share') || lower.includes('/hashtag')) return false;
    const match = lower.match(/(?:twitter|x)\.com\/([a-zA-Z0-9_]+)/);
    if (!match) return false;
    const name = match[1];
    if (['share','intent','hashtag','search','home','explore','settings','i'].includes(name)) return false;
    return true;
  }

  /* =============== FIND RESULTS =============== */
  function findResultLinks() {
    let links = [...document.querySelectorAll('a.hfpxzc')];
    if (links.length) return links;
    links = [...document.querySelectorAll('a[href*="/maps/place/"]')];
    if (links.length) return links;
    const feed = document.querySelector('div[role="feed"]');
    if (feed) {
      links = [...feed.querySelectorAll('a[href]')].filter(a =>
        a.href.includes('/maps/place/') || a.hasAttribute('aria-label')
      );
    }
    return links;
  }

  /* =============== SCROLL CONTAINER =============== */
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

  /* =============== SCROLL TO LOAD =============== */
  async function scrollToLoad(target) {
    const c = findScrollContainer();
    if (!c) { log('⚠ No scroll container', 'warn'); return; }
    log('Scrolling to load results...', 'info');
    let stale = 0, last = 0;
    for (let i = 0; i < 60 && running; i++) {
      const n = findResultLinks().length;
      if (n >= target) { log(`Loaded ${n} ✓`, 'ok'); break; }
      if (n === last) { stale++; if (stale > 12) { log(`Stuck at ${n}`, 'warn'); break; } }
      else { stale = 0; last = n; }
      c.scrollTop = c.scrollHeight + 5000;
      await wait(1200);
    }
  }

  /* =============== OPEN RESULT =============== */
  async function openResult(link) {
    link.scrollIntoView({ behavior: 'instant', block: 'center' });
    await wait(400);
    link.click();
    await wait(2500);
    // Wait for business name to appear inside detail panel
    for (let i = 0; i < 12; i++) {
      // Specifically look for h1 inside the detail panel, NOT the page header
      const panel = document.querySelector('#QA0Szd');
      if (panel) {
        const h1 = panel.querySelector('h1.DUwDvf') || panel.querySelector('h1.fontHeadlineLarge') || panel.querySelector('h1');
        if (h1 && h1.textContent.trim().length > 1 && h1.textContent.trim() !== 'Results') return true;
      }
      await wait(600);
    }
    return false;
  }

  /* =============== EXTRACT DATA (ALL BUGS FIXED) =============== */
  function extractData() {
    const d = {};
    const fields = cfg.fields || [];
    const panel = document.querySelector('#QA0Szd');
    if (!panel) return null;

    // ──── BUSINESS NAME (FIX: scope to detail panel, skip "Results") ────
    const nameEl = panel.querySelector('h1.DUwDvf') ||
                   panel.querySelector('h1.fontHeadlineLarge');
    if (!nameEl) {
      // Fallback: find h1 that is NOT "Results"
      const allH1 = panel.querySelectorAll('h1');
      for (const h of allH1) {
        const t = h.textContent.trim();
        if (t && t !== 'Results' && t.length > 1) {
          d.businessName = t;
          break;
        }
      }
    } else {
      d.businessName = nameEl.textContent.trim();
    }

    if (!d.businessName || d.businessName === 'Results') return null;

    // ──── CATEGORY (FIX: validate, don't grab numbers) ────
    if (fields.includes('category')) {
      const catBtn = panel.querySelector('button[jsaction*="pane.rating.category"]') ||
                     panel.querySelector('button.DkEaL') ||
                     panel.querySelector('span.DkEaL');
      if (catBtn) {
        const catText = catBtn.textContent.trim();
        // Validate: category should be text, not numbers or garbage
        if (catText && catText.length > 1 && catText.length < 60 &&
            !catText.match(/^[\d,.\-+]+$/) && !catText.includes('review')) {
          d.category = catText;
        }
      }
      // Fallback: look for the category link/button below name
      if (!d.category) {
        const categoryEls = panel.querySelectorAll('.fontBodyMedium button, .fontBodyMedium a');
        for (const el of categoryEls) {
          const t = el.textContent.trim();
          if (t.length > 2 && t.length < 50 &&
              !t.match(/^[\d,.\-+$]+$/) && !t.includes('review') &&
              !t.includes('http') && !t.match(/^\d+\s/)) {
            d.category = t;
            break;
          }
        }
      }
    }

    // ──── PHONE (FIX: preserve as proper string) ────
    if (fields.includes('phone')) {
      const phoneEl = panel.querySelector('[data-item-id^="phone:"]');
      if (phoneEl) {
        const itemId = phoneEl.getAttribute('data-item-id') || '';
        // Extract from data-item-id: "phone:tel:+12125551234"
        let phone = itemId.replace('phone:tel:', '').replace('phone:', '').trim();
        if (!phone || phone.length < 6) {
          // Fallback: get visible text
          const inner = phoneEl.querySelector('.Io6YTe, .rogA2c, .fontBodyMedium');
          phone = inner ? inner.textContent.trim() : '';
        }
        // Ensure it starts with + for international format
        if (phone && phone.length >= 6) {
          phone = phone.replace(/[\s\-()]/g, ''); // Remove formatting
          d.phone = phone;
        }
      }
    }

    // ──── WEBSITE ────
    if (fields.includes('website')) {
      const webEl = panel.querySelector('a[data-item-id="authority"]') ||
                    panel.querySelector('a[data-item-id^="authority"]');
      if (webEl) d.website = webEl.href || '';
    }

    // ──── ADDRESS ────
    if (fields.includes('address')) {
      const addrEl = panel.querySelector('[data-item-id="address"]') ||
                     panel.querySelector('[data-item-id="laddress"]');
      if (addrEl) {
        const aria = addrEl.getAttribute('aria-label');
        if (aria) {
          d.address = aria.replace(/^Address:\s*/i, '').trim();
        }
        if (!d.address) {
          const inner = addrEl.querySelector('.Io6YTe, .rogA2c');
          d.address = inner ? inner.textContent.trim() : '';
        }
      }
    }

    // ──── RATING & REVIEWS (FIX: get per-business, not page total) ────
    if (fields.includes('rating')) {
      // Rating: in the detail header area
      const ratingSpan = panel.querySelector('.F7nice span[aria-hidden="true"]') ||
                         panel.querySelector('span.ceNzKf');
      if (ratingSpan) {
        const ratingText = ratingSpan.textContent.trim();
        if (ratingText.match(/^[\d.]+$/) && parseFloat(ratingText) <= 5) {
          d.rating = ratingText;
        }
      }

      // Reviews: look specifically for the reviews count near the rating
      // The format is usually "(X,XXX)" or "X,XXX reviews"
      const ratingContainer = panel.querySelector('.F7nice');
      if (ratingContainer) {
        const spans = ratingContainer.querySelectorAll('span');
        for (const s of spans) {
          const ariaLabel = s.getAttribute('aria-label') || '';
          const reviewMatch = ariaLabel.match(/([\d,]+)\s*review/i);
          if (reviewMatch) {
            d.reviews = reviewMatch[1];
            break;
          }
          // Also check text content like "(3,739)"
          const textMatch = s.textContent.match(/\(([\d,]+)\)/);
          if (textMatch) {
            d.reviews = textMatch[1];
            break;
          }
        }
      }

      // If still no reviews, try aria-labels more broadly but ONLY in detail header
      if (!d.reviews) {
        const headerSection = panel.querySelector('.TIHn2, .jANrlb, .fontDisplayLarge');
        const parent = headerSection || panel;
        const allLabels = parent.querySelectorAll('span[aria-label], button[aria-label]');
        for (const el of allLabels) {
          const label = el.getAttribute('aria-label') || '';
          const m = label.match(/([\d,]+)\s*review/i);
          if (m) {
            d.reviews = m[1];
            break;
          }
        }
      }
    }

    // ──── HOURS ────
    if (fields.includes('hours')) {
      const hEl = panel.querySelector('[data-item-id^="oh"]');
      if (hEl) {
        const aria = hEl.getAttribute('aria-label');
        if (aria) d.hours = aria;
        else {
          const inner = hEl.querySelector('.Io6YTe, .rogA2c');
          d.hours = inner ? inner.textContent.trim() : '';
        }
      }
    }

    // ──── SOCIAL MEDIA (FIX: filter out tracking pixels) ────
    if (fields.includes('socialMedia')) {
      const allLinks = panel.querySelectorAll('a[href]');
      allLinks.forEach(a => {
        const href = a.href || '';
        const lower = href.toLowerCase();

        if ((lower.includes('facebook.com/') || lower.includes('fb.com/')) && isRealFacebookLink(href)) {
          if (!d.facebook) d.facebook = href.split('?')[0];
        }
        else if (lower.includes('instagram.com/') && isRealInstagramLink(href)) {
          if (!d.instagram) d.instagram = href.split('?')[0];
        }
        else if ((lower.includes('twitter.com/') || lower.includes('x.com/')) && isRealTwitterLink(href)) {
          if (!d.twitter) d.twitter = href.split('?')[0];
        }
        else if (lower.includes('linkedin.com/')) {
          if (!d.linkedin) d.linkedin = href.split('?')[0];
        }
        else if (lower.includes('youtube.com/') && !lower.includes('youtube.com/embed')) {
          if (!d.youtube) d.youtube = href.split('?')[0];
        }
      });
    }

    // ──── EMAIL (FIX: filter fake emails) ────
    if (fields.includes('email')) {
      const mailto = panel.querySelector('a[href^="mailto:"]');
      if (mailto) {
        const email = mailto.href.replace('mailto:', '').split('?')[0].trim();
        if (isRealEmail(email)) d.email = email;
      }
    }

    // ──── WHATSAPP ────
    if (fields.includes('whatsapp')) {
      const waLink = panel.querySelector('a[href*="wa.me"], a[href*="whatsapp.com/send"]');
      if (waLink) {
        const m = waLink.href.match(/(\+?\d[\d]{7,})/);
        d.whatsapp = m ? m[1] : waLink.href;
      }
    }

    return d;
  }

  /* =============== DEEP WHATSAPP SCANNER =============== */
  function deepScanForWhatsApp(html) {
    const numbers = new Set();

    // wa.me links
    (html.match(/wa\.me\/(\+?\d[\d\-\s]{7,})/gi) || []).forEach(m => {
      const num = m.replace(/wa\.me\//i, '').replace(/[\s\-]/g, '');
      if (num.length >= 8 && num.length <= 16) numbers.add(num);
    });

    // whatsapp.com/send?phone=
    (html.match(/whatsapp\.com\/send\?phone=(\+?\d[\d\-\s]{7,})/gi) || []).forEach(m => {
      const num = m.replace(/.*phone=/i, '').replace(/[\s\-&"'].*/g, '');
      if (num.length >= 8) numbers.add(num);
    });

    // Widget configs: "phone":"number", "whatsapp":"number"
    const cfgPatterns = [
      /"(?:phone|phoneNumber|whatsapp|whatsappNumber|wa_number|waNumber|number|mobile)"[\s]*:[\s]*"(\+?\d[\d\-\s]{7,})"/gi,
      /'(?:phone|phoneNumber|whatsapp|whatsappNumber|wa_number|waNumber|number)'[\s]*:[\s]*'(\+?\d[\d\-\s]{7,})'/gi,
    ];
    cfgPatterns.forEach(p => {
      let m;
      while ((m = p.exec(html)) !== null) {
        const num = m[1].replace(/[\s\-]/g, '');
        if (num.length >= 8 && num.length <= 16) numbers.add(num);
      }
    });

    // Data attributes
    (html.match(/data-(?:wa|whatsapp|phone|wa-number|whatsapp-number)="(\+?\d[\d\-\s]{7,})"/gi) || []).forEach(m => {
      const num = m.match(/(\+?\d[\d\-\s]{7,})/);
      if (num) numbers.add(num[1].replace(/[\s\-]/g, ''));
    });

    // JS variables
    const jsPatterns = [
      /whatsapp[\w]*[\s]*=[\s]*['"](\+?\d[\d\-\s]{7,})['"]/gi,
      /waNumber[\s]*=[\s]*['"](\+?\d[\d\-\s]{7,})['"]/gi,
      /wa_phone[\s]*=[\s]*['"](\+?\d[\d\-\s]{7,})['"]/gi,
    ];
    jsPatterns.forEach(p => {
      let m;
      while ((m = p.exec(html)) !== null) {
        const num = m[1].replace(/[\s\-]/g, '');
        if (num.length >= 8) numbers.add(num);
      }
    });

    // Near "whatsapp" text (within 200 chars)
    let nm;
    const nearP = /whatsapp[\s\S]{0,200}?(\+?\d[\d\-\s]{8,})/gi;
    while ((nm = nearP.exec(html)) !== null) {
      const num = nm[1].replace(/[\s\-]/g, '');
      if (num.length >= 8 && num.length <= 16) numbers.add(num);
    }

    return [...numbers].filter(n => {
      const digits = n.replace(/\+/g, '');
      return digits.length >= 8 && digits.length <= 16;
    });
  }

  /* =============== WEBSITE HTML PARSER =============== */
  function parseWebsiteHTML(html) {
    const r = { emails:[], whatsapp:[], phones:[], facebook:[], instagram:[], linkedin:[], twitter:[], youtube:[] };

    // Emails (filtered)
    const emailMatches = html.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g) || [];
    r.emails = [...new Set(emailMatches.filter(isRealEmail))].slice(0, 10);

    // WhatsApp (deep scan)
    r.whatsapp = deepScanForWhatsApp(html);

    // Phones
    (html.match(/href="tel:([^"]+)"/gi) || []).forEach(m => {
      const num = m.replace(/href="tel:/i, '').replace('"', '').replace(/[\s\-()]/g, '');
      if (num.length >= 8) r.phones.push(num);
    });
    r.phones = [...new Set(r.phones)].slice(0, 10);

    // Social (filtered)
    (html.match(/https?:\/\/(?:www\.)?(?:facebook\.com|fb\.com)\/[a-zA-Z0-9.\-_]+/gi) || [])
      .forEach(u => { if (isRealFacebookLink(u)) r.facebook.push(u.split('?')[0]); });
    r.facebook = [...new Set(r.facebook)].slice(0, 3);

    (html.match(/https?:\/\/(?:www\.)?instagram\.com\/[a-zA-Z0-9._]+/gi) || [])
      .forEach(u => { if (isRealInstagramLink(u)) r.instagram.push(u.split('?')[0]); });
    r.instagram = [...new Set(r.instagram)].slice(0, 3);

    (html.match(/https?:\/\/(?:www\.)?linkedin\.com\/(?:company|in)\/[a-zA-Z0-9\-_]+/gi) || [])
      .forEach(u => r.linkedin.push(u.split('?')[0]));
    r.linkedin = [...new Set(r.linkedin)].slice(0, 3);

    (html.match(/https?:\/\/(?:www\.)?(?:twitter|x)\.com\/[a-zA-Z0-9_]+/gi) || [])
      .forEach(u => { if (isRealTwitterLink(u)) r.twitter.push(u.split('?')[0]); });
    r.twitter = [...new Set(r.twitter)].slice(0, 3);

    (html.match(/https?:\/\/(?:www\.)?youtube\.com\/(?:channel|c|@|user)\/[a-zA-Z0-9\-_]+/gi) || [])
      .forEach(u => r.youtube.push(u.split('?')[0]));
    r.youtube = [...new Set(r.youtube)].slice(0, 3);

    return r;
  }

  /* =============== SCAN WEBSITE =============== */
  async function scanWebsite(url) {
    if (!url) return null;
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'FETCH_URL', url });
      if (!resp?.html) return null;
      return parseWebsiteHTML(resp.html);
    } catch (e) { return null; }
  }

  /* =============== WHATSAPP WEB VERIFICATION =============== */
  async function verifyViaWhatsAppWeb(phone) {
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'VERIFY_WA', phone });
      return resp;
    } catch (e) {
      return { verified: false, reason: 'error' };
    }
  }

  /* =============== GO BACK =============== */
  async function goBack() {
    const panel = document.querySelector('#QA0Szd');
    if (panel) {
      const backs = panel.querySelectorAll('button[aria-label="Back"], button[jsaction*="back"]');
      for (const b of backs) {
        if (b.offsetParent !== null) { b.click(); await wait(1200); return; }
      }
    }
    window.history.back();
    await wait(1500);
  }

  /* =============== DEDUPLICATE KEY =============== */
  function makeKey(name, address) {
    return (name + '||' + (address || '')).toLowerCase().trim();
  }

  /* =============== MAIN CRAWL =============== */
  async function crawl() {
    batchCount = 0;
    log('📍 Crawl starting...', 'ok');

    let links = findResultLinks();
    log(`Found ${links.length} results on page`, 'info');

    if (!links.length) {
      log('❌ No results found! Search a niche first.', 'err');
      send('FINISHED');
      return;
    }

    const needed = cfg.batchSize + (cfg.startIndex || 0);
    if (links.length < needed) {
      await scrollToLoad(needed);
      links = findResultLinks();
    }

    log(`Total available: ${links.length}`, 'info');

    for (let i = 0; i < links.length && batchCount < cfg.batchSize; i++) {
      if (!running) break;
      while (paused && running) await wait(500);
      if (!running) break;

      const link = links[i];
      const label = link.getAttribute('aria-label') || '';

      send('PROGRESS', { current: batchCount, total: cfg.batchSize, name: `Opening: ${label || '#' + (i+1)}` });

      try {
        const loaded = await openResult(link);
        if (!loaded) {
          log(`⚠ Could not load #${i+1}`, 'warn');
          await goBack(); await wait(500);
          links = findResultLinks();
          continue;
        }

        const data = extractData();
        if (!data?.businessName) {
          log(`⚠ No valid data for #${i+1}`, 'warn');
          await goBack(); await wait(500);
          links = findResultLinks();
          continue;
        }

        // ── DEDUP CHECK (FIX: prevents duplicate rows) ──
        const key = makeKey(data.businessName, data.address);
        if (processedKeys.has(key)) {
          log(`⏭ Duplicate: ${data.businessName}`, 'warn');
          await goBack(); await wait(300);
          links = findResultLinks();
          continue;
        }
        processedKeys.add(key);

        log(`[${batchCount + 1}/${cfg.batchSize}] ${data.businessName}`);

        // ── WEBSITE DEEP SCAN ──
        if (cfg.scanWebsite && data.website) {
          const needsMore =
            (cfg.fields.includes('whatsapp') && !data.whatsapp) ||
            (cfg.fields.includes('email') && !data.email) ||
            cfg.fields.includes('socialMedia');

          if (needsMore) {
            log(`  🌐 Scanning website...`);
            const webData = await scanWebsite(data.website);
            if (webData) {
              if (!data.email && webData.emails.length) {
                const validEmail = webData.emails.find(isRealEmail);
                if (validEmail) data.email = validEmail;
              }
              if (!data.whatsapp && webData.whatsapp.length) data.whatsapp = webData.whatsapp[0];
              if (!data.facebook && webData.facebook.length) data.facebook = webData.facebook[0];
              if (!data.instagram && webData.instagram.length) data.instagram = webData.instagram[0];
              if (!data.linkedin && webData.linkedin.length) data.linkedin = webData.linkedin[0];
              if (!data.twitter && webData.twitter.length) data.twitter = webData.twitter[0];
              if (!data.youtube && webData.youtube.length) data.youtube = webData.youtube[0];
            }
          }
        }

        // ── WHATSAPP WEB VERIFICATION (optional) ──
        if (cfg.waVerify && cfg.fields.includes('whatsapp')) {
          const numberToCheck = data.whatsapp || data.phone;
          if (numberToCheck && numberToCheck !== 'NOT FOUND') {
            log(`  📱 Verifying via WhatsApp Web: ${numberToCheck}`);
            const waResult = await verifyViaWhatsAppWeb(numberToCheck);
            if (waResult?.verified) {
              data.whatsapp = numberToCheck;
              data.whatsappVerified = 'YES';
              log(`  ✅ WhatsApp confirmed: ${numberToCheck}`, 'ok');
            } else {
              data.whatsappVerified = 'NO - ' + (waResult?.reason || 'unknown');
              log(`  ❌ Not on WhatsApp: ${waResult?.reason}`, 'warn');
            }
          }
        }

        // ── FLAG MISSING WHATSAPP ──
        if (cfg.fields.includes('whatsapp') && !data.whatsapp) {
          data.whatsapp = 'NOT FOUND';
          send('NO_WHATSAPP', {
            name: data.businessName,
            website: data.website || '',
            phone: data.phone || ''
          });
        }

        batchCount++;
        send('RESULT', { data });
        send('PROGRESS', { current: batchCount, total: cfg.batchSize, name: `✓ ${data.businessName}` });
        log(`  ✅ ${data.businessName}`, 'ok');

      } catch (err) {
        log(`  ❌ Error: ${err.message}`, 'err');
      }

      await goBack();
      await wait(cfg.delay || 2500);
      links = findResultLinks();

      if (!links.length) {
        log('Links lost, recovering...', 'warn');
        await wait(3000);
        links = findResultLinks();
        if (!links.length) { log('❌ Cannot recover results', 'err'); break; }
      }
    }

    if (running && batchCount >= cfg.batchSize) {
      log(`✅ Batch of ${cfg.batchSize} complete!`, 'ok');
      send('BATCH_DONE');
    } else {
      log(`Done: ${batchCount} businesses`, 'info');
      send('FINISHED');
    }
  }

  /* =============== MESSAGE HANDLER =============== */
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    switch (msg.action) {
      case 'PING':
        sendResponse({ alive: true, count: findResultLinks().length });
        return true;

      case 'START_CRAWL':
        cfg = msg.config;
        running = true; paused = false;
        crawl();
        sendResponse({ status: 'started' });
        return true;

      case 'TOGGLE_PAUSE':
        paused = !paused;
        sendResponse({ paused });
        return true;

      case 'STOP_CRAWL':
        running = false; paused = false;
        sendResponse({ status: 'stopped' });
        return true;

      case 'SCAN_WEBSITE': {
        const html = document.documentElement.outerHTML;
        const result = parseWebsiteHTML(html);
        // Also scan live DOM
        document.querySelectorAll('a[href^="mailto:"]').forEach(a => {
          const e = a.href.replace('mailto:', '').split('?')[0];
          if (isRealEmail(e) && !result.emails.includes(e)) result.emails.push(e);
        });
        document.querySelectorAll('a[href^="tel:"]').forEach(a => {
          const p = a.href.replace('tel:', '');
          if (!result.phones.includes(p)) result.phones.push(p);
        });
        // Scan data attributes
        document.querySelectorAll('[data-phone],[data-wa],[data-whatsapp]').forEach(el => {
          const num = el.getAttribute('data-phone') || el.getAttribute('data-wa') || el.getAttribute('data-whatsapp');
          if (num?.match(/\+?\d{8,}/)) {
            const clean = num.replace(/[\s\-]/g, '');
            if (!result.whatsapp.includes(clean)) result.whatsapp.push(clean);
          }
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