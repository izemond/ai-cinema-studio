<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>IZE Cinema</title>
<style>
  *{box-sizing:border-box;font-family:system-ui,-apple-system,sans-serif}
  body{background:#07090e;color:#f8fafc;margin:0;padding:14px;padding-bottom:80px}
  .hdr{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px}
  .brand{display:flex;align-items:center;gap:8px;font-weight:800;font-size:1.1rem}
  .ico{width:32px;height:32px;border-radius:9px;background:linear-gradient(135deg,#8b5cf6,#06b6d4);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:0.8rem}
  .pill{background:#1e293b;border:1px solid #334155;color:#fff;padding:6px 10px;border-radius:20px;font-size:0.75rem;font-weight:700;cursor:pointer}
  .box{background:#111622;border:1px solid #312e81;border-radius:16px;padding:13px;margin-bottom:14px}
  .tabs{display:grid;grid-template-columns:repeat(5,1fr);gap:4px;background:#07090e;padding:4px;border-radius:11px;margin-bottom:10px}
  .tab{background:none;border:none;color:#94a3b8;padding:7px 2px;border-radius:8px;font-size:0.68rem;font-weight:700;cursor:pointer}
  .tab.on{background:#8b5cf6;color:#fff}
  .tab.pro{background:linear-gradient(135deg,#f59e0b,#ef4444);color:#fff}
  .tab.gem{background:linear-gradient(135deg,#2563eb,#06b6d4);color:#fff}
  .tab.clone{background:linear-gradient(135deg,#ec4899,#8b5cf6);color:#fff}
  textarea{width:100%;background:none;border:none;color:#fff;font-size:0.95rem;min-height:85px;outline:none;resize:none}
  .btn-sheet{width:100%;background:#1e1b4b;border:1px solid #06b6d4;color:#67e8f9;padding:9px;border-radius:10px;font-weight:800;font-size:0.8rem;margin:8px 0;cursor:pointer}
  .grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px}
  .card{background:#161d2d;border:1px solid #283548;border-radius:11px;padding:8px}
  .chips{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}
  .chip{background:#1e293b;border:1px solid #334155;border-radius:8px;padding:6px 8px;font-size:0.75rem;color:#fff;display:inline-flex;align-items:center}
  select,input[type=number],input[type=text]{background:transparent;border:none;color:#fff;font-size:0.78rem;outline:none}
  select option{background:#0f172a}
  .gen{width:100%;background:linear-gradient(135deg,#8b5cf6,#6366f1);color:#fff;border:none;padding:13px;border-radius:12px;font-size:0.95rem;font-weight:800;cursor:pointer}
  .api-row{display:flex;align-items:center;gap:8px;background:#090d16;border:1px solid #334155;padding:9px;border-radius:10px;margin-bottom:8px}
  .logo{width:30px;height:30px;border-radius:7px;display:flex;align-items:center;justify-content:center;font-weight:900;flex-shrink:0}
  .err{background:#450a0a;border:1px solid #ef4444;color:#fca5a5;padding:10px;border-radius:10px;font-size:0.8rem;margin-bottom:10px;display:none}
  .pbar-wrap{width:100%;height:12px;background:#090d16;border:1px solid #334155;border-radius:99px;overflow:hidden;margin-top:8px}
  .pbar-fill{height:100%;width:0%;background:linear-gradient(90deg,#8b5cf6,#06b6d4,#10b981);transition:width 0.3s ease}
  .fetch-box{display:none;margin:8px 0;padding:10px;background:#090d16;border-radius:10px;border:1px solid #38bdf8}
  .fs-modal{display:none;position:fixed;inset:0;background:#07090e;z-index:9999;flex-direction:column;padding:14px}
  .fs-hdr{display:flex;justify-content:space-between;align-items:center;padding-bottom:10px;border-bottom:1px solid #334155;margin-bottom:10px}
  .fs-body{flex:1;overflow-y:auto;white-space:pre-wrap;background:#0b101b;border:1px solid #1e293b;border-radius:12px;padding:14px;font-size:0.92rem;line-height:1.6;color:#f1f5f9}
  video,img.out{width:100%;border-radius:10px;margin-top:8px;display:block}
</style>
</head>
<body>
<div class="hdr">
  <div class="brand"><div class="ico">IZE</div><span>IZE Cinema</span></div>
  <div>
    <button class="pill" id="btnApi">Rep: <span id="bal">\$0.00</span></button>
    <button class="pill" id="btnHist">History</button>
  </div>
</div>
<div id="errBox" class="err"></div>

<!-- FULL SCREEN SCRIPT MODAL -->
<div id="fsModal" class="fs-modal">
  <div class="fs-hdr">
    <b style="color:#38bdf8;font-size:1rem;">📜 Full Video Breakdown & Image Prompts</b>
    <div style="display:flex;gap:6px;">
      <button type="button" id="btnFsCopy" class="pill" style="background:#059669;border-color:#10b981;">📋 Copy All</button>
      <button type="button" id="btnFsClose" class="pill" style="background:#7f1d1d;border-color:#ef4444;">✕ Close</button>
    </div>
  </div>
  <div id="fsBody" class="fs-body"></div>
</div>

<div id="apiBox" class="box" style="display:none;">
  <div class="api-row">
    <div class="logo" style="background:linear-gradient(135deg,#3b82f6,#06b6d4);color:#fff;">G</div>
    <input type="text" id="gemKey" placeholder="Paste Gemini FREE Key (AIza...)" style="flex:1">
    <span id="gemOk" style="color:#38bdf8;font-size:0.75rem;font-weight:700;display:none;">Free Active</span>
  </div>
  <div class="api-row">
    <div class="logo" style="background:#fff;color:#000;">R</div>
    <input type="text" id="repKey" placeholder="Paste Replicate Key (r8_...)" style="flex:1">
    <span id="repOk" style="color:#34d399;font-size:0.75rem;font-weight:700;display:none;">Connected</span>
  </div>
  <div class="api-row">
    <div class="logo" style="background:#10a37f;color:#fff;">AI</div>
    <input type="text" id="oaiKey" placeholder="Paste ChatGPT Key (sk-...) Optional" style="flex:1">
    <span id="oaiOk" style="color:#34d399;font-size:0.75rem;font-weight:700;display:none;">Connected</span>
  </div>
  <button id="btnSaveKeys" class="gen" style="background:#10b981;padding:10px;margin-bottom:10px;">Save API Keys</button>
  <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.76rem;color:#94a3b8;border-top:1px solid #334155;padding-top:9px;">
    <span>Bal: <b id="balFull" style="color:#34d399;">\$0.00</b></span>
    <div>
      <a href="https://replicate.com" target="_blank" style="color:#fbbf24;margin-right:8px;font-weight:800;text-decoration:none;">+ Top Up Rep</a>
      <button id="btnSyncBal" style="background:#334155;color:#fff;border:none;padding:5px 9px;border-radius:7px;font-weight:700;">Sync \$</button>
    </div>
  </div>
</div>

<div id="studio">
  <div class="box">
    <div class="tabs">
      <button class="tab pro" data-m="pro">PRO Movie</button>
      <button class="tab" data-m="auto">Episode</button>
      <button class="tab" data-m="manual">Single</button>
      <button class="tab" data-m="image">Free Img</button>
      <button class="tab" data-m="clone">Vid Clone</button>
    </div>

    <div style="display:flex;gap:8px;align-items:flex-start;">
      <textarea id="prompt" placeholder="Write your story idea here — AI will extract unlimited characters, props & environments and merge into 1 full clip..."></textarea>
      <div id="refWrap" style="display:none;flex-shrink:0;text-align:center;">
        <img id="refThumb" style="width:56px;height:56px;border-radius:9px;object-fit:cover;border:1px solid #38bdf8;display:block;">
        <span id="btnClearRef" style="font-size:0.68rem;color:#fca5a5;font-weight:700;cursor:pointer;">Remove</span>
      </div>
    </div>

    <!-- VID CLONE UPLOAD & ANALYZE BOX -->
    <div id="cloneWrap" class="card" style="display:none;margin:8px 0;border-color:#ec4899;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span style="font-size:0.78rem;font-weight:800;color:#f472b6;">🎬 Reference Video (Motion & Scene Lock)</span>
        <span id="btnClearRefVid" style="font-size:0.72rem;color:#fca5a5;font-weight:700;cursor:pointer;display:none;">Remove</span>
      </div>
      <label class="btn-sheet" style="display:block;text-align:center;background:#4a044e;border-color:#ec4899;color:#fbcfe8;margin:4px 0;">
        <span id="refVidLbl">+ Upload Reference Video (Max 35MB)</span>
        <input type="file" id="refVidFile" accept="video/*" style="display:none;">
      </label>
      <video id="refVidPreview" controls playsinline style="display:none;max-height:170px;border-radius:8px;margin-top:6px;"></video>
      <button type="button" id="btnAnalyzeRefVid" class="btn-sheet" style="display:none;background:#1e1b4b;border-color:#38bdf8;color:#7dd3fc;margin-bottom:4px;">🔍 Analyze Ref Video & Open Character Sheet — FREE</button>
    </div>

    <!-- LIVE FETCHING / ANALYZE PROGRESS BAR (VISIBLE IN ALL MODES) -->
    <div id="analyzeProgBox" class="fetch-box">
      <div style="display:flex;justify-content:space-between;font-size:0.76rem;color:#38bdf8;font-weight:800;">
        <span id="analyzeProgTxt">Fetching & Analyzing...</span>
        <span id="analyzeProgPct">10%</span>
      </div>
      <div class="pbar-wrap" style="height:10px;margin-top:6px;"><div id="analyzeProgBar" class="pbar-fill" style="width:10%;"></div></div>
    </div>

    <div id="sheetWrap">
      <button id="btnSheet" class="btn-sheet">Read Story & Open Unlimited Sheet — FREE</button>

      <div id="sheetBody" style="display:none;">
        <!-- FULL SCRIPT VIEW & COPY BAR -->
        <div id="vidScriptBar" style="display:none;gap:6px;margin-bottom:8px;">
          <button type="button" id="btnViewFullVidScript" class="pill" style="flex:1;background:#0f172a;border-color:#38bdf8;color:#38bdf8;padding:8px;">⛶ View Full Screen Script</button>
          <button type="button" id="btnCopyVidScript" class="pill" style="flex:1;background:#064e3b;border-color:#10b981;color:#6ee7b7;padding:8px;">📋 Copy Full Script</button>
        </div>

        <button id="btnGenAllChars" class="btn-sheet" style="display:none;background:#064e3b;border-color:#10b981;color:#6ee7b7;margin-top:0;">⚡ Generate All Missing Images (Unlimited)</button>
        <div id="sheetGrid" class="grid2"></div>
        <div id="planList"></div>
      </div>
    </div>

    <div id="proWrap" class="card" style="margin-bottom:8px;">
      <div style="display:flex;gap:8px;margin-bottom:8px;">
        <button type="button" id="izeBtnTime" style="flex:1;padding:9px;border-radius:10px;border:1px solid #38bdf8;background:#1e293b;color:#38bdf8;font-weight:700;cursor:pointer;">⏱️ Time (Min / Sec / Hrs)</button>
        <button type="button" id="izeBtnEp" style="flex:1;padding:9px;border-radius:10px;border:1px solid #334155;background:#0f172a;color:#94a3b8;font-weight:700;cursor:pointer;">📺 Episode (1 - 100+)</button>
      </div>
      <div id="izeRowTime" style="display:flex;gap:8px;margin-bottom:8px;">
        <input type="number" id="izeTimeVal" value="20" min="1" step="any" placeholder="Enter duration (e.g. 20)" style="flex:1;padding:9px;border-radius:10px;border:1px solid #334155;background:#090d16;color:#fff;" />
        <select id="izeTimeUnit" style="width:95px;padding:9px;border-radius:10px;border:1px solid #334155;background:#090d16;color:#fff;">
          <option value="sec">Sec</option>
          <option value="min" selected>Min</option>
          <option value="hrs">Hrs</option>
        </select>
      </div>
      <div id="izeRowEp" style="display:none;margin-bottom:8px;">
        <input type="number" id="izeEpCount" value="3" min="1" placeholder="Enter Episode count (1, 2, 3, 100...)" style="width:100%;padding:9px;border-radius:10px;border:1px solid #334155;background:#090d16;color:#fff;" />
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.82rem;border-top:1px solid #283548;padding-top:7px;">
        <span>Total Budget (\$):</span>
        <input type="number" id="budget" value="180.00" step="0.01" style="width:95px;text-align:right;color:#fbbf24;font-weight:800;font-size:0.9rem;">
      </div>
    </div>

    <div id="vidChips" class="chips">
      <div class="chip"><select id="model">
        <option value="kwaivgi/kling-v4.0" data-r="0.15">Kling 4.0 Cinema (\$0.15/s)</option>
        <option value="bytedance/seedance-2.0" data-r="0.16">Seedance 2.0 Audio (\$0.16/s)</option>
        <option value="kwaivgi/kling-v3-video" data-r="0.17">Kling 3.0 Audio (\$0.17/s)</option>
        <option value="minimax/video-01" data-r="0.08">MiniMax 01 (\$0.08/s)</option>
      </select></div>
      <div class="chip"><select id="ar"><option value="16:9">16:9 Cinema</option><option value="9:16">9:16 Vertical</option><option value="1:1">1:1 Square</option></select></div>
      <div class="chip" id="durChip" style="display:none;"><select id="dur"><option value="6">6s / Ep</option><option value="10" selected>10s / Ep</option></select></div>
      <label class="chip" id="refImgChip" style="border-color:#8b5cf6;color:#ddd6fe;cursor:pointer;"><span id="refLbl">+ Ref Img</span><input type="file" id="refFile" accept="image/*" style="display:none;"></label>
      <div class="chip" id="autoImg" style="border-color:#38bdf8;color:#7dd3fc;">Free Auto-Img: OFF</div>
      <div class="chip" id="audChip">Audio: ON</div>
    </div>

    <div id="imgChips" class="chips" style="display:none;">
      <div class="chip"><select id="imgProvider" onchange="calc()"><option value="gemini">Gemini / Flux — FREE (\$0.00)</option><option value="openai">ChatGPT GPT-Image-1 (\$0.04)</option></select></div>
      <div class="chip"><select id="imgAr"><option value="16:9">16:9 Landscape</option><option value="9:16">9:16 Portrait</option><option value="1:1">1:1 Square</option></select></div>
    </div>

    <div id="costTxt" style="font-size:0.78rem;color:#6ee7b7;margin-bottom:10px;line-height:1.4;"></div>
    <button id="btnGen" class="gen">Generate PRO Movie (Single Full Clip)</button>
    <button type="button" id="btnFullStory" style="width:100%;margin-top:10px;padding:13px;border-radius:12px;border:none;background:linear-gradient(90deg,#10b981,#059669);color:#030712;font-weight:800;font-size:0.95rem;cursor:pointer;">📖 Generate Full Story (Complete Script)</button>
    
    <div id="storyWrap" style="display:none;margin-top:12px;">
      <div style="display:flex;gap:6px;margin-bottom:6px;">
        <button type="button" id="btnStoryFs" class="pill" style="flex:1;background:#0f172a;border-color:#38bdf8;color:#38bdf8;">⛶ Full Screen</button>
        <button type="button" id="btnStoryCopy" class="pill" style="flex:1;background:#064e3b;border-color:#10b981;color:#6ee7b7;">📋 Copy Script</button>
      </div>
      <div id="storyOut" style="white-space:pre-wrap;background:#090d16;border:1px solid #1e293b;color:#f8fafc;padding:14px;border-radius:12px;font-size:0.9rem;line-height:1.55;max-height:420px;overflow-y:auto;"></div>
    </div>
  </div>

  <div id="progBox" class="box" style="display:none;">
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <div><b id="progTxt">Starting...</b> (<span id="pct">0%</span>)</div>
      <button type="button" id="btnStopJob" class="pill" style="background:#7f1d1d;border-color:#ef4444;color:#fecaca;display:none;">Stop</button>
    </div>
    <div class="pbar-wrap"><div id="pbarFill" class="pbar-fill"></div></div>
  </div>

  <div id="out"></div>
</div>
<div id="hist" style="display:none;"></div>

<script>
let mode='pro', izeMode='time', autoImg=false, audio=true, refImg=null, refVidData=null, refVidFileObj=null, sheet=[], eps=[], pollT=null, activeJobId=null, analyzeTimer=null;
let lastSheetStory='', lastFullStoryPrompt='', analyzedFullVidScript='';
const \$ = id => document.getElementById(id);
const err = m => { ('errBox').innerText = m; ('errBox').style.display = 'block'; };

function openFullScreenText(txt) {
  \$('fsBody').innerText = txt;
  \$('fsModal').style.display = 'flex';
}
\$('btnFsClose').onclick = () => { \(('fsModal').style.display = 'none'; };\)('btnFsCopy').onclick = () => {
  navigator.clipboard.writeText(\(('fsBody').innerText);\)('btnFsCopy').innerText = '✓ Copied!';
  setTimeout(() => { \$('btnFsCopy').innerText = '📋 Copy All'; }, 1500);
};

\(('btnViewFullVidScript').onclick = () => { if (analyzedFullVidScript) openFullScreenText(analyzedFullVidScript); };\)('btnCopyVidScript').onclick = () => {
  if (!analyzedFullVidScript) return;
  navigator.clipboard.writeText(analyzedFullVidScript);
  \$('btnCopyVidScript').innerText = '✓ Script Copied!';
  setTimeout(() => { \$('btnCopyVidScript').innerText = '📋 Copy Full Script'; }, 1500);
};

\$('btnStoryFs').onclick = () => openFullScreenText(\(('storyOut').innerText);\)('btnStoryCopy').onclick = () => {
  navigator.clipboard.writeText(\(('storyOut').innerText);\)('btnStoryCopy').innerText = '✓ Copied!';
  setTimeout(() => { \$('btnStoryCopy').innerText = '📋 Copy Script'; }, 1500);
};

function startAnalyzeBar(initialTxt, startPct = 12) {
  clearInterval(analyzeTimer);
  \$('analyzeProgBox').style.display = 'block';
  let cur = startPct;
  \$('analyzeProgTxt').innerText = initialTxt;
  \(('analyzeProgPct').innerText = cur + '\%';\)('analyzeProgBar').style.width = cur + '%';
  analyzeTimer = setInterval(() => {
    if (cur < 92) {
      cur += Math.floor(Math.random() * 6) + 2;
      if (cur > 92) cur = 92;
      \(('analyzeProgPct').innerText = cur + '\%';\)('analyzeProgBar').style.width = cur + '%';
      if (cur > 40 && cur < 70) \$('analyzeProgTxt').innerText = 'Extracting characters, props & image prompts...';
      if (cur >= 70) \$('analyzeProgTxt').innerText = 'Building full breakdown script...';
    }
  }, 450);
}

function setAnalyzeProgress(txt, pct) {
  \(('analyzeProgBox').style.display = 'block';\)('analyzeProgTxt').innerText = txt;
  \(('analyzeProgPct').innerText = pct + '\%';\)('analyzeProgBar').style.width = pct + '%';
}

function finishAnalyzeBar(success = true) {
  clearInterval(analyzeTimer);
  if (success) {
    setAnalyzeProgress('Analysis Complete!', 100);
    setTimeout(() => { \(('analyzeProgBox').style.display = 'none'; }, 900); } else {\)('analyzeProgBox').style.display = 'none';
  }
}

function updateBal() {
  const b = parseFloat(localStorage.getItem('rep_wallet_usd') || '0');
  ('bal').innerText = '' + b.toFixed(2);
  ('balFull').innerText = '' + b.toFixed(2) + ' (TZS ' + Math.round(b * 2650).toLocaleString() + ')';
}
updateBal();

\$('btnSyncBal').onclick = () => {
  const v = prompt('Enter your current Replicate USD balance (e.g. 5.00):');
  if (v && !isNaN(parseFloat(v))) { localStorage.setItem('rep_wallet_usd', parseFloat(v).toFixed(2)); updateBal(); }
};

function compressImgFile(file, cb) {
  const r = new FileReader();
  r.onload = ev => {
    const im = new Image();
    im.onload = () => {
      const c = document.createElement('canvas'); let w = im.width, h = im.height, max = 1280;
      if (w > max || h > max) { if (w > h) { h = Math.round(h*max/w); w = max; } else { w = Math.round(w*max/h); h = max; } }
      c.width = w; c.height = h; c.getContext('2d').drawImage(im, 0, 0, w, h);
      cb(c.toDataURL('image/jpeg', 0.92));
    };
    im.src = ev.target.result;
  };
  r.readAsDataURL(file);
}

async function extractFastKeyframes(videoEl) {
  return new Promise(async (resolve) => {
    if (!videoEl.duration || isNaN(videoEl.duration)) {
      await new Promise(r => { videoEl.onloadedmetadata = r; setTimeout(r, 1500); });
    }
    const dur = Math.max(1, videoEl.duration || 5);
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 640 / (videoEl.videoWidth || 640));
    canvas.width = Math.round((videoEl.videoWidth || 640) * scale);
    canvas.height = Math.round((videoEl.videoHeight || 360) * scale);
    const ctx = canvas.getContext('2d');
    const times = [0.1, dur * 0.25, dur * 0.5, dur * 0.75, Math.max(0.2, dur - 0.3)];
    const frames = [];

    for (let i = 0; i < times.length; i++) {
      setAnalyzeProgress(`Step 1/3: Scanning video frame ${i + 1}/5...`, 10 + i * 7);
      videoEl.currentTime = times[i];
      await new Promise(r => {
        const done = () => { videoEl.removeEventListener('seeked', done); r(); };
        videoEl.addEventListener('seeked', done);
        setTimeout(done, 600);
      });
      ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      frames.push(canvas.toDataURL('image/jpeg', 0.75));
    }
    videoEl.currentTime = 0;
    resolve(frames);
  });
}

\$('refFile').onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  compressImgFile(f, dataUrl => {
    refImg = dataUrl;
    \$('refThumb').src = refImg; ('refWrap').style.display = 'block'; ('refLbl').innerText = 'Img Ready';
  });
};
('btnClearRef').onclick = () => refImg = null; ('refFile').value = ''; ('refWrap').style.display = 'none'; ('refLbl').innerText = '+ Ref Img'; };

\$('refVidFile').onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  if (f.size > 35 * 1024 * 1024) {
    return err('Reference video is too large (max 35MB). Please upload a shorter clip.');
  }
  refVidFileObj = f;
  const objUrl = URL.createObjectURL(f);
  \$('refVidPreview').src = objUrl;
  \(('refVidPreview').style.display = 'block';\)('btnClearRefVid').style.display = 'inline';
  \(('btnAnalyzeRefVid').style.display = 'block';\)('refVidLbl').innerText = 'Change Reference Video';
  sheet = []; eps = []; analyzedFullVidScript = '';
  \(('sheetBody').style.display = 'none';\)('vidScriptBar').style.display = 'none';
};

\$('btnClearRefVid').onclick = () => {
  refVidData = null; refVidFileObj = null; analyzedFullVidScript = '';
  \(('refVidFile').value = '';\)('refVidPreview').src = '';
  \(('refVidPreview').style.display = 'none';\)('btnClearRefVid').style.display = 'none';
  \(('btnAnalyzeRefVid').style.display = 'none';\)('analyzeProgBox').style.display = 'none';
  \(('vidScriptBar').style.display = 'none';\)('refVidLbl').innerText = '+ Upload Reference Video (Max 35MB)';
};

\(('btnAnalyzeRefVid').onclick = async () => {\)('errBox').style.display = 'none';
  if (!refVidFileObj) return err('Please upload a Reference Video first!');

  if (sheet.length > 0 && \$('sheetBody').style.display === 'block') {
    \(('sheetBody').style.display = 'none';\)('btnAnalyzeRefVid').innerText = '🔍 Open Character Sheet & Script (' + sheet.length + ') — FREE';
    return;
  }
  if (sheet.length > 0 && \$('sheetBody').style.display === 'none') {
    \(('sheetBody').style.display = 'block';\)('btnAnalyzeRefVid').innerText = '▲ Hide Character Sheet & Script (' + sheet.length + ')';
    return;
  }

  const gk = localStorage.getItem('gem_api_key') || '';
  if (!gk) return err('Please enter your Gemini FREE API Key (AIza...) in the top menu first!');

  \$('btnAnalyzeRefVid').disabled = true;
  setAnalyzeProgress('Step 1/3: Scanning video frames...', 10);

  try {
    const frames = await extractFastKeyframes(\$('refVidPreview'));
    startAnalyzeBar('Step 2/3: AI writing full script & image prompts...', 48);

    const res = await fetch('/api/analyze-video', {
      method: 'POST',
      headers: { 'Content-Type':
