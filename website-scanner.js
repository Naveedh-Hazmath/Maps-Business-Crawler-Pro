(() => {
  if (window.__mbc_ws3) return;
  window.__mbc_ws3 = true;

  const FAKE_EMAILS = ['user@domain','example@','test@','noreply@','wixpress','sentry','webpack','cloudflare','@sentry','@wix','@2x','.png','.jpg','.svg','@change.me','@yoursite','@email.com','schema.org'];

  function isReal(email) {
    const l = email.toLowerCase();
    for (const p of FAKE_EMAILS) if (l.includes(p)) return false;
    return /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/.test(email);
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'SCAN_WEBSITE') {
      const html = document.documentElement.outerHTML;
      const r = { emails:[], phones:[], whatsapp:[], facebook:[], instagram:[], linkedin:[], twitter:[], youtube:[] };

      // Emails
      document.querySelectorAll('a[href^="mailto:"]').forEach(a => {
        const e = a.href.replace('mailto:','').split('?')[0];
        if (isReal(e) && !r.emails.includes(e)) r.emails.push(e);
      });
      (html.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g) || [])
        .forEach(e => { if (isReal(e) && !r.emails.includes(e)) r.emails.push(e); });

      // Phones
      document.querySelectorAll('a[href^="tel:"]').forEach(a => r.phones.push(a.href.replace('tel:','')));
      r.phones = [...new Set(r.phones)];

      // WhatsApp
      (html.match(/wa\.me\/\+?[\d]+/gi) || []).forEach(l => r.whatsapp.push(l.replace(/wa\.me\//i,'')));
      (html.match(/whatsapp\.com\/send\?phone=\+?[\d]+/gi) || []).forEach(l => r.whatsapp.push(l.replace(/.*phone=/i,'')));
      document.querySelectorAll('[data-phone],[data-wa],[data-whatsapp]').forEach(el => {
        const v = el.getAttribute('data-phone')||el.getAttribute('data-wa')||el.getAttribute('data-whatsapp');
        if (v?.match(/\+?\d{8,}/)) r.whatsapp.push(v.replace(/[\s\-]/g,''));
      });
      r.whatsapp = [...new Set(r.whatsapp)];

      // Social
      const FAKE_FB = ['facebook.com/tr','facebook.com/2008','facebook.com/sharer','facebook.com/share','facebook.com/dialog','facebook.com/plugins','facebook.com/flx','facebook.com/privacy'];
      document.querySelectorAll('a[href]').forEach(a => {
        const h = (a.href||'').toLowerCase(), href = a.href;
        if ((h.includes('facebook.com/')||h.includes('fb.com/')) && !FAKE_FB.some(f=>h.includes(f))) r.facebook.push(href.split('?')[0]);
        if (h.includes('instagram.com/') && !h.includes('/share') && !h.includes('/embed') && !h.includes('squarespace')) r.instagram.push(href.split('?')[0]);
        if (h.includes('linkedin.com/')) r.linkedin.push(href.split('?')[0]);
        if ((h.includes('twitter.com/')||h.includes('x.com/')) && !h.includes('/intent') && !h.includes('/share')) r.twitter.push(href.split('?')[0]);
        if (h.includes('youtube.com/') && !h.includes('/embed')) r.youtube.push(href.split('?')[0]);
      });
      r.facebook=[...new Set(r.facebook)].slice(0,3);
      r.instagram=[...new Set(r.instagram)].slice(0,3);
      r.linkedin=[...new Set(r.linkedin)].slice(0,3);
      r.twitter=[...new Set(r.twitter)].slice(0,3);
      r.youtube=[...new Set(r.youtube)].slice(0,3);

      chrome.runtime.sendMessage({type:'WEB_SCAN_RESULT',data:r}).catch(()=>{});
      sendResponse({status:'done',data:r});
    }
    return true;
  });
})();