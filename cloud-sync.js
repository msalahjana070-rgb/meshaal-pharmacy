(function () {
  const CONTRACT_KEY = 'meshaal_contract_v1';
  const OVERRIDE_KEY = 'meshaal_firebase_override';
  const GAS_URL_KEY = 'meshaal_gas_url';
  const DEVICE_KEY = 'meshaal_device_id';
  const DOC_COLLECTION = 'meshaal_pharmacy';
  const DOC_ID = 'contract_v1';
  const FB_VER = '10.12.2';
  // SHA-256 hash for admin settings PIN (never stored in plain text)
  const ADMIN_PIN_HASH = 'b27343e416de122402d0e13ac658165ccaaa079335450f13124918c83618d5c3';

  let deviceId = 'dev_' + Math.random().toString(36).slice(2, 10);
  try {
    const saved = localStorage.getItem(DEVICE_KEY);
    if (saved) deviceId = saved;
    else localStorage.setItem(DEVICE_KEY, deviceId);
  } catch {}

  let firestore = null;
  let unsub = null;
  let pollTimer = null;
  let pushTimer = null;
  let lastRemoteTs = 0;
  let mode = 'local';
  let currentStatus = 'local';
  let lastError = '';
  let onRemoteCallback = null;
  let isApplyingRemote = false;

  async function sha256Hex(str) {
    if (window.crypto && window.crypto.subtle && window.TextEncoder) {
      const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    return '';
  }

  function getActiveGasUrl() {
    try {
      const ov = (localStorage.getItem(GAS_URL_KEY) || '').trim();
      if (ov.startsWith('https://script.google.com/')) return ov;
    } catch {}
    const cfgUrl = (window.MESHAAL_SHEETS_WEBAPP_URL || '').trim();
    if (cfgUrl.startsWith('https://script.google.com/')) return cfgUrl;
    return '';
  }

  function getActiveFirebaseConfig() {
    try {
      const ov = localStorage.getItem(OVERRIDE_KEY);
      if (ov) {
        const parsed = JSON.parse(ov);
        if (parsed && parsed.apiKey && parsed.projectId) return parsed;
      }
    } catch {}
    const cfg = window.MESHAAL_FIREBASE_CONFIG;
    if (cfg && cfg.apiKey && cfg.projectId && !String(cfg.apiKey).startsWith('YOUR_') && !String(cfg.projectId).startsWith('YOUR_')) {
      return cfg;
    }
    return null;
  }

  function updatePill() {
    const pill = document.getElementById('meshaalCloudPill');
    if (!pill) return;
    const dotColors = {
      local: '#F59E0B',
      connecting: '#38BDF8',
      online: '#10B981',
      syncing: '#60A5FA',
      error: '#EF4444'
    };
    const dot = dotColors[currentStatus] || '#F59E0B';
    pill.innerHTML = `<span style="display:block;width:9px;height:9px;border-radius:999px;background:${dot};box-shadow:0 0 6px ${dot};"></span>`;
  }

  function setStatus(st, err) {
    currentStatus = st;
    if (err !== undefined) lastError = err;
    updatePill();
  }

  function stopConnections() {
    if (unsub) { try { unsub(); } catch {} unsub = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    firestore = null;
  }

  function applyRemotePayload(parsed, ts) {
    if (!parsed || !Array.isArray(parsed.items)) return;
    isApplyingRemote = true;
    try { localStorage.setItem(CONTRACT_KEY, JSON.stringify(parsed)); } catch {}
    if (typeof onRemoteCallback === 'function') onRemoteCallback(parsed);
    isApplyingRemote = false;
    lastRemoteTs = ts || Date.now();
  }

  async function pullFromGas(url) {
    try {
      const res = await fetch(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(), { method: 'GET' });
      const data = await res.json();
      if (!data || !data.ok) throw new Error((data && data.error) || 'استجابة غير صالحة');
      if (data.payload && data.updated_at_ms && Number(data.updated_at_ms) > lastRemoteTs && data.updated_by !== deviceId) {
        const parsed = typeof data.payload === 'string' ? JSON.parse(data.payload) : data.payload;
        applyRemotePayload(parsed, Number(data.updated_at_ms));
      } else if (!data.payload && !lastRemoteTs) {
        try {
          const localRaw = localStorage.getItem(CONTRACT_KEY);
          if (localRaw) push(JSON.parse(localRaw));
        } catch {}
      }
      setStatus('online', '');
      refreshStatusBox();
    } catch (err) {
      setStatus('error', err.message || 'تعذر الاتصال بالخادم');
      refreshStatusBox();
    }
  }

  function connectGas(url) {
    stopConnections();
    mode = 'gas';
    setStatus('connecting', '');
    pullFromGas(url);
    pollTimer = setInterval(() => pullFromGas(url), 5000);
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error('تعذر تحميل ' + src));
      document.head.appendChild(s);
    });
  }

  async function connectFirebase(cfg) {
    stopConnections();
    if (!cfg) {
      mode = 'local';
      setStatus('local', '');
      return;
    }
    mode = 'firebase';
    setStatus('connecting', '');
    try {
      await loadScript(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-app-compat.js`);
      await loadScript(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-firestore-compat.js`);

      const fb = window.firebase;
      if (!fb.apps || !fb.apps.length) fb.initializeApp(cfg);
      firestore = fb.firestore();
      try { firestore.enablePersistence({ synchronizeTabs: true }).catch(() => {}); } catch {}

      const docRef = firestore.collection(DOC_COLLECTION).doc(DOC_ID);
      unsub = docRef.onSnapshot(snap => {
        if (!snap.exists) {
          try {
            const localRaw = localStorage.getItem(CONTRACT_KEY);
            if (localRaw) push(JSON.parse(localRaw));
          } catch {}
          setStatus('online', '');
          refreshStatusBox();
          return;
        }
        const data = snap.data();
        if (!data || !data.payload) { setStatus('online', ''); return; }
        if (data.updated_by === deviceId && data.updated_at_ms === lastRemoteTs) { setStatus('online', ''); return; }
        try {
          const parsed = typeof data.payload === 'string' ? JSON.parse(data.payload) : data.payload;
          applyRemotePayload(parsed, data.updated_at_ms || Date.now());
          setStatus('online', '');
          refreshStatusBox();
        } catch (err) {
          isApplyingRemote = false;
          setStatus('error', err.message || 'خطأ قراءة البيانات');
        }
      }, err => {
        setStatus('error', err.message || 'تعذر الاشتراك اللحظي');
        refreshStatusBox();
      });
    } catch (err) {
      setStatus('error', err.message || 'تعذر الاتصال بـ Firebase');
      refreshStatusBox();
    }
  }

  function push(db) {
    if (isApplyingRemote || !db) return;
    if (mode === 'local') return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(async () => {
      const ts = Date.now();
      lastRemoteTs = ts;
      const bodyObj = {
        contract: 'meshaal_contract_v1',
        updated_at_ms: ts,
        updated_by: deviceId,
        payload: JSON.stringify(db)
      };
      if (mode === 'gas') {
        const url = getActiveGasUrl();
        if (!url) return;
        try {
          setStatus('syncing', '');
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(bodyObj)
          });
          const data = await res.json();
          if (!data || !data.ok) throw new Error((data && data.error) || 'فشل الحفظ');
          setStatus('online', '');
        } catch (err) {
          setStatus('error', err.message || 'فشل الرفع');
        }
      } else if (mode === 'firebase' && firestore) {
        try {
          setStatus('syncing', '');
          await firestore.collection(DOC_COLLECTION).doc(DOC_ID).set(bodyObj, { merge: true });
          setStatus('online', '');
        } catch (err) {
          setStatus('error', err.message || 'فشل الرفع');
        }
      }
    }, 300);
  }

  function injectUI() {
    if (document.getElementById('meshaalCloudPill')) return;

    // Discreet tiny status dot icon in top-left corner (no text, no overlap)
    const pill = document.createElement('button');
    pill.id = 'meshaalCloudPill';
    pill.type = 'button';
    pill.setAttribute('aria-label', 'إعدادات النظام');
    pill.style.cssText = 'position:fixed;top:6px;left:6px;z-index:9998;width:24px;height:24px;display:flex;align-items:center;justify-content:center;background:rgba(15,29,58,0.45);border:1px solid rgba(255,255,255,0.25);border-radius:999px;cursor:pointer;padding:0;backdrop-filter:blur(4px);';
    pill.addEventListener('click', openPinPrompt);
    document.body.appendChild(pill);

    const style = document.createElement('style');
    style.textContent = '@media print { #meshaalCloudPill, #meshaalPinModal, #meshaalCloudModal { display:none !important; } }';
    document.head.appendChild(style);

    // PIN Gate Modal
    const pinModal = document.createElement('div');
    pinModal.id = 'meshaalPinModal';
    pinModal.style.cssText = 'display:none;position:fixed;inset:0;z-index:10000;background:rgba(15,29,58,0.78);align-items:center;justify-content:center;padding:16px;direction:rtl;font-family:Cairo,Tahoma,sans-serif;';
    pinModal.innerHTML = `
      <div style="background:#fff;width:100%;max-width:340px;border-radius:16px;overflow:hidden;box-shadow:0 20px 50px rgba(0,0,0,0.4);color:#0F1D3A;">
        <div style="background:#0F1D3A;color:#fff;padding:13px 16px;display:flex;align-items:center;justify-content:space-between;border-bottom:3px solid #D2AB66;">
          <div style="font-weight:800;font-size:14px;">🔒 إعدادات النظام المحمية</div>
          <button id="mpClose" type="button" style="background:transparent;border:none;color:#fff;font-size:20px;cursor:pointer;">×</button>
        </div>
        <div style="padding:16px;display:flex;flex-direction:column;gap:10px;">
          <label style="font-size:12.5px;font-weight:700;">أدخل الرقم السري للمتابعة:</label>
          <input id="mpInput" type="password" dir="ltr" autocomplete="off" placeholder="••••••••" style="width:100%;box-sizing:border-box;border:1px solid #CBD5E1;border-radius:10px;padding:10px 12px;font-size:15px;font-family:monospace;text-align:center;background:#F8FAFC;" />
          <div id="mpErr" style="font-size:12px;font-weight:700;color:#B91C1C;min-height:16px;text-align:center;"></div>
          <button id="mpSubmit" type="button" style="background:#16986A;color:#fff;border:none;border-radius:10px;padding:10px;font-family:Cairo,sans-serif;font-weight:800;font-size:14px;cursor:pointer;">دخول</button>
        </div>
      </div>
    `;
    document.body.appendChild(pinModal);

    // Settings Modal (opened only after valid PIN)
    const modal = document.createElement('div');
    modal.id = 'meshaalCloudModal';
    modal.style.cssText = 'display:none;position:fixed;inset:0;z-index:9999;background:rgba(15,29,58,0.68);align-items:center;justify-content:center;padding:14px;direction:rtl;font-family:Cairo,Tahoma,sans-serif;';
    modal.innerHTML = `
      <div style="background:#fff;width:100%;max-width:540px;border-radius:16px;overflow:hidden;box-shadow:0 20px 50px rgba(0,0,0,0.35);color:#0F1D3A;">
        <div style="background:#0F1D3A;color:#fff;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;border-bottom:3px solid #D2AB66;">
          <div style="font-weight:800;font-size:15px;">إعدادات الربط السحابي والنسخ الاحتياطي</div>
          <button id="mcClose" type="button" style="background:transparent;border:none;color:#fff;font-size:20px;cursor:pointer;">×</button>
        </div>
        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;max-height:80vh;overflow:auto;">
          <div id="mcStatusBox" style="padding:9px 12px;border-radius:10px;background:#F1F5F9;font-size:12px;font-weight:700;"></div>

          <label style="font-size:12px;font-weight:800;color:#0D9169;">رابط Google Sheets Web App</label>
          <input id="mcGasInput" type="password" dir="ltr" placeholder="https://script.google.com/macros/s/.../exec" style="width:100%;box-sizing:border-box;border:1px solid #CBD5E1;border-radius:10px;padding:9px 10px;font-family:monospace;font-size:12px;background:#F8FAFC;" />
          <button id="mcSaveGasBtn" type="button" style="background:#16986A;color:#fff;border:none;border-radius:10px;padding:9px;font-family:Cairo,sans-serif;font-weight:800;cursor:pointer;">حفظ وتفعيل الربط مع Google Sheets</button>

          <hr style="border:none;border-top:1px solid #E2E8F0;margin:2px 0;">

          <label style="font-size:12px;font-weight:700;color:#1D3F7C;">أو خيار Firebase Firestore (JSON)</label>
          <textarea id="mcConfigInput" rows="4" dir="ltr" placeholder='{"apiKey":"...","authDomain":"...","projectId":"...","appId":"..."}' style="width:100%;box-sizing:border-box;border:1px solid #CBD5E1;border-radius:10px;padding:8px 10px;font-family:monospace;font-size:12px;background:#F8FAFC;"></textarea>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button id="mcSaveBtn" type="button" style="flex:1;min-width:120px;background:#2F7EC0;color:#fff;border:none;border-radius:10px;padding:9px;font-family:Cairo,sans-serif;font-weight:800;cursor:pointer;">تفعيل Firebase</button>
            <button id="mcClearBtn" type="button" style="background:#E2E8F0;color:#0F1D3A;border:none;border-radius:10px;padding:9px 12px;font-family:Cairo,sans-serif;font-weight:700;cursor:pointer;">إلغاء (وضع محلي)</button>
          </div>

          <hr style="border:none;border-top:1px solid #E2E8F0;margin:2px 0;">
          <div style="font-size:12px;font-weight:800;color:#0F1D3A;">نسخ احتياطي واستعادة (JSON)</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button id="mcExportBtn" type="button" style="flex:1;background:#0F1D3A;color:#fff;border:none;border-radius:10px;padding:9px;font-family:Cairo,sans-serif;font-weight:700;cursor:pointer;">تصدير نسخة كاملة</button>
            <label style="flex:1;background:#475569;color:#fff;border-radius:10px;padding:9px;text-align:center;font-size:13px;font-weight:700;cursor:pointer;">
              استعادة نسخة
              <input id="mcImportFile" type="file" accept=".json,application/json" style="display:none;">
            </label>
          </div>
          <div id="mcMsg" style="font-size:12px;font-weight:700;color:#0D9169;min-height:18px;"></div>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    // PIN Gate handlers
    const closePin = () => { pinModal.style.display = 'none'; };
    document.getElementById('mpClose').addEventListener('click', closePin);
    pinModal.addEventListener('click', e => { if (e.target === pinModal) closePin(); });

    const verifyPin = async () => {
      const val = document.getElementById('mpInput').value.trim();
      const err = document.getElementById('mpErr');
      if (!val) { err.textContent = 'من فضلك أدخل الرقم السري'; return; }
      const hash = await sha256Hex(val);
      if (hash && hash === ADMIN_PIN_HASH) {
        closePin();
        openModalUnlocked();
      } else {
        err.textContent = 'الرقم السري غير صحيح';
      }
    };
    document.getElementById('mpSubmit').addEventListener('click', verifyPin);
    document.getElementById('mpInput').addEventListener('keydown', e => { if (e.key === 'Enter') verifyPin(); });

    // Settings Modal handlers
    document.getElementById('mcClose').addEventListener('click', () => modal.style.display = 'none');
    modal.addEventListener('click', e => { if (e.target === modal) modal.style.display = 'none'; });

    document.getElementById('mcSaveGasBtn').addEventListener('click', () => {
      const msg = document.getElementById('mcMsg');
      const url = document.getElementById('mcGasInput').value.trim();
      if (!url.startsWith('https://script.google.com/')) {
        msg.style.color = '#B91C1C';
        msg.textContent = 'الرابط يجب أن يبدأ بـ https://script.google.com/';
        return;
      }
      try {
        localStorage.setItem(GAS_URL_KEY, url);
        localStorage.removeItem(OVERRIDE_KEY);
      } catch {}
      msg.style.color = '#0D9169';
      msg.textContent = 'تم الحفظ. جاري الاتصال...';
      connectGas(url);
    });

    document.getElementById('mcSaveBtn').addEventListener('click', () => {
      const msg = document.getElementById('mcMsg');
      try {
        const raw = document.getElementById('mcConfigInput').value.trim();
        if (!raw) {
          msg.style.color = '#475569';
          msg.textContent = 'خانة Firebase فارغة — أنت متصل بالفعل عبر Google Sheets.';
          return;
        }
        const parsed = JSON.parse(raw);
        if (!parsed.apiKey || !parsed.projectId) throw new Error('يجب وجود apiKey و projectId');
        localStorage.setItem(OVERRIDE_KEY, JSON.stringify(parsed));
        localStorage.removeItem(GAS_URL_KEY);
        msg.style.color = '#0D9169';
        msg.textContent = 'تم الحفظ. جاري الاتصال بـ Firebase...';
        connectFirebase(parsed);
      } catch (err) {
        msg.style.color = '#B91C1C';
        msg.textContent = 'صيغة JSON غير صحيحة: ' + (err.message || err);
      }
    });

    document.getElementById('mcClearBtn').addEventListener('click', () => {
      try {
        localStorage.removeItem(OVERRIDE_KEY);
        localStorage.removeItem(GAS_URL_KEY);
      } catch {}
      stopConnections();
      mode = 'local';
      setStatus('local', '');
      const msg = document.getElementById('mcMsg');
      msg.style.color = '#475569';
      msg.textContent = 'تم التحويل إلى الوضع المحلي.';
      refreshStatusBox();
    });

    document.getElementById('mcExportBtn').addEventListener('click', () => {
      try {
        const data = localStorage.getItem(CONTRACT_KEY) || '{}';
        const blob = new Blob([data], { type: 'application/json;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `meshaal-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      } catch (err) {
        document.getElementById('mcMsg').textContent = 'تعذر التصدير: ' + err.message;
      }
    });

    document.getElementById('mcImportFile').addEventListener('change', e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        const msg = document.getElementById('mcMsg');
        try {
          const parsed = JSON.parse(String(r.result || ''));
          if (!parsed || !Array.isArray(parsed.items)) throw new Error('الملف لا يطابق عقد البيانات المشترك');
          applyRemotePayload(parsed, Date.now());
          push(parsed);
          msg.style.color = '#0D9169';
          msg.textContent = 'تمت استعادة النسخة ومزامنتها بنجاح.';
        } catch (err) {
          msg.style.color = '#B91C1C';
          msg.textContent = 'خطأ في الاستعادة: ' + (err.message || err);
        }
      };
      r.readAsText(f);
      e.target.value = '';
    });

    updatePill();
  }

  function refreshStatusBox() {
    const box = document.getElementById('mcStatusBox');
    if (!box) return;
    if (mode === 'local') {
      box.textContent = 'الحالة الحالية: وضع محلي (localStorage).';
    } else if (currentStatus === 'online') {
      box.textContent = mode === 'gas'
        ? 'الحالة الحالية: متصل مباشرة بقاعدة البيانات (تحديث كل 5 ثوانٍ + رفع فوري).'
        : 'الحالة الحالية: متصل لحظياً بـ Firebase Firestore.';
    } else if (currentStatus === 'error') {
      box.textContent = `الحالة الحالية: خطأ اتصال (${lastError || 'تحقق من الرابط'}). البيانات محفوظة محلياً.`;
    } else {
      box.textContent = `الحالة الحالية: ${currentStatus}`;
    }
  }

  function openPinPrompt() {
    injectUI();
    document.getElementById('mpInput').value = '';
    document.getElementById('mpErr').textContent = '';
    document.getElementById('meshaalPinModal').style.display = 'flex';
    setTimeout(() => document.getElementById('mpInput').focus(), 80);
  }

  function openModalUnlocked() {
    const modal = document.getElementById('meshaalCloudModal');
    const gas = getActiveGasUrl();
    const cfg = getActiveFirebaseConfig();
    document.getElementById('mcGasInput').value = gas;
    document.getElementById('mcConfigInput').value = cfg ? JSON.stringify(cfg, null, 2) : '';
    document.getElementById('mcMsg').textContent = '';
    refreshStatusBox();
    modal.style.display = 'flex';
  }

  function init(callback) {
    onRemoteCallback = callback;
    const start = () => {
      injectUI();
      const gas = getActiveGasUrl();
      if (gas) connectGas(gas);
      else {
        const cfg = getActiveFirebaseConfig();
        if (cfg) connectFirebase(cfg);
        else { mode = 'local'; setStatus('local', ''); }
      }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();

    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      try { navigator.serviceWorker.register('./sw.js').catch(() => {}); } catch {}
    }
  }

  window.MeshaalSync = {
    init,
    push,
    openSettingsModal: openPinPrompt,
    isCloudReady: () => currentStatus === 'online',
    getStatus: () => currentStatus
  };
})();
