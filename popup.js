class Popup {
  constructor() {
    this.data = [];
    this.tabId = null;
    this.running = false;
    this.webScanData = null;
    this.init();
  }

  async init() {
    this.bindTabs();
    this.bindButtons();
    this.listenMessages();
    await this.detectTab();
    await this.loadStored();
    this.testConnection();
  }

  /* ---- Tab switching ---- */
  bindTabs() {
    document.querySelectorAll('.tab-btn').forEach(b => {
      b.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach(x => x.classList.remove('active'));
        document.querySelectorAll('.tab-content').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        document.getElementById(b.dataset.tab).classList.add('active');
      });
    });
  }

  /* ---- Detect current tab ---- */
  async detectTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    this.tabId = tab.id;
  }

  /* ---- Test content script connection ---- */
  testConnection() {
    if (!this.tabId) return;
    chrome.tabs.sendMessage(this.tabId, { action: 'PING' }, resp => {
      const bar = document.getElementById('connection-bar');
      const txt = document.getElementById('connection-text');
      if (chrome.runtime.lastError || !resp) {
        bar.className = 'status-bar status-disconnected';
        txt.textContent = 'Content script not connected. Try refreshing Maps page.';
        this.log('❌ Content script not connected', 'err');
      } else {
        bar.className = 'status-bar status-connected';
        txt.textContent = `Connected — ${resp.resultCount || 0} results found on page`;
        this.log(`✅ Connected. Found ${resp.resultCount} result items.`, 'ok');
      }
    });
  }

  /* ---- Buttons ---- */
  bindButtons() {
    document.getElementById('btn-start').onclick = () => this.start();
    document.getElementById('btn-pause').onclick = () => this.pause();
    document.getElementById('btn-stop').onclick = () => this.stop();
    document.getElementById('btn-continue').onclick = () => this.continueNext();
    document.getElementById('btn-finish').onclick = () => this.finish();
    document.getElementById('btn-download').onclick = () => this.downloadCSV();
    document.getElementById('btn-clear').onclick = () => this.clearData();
    document.getElementById('btn-reconnect').onclick = () => {
      this.injectContentScript();
    };
    document.getElementById('btn-scan-web').onclick = () => this.scanWebsite();
    document.getElementById('btn-export-web').onclick = () => this.exportWebsite();
  }

  /* ---- Inject content script manually ---- */
  async injectContentScript() {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: this.tabId },
        files: ['content.js']
      });
      await chrome.scripting.insertCSS({
        target: { tabId: this.tabId },
        files: ['overlay.css']
      });
      this.log('📦 Content script injected manually', 'info');
      setTimeout(() => this.testConnection(), 1000);
    } catch (e) {
      this.log(`Injection failed: ${e.message}`, 'err');
    }
  }

  /* ---- Get config ---- */
  getConfig() {
    const fields = Array.from(document.querySelectorAll('input[name="field"]:checked')).map(c => c.value);
    return {
      fields,
      scanWebsite: document.getElementById('opt-scan-web').checked,
      delay: parseInt(document.getElementById('crawl-delay').value) || 2500,
      batchSize: 100,
      startIndex: this.data.length
    };
  }

  /* ---- Start ---- */
  start() {
    const cfg = this.getConfig();
    this.running = true;

    document.getElementById('btn-start').disabled = true;
    document.getElementById('btn-pause').disabled = false;
    document.getElementById('btn-stop').disabled = false;
    document.getElementById('progress-section').style.display = '';
    document.getElementById('batch-prompt').style.display = 'none';

    this.log('🚀 Starting crawler...', 'ok');

    chrome.tabs.sendMessage(this.tabId, { action: 'START_CRAWL', config: cfg }, resp => {
      if (chrome.runtime.lastError) {
        this.log('❌ Failed to reach content script. Injecting...', 'err');
        this.injectContentScript().then(() => {
          setTimeout(() => {
            chrome.tabs.sendMessage(this.tabId, { action: 'START_CRAWL', config: cfg });
          }, 1500);
        });
      } else {
        this.log(`Content script acknowledged: ${JSON.stringify(resp)}`, 'info');
      }
    });
  }

  /* ---- Pause ---- */
  pause() {
    chrome.tabs.sendMessage(this.tabId, { action: 'TOGGLE_PAUSE' }, resp => {
      if (resp && resp.paused !== undefined) {
        const btn = document.getElementById('btn-pause');
        btn.textContent = resp.paused ? '▶ Resume' : '⏸ Pause';
        this.log(resp.paused ? '⏸ Paused' : '▶ Resumed', 'warn');
      }
    });
  }

  /* ---- Stop ---- */
  stop() {
    this.running = false;
    chrome.tabs.sendMessage(this.tabId, { action: 'STOP_CRAWL' });
    document.getElementById('btn-start').disabled = false;
    document.getElementById('btn-pause').disabled = true;
    document.getElementById('btn-stop').disabled = true;
    this.log('⏹ Stopped', 'warn');
    if (this.data.length > 0) this.downloadCSV();
  }

  /* ---- Continue ---- */
  continueNext() {
    document.getElementById('batch-prompt').style.display = 'none';
    document.getElementById('progress-section').style.display = '';
    const cfg = this.getConfig();
    chrome.tabs.sendMessage(this.tabId, { action: 'START_CRAWL', config: cfg });
    this.log('➡ Continuing next batch...', 'ok');
  }

  /* ---- Finish ---- */
  finish() {
    this.running = false;
    chrome.tabs.sendMessage(this.tabId, { action: 'STOP_CRAWL' });
    document.getElementById('batch-prompt').style.display = 'none';
    document.getElementById('btn-start').disabled = false;
    document.getElementById('btn-pause').disabled = true;
    document.getElementById('btn-stop').disabled = true;
    this.downloadCSV();
  }

  /* ---- Listen for messages from content script ---- */
  listenMessages() {
    chrome.runtime.onMessage.addListener((msg, sender) => {
      switch (msg.type) {
        case 'PROGRESS':
          this.updateProgress(msg);
          break;
        case 'RESULT':
          this.addResult(msg.data);
          break;
        case 'BATCH_DONE':
          this.onBatchDone();
          break;
        case 'FINISHED':
          this.onFinished();
          break;
        case 'LOG':
          this.log(msg.text, msg.level || '');
          break;
        case 'NO_WHATSAPP':
          this.log(`⚠ No WhatsApp: ${msg.name} — website: ${msg.website || 'none'}`, 'warn');
          break;
        case 'WEB_SCAN_RESULT':
          this.showWebResult(msg.data);
          break;
      }
    });
  }

  /* ---- Progress ---- */
  updateProgress(msg) {
    const pct = Math.round((msg.current / msg.total) * 100);
    document.getElementById('pbar').style.width = pct + '%';
    document.getElementById('pcount').textContent = `${msg.current} / ${msg.total}`;
    document.getElementById('ppct').textContent = pct + '%';
    document.getElementById('pcurrent').textContent = `📍 ${msg.name || '...'}`;
  }

  /* ---- Add result ---- */
  addResult(biz) {
    this.data.push(biz);
    chrome.storage.local.set({ crawledData: this.data });
    this.updateTable();
  }

  /* ---- Batch done ---- */
  onBatchDone() {
    document.getElementById('progress-section').style.display = 'none';
    document.getElementById('batch-prompt').style.display = '';
    document.getElementById('batch-msg').textContent =
      `${this.data.length} businesses collected so far. Continue?`;
    this.updateTable();
  }

  /* ---- Finished ---- */
  onFinished() {
    this.running = false;
    document.getElementById('btn-start').disabled = false;
    document.getElementById('btn-pause').disabled = true;
    document.getElementById('btn-stop').disabled = true;
    document.getElementById('progress-section').style.display = 'none';
    this.log('✅ Crawling finished!', 'ok');
    this.updateTable();
  }

  /* ---- Update data table ---- */
  updateTable() {
    if (!this.data.length) return;
    document.getElementById('total-records').textContent = this.data.length + ' records';

    const keys = [...new Set(this.data.flatMap(r => Object.keys(r)))];
    const thead = document.getElementById('dthead');
    thead.innerHTML = keys.map(k => `<th>${k}</th>`).join('');

    const tbody = document.getElementById('dtbody');
    const rows = this.data.slice(-30);
    tbody.innerHTML = rows.map(r =>
      '<tr>' + keys.map(k => `<td title="${(r[k]||'').toString().replace(/"/g,'&quot;')}">${r[k] || '—'}</td>`).join('') + '</tr>'
    ).join('');
  }

  /* ---- Download CSV ---- */
  downloadCSV() {
    if (!this.data.length) { alert('No data'); return; }
    const keys = [...new Set(this.data.flatMap(r => Object.keys(r)))];
    let csv = '\uFEFF' + keys.map(k => `"${k}"`).join(',') + '\n';
    this.data.forEach(r => {
      csv += keys.map(k => `"${(r[k]||'').toString().replace(/"/g,'""')}"`).join(',') + '\n';
    });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const ts = new Date().toISOString().slice(0, 16).replace(/[:.]/g, '-');
    chrome.downloads.download({ url, filename: `business-data-${ts}.csv`, saveAs: true });
    this.log(`📥 CSV: ${this.data.length} records`, 'ok');
  }

  /* ---- Clear ---- */
  clearData() {
    if (!confirm('Clear all collected data?')) return;
    this.data = [];
    chrome.storage.local.remove('crawledData');
    document.getElementById('dtbody').innerHTML = '';
    document.getElementById('dthead').innerHTML = '';
    document.getElementById('total-records').textContent = '0 records';
    this.log('🗑 Data cleared', 'warn');
  }

  /* ---- Load stored ---- */
  async loadStored() {
    const r = await chrome.storage.local.get('crawledData');
    if (r.crawledData?.length) {
      this.data = r.crawledData;
      this.updateTable();
      this.log(`Loaded ${this.data.length} stored records`, 'info');
    }
  }

  /* ---- Website scanning ---- */
  async scanWebsite() {
    document.getElementById('btn-scan-web').textContent = '⏳ Scanning...';
    document.getElementById('btn-scan-web').disabled = true;

    try {
      await chrome.scripting.executeScript({
        target: { tabId: this.tabId },
        files: ['website-scanner.js']
      });
    } catch (e) { /* might already be injected */ }

    setTimeout(() => {
      chrome.tabs.sendMessage(this.tabId, { action: 'SCAN_WEBSITE' });
    }, 800);
  }

  showWebResult(data) {
    document.getElementById('btn-scan-web').textContent = '🔍 Scan This Website';
    document.getElementById('btn-scan-web').disabled = false;
    document.getElementById('web-results').style.display = '';
    this.webScanData = data;

    const grid = document.getElementById('web-data');
    const items = [
      ['Emails', data.emails], ['Phones', data.phones], ['WhatsApp', data.whatsapp],
      ['Facebook', data.facebook], ['Instagram', data.instagram],
      ['LinkedIn', data.linkedin], ['Twitter', data.twitter], ['YouTube', data.youtube]
    ];
    grid.innerHTML = items.map(([label, arr]) =>
      `<div class="web-item"><span class="wlabel">${label}</span><span class="wval">${arr?.length ? arr.join(', ') : 'Not found'}</span></div>`
    ).join('');

    if (!data.whatsapp?.length) {
      grid.innerHTML = `<div class="wa-alert">⚠️ No WhatsApp number found on this website.</div>` + grid.innerHTML;
    }
  }

  exportWebsite() {
    if (!this.webScanData) return;
    const d = this.webScanData;
    const row = { emails: d.emails?.join(';')||'', phones: d.phones?.join(';')||'', whatsapp: d.whatsapp?.join(';')||'', facebook: d.facebook?.join(';')||'', instagram: d.instagram?.join(';')||'', linkedin: d.linkedin?.join(';')||'', twitter: d.twitter?.join(';')||'', youtube: d.youtube?.join(';')||'' };
    let csv = '\uFEFF' + Object.keys(row).map(k=>`"${k}"`).join(',')+'\n' + Object.values(row).map(v=>`"${v}"`).join(',')+'\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    chrome.downloads.download({ url: URL.createObjectURL(blob), filename: `website-scan-${Date.now()}.csv`, saveAs: true });
  }

  /* ---- Log ---- */
  log(msg, type = '') {
    const box = document.getElementById('log');
    if (!box) return;
    const d = document.createElement('div');
    d.className = 'log-e ' + type;
    d.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
    box.appendChild(d);
    box.scrollTop = box.scrollHeight;
  }
}

document.addEventListener('DOMContentLoaded', () => new Popup());