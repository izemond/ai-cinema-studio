const express = require('express');
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const app = express();

app.use(express.json({ limit: '50mb' }));
app.use('/outputs', express.static(path.join(__dirname, 'outputs')));
if (!fs.existsSync('outputs')) fs.mkdirSync('outputs');

const jobs = {};
const repHost = [104,116,116,112,115,58,47,47,97,112,105,46,114,101,112,108,105,99,97,116,101,46,99,111,109].map(c => String.fromCharCode(c)).join('');
const billUrl = [104,116,116,112,115,58,47,47,114,101,112,108,105,99,97,116,101,46,99,111,109,47,97,99,99,111,117,110,116,47,98,105,108,108,105,110,103].map(c => String.fromCharCode(c)).join('');

async function callReplicate(model, input, apiKey, job) {
  const res = await fetch(repHost + '/v1/models/' + model + '/predictions', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ input })
  });
  let pred = await res.json();
  if (!res.ok) {
    const errMsg = pred.detail || pred.title || JSON.stringify(pred);
    if (res.status === 401) throw new Error('Invalid API Token (401). Please check your Replicate token.');
    if (res.status === 402) throw new Error('Insufficient Replicate Credit (402). Please top up your balance.');
    if (res.status === 404) throw new Error('Model "' + model + '" not found (404). Check the model ID.');
    if (res.status === 422) throw new Error('Model Rejected Input (422): ' + errMsg);
    throw new Error('Replicate API Error (' + res.status + '): ' + errMsg);
  }

  while (pred.status !== 'succeeded' && pred.status !== 'failed' && pred.status !== 'canceled') {
    if (job && job.cancelled) throw new Error('Generation stopped by user.');
    await new Promise(r => setTimeout(r, 3500));
    const st = await fetch(pred.urls.get, { headers: { 'Authorization': 'Bearer ' + apiKey } });
    pred = await st.json();
    if (!st.ok) throw new Error('Status Check Error (' + st.status + '): ' + (pred.detail || 'Connection lost'));
  }
  if (pred.status === 'canceled') throw new Error('Task was canceled on Replicate.');
  if (pred.status !== 'succeeded') throw new Error('Generation Failed: ' + (pred.error || 'Unknown GPU error'));
  return Array.isArray(pred.output) ? pred.output[0] : pred.output;
}

app.post('/api/start-job', async (req, res) => {
  const jobId = 'job_' + Date.now();
  const { mode, model, prompt, idea, count, aspectRatio, resolution, duration, enableAudio, imageBase64, camMove, lensLight, apiKey, singleUsd } = req.body;

  jobs[jobId] = {
    id: jobId,
    status: 'running',
    progress: 8,
    stepText: 'Sending request to Replicate...',
    videos: [],
    error: null,
    cancelled: false
  };

  res.json({ jobId });

  (async () => {
    const job = jobs[jobId];
    try {
      const buildPrompt = (txt) => {
        let f = txt;
        if (camMove) f += ', camera movement: ' + camMove;
        if (lensLight) f += ', shot on ' + lensLight;
        if (enableAudio) f += ', rich realistic sound effects, ambient audio and VFX matching the action';
        return f;
      };

      const buildInput = (p) => {
        const inp = { prompt: p, aspect_ratio: aspectRatio, duration: parseInt(duration) };
        if (resolution) inp.resolution = resolution;
        if (model.includes('seedance') || model.includes('kling') || model.includes('veo')) inp.generate_audio = !!enableAudio;
        if (imageBase64) {
          if (model.includes('minimax')) inp.first_frame_image = imageBase64;
          else if (model.includes('seedance') || model.includes('veo')) inp.image = imageBase64;
          else inp.start_image = imageBase64;
        }
        return inp;
      };

      if (mode === 'manual') {
        job.stepText = 'Rendering cinematic shot...';
        job.progress = 20;
        const url = await callReplicate(model, buildInput(buildPrompt(prompt)), apiKey, job);
        job.videos.push({ title: 'Generated Shot', desc: prompt, url, cost: singleUsd });
        job.progress = 100;
        job.status = 'completed';
        job.stepText = 'Completed!';
      } else {
        job.stepText = 'AI Director writing ' + count + ' scenes...';
        job.progress = 12;
        const llmPrompt = 'You are a film director. Break this story idea into exactly ' + count + ' sequential visual video scenes in English. Include camera action and sound/VFX cues in each scene. Return ONLY a raw JSON array of strings, nothing else. Story: ' + idea;
        const raw = await callReplicate('meta/meta-llama-3-70b-instruct', { prompt: llmPrompt, max_tokens: 800 }, apiKey, job);
        const joined = Array.isArray(raw) ? raw.join('') : raw;
        const cleaned = joined.replace(new RegExp('\\x60{3}json|\\x60{3}', 'g'), '').trim();
        let scenes;
        try {
          scenes = JSON.parse(cleaned);
        } catch (parseErr) {
          throw new Error('AI Director failed to format scenes properly. Please try rephrasing your story idea.');
        }

        for (let i = 0; i < scenes.length; i++) {
          if (job.cancelled) break;
          job.stepText = 'Rendering Scene ' + (i + 1) + ' of ' + scenes.length + '...';
          job.progress = Math.round(18 + ((i / scenes.length) * 78));
          const url = await callReplicate(model, buildInput(buildPrompt(scenes[i])), apiKey, job);
          job.videos.push({ title: 'Scene ' + (i + 1) + ' / ' + scenes.length, desc: scenes[i], url, cost: singleUsd });
          job.progress = Math.round(18 + (((i + 1) / scenes.length) * 78));
        }
        job.progress = 100;
        job.status = 'completed';
        job.stepText = 'All ' + scenes.length + ' scenes completed!';
      }
    } catch (e) {
      job.status = 'failed';
      job.error = e.message;
      job.stepText = 'Failed';
    }
  })();
});

