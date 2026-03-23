(() => {
  if (window.__mbc_scanner) return;
  window.__mbc_scanner = true;

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'SCAN_WEBSITE') {
      const html = document.documentElement.outerHTML;
      const result = { emails: [], phones: [], whatsapp: [], facebook: [], instagram: [], linkedin: [], twitter: [], youtube: [] };

      // Emails
      document.querySelectorAll('a[href^="mailto:"]').forEach(a => {
        const e = a.href.replace('mailto:', '').split('?')[0];
        if (!result.emails.includes(e)) result.emails.push(e);
      });
      const em = html.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g) || [];
      em.forEach(e => { if (!result.emails.includes(e) && !e.match(/\.(png|jpg|svg)$/)) result.emails.push(e); });
      result.emails = [...new Set(result.emails)].slice(0, 10);

      // Phones
      document.querySelectorAll('a[href^="tel:"]').forEach(a => {
        result.phones.push(a.href.replace('tel:', ''));
      });
      result.phones = [...new Set(result.phones)];

      // WhatsApp
      const waLinks = html.match(/wa\.me\/\+?[\d]+/gi) || [];
      waLinks.forEach(l => result.whatsapp.push(l.replace(/wa\.me\//i, '')));
      const apiWa = html.match(/whatsapp\.com\/send\?phone=\+?[\d]+/gi) || [];
      apiWa.forEach(l => result.whatsapp.push(l.replace(/.*phone=/i, '')));
      result.whatsapp = [...new Set(result.whatsapp)];

      // Social
      document.querySelectorAll('a[href]').forEach(a => {
        const h = (a.href || '').toLowerCase();
        if ((h.includes('facebook.com/') || h.includes('fb.com/')) && !h.includes('/sharer')) result.facebook.push(a.href.split('?')[0]);
        if (h.includes('instagram.com/') && !h.includes('/share')) result.instagram.push(a.href.split('?')[0]);
        if (h.includes('linkedin.com/')) result.linkedin.push(a.href.split('?')[0]);
        if ((h.includes('twitter.com/') || h.includes('x.com/')) && !h.includes('/intent')) result.twitter.push(a.href.split('?')[0]);
        if (h.includes('youtube.com/')) result.youtube.push(a.href.split('?')[0]);
      });
      result.facebook = [...new Set(result.facebook)].slice(0, 3);
      result.instagram = [...new Set(result.instagram)].slice(0, 3);
      result.linkedin = [...new Set(result.linkedin)].slice(0, 3);
      result.twitter = [...new Set(result.twitter)].slice(0, 3);
      result.youtube = [...new Set(result.youtube)].slice(0, 3);

      chrome.runtime.sendMessage({ type: 'WEB_SCAN_RESULT', data: result }).catch(() => {});
      sendResponse({ status: 'done', data: result });
    }
    return true;
  });
})();