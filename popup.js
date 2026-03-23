class Popup {
  constructor() {
    this.data = [];
    this.tabId = null;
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
    await this.restoreState(); // Restore running state
  }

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

  async detectTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    this.tabId = tab.id;
  }

  testConnection() {
    if (!this.tabId) return;
    chrome.tabs.sendMessage(this.tabId, { action: 'PING' }, resp => {
      const bar = document.getElementById('conn-bar');
      const txt = document.getElementById('conn-text');
      if (chrome.runtime.lastError || !resp) {
        bar.className = 'status-bar status-off';
        txt.textContent = 'Not connected. Refresh Maps or click Reconnect.';
      } else {
        bar.className = 'status-bar status-on';
        txt.textContent = `Connected — ${resp.count || 0} results on page`;
      }
    });
  }

  /* ---- RESTORE STATE after popup reopens ---- */
  async restoreState() {
    // Ask content script for current state
    if (!this.tabId) return;

    chrome.tabs.sendMessage(this.tabId, { action: 'GET_STATE' }, (resp) => {
      if (chrome.runtime.lastError || !resp) return;

      if (resp.running) {
        // Crawling is still active!
        this.log('🔄 Crawling is running in background — reconnected!', 'info');

        document.getElementById('btn-start').disabled = true;
        document.getElementById('btn-pause').disabled = false;
        document.getElementById('btn-stop').disabled = false;
        document.getElementById('progress-sec').style.display = '';
        document.getElementById('batch-sec').style.display = 'none';

        // Restore progress
        const pct = resp.actualBatchTarget > 0
          ? Math.round((resp.batchCount / resp.actualBatchTarget) * 100) : 0;
        document.getElementById('pfill').style.width = pct + '%';
        document.getElementById('pcount').textContent = `${resp.batchCount} / ${resp.actualBatchTarget}`;
        document.getElementById('ppct').textContent = pct + '%';
        document.getElementById('pcur').textContent = `📍 Crawling in progress...`;

        // Update pause button state
        if (resp.paused) {
          document.getElementById('btn-pause').textContent = '▶ Resume';
        }

        // Restore logs
        if (resp.logHistory?.length) {
          const logBox = document.getElementById('log');
          logBox.innerHTML = '';
          resp.logHistory.forEach(entry => {
            const d = document.createElement('div');
            d.className = 'le ' + (entry.level || '');
            d.textContent = `[${entry.time}] ${entry.text}`;
            logBox.appendChild(d);
          });
          logBox.scrollTop = logBox.scrollHeight;
        }
      }
    });

    // Also restore from storage (for crawl state saved by content script)
    const stored = await chrome.storage.local.get('crawlState');
    if (stored.crawlState) {
      const state = stored.crawlState;
      // Only use if recent (within last 10 minutes)
      if (Date.now() - state.timestamp < 600000) {
        if (state.running && !document.getElementById('btn-start').disabled) {
          // Content script might still be running
          this.log('⚡ Detected active crawl session', 'info');
        }
      }
    }
  }

  bindButtons() {
    document.getElementById('btn-start').onclick = () => this.start();
    document.getElementById('btn-pause').onclick = () => this.pause();
    document.getElementById('btn-stop').onclick = () => this.stop();
    document.getElementById('btn-continue').onclick = () => this.cont();
    document.getElementById('btn-finish').onclick = () => this.finish();
    document.getElementById('btn-dl').onclick = () => this.downloadCSV();
    document.getElementById('btn-clear').onclick = () => this.clearAll();
    document.getElementById('btn-reconnect').onclick = () => this.inject();
    document.getElementById('btn-scanweb').onclick = () => this.scanWeb();
    document.getElementById('btn-exportweb').onclick = () => this.exportWeb();

    document.getElementById('opt-wa-verify').addEventListener('change', (e) => {
      document.getElementById('wa-disclaimer').style.display = e.target.checked ? '' : 'none';
      if (!e.target.checked) document.getElementById('opt-wa-accept').checked = false;
    });
  }

  async inject() {
    try {
      await chrome.scripting.executeScript({ target: { tabId: this.tabId }, files: ['content.js'] });
      await chrome.scripting.insertCSS({ target: { tabId: this.tabId }, files: ['overlay.css'] });
      this.log('📦 Injected', 'info');
      setTimeout(() => this.testConnection(), 1000);
    } catch (e) { this.log(`Inject failed: ${e.message}`, 'err'); }
  }

  getConfig() {
    const fields = Array.from(document.querySelectorAll('input[name="f"]:checked')).map(c => c.value);
    const waVerify = document.getElementById('opt-wa-verify').checked && document.getElementById('opt-wa-accept').checked;
    return {
      fields, scanWebsite: document.getElementById('opt-scanweb').checked, waVerify,
      delay: parseInt(document.getElementById('crawl-delay').value) || 2500,
      batchSize: 100, startIndex: this.data.length
    };
  }

  start() {
    const cfg = this.getConfig();
    if (cfg.waVerify && !confirm('WhatsApp Web Verification is ENABLED.\n\n⚠️ This may get your WhatsApp temporarily restricted.\n⚠️ Make sure you are logged into WhatsApp Web.\n\nContinue?')) return;

    document.getElementById('btn-start').disabled = true;
    document.getElementById('btn-pause').disabled = false;
    document.getElementById('btn-stop').disabled = false;
    document.getElementById('progress-sec').style.display = '';
    document.getElementById('batch-sec').style.display = 'none';
    this.log('🚀 Starting...', 'ok');

    chrome.tabs.sendMessage(this.tabId, { action: 'START_CRAWL', config: cfg }, resp => {
      if (chrome.runtime.lastError) {
        this.log('❌ Not connected. Injecting...', 'err');
        this.inject().then(() => {
          setTimeout(() => chrome.tabs.sendMessage(this.tabId, { action: 'START_CRAWL', config: cfg }), 1500);
        });
      }
    });
  }

  pause() {
    chrome.tabs.sendMessage(this.tabId, { action: 'TOGGLE_PAUSE' }, resp => {
      if (resp?.paused !== undefined) {
        document.getElementById('btn-pause').textContent = resp.paused ? '▶ Resume' : '⏸ Pause';
        this.log(resp.paused ? '⏸ Paused' : '▶ Resumed', 'warn');
      }
    });
  }

  stop() {
    chrome.tabs.sendMessage(this.tabId, { action: 'STOP_CRAWL' });
    this.resetBtns();
    this.log('⏹ Stopped', 'warn');
    if (this.data.length) this.downloadCSV();
  }

  cont() {
    document.getElementById('batch-sec').style.display = 'none';
    document.getElementById('progress-sec').style.display = '';
    chrome.tabs.sendMessage(this.tabId, { action: 'START_CRAWL', config: this.getConfig() });
    this.log('➡ Continuing...', 'ok');
  }

  finish() {
    chrome.tabs.sendMessage(this.tabId, { action: 'STOP_CRAWL' });
    document.getElementById('batch-sec').style.display = 'none';
    this.resetBtns();
    this.downloadCSV();
  }

  resetBtns() {
    document.getElementById('btn-start').disabled = false;
    document.getElementById('btn-pause').disabled = true;
    document.getElementById('btn-stop').disabled = true;
  }

  listenMessages() {
    chrome.runtime.onMessage.addListener((msg) => {
      switch (msg.type) {
        case 'PROGRESS': this.onProgress(msg); break;
        case 'RESULT': this.onResult(msg.data); break;
        case 'BATCH_DONE': this.onBatchDone(); break;
        case 'FINISHED': this.onFinished(); break;
        case 'LOG': this.log(msg.text, msg.level || ''); break;
        case 'NO_WHATSAPP':
          this.log(`⚠ No WhatsApp: ${msg.name} | Phone: ${msg.phone||'N/A'}`, 'warn');
          break;
        case 'WEB_SCAN_RESULT': this.showWebResult(msg.data); break;
      }
    });
  }

  onProgress(msg) {
    const pct = msg.total > 0 ? Math.round((msg.current / msg.total) * 100) : 0;
    document.getElementById('pfill').style.width = pct + '%';
    document.getElementById('pcount').textContent = `${msg.current} / ${msg.total}`;
    document.getElementById('ppct').textContent = pct + '%';
    document.getElementById('pcur').textContent = `📍 ${msg.name || '...'}`;

    // Also show progress section if hidden (popup was reopened)
    document.getElementById('progress-sec').style.display = '';
    document.getElementById('btn-start').disabled = true;
    document.getElementById('btn-pause').disabled = false;
    document.getElementById('btn-stop').disabled = false;
  }

  onResult(biz) {
    this.data.push(biz);
    chrome.storage.local.set({ crawledData: this.data });
    this.updateBadge();
    this.updateTable();
  }

  onBatchDone() {
    document.getElementById('progress-sec').style.display = 'none';
    document.getElementById('batch-sec').style.display = '';
    document.getElementById('batch-msg').textContent = `${this.data.length} businesses collected. Continue?`;
    this.resetBtns();
    this.updateTable();
  }

  onFinished() {
    this.resetBtns();
    document.getElementById('progress-sec').style.display = 'none';
    this.log('✅ Complete!', 'ok');
    this.updateTable();
  }

  updateBadge() {
    document.getElementById('count-badge').textContent = this.data.length;
    document.getElementById('total-rec').textContent = this.data.length + ' records';
  }

    updateTable() {
    if (!this.data.length) return;
    this.updateBadge();
    const colOrder = ['businessName','sponsored','category','phone','email','whatsapp','website','address','rating','reviews','facebook','instagram','linkedin','twitter','youtube','hours','whatsappVerified'];
    const allKeys = new Set(); this.data.forEach(r => Object.keys(r).forEach(k => allKeys.add(k)));
    const cols = colOrder.filter(c => allKeys.has(c));
    allKeys.forEach(k => { if (!cols.includes(k)) cols.push(k); });
    const labels = { businessName:'Name',sponsored:'Sponsored',category:'Category',phone:'Phone',email:'Email',whatsapp:'WhatsApp',website:'Website',address:'Address',rating:'Rating',reviews:'Reviews',facebook:'Facebook',instagram:'Instagram',linkedin:'LinkedIn',twitter:'Twitter/X',youtube:'YouTube',hours:'Hours',whatsappVerified:'WA Verified' };
    document.getElementById('dth').innerHTML = cols.map(k=>`<th>${labels[k]||k}</th>`).join('');
    const rows = this.data.slice(-30);
    document.getElementById('dtb').innerHTML = rows.map(r =>
      '<tr>'+cols.map(k => {
        const v=(r[k]||'—').toString(); let cls='';
        if(k==='whatsapp'&&v==='NOT FOUND') cls=' class="col-err"';
        if(k==='whatsappVerified'&&v==='YES') cls=' class="col-ok"';
        if(k==='sponsored'&&v.includes('YES')) cls=' style="color:#f0883e;font-weight:bold"';
        return `<td${cls} title="${v.replace(/"/g,'&quot;')}">${v}</td>`;
      }).join('')+'</tr>'
    ).join('');
  }

  downloadCSV() {
    if (!this.data.length) { alert('No data'); return; }
    const colOrder = ['businessName','sponsored','category','phone','email','whatsapp','website','address','rating','reviews','facebook','instagram','linkedin','twitter','youtube','hours','whatsappVerified'];
    const allKeys = new Set(); this.data.forEach(r => Object.keys(r).forEach(k => allKeys.add(k)));
    const cols = colOrder.filter(c => allKeys.has(c));
    allKeys.forEach(k => { if (!cols.includes(k)) cols.push(k); });
    const labels = { businessName:'Business Name',sponsored:'Sponsored',category:'Category/Type',phone:'Phone',email:'Email',whatsapp:'WhatsApp',website:'Website',address:'Address',rating:'Rating',reviews:'Reviews',facebook:'Facebook',instagram:'Instagram',linkedin:'LinkedIn',twitter:'Twitter/X',youtube:'YouTube',hours:'Business Hours',whatsappVerified:'WA Verified' };
    const phoneCols = ['phone','whatsapp'];
    let csv = '\uFEFF' + cols.map(k=>`"${labels[k]||k}"`).join(',') + '\n';
    this.data.forEach(r => {
      csv += cols.map(k => {
        let v = (r[k]||'').toString().replace(/"/g,'""');
        if (phoneCols.includes(k) && v && v!=='NOT FOUND' && /\d{8,}/.test(v)) return `"=""${v}"""`;
        return `"${v}"`;
      }).join(',') + '\n';
    });
    const blob = new Blob([csv], { type:'text/csv;charset=utf-8;' });
    const ts = new Date().toISOString().slice(0,16).replace(/[:.]/g,'-');
    chrome.downloads.download({ url:URL.createObjectURL(blob), filename:`business-data-${ts}.csv`, saveAs:true });
    this.log(`📥 CSV: ${this.data.length} records`, 'ok');
  }

  clearAll() {
    if (!confirm('Delete all data?')) return;
    this.data = [];
    chrome.storage.local.remove(['crawledData','crawlState']);
    document.getElementById('dtb').innerHTML = '';
    document.getElementById('dth').innerHTML = '';
    this.updateBadge();
    this.log('🗑 Cleared', 'warn');
  }

  async loadStored() {
    const r = await chrome.storage.local.get('crawledData');
    if (r.crawledData?.length) {
      this.data = r.crawledData;
      this.updateTable();
      this.log(`Loaded ${this.data.length} stored records`, 'info');
    }
  }

  async scanWeb() {
    document.getElementById('btn-scanweb').textContent = '⏳ Scanning...';
    document.getElementById('btn-scanweb').disabled = true;
    try { await chrome.scripting.executeScript({ target:{tabId:this.tabId}, files:['website-scanner.js'] }); } catch(e) {}
    setTimeout(() => chrome.tabs.sendMessage(this.tabId, { action:'SCAN_WEBSITE' }), 800);
  }

  showWebResult(data) {
    document.getElementById('btn-scanweb').textContent = '🔍 Scan This Website';
    document.getElementById('btn-scanweb').disabled = false;
    document.getElementById('wresults').style.display = '';
    this.webScanData = data;
    const items = [['Emails',data.emails],['Phones',data.phones],['WhatsApp',data.whatsapp],['Facebook',data.facebook],['Instagram',data.instagram],['LinkedIn',data.linkedin],['Twitter',data.twitter],['YouTube',data.youtube]];
    let html = '';
    if (!data.whatsapp?.length) html += `<div class="wa-alert">⚠️ No WhatsApp found.</div>`;
    html += items.map(([l,a])=>`<div class="witem"><span class="wl">${l}</span><span class="wv">${a?.length?a.join(', '):'Not found'}</span></div>`).join('');
    document.getElementById('wdata').innerHTML = html;
  }

  exportWeb() {
    if (!this.webScanData) return;
    const d = this.webScanData;
    const row = { emails:d.emails?.join(';')||'',phones:d.phones?.join(';')||'',whatsapp:d.whatsapp?.join(';')||'',facebook:d.facebook?.join(';')||'',instagram:d.instagram?.join(';')||'',linkedin:d.linkedin?.join(';')||'',twitter:d.twitter?.join(';')||'',youtube:d.youtube?.join(';')||'' };
    let csv = '\uFEFF'+Object.keys(row).map(k=>`"${k}"`).join(',')+'\n'+Object.values(row).map(v=>`"${v}"`).join(',')+'\n';
    chrome.downloads.download({ url:URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8;'})), filename:`website-scan-${Date.now()}.csv`, saveAs:true });
  }

  log(msg, type = '') {
    const box = document.getElementById('log');
    if (!box) return;
    const d = document.createElement('div');
    d.className = 'le ' + type;
    d.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
    box.appendChild(d);
    box.scrollTop = box.scrollHeight;
  }
}

document.addEventListener('DOMContentLoaded', () => new Popup());