app.get('/api/job/:id', (req, res) => {
  const job = jobs[req.params.id];
  if (!job) return res.status(404).json({ error: 'Job session expired on server.' });
  res.json(job);
});

app.post('/api/job/:id/cancel', (req, res) => {
  if (jobs[req.params.id]) jobs[req.params.id].cancelled = true;
  res.json({ ok: true });
});

app.post('/api/models', async (req, res) => {
  try {
    const r = await fetch(repHost + '/v1/collections/text-to-video', { headers: { Authorization: 'Bearer ' + req.body.apiKey } });
    const d = await r.json();
    if (!r.ok) return res.status(r.status).json({ error: d.detail || 'Failed to fetch models' });
    res.json({ models: (d.models || []).map(m => ({ full_name: m.owner + '/' + m.name })) });
  } catch (e) { res.status(500).json({ models: [], error: e.message }); }
});

app.post('/api/merge', async (req, res) => {
  try {
    const { urls } = req.body;
    const ts = Date.now();
    const listFile = path.join(__dirname, 'outputs/list_' + ts + '.txt');
    const outFile = 'merged_' + ts + '.mp4';
    let txt = '';
    for (let i = 0; i < urls.length; i++) {
      const vr = await fetch(urls[i]);
      const p = path.join(__dirname, 'outputs/part_' + ts + '_' + i + '.mp4');
      fs.writeFileSync(p, Buffer.from(await vr.arrayBuffer()));
      txt += "file '" + p + "'\n";
    }
    fs.writeFileSync(listFile, txt);
    exec('ffmpeg -f concat -safe 0 -i "' + listFile + '" -c copy "' + path.join(__dirname, 'outputs', outFile) + '"', (err) => {
      if (err) return res.status(500).json({ error: 'FFmpeg Merge Error: ' + err.message });
      res.json({ mergedUrl: '/outputs/' + outFile });
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const HTML_UI = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<title>AI Cinema Studio Pro</title>
<style>
  :root {
    --bg: #07090e;
    --surface: rgba(20, 25, 38, 0.82);
    --surface-solid: #111622;
    --border: rgba(255, 255, 255, 0.09);
    --accent: #8b5cf6;
    --accent-glow: rgba(139, 92, 246, 0.35);
    --emerald: #10b981;
    --text: #f8fafc;
    --muted: #94a3b8;
  }
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif; }
  body {
    background: radial-gradient(circle at top right, #1e1b4b 0%, #07090e 45%);
    color: var(--text);
    margin: 0;
    padding: 14px;
    padding-bottom: 80px;
    min-height: 100vh;
  }
  .header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 800; font-size: 1.12rem; }
  .brand-icon {
    width: 34px; height: 34px; border-radius: 10px;
    background: linear-gradient(135deg, #8b5cf6, #ec4899);
    display: flex; align-items: center; justify-content: center;
    box-shadow: 0 4px 15px var(--accent-glow);
  }
  .pill-btn {
    background: rgba(255,255,255,0.06); border: 1px solid var(--border); color: var(--text);
    padding: 6px 11px; border-radius: 20px; font-size: 0.78rem; font-weight: 600;
    display: inline-flex; align-items: center; gap: 6px; cursor: pointer;
  }
  .glass-card {
    background: var(--surface); backdrop-filter: blur(16px);
    border: 1px solid var(--border); border-radius: 18px; padding: 14px; margin-bottom: 14px;
  }
  .alert-banner {
    background: rgba(239, 68, 68, 0.14);
    border: 1px solid rgba(239, 68, 68, 0.55);
    color: #fca5a5;
    border-radius: 14px;
    padding: 12px 14px;
    margin-bottom: 14px;
    display: none;
    align-items: flex-start;
    gap: 10px;
    font-size: 0.83rem;
    line-height: 1.4;
  }
  .alert-banner.warn {
    background: rgba(245, 158, 11, 0.14);
    border-color: rgba(245, 158, 11, 0.55);
    color: #fde68a;
  }
  .prompt-box {
    background: linear-gradient(180deg, rgba(24, 30, 46, 0.94) 0%, rgba(13, 17, 26, 0.98) 100%);
    border: 1px solid rgba(139, 92, 246, 0.35); border-radius: 20px; padding: 14px; margin-bottom: 14px;
    box-shadow: 0 12px 40px rgba(0,0,0,0.55);
  }
  .mode-switch {
    display: flex; background: rgba(0,0,0,0.4); padding: 4px; border-radius: 12px;
    margin-bottom: 12px; border: 1px solid var(--border);
  }
  .mode-btn {
    flex: 1; background: transparent; border: none; color: var(--muted); padding: 8px;
    border-radius: 9px; font-size: 0.82rem; font-weight: 600;
    display: flex; align-items: center; justify-content: center; gap: 6px; cursor: pointer;
  }
  .mode-btn.active { background: var(--accent); color: #fff; box-shadow: 0 2px 10px var(--accent-glow); }
  textarea {
    width: 100%; background: transparent; border: none; color: #fff;
    font-size: 0.95rem; line-height: 1.45; min-height: 90px; resize: none; outline: none; margin-bottom: 10px;
  }
  textarea::placeholder { color: #64748b; }
  .chip-grid { display: flex; flex-wrap: wrap; gap: 7px; padding-top: 10px; border-top: 1px solid var(--border); margin-bottom: 12px; }
  .chip {
    background: rgba(255,255,255,0.05); border: 1px solid var(--border); border-radius: 10px;
    padding: 6px 9px; display: inline-flex; align-items: center; gap: 5px; font-size: 0.75rem; color: #e2e8f0;
  }
  .chip select { background: transparent; border: none; color: #fff; font-size: 0.75rem; font-weight: 600; outline: none; max-width: 145px; }
  .chip select option { background: #0f172a; color: #fff; }
  .chip.active-chip { border-color: rgba(16, 185, 129, 0.5); background: rgba(16, 185, 129, 0.12); color: #6ee7b7; }
  .cost-strip {
    display: flex; justify-content: space-between; align-items: center;
    background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.3);
    border-radius: 10px; padding: 8px 11px; font-size: 0.78rem; color: #fcd34d; margin-bottom: 12px;
  }
  .gen-btn {
    width: 100%; background: linear-gradient(135deg, #8b5cf6 0%, #6366f1 100%);
    color: #fff; border: none; padding: 13px; border-radius: 13px; font-size: 0.95rem; font-weight: 700;
    display: flex; align-items: center; justify-content: center; gap: 8px; cursor: pointer;
    box-shadow: 0 6px 20px var(--accent-glow);
  }
  .gen-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .progress-card {
    background: var(--surface-solid); border: 1px solid rgba(139, 92, 246, 0.4);
    border-radius: 16px; padding: 14px; margin-bottom: 14px; display: none;
  }
  .progress-header { display: flex; justify-content: space-between; align-items: center; font-size: 0.84rem; font-weight: 600; margin-bottom: 8px; }
  .bar-track { width: 100%; height: 10px; background: rgba(255,255,255,0.08); border-radius: 99px; overflow: hidden; margin-bottom: 8px; }
  .bar-fill { height: 100%; width: 0%; background: linear-gradient(90deg, #8b5cf6, #10b981); border-radius: 99px; transition: width 0.4s ease; }
  .progress-meta { display: flex; justify-content: space-between; font-size: 0.75rem; color: var(--muted); }
  .video-card { background: var(--surface-solid); border: 1px solid var(--border); border-radius: 16px; padding: 12px; margin-bottom: 12px; }
  video { width: 100%; border-radius: 10px; background: #000; display: block; }
  .dl-btn {
    display: flex; align-items: center; justify-content: center; gap: 6px;
    background: rgba(255,255,255,0.08); color: #fff; padding: 10px; border-radius: 10px;
    text-decoration: none; font-size: 0.85rem; font-weight: 600; margin-top: 9px;
  }
  .img-thumb { width: 54px; height: 54px; border-radius: 10px; object-fit: cover; border: 1px solid var(--accent); display: none; }
  input.token-in { width: 100%; background: rgba(0,0,0,0.45); border: 1px solid var(--border); color: #fff; padding: 10px 12px; border-radius: 10px; font-size: 0.88rem; }
  svg { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; flex-shrink: 0; }
</style>
</head>
<body>

<div class="header">
  <div class="brand">
    <div class="brand-icon">
      <svg style="width:18px;height:18px;color:#fff;" viewBox="0 0 24 24"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
    </div>
    <span>AI Cinema Studio</span>
  </div>
  <div style="display:flex; gap:6px; align-items:center;">
    <button class="pill-btn" onclick="toggleDrawer('apiDrawer')">
      <svg viewBox="0 0 24 24"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>
      <span id="walletShort">$0.00</span>
    </button>
    <button class="pill-btn" onclick="toggleHistoryView()">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
      <span>History</span>
    </button>
  </div>
</div>

<!-- Warning & Error Report Banner -->
<div id="alertBanner" class="alert-banner">
  <svg style="width:18px;height:18px;margin-top:2px;" viewBox="0 0 24 24"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
  <div style="flex:1;">
    <div id="alertTitle" style="font-weight:700; margin-bottom:2px;">System Alert</div>
    <div id="alertMsg"></div>
  </div>
  <button onclick="hideAlert()" style="background:none; border:none; color:inherit; font-weight:800; cursor:pointer; padding:0 4px;">✕</button>
</div>

<div id="apiDrawer" class="glass-card" style="display:none;">
  <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
    <span style="font-size:0.82rem; font-weight:700;">API Key & Wallet</span>
    <span id="tokenBadge" style="font-size:0.72rem; color:#38bdf8;">Not Saved</span>
  </div>
  <div style="display:flex; gap:8px; margin-bottom:10px;">
    <input type="password" id="apiKey" class="token-in" placeholder="Paste r8_... Replicate token">
    <button onclick="saveAndLoadModels()" style="background:var(--emerald); color:#fff; border:none; border-radius:10px; padding:0 14px; font-weight:700; font-size:0.82rem; cursor:pointer;">Save</button>
  </div>
  <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.78rem; color:var(--muted);">
    <span>Balance: <strong id="walletDisplay" style="color:#34d399;">$0.00 (TZS 0)</strong></span>
    <div style="display:flex; gap:6px;">
      <a href="${billUrl}" target="_blank" style="background:#eab308; color:#000; padding:5px 9px; border-radius:7px; text-decoration:none; font-weight:700;">Top Up</a>
      <button onclick="setBudget()" style="background:#334155; color:#fff; border:none; padding:5px 9px; border-radius:7px; font-weight:600; cursor:pointer;">Set $</button>
    </div>
  </div>
</div>

<div id="studioView">
  <div class="prompt-box">
    <div class="mode-switch">
      <button class="mode-btn active" id="tabAuto" onclick="setMode('auto')">
        <svg viewBox="0 0 24 24"><path d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48l2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48l2.83-2.83"/></svg>
        Auto-Episode
      </button>
      <button class="mode-btn" id="tabManual" onclick="setMode('manual')">
        <svg viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/></svg>
        Single Shot
      </button>
    </div>

    <div style="display:flex; gap:10px; align-items:flex-start;">
      <textarea id="mainPromptInput" placeholder="Describe your story idea or scene, including camera action, dialogue, and VFX sounds..."></textarea>
      <img id="imgPreview" class="img-thumb" onclick="clearImage()" title="Tap to remove image">
    </div>

    <div id="customModelRow" style="display:none; margin-bottom:10px;">
      <input type="text" id="customModelInput" class="token-in" placeholder="Enter Replicate model ID (e.g. kwaivgi/kling-v3)">
    </div>

    <div class="chip-grid">
      <div class="chip">
        <svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/></svg>
        <select id="modelSelect" onchange="handleModelChange()">
          <option value="bytedance/seedance-2.0" data-rate="0.08">Seedance 2.0 ($0.08/s)</option>
          <option value="kwaivgi/kling-v3" data-rate="0.12">Kling 3.0 ($0.12/s)</option>
          <option value="kwaivgi/kling-v2.6" data-rate="0.10">Kling 2.6 Pro ($0.10/s)</option>
          <option value="google/veo-3.1" data-rate="0.15">Google Veo 3.1 ($0.15/s)</option>
          <option value="minimax/video-01" data-rate="0.06">MiniMax 01 ($0.06/s)</option>
          <option value="wan-video/wan-2.1-t2v-720p" data-rate="0.04">Wan 2.1 ($0.04/s)</option>
          <option value="luma/ray-2-720p" data-rate="0.09">Luma Ray 2 ($0.09/s)</option>
          <optgroup id="liveModelsGroup" label="API Models"></optgroup>
          <option value="CUSTOM">+ Custom Model ID</option>
        </select>
      </div>

      <div class="chip">
        <svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/></svg>
        <select id="aspectRatio">
          <option value="9:16">9:16 TikTok</option>
          <option value="16:9">16:9 YouTube</option>
          <option value="21:9">21:9 Cinema</option>
          <option value="1:1">1:1 Square</option>
          <option value="4:3">4:3 Classic</option>
        </select>
      </div>

      <div class="chip">
        <svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
        <select id="resolution" onchange="calculateCost()">
          <option value="480p">480p Fast</option>
          <option value="720p" selected>720p HD</option>
          <option value="1080p">1080p Full HD</option>
        </select>
      </div>

      <div class="chip">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
        <select id="duration" onchange="calculateCost()">
          <option value="5">5s</option>
          <option value="10">10s</option>
        </select>
      </div>

      <div class="chip" id="sceneChip">
        <svg viewBox="0 0 24 24"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/></svg>
        <select id="sceneCount" onchange="calculateCost()">
          <option value="3">3 Scenes</option>
          <option value="4">4 Scenes</option>
          <option value="5">5 Scenes</option>
        </select>
      </div>

      <div class="chip">
        <svg viewBox="0 0 24 24"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
        <select id="camMove">
          <option value="">Auto Cam (AI Choice)</option>
          <optgroup label="Higgsfield Dynamic & Action">
            <option value="fpv drone high speed dive shot">FPV Drone Dive</option>
            <option value="360 degree orbit camera circling subject">360° Orbit</option>
            <option value="bullet time frozen action camera sweep">Bullet Time (Frozen)</option>
            <option value="snorricam chest-mounted camera locked on face">Snorricam (Face Lock)</option>
            <option value="rapid crash zoom in on subject">Crash Zoom In</option>
            <option value="rapid crash zoom out reveal">Crash Zoom Out</option>
            <option value="fast whip pan transition">Whip Pan</option>
            <option value="intense handheld shaky action cam">Handheld Shaky Cam</option>
          </optgroup>
          <optgroup label="Classic Cinema Movements">
            <option value="smooth dolly in push forward">Dolly In (Push)</option>
            <option value="smooth dolly out pull back">Dolly Out (Pull)</option>
            <option value="cinematic tracking shot following subject">Tracking / Follow</option>
            <option value="smooth steadicam glide">Steadicam Glide</option>
            <option value="crane up high cinematic reveal">Crane / Jib Up</option>
            <option value="crane down descending shot">Crane / Jib Down</option>
            <option value="slow horizontal pan left">Pan Left</option>
            <option value="slow horizontal pan right">Pan Right</option>
            <option value="vertical tilt up">Tilt Up</option>
            <option value="vertical tilt down">Tilt Down</option>
            <option value="arc shot semi-circle around subject">Arc Shot</option>
            <option value="dolly zoom vertigo effect">Dolly Zoom (Vertigo)</option>
          </optgroup>
          <optgroup label="Camera Angles">
            <option value="low angle hero shot looking up">Low Angle (Hero)</option>
            <option value="high angle shot looking down">High Angle</option>
            <option value="birds eye view top down overhead shot">Bird's-Eye (Top-Down)</option>
            <option value="worms eye view extreme ground level">Worm's-Eye (Ground)</option>
            <option value="dutch angle tilted dramatic horizon">Dutch Angle (Tilted)</option>
            <option value="over the shoulder OTS shot">Over-the-Shoulder (OTS)</option>
            <option value="first person point of view POV">Point of View (POV)</option>
            <option value="eye level natural angle">Eye-Level</option>
          </optgroup>
          <optgroup label="Shot Framing & Sizes">
            <option value="extreme close-up macro detail on eyes/face">Extreme Close-Up (ECU)</option>
            <option value="close-up portrait shot">Close-Up (CU)</option>
            <option value="medium shot waist up">Medium Shot (MS)</option>
            <option value="cowboy shot mid-thigh up">Cowboy Shot</option>
            <option value="full body wide shot">Full Shot (FS)</option>
            <option value="extreme wide establishing landscape shot">Extreme Wide (EWS)</option>
            <option value="two-shot framing two characters">Two-Shot</option>
          </optgroup>
        </select>
      </div>

      <div class="chip">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/></svg>
        <select id="lensLight">
          <option value="" selected>Auto Lens (AI Choice)</option>
          <optgroup label="Hollywood & Cinema Standards">
            <option value="35mm anamorphic lens, cinematic lighting, lens flare">35mm Anamorphic (Hollywood)</option>
            <option value="IMAX 70mm film lens, ultra sharp cinematic lighting">IMAX 70mm Film</option>
            <option value="50mm prime lens, natural cinematic depth of field">50mm Prime Standard</option>
            <option value="35mm spherical lens, clean cinema lighting">35mm Spherical</option>
          </optgroup>
          <optgroup label="Wide & Ultra-Wide">
            <option value="8mm fisheye ultra-wide distorted lens">8mm Fisheye</option>
            <option value="14mm ultra-wide angle lens, epic scale">14mm Ultra-Wide</option>
            <option value="24mm wide angle cinema lens, dynamic motion">24mm Wide Cinema</option>
          </optgroup>
          <optgroup label="Portrait & Telephoto (Bokeh)">
            <option value="85mm portrait lens, creamy shallow depth of field bokeh">85mm Portrait (Blur BG)</option>
            <option value="135mm telephoto lens, compressed background">135mm Telephoto</option>
            <option value="200mm super telephoto lens, dramatic isolation">200mm Super Telephoto</option>
          </optgroup>
          <optgroup label="Special & Vintage Styles">
            <option value="100mm macro extreme detail lens">100mm Macro (Micro Detail)</option>
            <option value="vintage 1970s 35mm film grain lens, warm retro tones">Vintage 70s Film</option>
            <option value="tilt-shift miniature effect lens">Tilt-Shift Miniature</option>
            <option value="85mm portrait lens, moody neon night lighting">Neon Night Cinema</option>
            <option value="24mm lens, golden hour warm sunlight">Golden Hour Sun</option>
            <option value="raw handheld documentary lens, natural daylight">Raw Documentary</option>
          </optgroup>
        </select>
      </div>

      <label class="chip" style="cursor:pointer; margin:0;">
        <svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
        <span id="imgChipLabel">Ref Image</span>
        <input type="file" id="imageInput" accept="image/*" style="display:none;" onchange="previewImage(event)">
      </label>

      <div class="chip active-chip" id="audioChip" onclick="toggleAudio()" style="cursor:pointer;">
        <svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
        <span id="audioLabel">Audio & VFX: ON</span>
      </div>
    </div>

    <div class="cost-strip">
      <span id="costEstText">Est. Cost: $1.21 (~TZS 3,207)</span>
      <span style="font-size:0.72rem; opacity:0.85;">Full HD Ref & Alert System ON</span>
    </div>

    <button id="btnGenerate" class="gen-btn" onclick="startGeneration()">
      <svg style="width:18px;height:18px;" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"/></svg>
      <span id="genBtnText">Generate Auto-Episode</span>
    </button>
  </div>

  <div id="progressCard" class="progress-card">
    <div class="progress-header">
      <span id="progressStep" style="color:#c4b5fd;">Initializing...</span>
      <span id="progressPct" style="color:#34d399; font-weight:800;">0%</span>
    </div>
    <div class="bar-track">
      <div id="barFill" class="bar-fill"></div>
    </div>
    <div class="progress-meta">
      <span id="timerText">Elapsed: 00:00</span>
      <button onclick="cancelActiveJob()" style="background:none; border:none; color:#f87171; font-size:0.75rem; font-weight:700; padding:0; width:auto; cursor:pointer;">Cancel</button>
    </div>
  </div>

  <div id="resultsArea"></div>
</div>

<div id="historyView" style="display:none;"></div>

<script>
const TZS_RATE = 2650;
let currentMode = 'auto';
let enableAudio = true;
let uploadedBase64 = null;
let activeJobId = null;
let pollTimer = null;
let clockTimer = null;
let jobStartTime = 0;

window.onload = function() {
  const savedKey = localStorage.getItem('rep_api_key');
  if (savedKey) {
    document.getElementById('apiKey').value = savedKey;
    document.getElementById('tokenBadge').innerText = 'Saved';
    fetchLiveModels();
  } else {
    document.getElementById('apiDrawer').style.display = 'block';
    showAlert('Warning: API Token Missing', 'Please paste and save your Replicate API token (r8_...) above before generating videos.', true);
  }
  updateWalletUI();
  calculateCost();

  const runningJob = localStorage.getItem('active_job_id');
  if (runningJob) resumeJob(runningJob);
};

function showAlert(title, msg, isWarn) {
  const b = document.getElementById('alertBanner');
  b.className = isWarn ? 'alert-banner warn' : 'alert-banner';
  document.getElementById('alertTitle').innerText = title;
  document.getElementById('alertMsg').innerText = msg;
  b.style.display = 'flex';
}

function hideAlert() {
  document.getElementById('alertBanner').style.display = 'none';
}

function toggleDrawer(id) {
  const el = document.getElementById(id);
  el.style.display = el.style.display === 'none' ? 'block' : 'none';
}

function toggleHistoryView() {
  const hv = document.getElementById('historyView');
  const sv = document.getElementById('studioView');
  const showHist = hv.style.display === 'none';
  hv.style.display = showHist ? 'block' : 'none';
  sv.style.display = showHist ? 'none' : 'block';
  if (showHist) renderHistory();
}

function setMode(m) {
  currentMode = m;
  document.getElementById('tabAuto').classList.toggle('active', m === 'auto');
  document.getElementById('tabManual').classList.toggle('active', m === 'manual');
  document.getElementById('sceneChip').style.display = m === 'auto' ? 'inline-flex' : 'none';
  document.getElementById('genBtnText').innerText = m === 'auto' ? 'Generate Auto-Episode' : 'Generate Single Shot';
  calculateCost();
}

function toggleAudio() {
  enableAudio = !enableAudio;
  const chip = document.getElementById('audioChip');
  chip.classList.toggle('active-chip', enableAudio);
  document.getElementById('audioLabel').innerText = enableAudio ? 'Audio & VFX: ON' : 'Audio & VFX: OFF';
}

function getSelectedModel() {
  const val = document.getElementById('modelSelect').value;
  return val === 'CUSTOM' ? document.getElementById('customModelInput').value.trim() : val;
}

function handleModelChange() {
  const val = document.getElementById('modelSelect').value;
  document.getElementById('customModelRow').style.display = val === 'CUSTOM' ? 'block' : 'none';
  calculateCost();
}

async function saveAndLoadModels() {
  const key = document.getElementById('apiKey').value.trim();
  if (!key) return showAlert('Warning: Empty Token', 'Please enter your Replicate API Token starting with r8_.', true);
  if (!key.startsWith('r8_')) showAlert('Warning: Unusual Token Format', 'Replicate tokens usually start with "r8_". Double-check if you get an authentication error.', true);
  else hideAlert();

  localStorage.setItem('rep_api_key', key);
  document.getElementById('tokenBadge').innerText = 'Saved';
  await fetchLiveModels();
  document.getElementById('apiDrawer').style.display = 'none';
}

async function fetchLiveModels() {
  const apiKey = document.getElementById('apiKey').value.trim();
  if (!apiKey) return;
  try {
    const res = await fetch('/api/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey })
    });
    const data = await res.json();
    if (!res.ok && data.error) {
      showAlert('API Connection Warning', data.error, true);
      return;
    }
    if (data.models && data.models.length) {
      document.getElementById('liveModelsGroup').innerHTML = data.models.map(m =>
        '<option value="' + m.full_name + '" data-rate="0.08">' + m.full_name + '</option>'
      ).join('');
    }
  } catch (e) {
    showAlert('Server Warning', 'Could not reach local server to load live models.', true);
  }
}

function setBudget() {
  const val = prompt('Enter USD balance added to Replicate (e.g. 5):');
  if (val !== null && !isNaN(parseFloat(val))) {
    localStorage.setItem('rep_wallet_usd', parseFloat(val).toFixed(2));
    updateWalletUI();
  }
}

function deductWallet(usd) {
  let cur = parseFloat(localStorage.getItem('rep_wallet_usd') || '0');
  if (cur > 0) {
    cur = Math.max(0, cur - usd);
    localStorage.setItem('rep_wallet_usd', cur.toFixed(2));
    updateWalletUI();
  }
}

function updateWalletUI() {
  const bal = parseFloat(localStorage.getItem('rep_wallet_usd') || '0');
  const tzs = Math.round(bal * TZS_RATE).toLocaleString();
  document.getElementById('walletShort').innerText = '$' + bal.toFixed(2);
  document.getElementById('walletDisplay').innerText = '$' + bal.toFixed(2) + ' (TZS ' + tzs + ')';
}

function calculateCost() {
  const sel = document.getElementById('modelSelect');
  const rate = parseFloat(sel.options[sel.selectedIndex].getAttribute('data-rate') || '0.08');
  const dur = parseInt(document.getElementById('duration').value);
  const scenes = parseInt(document.getElementById('sceneCount').value);
  const resVal = document.getElementById('resolution').value;
  const resMult = resVal === '1080p' ? 1.5 : (resVal === '480p' ? 0.7 : 1);
  const singleUsd = rate * dur * resMult;
  const totalUsd = currentMode === 'auto' ? (singleUsd * scenes) + 0.01 : singleUsd;
  const tzs = Math.round(totalUsd * TZS_RATE).toLocaleString();
  document.getElementById('costEstText').innerText = 'Est. Cost: $' + totalUsd.toFixed(2) + ' (~TZS ' + tzs + ')';
  return { singleUsd, totalUsd };
}

function previewImage(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(ev) {
    const imgObj = new Image();
    imgObj.onload = function() {
      const canvas = document.createElement('canvas');
      const maxDim = 1280;
      let w = imgObj.width, h = imgObj.height;
      if (w > maxDim || h > maxDim) {
        if (w > h) { h = Math.round(h * maxDim / w); w = maxDim; }
        else { w = Math.round(w * maxDim / h); h = maxDim; }
      }
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(imgObj, 0, 0, w, h);
      uploadedBase64 = canvas.toDataURL('image/jpeg', 0.92);
      const preview = document.getElementById('imgPreview');
      preview.src = uploadedBase64;
      preview.style.display = 'block';
      document.getElementById('imgChipLabel').innerText = 'HD Image Ready';
    };
    imgObj.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function clearImage() {
  uploadedBase64 = null;
  document.getElementById('imgPreview').style.display = 'none';
  document.getElementById('imgChipLabel').innerText = 'Ref Image';
}

function startTimers() {
  clearInterval(clockTimer);
  clockTimer = setInterval(() => {
    const sec = Math.floor((Date.now() - jobStartTime) / 1000);
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    document.getElementById('timerText').innerText = 'Elapsed: ' + m + ':' + s;
  }, 1000);
}

async function startGeneration() {
  hideAlert();
  const apiKey = document.getElementById('apiKey').value.trim();
  const text = document.getElementById('mainPromptInput').value.trim();
  const model = getSelectedModel();
  if (!apiKey) {
    document.getElementById('apiDrawer').style.display = 'block';
    return showAlert('Missing API Token', 'Please paste and save your Replicate API Token before generating.', false);
  }
  if (!text) return showAlert('Empty Prompt', 'Please describe the video scene or story idea you want to generate.', true);
  if (!model) return showAlert('No Model Selected', 'Please select a video model or enter a valid custom model ID.', true);

  const cost = calculateCost();
  const loggedBal = parseFloat(localStorage.getItem('rep_wallet_usd') || '0');
  if (loggedBal > 0 && cost.totalUsd > loggedBal) {
    showAlert('Low Balance Warning', 'Estimated cost ($' + cost.totalUsd.toFixed(2) + ') exceeds your logged balance ($' + loggedBal.toFixed(2) + '). Generation will still attempt to run if you have funds on Replicate.', true);
  }

  document.getElementById('btnGenerate').disabled = true;
  document.getElementById('resultsArea').innerHTML = '';
  document.getElementById('progressCard').style.display = 'block';
  document.getElementById('progressStep').style.color = '#c4b5fd';
  document.getElementById('barFill').style.width = '5%';
  document.getElementById('progressPct').innerText = '5%';

  try {
    const res = await fetch('/api/start-job', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: currentMode,
        model,
        prompt: text,
        idea: text,
        count: document.getElementById('sceneCount').value,
        aspectRatio: document.getElementById('aspectRatio').value,
        resolution: document.getElementById('resolution').value,
        duration: document.getElementById('duration').value,
        enableAudio,
        imageBase64: uploadedBase64,
        camMove: document.getElementById('camMove').value,
        lensLight: document.getElementById('lensLight').value,
        apiKey,
        singleUsd: cost.singleUsd
      })
    });
    const data = await res.json();
    activeJobId = data.jobId;
    localStorage.setItem('active_job_id', activeJobId);
    jobStartTime = Date.now();
    startTimers();
    pollJob(activeJobId);
  } catch (err) {
    document.getElementById('btnGenerate').disabled = false;
    showAlert('Connection Failed', 'Could not connect to local server. Ensure Termux is running.', false);
  }
}

function resumeJob(jobId) {
  activeJobId = jobId;
  document.getElementById('btnGenerate').disabled = true;
  document.getElementById('progressCard').style.display = 'block';
  jobStartTime = Date.now();
  startTimers();
  pollJob(jobId);
}

function pollJob(jobId) {
  clearInterval(pollTimer);
  let renderedCount = 0;

  pollTimer = setInterval(async () => {
    try {
      const res = await fetch('/api/job/' + jobId);
      if (!res.ok) {
        clearInterval(pollTimer);
        clearInterval(clockTimer);
        localStorage.removeItem('active_job_id');
        document.getElementById('btnGenerate').disabled = false;
        showAlert('Session Interrupted', 'Server restarted while job was running. Check Replicate Predictions to see if your video finished.', true);
        return;
      }
      const job = await res.json();

      let displayPct = job.progress;
      if (job.status === 'running' && displayPct < 94) {
        const curWidth = parseInt(document.getElementById('barFill').style.width) || displayPct;
        displayPct = Math.min(94, Math.max(displayPct, curWidth + 1));
      }

      document.getElementById('barFill').style.width = displayPct + '%';
      document.getElementById('progressPct').innerText = displayPct + '%';
      document.getElementById('progressStep').innerText = job.stepText;

      while (renderedCount < job.videos.length) {
        const v = job.videos[renderedCount];
        addVideoCard(v.title, v.desc, v.url);
        saveToHistory(v.title, v.url);
        deductWallet(v.cost || 0.4);
        renderedCount++;
      }

      if (job.status === 'completed' || job.status === 'failed') {
        clearInterval(pollTimer);
        clearInterval(clockTimer);
        localStorage.removeItem('active_job_id');
        document.getElementById('btnGenerate').disabled = false;
        if (job.status === 'failed') {
          document.getElementById('progressStep').style.color = '#f87171';
          showAlert('Generation Failed Report', job.error || 'Unknown error occurred during generation.', false);
        }
        if (job.status === 'completed' && job.videos.length > 1) {
          const btn = document.createElement('button');
          btn.className = 'gen-btn';
          btn.style.background = '#2563eb';
          btn.style.marginBottom = '12px';
          btn.innerText = 'Merge All Scenes Into One Video';
          btn.onclick = () => mergeVideos(job.videos.map(x => x.url));
          document.getElementById('resultsArea').prepend(btn);
        }
      }
    } catch (e) {}
  }, 2000);
}

async function cancelActiveJob() {
  if (!activeJobId) return;
  await fetch('/api/job/' + activeJobId + '/cancel', { method: 'POST' });
}

async function mergeVideos(urls) {
  document.getElementById('progressStep').innerText = 'Merging videos...';
  const res = await fetch('/api/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ urls })
  });
  const data = await res.json();
  if (!res.ok) {
    showAlert('Merge Failed Report', data.error || 'Could not merge video clips.', false);
    return;
  }
  if (data.mergedUrl) {
    addVideoCard('FULL EPISODE (Merged)', 'Combined video ready.', data.mergedUrl, true);
    saveToHistory('Merged Episode', data.mergedUrl);
    document.getElementById('progressStep').innerText = 'Merged video ready!';
  }
}

function addVideoCard(title, desc, url, prepend) {
  const div = document.createElement('div');
  div.className = 'video-card';
  div.innerHTML = '<div style="font-weight:700; font-size:0.9rem; color:#c4b5fd; margin-bottom:4px;">' + title + '</div>' +
    '<div style="font-size:0.78rem; color:var(--muted); margin-bottom:8px;">' + desc + '</div>' +
    '<video src="' + url + '" controls playsinline></video>' +
    '<a href="' + url + '" download="cinema_' + Date.now() + '.mp4" target="_blank" class="dl-btn">Download MP4</a>';
  const area = document.getElementById('resultsArea');
  if (prepend) area.prepend(div); else area.appendChild(div);
}

function saveToHistory(title, url) {
  const hist = JSON.parse(localStorage.getItem('vid_history') || '[]');
  hist.unshift({ title, url, date: new Date().toLocaleString() });
  localStorage.setItem('vid_history', JSON.stringify(hist.slice(0, 30)));
}

function renderHistory() {
  const hist = JSON.parse(localStorage.getItem('vid_history') || '[]');
  const area = document.getElementById('historyView');
  if (!hist.length) {
    area.innerHTML = '<div class="glass-card" style="text-align:center; color:var(--muted); font-size:0.88rem;">No videos generated yet.</div>';
    return;
  }
  area.innerHTML = hist.map(h =>
    '<div class="video-card">' +
      '<div style="font-weight:700; color:#38bdf8; font-size:0.88rem;">' + h.title + '</div>' +
      '<div style="font-size:0.72rem; color:var(--muted); margin-bottom:6px;">' + h.date + '</div>' +
      '<video src="' + h.url + '" controls playsinline></video>' +
      '<a href="' + h.url + '" download target="_blank" class="dl-btn">Download MP4</a>' +
    '</div>'
  ).join('');
}
</script>
</body>
</html>`;

app.get('/', (req, res) => res.send(HTML_UI));
app.listen(3000, () => console.log('AI Cinema Studio Pro (Modern UI + Alerts) is live on port 3000'));
