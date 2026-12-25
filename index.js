const express = require('express');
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
    if (res.status === 401) throw new Error('Invalid API Token (401).');
    if (res.status === 402) throw new Error('Insufficient Replicate Credit (402). Lower your budget or top up Replicate.');
    if (res.status === 422) throw new Error('Model Rejected Input (422): ' + errMsg);
    throw new Error('Replicate Error (' + res.status + '): ' + errMsg);
  }
  while (pred.status !== 'succeeded' && pred.status !== 'failed' && pred.status !== 'canceled') {
    if (job && job.cancelled) throw new Error('Stopped by user.');
    await new Promise(r => setTimeout(r, 3500));
    const st = await fetch(pred.urls.get, { headers: { 'Authorization': 'Bearer ' + apiKey } });
    pred = await st.json();
  }
  if (pred.status !== 'succeeded') throw new Error('Failed: ' + (pred.error || 'GPU error'));
  return Array.isArray(pred.output) ? pred.output[0] : pred.output;
}

function localAnalyzeStory(story, episodeCount) {
  const count = Math.max(1, parseInt(episodeCount) || 3);
  const stopWords = new Set(['The','This','That','These','Those','When','Where','While','After','Before','In','On','At','To','From','With','By','For','Of','And','But','Or','As','He','She','It','They','We','You','His','Her','Their','Armed','Action','Paris','Boma','Kwa','Lakini','Hapo','Siku','Muda','Watu','Vijana','Nchi']);
  const matches = story.match(/\b[A-Z][a-zA-Z]{2,}\b/g) || [];
  const freq = {};
  matches.forEach(w => { if (!stopWords.has(w)) freq[w] = (freq[w] || 0) + 1; });

  const roleKeywords = [
    { key: /mafia|crime lord|mzee|boss|villain/i, name: 'Mafia Boss', visual: 'Wealthy older crime syndicate boss in a sharp dark tailored suit inside a high-tech surveillance room, dramatic moody lighting' },
    { key: /police|polisi|tactical|officer|askari/i, name: 'Tactical Police', visual: 'Armed special tactical police unit in dark armor gear on a city rooftop at night, cinematic lighting' },
    { key: /woman|girl|msichana|lady|queen/i, name: 'Lead Woman', visual: 'Striking young woman in cinematic streetwear, expressive face, dramatic natural lighting' }
  ];

  const characters = [];
  Object.keys(freq).sort((a, b) => freq[b] - freq[a]).slice(0, 3).forEach(name => {
    characters.push({
      name: name,
      visual: 'Cinematic movie character portrait of ' + name + ', hyper-realistic 8k film still, dramatic lighting, 35mm lens, matching story: ' + story.slice(0, 160)
    });
  });

  roleKeywords.forEach(rk => {
    if (characters.length < 4 && rk.key.test(story) && !characters.some(c => c.name.toLowerCase() === rk.name.toLowerCase())) {
      characters.push({ name: rk.name, visual: rk.visual });
    }
  });

  if (!characters.length) {
    characters.push({ name: 'Main Hero', visual: 'Cinematic lead character portrait based on: ' + story.slice(0, 180) });
  }

  const rawSentences = story.split(/[.!?]+/).map(s => s.trim()).filter(s => s.length > 8);
  const episodes = [];
  const camPresets = ['dynamic handheld tracking shot', 'wide cinematic establishing shot', 'dramatic low angle hero shot', 'fast FPV action camera sweep', 'close-up emotional reaction shot'];

  for (let i = 0; i < count; i++) {
    let chunk = '';
    if (rawSentences.length >= count) {
      const startIdx = Math.floor((i * rawSentences.length) / count);
      const endIdx = Math.floor(((i + 1) * rawSentences.length) / count);
      chunk = rawSentences.slice(startIdx, Math.max(startIdx + 1, endIdx)).join('. ');
    } else {
      const base = rawSentences[i % Math.max(1, rawSentences.length)] || story;
      const phases = ['Opening scene introducing the setting and tension: ', 'Rising action and confrontation: ', 'Climactic high-stakes stunt and turning point: ', 'Dramatic aftermath and next move: '];
      chunk = (phases[i % phases.length]) + base;
    }

    const foundChar = characters.find(c => new RegExp('\\b' + c.name + '\\b', 'i').test(chunk)) || characters[0];
    episodes.push({
      character: foundChar.name,
      scene: chunk + '. Cinematic live-action movie scene, ' + camPresets[i % camPresets.length] + ', realistic sound effects and foley, 24fps.'
    });
  }

  return { characters, episodes };
}

app.post('/api/analyze-story', (req, res) => {
  try {
    const { story, episodeCount } = req.body;
    const result = localAnalyzeStory(story || '', episodeCount || 3);
    res.json(result);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/generate-image', async (req, res) => {
  try {
    const { model, prompt, aspectRatio, apiKey } = req.body;
    const inp = { prompt, aspect_ratio: aspectRatio || '9:16' };
    if (model.includes('flux')) inp.output_format = 'jpg';
    const url = await callReplicate(model, inp, apiKey, null);
    res.json({ url });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/start-job', async (req, res) => {
  const jobId = 'job_' + Date.now();
  const { mode, model, prompt, idea, count, aspectRatio, resolution, duration, enableAudio, imageBase64, autoImage, characterSheet, plannedEpisodes, camMove, lensLight, apiKey, singleUsd } = req.body;
  jobs[jobId] = { id: jobId, status: 'running', progress: 5, stepText: 'Initializing...', videos: [], autoImgUrl: null, error: null, cancelled: false };
  res.json({ jobId });

  (async () => {
    const job = jobs[jobId];
    try {
      const sheet = Array.isArray(characterSheet) ? characterSheet : [];
      let fallbackRefImg = imageBase64 || (sheet.find(c => c.img) || {}).img || null;

      if (!fallbackRefImg && autoImage) {
        job.stepText = 'Auto-generating Lead Character Reference Image...';
        job.progress = 10;
        const imgPrompt = 'Cinematic movie still frame, hyper-realistic 8k film photography: ' + (idea || prompt);
        fallbackRefImg = await callReplicate('black-forest-labs/flux-1.1-pro', { prompt: imgPrompt, aspect_ratio: aspectRatio, output_format: 'jpg' }, apiKey, job);
        job.autoImgUrl = fallbackRefImg;
      }

      const buildPrompt = (txt) => {
        let f = txt;
        if (camMove) f += ', camera: ' + camMove;
        if (lensLight) f += ', lens: ' + lensLight;
        if (enableAudio) f += ', realistic sound effects and ambient VFX';
        return f;
      };
      const buildInput = (p, chosenImg) => {
        let d = parseInt(duration) || 5;
        if (model.includes('veo')) d = d <= 4 ? 4 : (d <= 6 ? 6 : 8);
        else if (model.includes('kling') || model.includes('seedance')) d = d <= 5 ? 5 : 10;
        const inp = { prompt: p, aspect_ratio: aspectRatio, duration: d };
        if (resolution && !model.includes('minimax')) inp.resolution = resolution;
        if (model.includes('seedance') || model.includes('kling') || model.includes('veo')) inp.generate_audio = !!enableAudio;
        if (chosenImg) {
          if (model.includes('minimax')) inp.first_frame_image = chosenImg;
          else if (model.includes('seedance') || model.includes('veo')) inp.image = chosenImg;
          else inp.start_image = chosenImg;
        }
        return inp;
      };

      if (mode === 'manual') {
        job.stepText = 'Rendering cinematic shot...';
        job.progress = 30;
        const url = await callReplicate(model, buildInput(buildPrompt(prompt), fallbackRefImg), apiKey, job);
        job.videos.push({ title: 'Generated Shot', desc: prompt, url, cost: singleUsd });
      } else {
        const sceneNum = parseInt(count) || 3;
        let scenes = Array.isArray(plannedEpisodes) && plannedEpisodes.length ? plannedEpisodes.slice(0, sceneNum) : localAnalyzeStory(idea, sceneNum).episodes;

        for (let i = 0; i < scenes.length; i++) {
          if (job.cancelled) break;
          const item = typeof scenes[i] === 'string' ? { character: '', scene: scenes[i] } : scenes[i];
          const matchedChar = sheet.find(c => c.img && item.character && c.name.toLowerCase().includes(item.character.toLowerCase()));
          const sceneImg = matchedChar ? matchedChar.img : fallbackRefImg;
          const tag = item.character ? ' [' + item.character + ']' : '';

          job.stepText = 'Rendering Episode ' + (i + 1) + ' of ' + scenes.length + tag + '...';
          job.progress = Math.round(25 + ((i / scenes.length) * 72));
          const url = await callReplicate(model, buildInput(buildPrompt(item.scene), sceneImg), apiKey, job);
          job.videos.push({ title: 'Episode ' + (i + 1) + ' / ' + scenes.length + tag, desc: item.scene, url, cost: singleUsd });
        }
      }
      job.progress = 100;
      job.status = 'completed';
      job.stepText = 'Completed!';
    } catch (e) {
      job.status = 'failed';
      job.error = e.message;
      job.stepText = 'Failed';
    }
  })();
});

app.get('/api/job/:id', (req, res) => {
  const job = jobs[req.params.id];
  if (!job) return res.status(404).json({ error: 'Session expired.' });
  res.json(job);
});

app.post('/api/job/:id/cancel', (req, res) => {
  if (jobs[req.params.id]) jobs[req.params.id].cancelled = true;
  res.json({ ok: true });
});

const ICON_SVG = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://w3.org" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#8b5cf6"/><stop offset="100%" stop-color="#06b6d4"/></linearGradient></defs><rect width="100" height="100" rx="22" fill="url(#g)"/><text x="50" y="63" font-family="sans-serif" font-weight="900" font-size="38" fill="#fff" text-anchor="middle">IZE</text></svg>');

const HTML_UI = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<title>IZE Cinema</title>
<link rel="icon" href="\${ICON_SVG}">
<link rel="apple-touch-icon" href="\${ICON_SVG}">
<style>
  :root { --bg:#07090e; --card:#111622; --border:rgba(255,255,255,0.1); --accent:#8b5cf6; --text:#f8fafc; --muted:#94a3b8; }
  * { box-sizing:border-box; font-family:-apple-system,BlinkMacSystemFont,"Inter",sans-serif; }
  body { background:radial-gradient(circle at top right,#1e1b4b,#07090e 45%); color:var(--text); margin:0; padding:14px; padding-bottom:80px; }
  .header { display:flex; align-items:center; justify-content:space-between; margin-bottom:14px; }
  .brand { display:flex; align-items:center; gap:9px; font-weight:800; font-size:1.1rem; }
  .brand-icon { width:34px; height:34px; border-radius:10px; background:linear-gradient(135deg,#8b5cf6,#06b6d4); display:flex; align-items:center; justify-content:center; font-weight:900; font-size:0.82rem; }
  .pill-btn { background:rgba(255,255,255,0.07); border:1px solid var(--border); color:#fff; padding:6px 10px; border-radius:20px; font-size:0.76rem; font-weight:600; cursor:pointer; }
  .prompt-box { background:#101522; border:1px solid rgba(139,92,246,0.4); border-radius:18px; padding:13px; margin-bottom:14px; }
  .tabs { display:grid; grid-template-columns:repeat(4,1fr); gap:4px; background:rgba(0,0,0,0.45); padding:4px; border-radius:12px; margin-bottom:12px; }
  .tab { background:transparent; border:none; color:var(--muted); padding:7px 2px; border-radius:8px; font-size:0.74rem; font-weight:700; cursor:pointer; }
  .tab.active { background:var(--accent); color:#fff; }
  .tab.pro-active { background:linear-gradient(135deg,#f59e0b,#ef4444); color:#fff; }
  textarea.main-in { width:100%; background:transparent; border:none; color:#fff; font-size:0.94rem; min-height:85px; resize:none; outline:none; margin-bottom:8px; }
  .sheet-btn { width:100%; background:linear-gradient(135deg,rgba(6,182,212,0.22),rgba(139,92,246,0.22)); border:1px solid rgba(6,182,212,0.65); color:#67e8f9; padding:9px 12px; border-radius:11px; font-size:0.8rem; font-weight:800; cursor:pointer; text-align:center; margin-bottom:10px; }
  .sheet-grid { display:grid; grid-template-columns:repeat(2,1fr); gap:8px; margin-bottom:12px; }
  .char-card { background:rgba(255,255,255,0.05); border:1px solid rgba(6,182,212,0.35); border-radius:12px; padding:9px; display:flex; flex-direction:column; gap:6px; }
  .char-head { display:flex; justify-content:space-between; align-items:center; font-size:0.78rem; font-weight:800; color:#e2e8f0; }
  .char-preview { width:100%; height:95px; border-radius:8px; background:rgba(0,0,0,0.45); display:flex; align-items:center; justify-content:center; color:#64748b; font-size:0.72rem; overflow:hidden; }
  .char-actions { display:grid; grid-template-columns:1fr 1fr; gap:5px; }
  .mini-btn { background:rgba(255,255,255,0.08); border:1px solid var(--border); color:#fff; padding:6px 4px; border-radius:7px; font-size:0.7rem; font-weight:700; text-align:center; cursor:pointer; }
  .plan-box { background:rgba(139,92,246,0.08); border:1px solid rgba(139,92,246,0.35); border-radius:12px; padding:10px; margin-bottom:12px; display:none; }
  .plan-title { font-size:0.78rem; font-weight:800; color:#c4b5fd; margin-bottom:8px; display:flex; justify-content:space-between; }
  .ep-edit-card { background:rgba(0,0,0,0.4); border:1px solid var(--border); border-radius:9px; padding:8px; margin-bottom:7px; }
  .ep-edit-head { display:flex; justify-content:space-between; align-items:center; font-size:0.72rem; font-weight:700; color:#38bdf8; margin-bottom:4px; }
  .ep-edit-text { width:100%; background:transparent; border:1px solid rgba(255,255,255,0.08); border-radius:6px; color:#e2e8f0; font-size:0.76rem; line-height:1.35; padding:5px; min-height:52px; resize:vertical; outline:none; }
  .chip-grid { display:flex; flex-wrap:wrap; gap:6px; padding-top:10px; border-top:1px solid var(--border); margin-bottom:11px; }
  .chip { background:rgba(255,255,255,0.06); border:1px solid var(--border); border-radius:9px; padding:6px 8px; display:inline-flex; align-items:center; gap:4px; font-size:0.74rem; }
  .chip select, .chip input { background:transparent; border:none; color:#fff; font-size:0.74rem; font-weight:600; outline:none; max-width:165px; }
  .chip select option { background:#0f172a; }
  .pro-panel { background:rgba(245,158,11,0.08); border:1px solid rgba(245,158,11,0.35); border-radius:12px; padding:10px; margin-bottom:11px; display:block; }
  .pro-row { display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; font-size:0.78rem; }
  .pro-input { background:rgba(0,0,0,0.5); border:1px solid rgba(245,158,11,0.4); color:#fcd34d; padding:6px 8px; border-radius:8px; font-weight:700; }
  .cost-strip { background:rgba(16,185,129,0.1); border:1px solid rgba(16,185,129,0.3); border-radius:10px; padding:9px 11px; font-size:0.77rem; color:#6ee7b7; margin-bottom:11px; line-height:1.45; }
  .gen-btn { width:100%; background:linear-gradient(135deg,#8b5cf6,#6366f1); color:#fff; border:none; padding:12px; border-radius:12px; font-size:0.92rem; font-weight:700; cursor:pointer; }
  .gen-btn:disabled { opacity:0.5; }
  .alert { background:rgba(239,68,68,0.15); border:1px solid rgba(239,68,68,0.5); color:#fca5a5; border-radius:12px; padding:10px; margin-bottom:12px; font-size:0.8rem; display:none; justify-content:space-between; }
  .progress-card { background:var(--card); border:1px solid rgba(139,92,246,0.4); border-radius:14px; padding:12px; margin-bottom:12px; display:none; }
  .bar-track { width:100%; height:9px; background:rgba(255,255,255,0.08); border-radius:99px; overflow:hidden; margin:7px 0; }
  .bar-fill { height:100%; width:0%; background:linear-gradient(90deg,#8b5cf6,#10b981); transition:width 0.4s; }
  .media-card { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:11px; margin-bottom:11px; }
  video, img.out-img { width:100%; border-radius:9px; background:#000; display:block; }
  .act-btn { display:block; text-align:center; background:rgba(255,255,255,0.09); color:#fff; padding:9px; border-radius:9px; text-decoration:none; font-size:0.82rem; font-weight:600; margin-top:8px; border:none; width:100%; cursor:pointer; }
  input.token-in { width:100%; background:rgba(0,0,0,0.45); border:1px solid var(--border); color:#fff; padding:9px; border-radius:9px; }
</style>
</head>
<body>

<div class="header">
  <div class="brand"><div class="brand-icon">IZE</div><span>IZE Cinema</span></div>
  <div style="display:flex;gap:6px;">
    <button class="pill-btn" onclick="toggleEl('apiDrawer')"><span id="walletShort">$0.00</span></button>
    <button class="pill-btn" onclick="toggleHistory()">History</button>
  </div>
</div>

<div id="alertBox" class="alert"><span id="alertText"></span><b onclick="this.parentElement.style.display='none'" style="cursor:pointer;">✕</b></div>

<div id="apiDrawer" class="media-card" style="display:none;">
  <div style="display:flex;gap:7px;margin-bottom:8px;">
    <input type="password" id="apiKey" class="token-in" placeholder="Paste r8_... Replicate token">
    <button onclick="saveKey()" style="background:#10b981;color:#fff;border:none;border-radius:9px;padding:0 13px;font-weight:700;">Save</button>
  </div>
  <div style="display:flex;justify-content:space-between;font-size:0.76rem;color:var(--muted);">
    <span>Wallet: <b id="walletDisplay" style="color:#34d399;">$0.00</b></span>
    <div>
      <a href="${billUrl}" target="_blank" style="color:#fbbf24;margin-right:8px;font-weight:700;">Top Up</a>
      <button onclick="setBudget()" style="background:#334155;color:#fff;border:none;padding:4px 8px;border-radius:6px;">Set $</button>
    </div>
  </div>
</div>

<div id="studioView">
  <div class="prompt-box">
    <div class="tabs">
      <button class="tab pro-active" id="tPro" onclick="setMode('pro')">PRO Movie</button>
      <button class="tab" id="tAuto" onclick="setMode('auto')">Episode</button>
      <button class="tab" id="tSingle" onclick="setMode('manual')">Single</button>
      <button class="tab" id="tImg" onclick="setMode('image')">Image AI</button>
    </div>

    <div style="display:flex;gap:8px;">
      <textarea id="mainPrompt" class="main-in" placeholder="Write your story here, then tap 'Read Story & Open Sheet — FREE' below..."></textarea>
      <img id="imgThumb" style="width:52px;height:52px;border-radius:9px;object-fit:cover;display:none;" onclick="clearImg()">
    </div>

    <div id="sheetSection">
      <button type="button" id="btnSheet" class="sheet-btn" onclick="analyzeStoryPlan()">
        Read Story &amp; Open Sheet — FREE (<span id="sheetCount">0</span>)
      </button>
      <div id="sheetGrid" class="sheet-grid"></div>
      <div id="planBox" class="plan-box">
        <div class="plan-title">
          <span>Story Plan (Tap any episode to edit)</span>
          <span onclick="plannedEpisodes=[]; document.getElementById('planBox').style.display='none';" style="color:#f87171;cursor:pointer;">Clear</span>
        </div>
        <div id="planList"></div>
      </div>
    </div>

    <div id="proPanel" class="pro-panel">
      <div class="pro-row">
        <span>Movie Episodes:</span>
        <select id="movieLen" class="pro-input" style="width:185px;" onchange="userEditedBudget=false; calcCost()">
          <option value="3" selected>3 Episodes</option>
          <option value="6">6 Episodes (30s)</option>
          <option value="12">12 Episodes (1 Min)</option>
          <option value="24">24 Episodes (2 Mins)</option>
          <option value="60">60 Episodes (5 Mins)</option>
        </select>
      </div>
      <div class="pro-row" style="margin-bottom:0;">
        <span>My Budget (\$ USD):</span>
        <div style="display:flex;gap:5px;align-items:center;">
          <input type="number" id="userBudget" class="pro-input" style="width:85px;" value="1.00" step="0.1" min="0.1" oninput="userEditedBudget=true; calcCost()">
          <button type="button" onclick="userEditedBudget=false; calcCost()" style="background:#f59e0b;color:#000;border:none;border-radius:7px;padding:6px 8px;font-size:0.72rem;font-weight:800;cursor:pointer;">Auto</button>
        </div>
      </div>
    </div>

    <div id="videoChips" class="chip-grid">
      <div class="chip">
        <select id="modelSelect" onchange="onModelChange()">
          <option value="kwaivgi/kling-v3" data-rate="0.12">Kling 3.0 (\$0.12/s)</option>
          <option value="google/veo-3.1" data-rate="0.15">Veo 3.1 (\$0.15/s)</option>
          <option value="kwaivgi/kling-v2.6" data-rate="0.10">Kling 2.6 (\$0.10/s)</option>
          <option value="bytedance/seedance-2.0" data-rate="0.08">Seedance 2 (\$0.08/s)</option>
          <option value="minimax/video-01" data-rate="0.06">MiniMax 01 (\$0.06/s)</option>
          <option value="wan-video/wan-2.1-t2v-720p" data-rate="0.04">Wan 2.1 (\$0.04/s)</option>
        </select>
      </div>
      <div class="chip">
        <select id="aspectRatio">
          <option value="9:16">9:16 Vertical</option>
          <option value="16:9">16:9 Cinema</option>
          <option value="1:1">1:1 Square</option>
        </select>
      </div>
      <div class="chip">
        <select id="resolution" onchange="calcCost()">
          <option value="720p" selected>720p HD</option>
          <option value="1080p">1080p FHD</option>
        </select>
      </div>
      <div class="chip">
        <select id="duration" onchange="calcCost()">
          <option value="4">4s (Veo)</option>
          <option value="5" selected>5s</option>
          <option value="6">6s (Veo)</option>
          <option value="8">8s (Veo)</option>
          <option value="10">10s</option>
        </select>
      </div>
      <div class="chip" id="sceneChip" style="display:none;">
        <select id="sceneCount" onchange="calcCost()">
          <option value="2">2 Episodes</option>
          <option value="3" selected>3 Episodes</option>
          <option value="4">4 Episodes</option>
          <option value="5">5 Episodes</option>
          <option value="8">8 Episodes</option>
          <option value="10">10 Episodes</option>
        </select>
      </div>
      <div class="chip">
        <select id="camMove">
          <option value="">Auto Cam</option>
          <option value="fpv drone dive">FPV Drone</option>
          <option value="360 orbit camera">360 Orbit</option>
          <option value="bullet time frozen sweep">Bullet Time</option>
          <option value="smooth dolly in">Dolly In</option>
          <option value="handheld tracking shot">Handheld Track</option>
          <option value="low angle hero shot">Low Angle</option>
          <option value="extreme close-up">Close-Up</option>
        </select>
      </div>
      <div class="chip">
        <select id="lensLight">
          <option value="">Auto Lens</option>
          <option value="35mm anamorphic cinema lens">35mm Anamorphic</option>
          <option value="IMAX 70mm film lens">IMAX 70mm</option>
          <option value="85mm portrait bokeh lens">85mm Portrait</option>
          <option value="14mm ultra-wide lens">14mm Wide</option>
        </select>
      </div>
      <div class="chip" id="autoImgChip" onclick="toggleAutoImg()" style="cursor:pointer;border-color:#10b981;color:#6ee7b7;">Auto-Img: ON (\$0.04)</div>
      <label class="chip" style="cursor:pointer;">
        <span id="imgLbl">+ Ref Img</span>
        <input type="file" accept="image/*" style="display:none;" onchange="loadImg(event)">
      </label>
      <div class="chip" id="audioChip" onclick="toggleAudio()" style="cursor:pointer;border-color:#10b981;color:#6ee7b7;">Audio: ON</div>
    </div>

    <div id="imageChips" class="chip-grid" style="display:none;">
      <div class="chip">
        <select id="imgModel" onchange="calcCost()">
          <option value="black-forest-labs/flux-1.1-pro" data-icost="0.04">Flux 1.1 Pro (\$0.04)</option>
          <option value="black-forest-labs/flux-schnell" data-icost="0.003">Flux Schnell (\$0.003)</option>
          <option value="ideogram-ai/ideogram-v3-turbo" data-icost="0.03">Ideogram v3 (\$0.03)</option>
          <option value="google/imagen-3" data-icost="0.03">Google Imagen 3 (\$0.03)</option>
        </select>
      </div>
      <div class="chip">
        <select id="imgAspect">
          <option value="9:16">9:16 Portrait</option>
          <option value="16:9">16:9 Landscape</option>
          <option value="1:1">1:1 Square</option>
        </select>
      </div>
    </div>

    <div id="costStrip" class="cost-strip"></div>

    <button id="btnGen" class="gen-btn" onclick="startGen()">Generate PRO Movie Episodes</button>
  </div>

  <div id="progCard" class="progress-card">
    <div style="display:flex;justify-content:space-between;font-size:0.82rem;font-weight:700;">
      <span id="progStep">Starting...</span><span id="progPct" style="color:#34d399;">0%</span>
    </div>
    <div class="bar-track"><div id="barFill" class="bar-fill"></div></div>
    <div style="display:flex;justify-content:space-between;font-size:0.74rem;color:var(--muted);">
      <span id="timerTxt">00:00</span>
      <span onclick="cancelJob()" style="color:#f87171;cursor:pointer;font-weight:700;">Cancel</span>
    </div>
  </div>

  <div id="resultsArea"></div>
</div>

<div id="historyView" style="display:none;"></div>

<script>
const TZS = 2650;
let mode = 'pro', audioOn = true, autoImgOn = true, refImg = null, jobId = null, pollT = null, clkT = null, t0 = 0, allowedProScenes = 3, userEditedBudget = false;
let characterSheet = [];
let plannedEpisodes = [];

window.onload = function() {
  const k = localStorage.getItem('rep_api_key');
  if (k) document.getElementById('apiKey').value = k;
  else document.getElementById('apiDrawer').style.display = 'block';
  updateWallet();
  calcCost();
};

function showErr(m) {
  document.getElementById('alertText').innerText = m;
  document.getElementById('alertBox').style.display = 'flex';
}

function toggleEl(id) {
  const e = document.getElementById(id);
  e.style.display = e.style.display === 'none' ? 'block' : 'none';
}

function toggleHistory() {
  const h = document.getElementById('historyView');
  const s = document.getElementById('studioView');
  const show = h.style.display === 'none';
  h.style.display = show ? 'block' : 'none';
  s.style.display = show ? 'none' : 'block';
  if (show) renderHist();
}

function setMode(m) {
  mode = m;
  ['tPro','tAuto','tSingle','tImg'].forEach(function(id) {
    document.getElementById(id).className = 'tab';
  });
  if (m === 'pro') document.getElementById('tPro').className = 'tab pro-active';
  if (m === 'auto') document.getElementById('tAuto').className = 'tab active';
  if (m === 'manual') document.getElementById('tSingle').className = 'tab active';
  if (m === 'image') document.getElementById('tImg').className = 'tab active';

  document.getElementById('proPanel').style.display = m === 'pro' ? 'block' : 'none';
  document.getElementById('sheetSection').style.display = (m === 'pro' || m === 'auto') ? 'block' : 'none';
  document.getElementById('videoChips').style.display = m === 'image' ? 'none' : 'flex';
  document.getElementById('imageChips').style.display = m === 'image' ? 'flex' : 'none';
  document.getElementById('sceneChip').style.display = m === 'auto' ? 'inline-flex' : 'none';
  document.getElementById('btnGen').innerText = m === 'image' ? 'Generate HD Image' : (m === 'pro' ? 'Generate PRO Movie Episodes' : 'Generate Video');
  calcCost();
}

async function analyzeStoryPlan() {
  document.getElementById('alertBox').style.display = 'none';
  const story = document.getElementById('mainPrompt').value.trim();
  if (!story) return showErr('Write your story first so the app can read it!');

  const epCount = mode === 'pro' ? allowedProScenes : document.getElementById('sceneCount').value;
  const btn = document.getElementById('btnSheet');
  btn.disabled = true;
  btn.innerText = 'Reading Story (FREE)...';
  try {
    const r = await fetch('/api/analyze-story', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ story: story, episodeCount: epCount })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    characterSheet = (d.characters || []).map(function(c) {
      return { name: c.name, visual: c.visual, img: null };
    });
    plannedEpisodes = (d.episodes || []).map(function(ep) {
      return { character: ep.character || '', scene: ep.scene || '' };
    });
    renderSheet();
    renderPlan();
  } catch (e) {
    showErr(e.message);
  }
  btn.disabled = false;
  btn.innerHTML = 'Read Story &amp; Open Sheet — FREE (<span id="sheetCount">' + characterSheet.length + '</span>)';
}

function renderPlan() {
  const box = document.getElementById('planBox');
  const list = document.getElementById('planList');
  if (!plannedEpisodes.length) {
    box.style.display = 'none';
    return;
  }
  box.style.display = 'block';
  list.innerHTML = '';
  plannedEpisodes.forEach(function(ep, idx) {
    const card = document.createElement('div');
    card.className = 'ep-edit-card';

    const head = document.createElement('div');
    head.className = 'ep-edit-head';
    head.innerHTML = '<span>Episode ' + (idx + 1) + '</span><span>Lead: ' + (ep.character || 'Auto') + '</span>';

    const ta = document.createElement('textarea');
    ta.className = 'ep-edit-text';
    ta.value = ep.scene;
    ta.oninput = function() {
      plannedEpisodes[idx].scene = ta.value;
    };

    card.appendChild(head);
    card.appendChild(ta);
    list.appendChild(card);
  });
}

function renderSheet() {
  const grid = document.getElementById('sheetGrid');
  grid.innerHTML = '';
  characterSheet.forEach(function(c, idx) {
    const card = document.createElement('div');
    card.className = 'char-card';

    const head = document.createElement('div');
    head.className = 'char-head';
    head.innerHTML = '<span>' + (idx + 1) + '. ' + c.name + '</span>' + (c.img ? '<span style="color:#34d399;">Ready</span>' : '');

    const prev = document.createElement('div');
    prev.className = 'char-preview';
    if (c.img) {
      const im = document.createElement('img');
      im.src = c.img;
      im.style.width = '100%';
      im.style.height = '100%';
      im.style.objectFit = 'cover';
      prev.appendChild(im);
    } else {
      prev.innerText = 'No Ref Photo';
    }

    const acts = document.createElement('div');
    acts.className = 'char-actions';

    const upLbl = document.createElement('label');
    upLbl.className = 'mini-btn';
    upLbl.innerText = 'Upload (Free)';
    const upIn = document.createElement('input');
    upIn.type = 'file';
    upIn.accept = 'image/*';
    upIn.style.display = 'none';
    upIn.onchange = function(ev) { uploadCharImg(idx, ev); };
    upLbl.appendChild(upIn);

    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.className = 'mini-btn';
    aiBtn.style.background = 'rgba(139,92,246,0.28)';
    aiBtn.style.borderColor = '#8b5cf6';
    aiBtn.innerText = 'AI (\$0.04)';
    aiBtn.onclick = function() { generateCharImg(idx, aiBtn); };

    acts.appendChild(upLbl);
    acts.appendChild(aiBtn);
    card.appendChild(head);
    card.appendChild(prev);
    card.appendChild(acts);
    grid.appendChild(card);
  });
  calcCost();
}

function uploadCharImg(idx, e) {
  const f = e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = function(ev) {
    const im = new Image();
    im.onload = function() {
      const c = document.createElement('canvas');
      let w = im.width, h = im.height, max = 1280;
      if (w > max || h > max) {
        if (w > h) { h = Math.round(h*max/w); w = max; }
        else { w = Math.round(w*max/h); h = max; }
      }
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(im, 0, 0, w, h);
      characterSheet[idx].img = c.toDataURL('image/jpeg', 0.92);
      renderSheet();
    };
    im.src = ev.target.result;
  };
  r.readAsDataURL(f);
}

async function generateCharImg(idx, btn) {
  const apiKey = document.getElementById('apiKey').value.trim();
  if (!apiKey) return showErr('Save your API Token first!');
  btn.disabled = true;
  btn.innerText = 'Drawing...';
  try {
    const prompt = 'Ultra-realistic 8k movie character portrait of ' + characterSheet[idx].name + ': ' + characterSheet[idx].visual + ', cinematic lighting, 35mm lens';
    const r = await fetch('/api/generate-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'black-forest-labs/flux-1.1-pro', prompt: prompt, aspectRatio: document.getElementById('aspectRatio').value, apiKey: apiKey })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    characterSheet[idx].img = d.url;
    renderSheet();
  } catch (e) {
    showErr(e.message);
    btn.disabled = false;
    btn.innerText = 'AI (\$0.04)';
  }
}

function onModelChange() {
  const v = document.getElementById('modelSelect').value;
  if (v.includes('veo')) {
    const d = document.getElementById('duration');
    if (d.value === '5') d.value = '6';
    if (d.value === '10') d.value = '8';
  }
  calcCost();
}

function toggleAutoImg() {
  autoImgOn = !autoImgOn;
  const c = document.getElementById('autoImgChip');
  c.innerText = autoImgOn ? 'Auto-Img: ON (\$0.04)' : 'Auto-Img: OFF';
  c.style.borderColor = autoImgOn ? '#10b981' : 'rgba(255,255,255,0.1)';
  c.style.color = autoImgOn ? '#6ee7b7' : '#94a3b8';
  calcCost();
}

function toggleAudio() {
  audioOn = !audioOn;
  const c = document.getElementById('audioChip');
  c.innerText = audioOn ? 'Audio: ON' : 'Audio: OFF';
  c.style.borderColor = audioOn ? '#10b981' : 'rgba(255,255,255,0.1)';
  c.style.color = audioOn ? '#6ee7b7' : '#94a3b8';
}

function saveKey() {
  const k = document.getElementById('apiKey').value.trim();
  if (!k) return showErr('Enter Replicate token!');
  localStorage.setItem('rep_api_key', k);
  document.getElementById('apiDrawer').style.display = 'none';
}

function setBudget() {
  const v = prompt('Enter USD balance:');
  if (v && !isNaN(parseFloat(v))) {
    localStorage.setItem('rep_wallet_usd', parseFloat(v).toFixed(2));
    updateWallet();
  }
}

function updateWallet() {
  const b = parseFloat(localStorage.getItem('rep_wallet_usd') || '0');
  document.getElementById('walletShort').innerText = '$' + b.toFixed(2);
  document.getElementById('walletDisplay').innerText = '$' + b.toFixed(2) + ' (TZS ' + Math.round(b * TZS).toLocaleString() + ')';
}

function calcCost() {
  const strip = document.getElementById('costStrip');
  if (mode === 'image') {
    const s = document.getElementById('imgModel');
    const c = parseFloat(s.options[s.selectedIndex].getAttribute('data-icost'));
    strip.innerHTML = 'Image Cost: <b>$' + c + ' (~TZS ' + Math.round(c * TZS).toLocaleString() + ')</b>';
    return { singleUsd: c };
  }
  const s = document.getElementById('modelSelect');
  const rate = parseFloat(s.options[s.selectedIndex].getAttribute('data-rate'));
  const dur = parseInt(document.getElementById('duration').value);
  const mult = document.getElementById('resolution').value === '1080p' ? 1.5 : 1;
  const singleUsd = rate * dur * mult;
  const hasSheetImg = characterSheet.some(function(c) { return !!c.img; });
  const imgFee = (!refImg && !hasSheetImg && autoImgOn) ? 0.04 : 0;

  const mSel = document.getElementById('movieLen');
  const mLabels = { '3': '3 Eps', '6': '6 Eps (30s)', '12': '12 Eps (1m)', '24': '24 Eps (2m)', '60': '60 Eps (5m)' };
  for (let i = 0; i < mSel.options.length; i++) {
    const opt = mSel.options[i];
    const n = parseInt(opt.value);
    const usd = (singleUsd * n + imgFee).toFixed(2);
    opt.text = mLabels[opt.value] + ' — $' + usd + ' (TZS ' + Math.round(usd * TZS).toLocaleString() + ')';
  }

  const sSel = document.getElementById('sceneCount');
  for (let i = 0; i < sSel.options.length; i++) {
    const opt = sSel.options[i];
    const n = parseInt(opt.value);
    const usd = (singleUsd * n + imgFee).toFixed(2);
    opt.text = n + ' Episodes — $' + usd + ' (TZS ' + Math.round(usd * TZS).toLocaleString() + ')';
  }

  if (mode === 'pro') {
    const totalClips = parseInt(mSel.value);
    const fullMovieUsd = (singleUsd * totalClips) + imgFee;
    const budInput = document.getElementById('userBudget');
    if (!userEditedBudget) budInput.value = fullMovieUsd.toFixed(2);
    const myBud = parseFloat(budInput.value) || fullMovieUsd;
    allowedProScenes = Math.max(1, Math.min(totalClips, Math.floor((myBud - imgFee) / singleUsd)));
    const actualUsd = (allowedProScenes * singleUsd) + imgFee;
    strip.innerHTML = 'Ref Img: <b>$' + imgFee.toFixed(2) + '</b> + 1 Ep: <b>$' + singleUsd.toFixed(2) + '</b> | Full Movie: <b>$' + fullMovieUsd.toFixed(2) + '</b><br>' +
      'Total Cost for <b>First ' + allowedProScenes + ' Episodes</b>: <b>$' + actualUsd.toFixed(2) + ' (TZS ' + Math.round(actualUsd * TZS).toLocaleString() + ')</b>';
    return { singleUsd: singleUsd };
  }
  const sc = mode === 'auto' ? parseInt(sSel.value) : 1;
  const tot = (singleUsd * sc) + imgFee;
  strip.innerHTML = 'Ref Img: <b>$' + imgFee.toFixed(2) + '</b> + ' + sc + ' Ep(s) | <b>Total Cost: $' + tot.toFixed(2) + ' (~TZS ' + Math.round(tot * TZS).toLocaleString() + ')</b>';
  return { singleUsd: singleUsd };
}

function loadImg(e) {
  const f = e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = function(ev) {
    const im = new Image();
    im.onload = function() {
      const c = document.createElement('canvas');
      let w = im.width, h = im.height, max = 1280;
      if (w > max || h > max) {
        if (w > h) { h = Math.round(h*max/w); w = max; }
        else { w = Math.round(w*max/h); h = max; }
      }
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(im, 0, 0, w, h);
      refImg = c.toDataURL('image/jpeg', 0.92);
      const th = document.getElementById('imgThumb');
      th.src = refImg;
      th.style.display = 'block';
      document.getElementById('imgLbl').innerText = 'Uploaded';
      calcCost();
    };
    im.src = ev.target.result;
  };
  r.readAsDataURL(f);
}

function clearImg() {
  refImg = null;
  document.getElementById('imgThumb').style.display = 'none';
  document.getElementById('imgLbl').innerText = '+ Ref Img';
  calcCost();
}

function useGeneratedImage(url) {
  refImg = url;
  const th = document.getElementById('imgThumb');
  th.src = url;
  th.style.display = 'block';
  document.getElementById('imgLbl').innerText = 'AI Ref Ready';
  setMode('pro');
  calcCost();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function startGen() {
  document.getElementById('alertBox').style.display = 'none';
  const apiKey = document.getElementById('apiKey').value.trim();
  const text = document.getElementById('mainPrompt').value.trim();
  if (!apiKey) {
    document.getElementById('apiDrawer').style.display = 'block';
    return showErr('Save your API Token first!');
  }
  if (!text) return showErr('Write your story or image prompt!');

  const btn = document.getElementById('btnGen');
  btn.disabled = true;
  document.getElementById('resultsArea').innerHTML = '';

  if (mode === 'image') {
    document.getElementById('progCard').style.display = 'block';
    document.getElementById('progStep').innerText = 'Generating AI Image...';
    document.getElementById('barFill').style.width = '50%';
    document.getElementById('progPct').innerText = '50%';
    try {
      const r = await fetch('/api/generate-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: document.getElementById('imgModel').value, prompt: text, aspectRatio: document.getElementById('imgAspect').value, apiKey: apiKey })
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      document.getElementById('barFill').style.width = '100%';
      document.getElementById('progPct').innerText = '100%';
      document.getElementById('progStep').innerText = 'Image Ready!';
      const div = document.createElement('div');
      div.className = 'media-card';
      const imgEl = document.createElement('img');
      imgEl.src = d.url;
      imgEl.className = 'out-img';
      const useBtn = document.createElement('button');
      useBtn.className = 'act-btn';
      useBtn.style.background = '#8b5cf6';
      useBtn.innerText = 'Use This Image in Video';
      useBtn.onclick = function() { useGeneratedImage(d.url); };
      const dlLink = document.createElement('a');
      dlLink.href = d.url;
      dlLink.download = 'IZE_img.jpg';
      dlLink.target = '_blank';
      dlLink.className = 'act-btn';
      dlLink.innerText = 'Download Image';
      div.appendChild(imgEl);
      div.appendChild(useBtn);
      div.appendChild(dlLink);
      document.getElementById('resultsArea').appendChild(div);
      saveHist('AI Image', d.url, 'image');
    } catch (e) { showErr(e.message); }
    btn.disabled = false;
    return;
  }

  const cost = calcCost();
  const count = mode === 'pro' ? allowedProScenes : document.getElementById('sceneCount').value;
  document.getElementById('progCard').style.display = 'block';
  t0 = Date.now();
  clearInterval(clkT);
  clkT = setInterval(function() {
    const s = Math.floor((Date.now() - t0) / 1000);
    document.getElementById('timerTxt').innerText = String(Math.floor(s/60)).padStart(2,'0') + ':' + String(s%60).padStart(2,'0');
  }, 1000);

  const r = await fetch('/api/start-job', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: mode === 'pro' ? 'auto' : mode,
      model: document.getElementById('modelSelect').value,
      prompt: text,
      idea: text,
      count: count,
      aspectRatio: document.getElementById('aspectRatio').value,
      resolution: document.getElementById('resolution').value,
      duration: document.getElementById('duration').value,
      enableAudio: audioOn,
      imageBase64: refImg,
      autoImage: autoImgOn,
      characterSheet: characterSheet,
      plannedEpisodes: plannedEpisodes,
      camMove: document.getElementById('camMove').value,
      lensLight: document.getElementById('lensLight').value,
      apiKey: apiKey,
      singleUsd: cost.singleUsd
    })
  });
  const d = await r.json();
  jobId = d.jobId;
  pollJob(jobId);
}

function pollJob(id) {
  clearInterval(pollT);
  let shown = 0, imgShown = false;
  pollT = setInterval(async function() {
    const r = await fetch('/api/job/' + id);
    if (!r.ok) {
      clearInterval(pollT);
      clearInterval(clkT);
      document.getElementById('btnGen').disabled = false;
      return;
    }
    const j = await r.json();
    document.getElementById('barFill').style.width = j.progress + '%';
    document.getElementById('progPct').innerText = j.progress + '%';
    document.getElementById('progStep').innerText = j.stepText;

    if (j.autoImgUrl && !imgShown) {
      imgShown = true;
      const div = document.createElement('div');
      div.className = 'media-card';
      div.innerHTML = '<b style="color:#38bdf8;font-size:0.84rem;">Auto-Generated Reference Image</b><img src="' + j.autoImgUrl + '" class="out-img" style="margin-top:6px;">';
      document.getElementById('resultsArea').appendChild(div);
      saveHist('Auto Ref Image', j.autoImgUrl, 'image');
    }

    while (shown < j.videos.length) {
      const v = j.videos[shown];
      const div = document.createElement('div');
      div.className = 'media-card';
      div.innerHTML = '<b style="color:#c4b5fd;font-size:0.86rem;">' + v.title + '</b><p style="font-size:0.75rem;color:var(--muted);">' + v.desc + '</p>' +
        '<video src="' + v.url + '" controls playsinline></video>' +
        '<a href="' + v.url + '" download="IZE_vid.mp4" target="_blank" class="act-btn">Download MP4</a>';
      document.getElementById('resultsArea').appendChild(div);
      saveHist(v.title, v.url, 'video');
      shown++;
    }
    if (j.status === 'completed' || j.status === 'failed') {
      clearInterval(pollT);
      clearInterval(clkT);
      document.getElementById('btnGen').disabled = false;
      if (j.status === 'failed') showErr(j.error);
    }
  }, 2500);
}

async function cancelJob() { if (jobId) await fetch('/api/job/' + jobId + '/cancel', { method: 'POST' }); }
function saveHist(title, url, type) {
  const h = JSON.parse(localStorage.getItem('ize_hist') || '[]');
  h.unshift({ title: title, url: url, type: type, date: new Date().toLocaleString() });
  localStorage.setItem('ize_hist', JSON.stringify(h.slice(0, 30)));
}
function renderHist() {
  const h = JSON.parse(localStorage.getItem('ize_hist') || '[]');
  document.getElementById('historyView').innerHTML = h.length ? h.map(function(x) {
    return '<div class="media-card"><b style="color:#38bdf8;font-size:0.84rem;">' + x.title + '</b><div style="font-size:0.7rem;color:var(--muted);margin-bottom:6px;">' + x.date + '</div>' +
      (x.type === 'image' ? '<img src="' + x.url + '" class="out-img">' : '<video src="' + x.url + '" controls playsinline></video>') +
      '<a href="' + x.url + '" download target="_blank" class="act-btn">Download</a></div>';
  }).join('') : '<div class="media-card" style="text-align:center;color:var(--muted);">No history yet.</div>';
}
</script>
</body>
</html>`;

app.get('/', (req, res) => res.send(HTML_UI));
app.listen(3000, () => console.log('IZE Cinema Studio PRO + Free Story Engine is live on port 3000'));
