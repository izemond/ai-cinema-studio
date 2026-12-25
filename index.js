const express = require('express');
const fs = require('fs');
const app = express();
app.use(express.json({ limit: '50mb' }));

const jobs = {};
const repHost = 'https://replicate.com';
const oaiHost = 'https://openai.com';

async function callOpenAIImage(prompt, aspectRatio, openaiKey, modelName) {
  if (!openaiKey) throw new Error('Weka kwanza ChatGPT API Key (sk-...)!');
  const mdl = modelName || 'gpt-image-1';
  let size = aspectRatio === '16:9' ? '1536x1024' : (aspectRatio === '1:1' ? '1024x1024' : '1024x1536');
  if (mdl === 'dall-e-3') size = aspectRatio === '16:9' ? '1792x1024' : (aspectRatio === '1:1' ? '1024x1024' : '1024x1792');
  const body = { model: mdl, prompt, n: 1, size };
  if (mdl === 'dall-e-3') body.response_format = 'b64_json';
  const res = await fetch(oaiHost + '/v1/images/generations', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + openaiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) throw new Error('ChatGPT Error: ' + ((data.error && data.error.message) || JSON.stringify(data)));
  const item = data.data[0];
  return item.b64_json ? 'data:image/png;base64,' + item.b64_json : item.url;
}

async function callReplicate(model, input, apiKey, job) {
  const res = await fetch(repHost + '/v1/models/' + model + '/predictions', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ input })
  });
  let pred = await res.json();
  if (!res.ok) throw new Error('Replicate (' + res.status + '): ' + (pred.detail || pred.title || JSON.stringify(pred)));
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
  const stop = new Set(['The','This','That','When','Where','While','After','Before','In','On','At','To','From','With','By','For','Of','And','But','Or','As','He','She','It','They','We','You','His','Her','Action','Paris','Boma','Kwa','Lakini','Hapo','Siku','Muda','Watu','Vijana','Nchi']);
  const matches = story.match(/\b[A-Z][a-zA-Z]{2,}\b/g) || [];
  const freq = {};
  matches.forEach(w => { if (!stop.has(w)) freq[w] = (freq[w] || 0) + 1; });
  const roles = [
    { key: /mafia|crime lord|mzee|boss|villain/i, name: 'Mafia Boss', visual: 'Wealthy crime boss in dark suit inside surveillance room' },
    { key: /police|polisi|tactical|officer|askari/i, name: 'Tactical Police', visual: 'Armed tactical police unit on city rooftop at night' },
    { key: /woman|girl|msichana|lady/i, name: 'Lead Woman', visual: 'Striking young woman in cinematic streetwear' }
  ];
  const characters = [];
  Object.keys(freq).sort((a, b) => freq[b] - freq[a]).slice(0, 3).forEach(name => {
    characters.push({ name, visual: 'Cinematic portrait of ' + name + ', 8k film still: ' + story.slice(0, 130) });
  });
  roles.forEach(rk => {
    if (characters.length < 4 && rk.key.test(story) && !characters.some(c => c.name.toLowerCase() === rk.name.toLowerCase())) {
      characters.push({ name: rk.name, visual: rk.visual });
    }
  });
  if (!characters.length) characters.push({ name: 'Main Hero', visual: 'Cinematic hero portrait: ' + story.slice(0, 140) });
  const sents = story.split(/[.!?]+/).map(s => s.trim()).filter(s => s.length > 8);
  const cams = ['handheld tracking shot', 'wide cinematic shot', 'low angle hero shot', 'FPV action sweep', 'close-up shot'];
  const episodes = [];
  for (let i = 0; i < count; i++) {
    let chunk = sents.length >= count
      ? sents.slice(Math.floor((i * sents.length) / count), Math.max(Math.floor((i * sents.length) / count) + 1, Math.floor(((i + 1) * sents.length) / count))).join('. ')
      : (['Opening scene: ', 'Confrontation: ', 'High-stakes stunt: ', 'Turning point: '][i % 4]) + (sents[i % Math.max(1, sents.length)] || story);
    const found = characters.find(c => new RegExp('\\b' + c.name + '\\b', 'i').test(chunk)) || characters[0];
    episodes.push({ character: found.name, scene: chunk + '. Live-action cinema, ' + cams[i % cams.length] + ', realistic sound, 24fps.' });
  }
  return { characters, episodes };
}

app.post('/api/analyze-story', (req, res) => res.json(localAnalyzeStory(req.body.story || '', req.body.episodeCount || 3)));
app.post('/api/generate-image', async (req, res) => {
  try { res.json({ url: await callOpenAIImage(req.body.prompt, req.body.aspectRatio, req.body.openaiKey, req.body.model) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/start-job', async (req, res) => {
  const jobId = 'job_' + Date.now();
  const { mode, model, prompt, idea, count, aspectRatio, resolution, duration, enableAudio, imageBase64, autoImage, characterSheet, plannedEpisodes, camMove, lensLight, apiKey, openaiKey, singleUsd } = req.body;
  jobs[jobId] = { id: jobId, status: 'running', progress: 5, stepText: 'Initializing...', videos: [], autoImgUrl: null, error: null, cancelled: false };
  res.json({ jobId });

  (async () => {
    const job = jobs[jobId];
    try {
      const sheet = Array.isArray(characterSheet) ? characterSheet : [];
      let fallbackImg = imageBase64 || (sheet.find(c => c.img) || {}).img || null;
      if (!fallbackImg && autoImage) {
        job.stepText = 'ChatGPT creating Ref Image...'; job.progress = 12;
        fallbackImg = await callOpenAIImage('Cinematic 8k movie still: ' + (idea || prompt), aspectRatio, openaiKey, 'gpt-image-1');
        job.autoImgUrl = fallbackImg;
      }
      const buildInput = (txt, img) => {
        let p = txt + (camMove ? ', camera: ' + camMove : '') + (lensLight ? ', lens: ' + lensLight : '') + (enableAudio ? ', realistic sound effects' : '');
        let d = parseInt(duration) || 5;
        if (model.includes('veo')) d = d <= 4 ? 4 : (d <= 6 ? 6 : 8);
        else if (model.includes('kling') || model.includes('seedance')) d = d <= 5 ? 5 : 10;
        const inp = { prompt: p, aspect_ratio: aspectRatio, duration: d };
        if (resolution && !model.includes('minimax')) inp.resolution = resolution;
        if (model.includes('seedance') || model.includes('kling') || model.includes('veo')) inp.generate_audio = !!enableAudio;
        if (img) {
          if (model.includes('minimax')) inp.first_frame_image = img;
          else if (model.includes('seedance') || model.includes('veo')) inp.image = img;
          else inp.start_image = img;
        }
        return inp;
      };
      if (mode === 'manual') {
        job.stepText = 'Rendering shot...'; job.progress = 30;
        const url = await callReplicate(model, buildInput(prompt, fallbackImg), apiKey, job);
        job.videos.push({ title: 'Generated Shot', desc: prompt, url, cost: singleUsd });
      } else {
        const num = parseInt(count) || 3;
        const scenes = (Array.isArray(plannedEpisodes) && plannedEpisodes.length) ? plannedEpisodes.slice(0, num) : localAnalyzeStory(idea, num).episodes;
        for (let i = 0; i < scenes.length; i++) {
          if (job.cancelled) break;
          const it = typeof scenes[i] === 'string' ? { character: '', scene: scenes[i] } : scenes[i];
          const mc = sheet.find(c => c.img && it.character && c.name.toLowerCase().includes(it.character.toLowerCase()));
          const tag = it.character ? ' [' + it.character + ']' : '';
          job.stepText = 'Rendering Ep ' + (i + 1) + '/' + scenes.length + tag + '...';
          job.progress = Math.round(25 + ((i / scenes.length) * 72));
          const url = await callReplicate(model, buildInput(it.scene, mc ? mc.img : fallbackImg), apiKey, job);
          job.videos.push({ title: 'Episode ' + (i + 1) + '/' + scenes.length + tag, desc: it.scene, url, cost: singleUsd });
        }
      }
      job.progress = 100; job.status = 'completed'; job.stepText = 'Completed!';
    } catch (e) { job.status = 'failed'; job.error = e.message; job.stepText = 'Failed'; }
  })();
});

app.get('/api/job/:id', (req, res) => jobs[req.params.id] ? res.json(jobs[req.params.id]) : res.status(404).json({ error: 'Expired' }));
app.post('/api/job/:id/cancel', (req, res) => { if (jobs[req.params.id]) jobs[req.params.id].cancelled = true; res.json({ ok: true }); });

const HTML_PAGE = fs.readFileSync(__filename, 'utf8').split('/*__HTML_START__*/')[1];
app.get('/', (req, res) => res.send(HTML_PAGE));
app.listen(3000, () => console.log('IZE Cinema Live on 3000'));

/*__HTML_START__*/
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>IZE Cinema</title>
<style>
  :root{--bg:#07090e;--card:#111622;--border:rgba(255,255,255,0.1);--accent:#8b5cf6;--text:#f8fafc;--muted:#94a3b8}
  *{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Inter",sans-serif}
  body{background:radial-gradient(circle at top right,#1e1b4b,#07090e 45%);color:var(--text);margin:0;padding:14px;padding-bottom:80px}
  .header{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px}
  .brand{display:flex;align-items:center;gap:9px;font-weight:800;font-size:1.1rem}
  .brand-icon{width:34px;height:34px;border-radius:10px;background:linear-gradient(135deg,#8b5cf6,#06b6d4);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:0.82rem}
  .pill-btn{background:rgba(255,255,255,0.07);border:1px solid var(--border);color:#fff;padding:6px 10px;border-radius:20px;font-size:0.76rem;font-weight:600;cursor:pointer}
  .prompt-box{background:#101522;border:1px solid rgba(139,92,246,0.4);border-radius:18px;padding:13px;margin-bottom:14px}
  .tabs{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;background:rgba(0,0,0,0.45);padding:4px;border-radius:12px;margin-bottom:12px}
  .tab{background:transparent;border:none;color:var(--muted);padding:7px 2px;border-radius:8px;font-size:0.74rem;font-weight:700;cursor:pointer}
  .tab.active{background:var(--accent);color:#fff}
  .tab.pro-active{background:linear-gradient(135deg,#f59e0b,#ef4444);color:#fff}
  .tab.gpt-active{background:linear-gradient(135deg,#10b981,#059669);color:#fff}
  textarea.main-in{width:100%;background:transparent;border:none;color:#fff;font-size:0.94rem;min-height:85px;resize:none;outline:none;margin-bottom:8px}
  .sheet-btn{width:100%;background:linear-gradient(135deg,rgba(6,182,212,0.22),rgba(139,92,246,0.22));border:1px solid rgba(6,182,212,0.65);color:#67e8f9;padding:9px 12px;border-radius:11px;font-size:0.8rem;font-weight:800;cursor:pointer;margin-bottom:10px}
  .sheet-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-bottom:12px}
  .char-card{background:rgba(255,255,255,0.05);border:1px solid rgba(6,182,212,0.35);border-radius:12px;padding:9px;display:flex;flex-direction:column;gap:6px}
  .char-head{display:flex;justify-content:space-between;font-size:0.78rem;font-weight:800}
  .char-preview{width:100%;height:90px;border-radius:8px;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;color:#64748b;font-size:0.72rem;overflow:hidden}
  .char-actions{display:grid;grid-template-columns:1fr 1fr;gap:5px}
  .mini-btn{background:rgba(255,255,255,0.08);border:1px solid var(--border);color:#fff;padding:6px 4px;border-radius:7px;font-size:0.68rem;font-weight:700;text-align:center;cursor:pointer}
  .plan-box{background:rgba(139,92,246,0.08);border:1px solid rgba(139,92,246,0.35);border-radius:12px;padding:10px;margin-bottom:12px;display:none}
  .ep-row-card{background:rgba(0,0,0,0.45);border:1px solid var(--border);border-radius:10px;padding:9px;margin-bottom:7px;display:flex;justify-content:space-between;align-items:center;gap:8px}
  .ep-summary{flex:1;min-width:0}
  .ep-summary-title{font-size:0.75rem;font-weight:800;color:#38bdf8;margin-bottom:3px}
  .ep-summary-snippet{font-size:0.74rem;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .prev-btn{background:rgba(139,92,246,0.28);border:1px solid #8b5cf6;color:#e9d5ff;padding:6px 10px;border-radius:8px;font-size:0.72rem;font-weight:700;cursor:pointer;flex-shrink:0}
  .modal-overlay{position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:999;display:none;align-items:center;justify-content:center;padding:16px}
  .modal-card{background:#111622;border:1px solid rgba(139,92,246,0.5);border-radius:18px;width:100%;max-width:460px;padding:16px}
  .modal-textarea{width:100%;background:rgba(0,0,0,0.5);border:1px solid var(--border);border-radius:10px;color:#fff;font-size:0.92rem;line-height:1.5;padding:11px;min-height:165px;outline:none;margin:10px 0}
  .chip-grid{display:flex;flex-wrap:wrap;gap:6px;padding-top:10px;border-top:1px solid var(--border);margin-bottom:11px}
  .chip{background:rgba(255,255,255,0.06);border:1px solid var(--border);border-radius:9px;padding:6px 8px;display:inline-flex;align-items:center;gap:4px;font-size:0.74rem}
  .chip select{background:transparent;border:none;color:#fff;font-size:0.74rem;font-weight:600;outline:none;max-width:185px}
  .chip select option{background:#0f172a}
  .pro-panel{background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.35);border-radius:12px;padding:10px;margin-bottom:11px;display:block}
  .pro-row{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;font-size:0.78rem}
  .pro-input{background:rgba(0,0,0,0.5);border:1px solid rgba(245,158,11,0.4);color:#fcd34d;padding:6px 8px;border-radius:8px;font-weight:700}
  .cost-strip{background:rgba(16,185,129,0.1);border:1px solid rgba(16,185,129,0.3);border-radius:10px;padding:9px 11px;font-size:0.77rem;color:#6ee7b7;margin-bottom:11px;line-height:1.45}
  .gen-btn{width:100%;background:linear-gradient(135deg,#8b5cf6,#6366f1);color:#fff;border:none;padding:12px;border-radius:12px;font-size:0.92rem;font-weight:700;cursor:pointer}
  .gen-btn:disabled,.gpt-btn:disabled{opacity:0.5}
  .gpt-btn{width:100%;background:linear-gradient(135deg,#10b981,#059669);color:#fff;border:none;padding:12px;border-radius:12px;font-size:0.92rem;font-weight:700;cursor:pointer}
  .alert{background:rgba(239,68,68,0.15);border:1px solid rgba(239,68,68,0.5);color:#fca5a5;border-radius:12px;padding:10px;margin-bottom:12px;font-size:0.8rem;display:none;justify-content:space-between}
  .toast{background:rgba(16,185,129,0.2);border:1px solid #10b981;color:#a7f3d0;border-radius:12px;padding:10px;margin-bottom:12px;font-size:0.8rem;display:none;text-align:center;font-weight:700}
  .progress-card{background:var(--card);border:1px solid rgba(139,92,246,0.4);border-radius:14px;padding:12px;margin-bottom:12px;display:none}
  .bar-track{width:100%;height:9px;background:rgba(255,255,255,0.08);border-radius:99px;overflow:hidden;margin:7px 0}
  .bar-fill{height:100%;width:0%;background:linear-gradient(90deg,#8b5cf6,#10b981);transition:width 0.4s}
  .media-card{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:11px;margin-bottom:11px}
  video,img.out-img{width:100%;border-radius:9px;background:#000;display:block}
  .act-btn{display:block;text-align:center;background:rgba(255,255,255,0.09);color:#fff;padding:9px;border-radius:9px;text-decoration:none;font-size:0.82rem;font-weight:600;margin-top:8px;border:none;width:100%;cursor:pointer}
  .api-row{background:rgba(0,0,0,0.4);border:1px solid var(--border);border-radius:11px;padding:9px;margin-bottom:8px;display:flex;align-items:center;gap:9px}
  .api-logo{width:32px;height:32px;border-radius:8px;display:flex;align-items:center;justify-content:center;flex-shrink:0;font-weight:900;font-size:0.85rem}
  .rep-logo{background:#fff;color:#000}
  .gpt-logo{background:#10a37f;color:#fff}
  input.token-in{width:100%;background:transparent;border:none;color:#fff;font-size:0.82rem;outline:none}
  .saved-badge{flex:1;font-size:0.78rem;color:#a7f3d0;font-weight:700;display:none;align-items:center;justify-content:space-between}
  .flow-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
  .flow-card{background:#111622;border:1px solid rgba(255,255,255,0.12);border-radius:14px;overflow:hidden;display:flex;flex-direction:column}
  .flow-media{width:100%;aspect-ratio:9/14;background:#000;object-fit:cover;display:block}
  .flow-body{padding:9px;display:flex;flex-direction:column;gap:5px;flex:1}
  .flow-tag{font-size:0.7rem;font-weight:800;color:#38bdf8;display:flex;justify-content:space-between}
  .flow-prompt{font-size:0.71rem;color:#cbd5e1;line-height:1.35;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;background:rgba(0,0,0,0.35);padding:5px 7px;border-radius:7px}
  .flow-actions{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:auto}
  .flow-btn{background:rgba(255,255,255,0.08);border:1px solid var(--border);color:#fff;padding:5px;border-radius:7px;font-size:0.68rem;font-weight:700;text-align:center;text-decoration:none;cursor:pointer}
</style>
</head>
<body>
<div class="header">
  <div class="brand"><div class="brand-icon">IZE</div><span>IZE Cinema</span></div>
  <div style="display:flex;gap:6px;">
    <button class="pill-btn" onclick="toggleEl('apiDrawer')">Rep: <span id="walletShort">$0.00</span></button>
    <button class="pill-btn" onclick="toggleHistory()">History</button>
  </div>
</div>
<div id="alertBox" class="alert"><span id="alertText"></span><b onclick="this.parentElement.style.display='none'" style="cursor:pointer;">✕</b></div>
<div id="toastBox" class="toast"></div>

<div id="apiDrawer" class="media-card" style="display:none;">
  <div class="api-row">
    <div class="api-logo rep-logo">R</div>
    <input type="text" id="apiKey" class="token-in" placeholder="Paste Replicate Key (r8_...)">
    <div id="repSavedBadge" class="saved-badge">
      <span>Replicate Connected</span>
      <button type="button" onclick="editKey('rep')" style="background:#334155;color:#fff;border:none;padding:4px 8px;border-radius:6px;font-size:0.7rem;">Edit</button>
    </div>
  </div>
  <div class="api-row">
    <div class="api-logo gpt-logo">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M22.28 9.82a5.98 5.98 0 0 0-.51-4.91 6.05 6.05 0 0 0-6.51-2.9A6.06 6.06 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.07z"/></svg>
    </div>
    <input type="text" id="openaiKey" class="token-in" placeholder="Paste ChatGPT OpenAI Key (sk-...)">
    <div id="oaiSavedBadge" class="saved-badge">
      <span>ChatGPT Connected</span>
      <button type="button" onclick="editKey('oai')" style="background:#334155;color:#fff;border:none;padding:4px 8px;border-radius:6px;font-size:0.7rem;">Edit</button>
    </div>
  </div>
  <button id="btnSaveKeys" onclick="saveKey()" style="width:100%;background:#10b981;color:#fff;border:none;border-radius:9px;padding:9px;font-weight:700;margin-bottom:9px;cursor:pointer;">Save API Keys</button>
  <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.76rem;color:var(--muted);border-top:1px solid var(--border);padding-top:8px;">
    <span>Replicate Bal: <b id="walletDisplay" style="color:#34d399;">$0.00</b></span>
    <div>
      <a href="https://replicate.com" target="_blank" style="color:#fbbf24;margin-right:8px;font-weight:700;">Check Rep Bal</a>
      <button onclick="setBudget()" style="background:#334155;color:#fff;border:none;padding:4px 8px;border-radius:6px;cursor:pointer;">Sync $</button>
    </div>
  </div>
</div>

<div id="epModal" class="modal-overlay">
  <div class="modal-card">
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <strong id="modalTitle" style="color:#c4b5fd;">Episode Preview</strong>
      <button type="button" onclick="closeEpModal()" style="background:none;border:none;color:#94a3b8;font-size:1.1rem;font-weight:800;">✕</button>
    </div>
    <div style="margin-top:10px;display:flex;justify-content:space-between;align-items:center;font-size:0.8rem;color:var(--muted);">
      <span>Lead Character:</span>
      <select id="modalCharSelect" style="background:#1e293b;color:#fff;border:1px solid var(--border);padding:5px 9px;border-radius:8px;font-weight:700;"></select>
    </div>
    <textarea id="modalTextarea" class="modal-textarea"></textarea>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
      <button type="button" onclick="closeEpModal()" style="background:rgba(255,255,255,0.08);color:#fff;border:none;padding:10px;border-radius:10px;font-weight:700;">Cancel</button>
      <button type="button" onclick="saveEpModal()" style="background:#10b981;color:#fff;border:none;padding:10px;border-radius:10px;font-weight:700;">Save Episode</button>
    </div>
  </div>
</div>

<div id="studioView">
  <div class="prompt-box">
    <div class="tabs">
      <button class="tab pro-active" id="tPro" onclick="setMode('pro')">PRO Movie</button>
      <button class="tab" id="tAuto" onclick="setMode('auto')">Episode</button>
      <button class="tab" id="tSingle" onclick="setMode('manual')">Single</button>
      <button class="tab" id="tImg" onclick="setMode('image')">ChatGPT Img</button>
    </div>
    <div style="display:flex;gap:8px;">
      <textarea id="mainPrompt" class="main-in" placeholder="Write your story or ChatGPT image prompt here..."></textarea>
      <img id="imgThumb" style="width:52px;height:52px;border-radius:9px;object-fit:cover;display:none;" onclick="clearImg()">
    </div>
    <div id="sheetSection">
      <button type="button" id="btnSheet" class="sheet-btn" onclick="analyzeStoryPlan()">Read Story &amp; Open Sheet — FREE (<span id="sheetCount">0</span>)</button>
      <div id="sheetGrid" class="sheet-grid"></div>
      <div id="planBox" class="plan-box">
        <div style="font-size:0.78rem;font-weight:800;color:#c4b5fd;margin-bottom:8px;display:flex;justify-content:space-between;">
          <span>Story Plan (Tap Preview / Edit)</span>
          <span onclick="plannedEpisodes=[];document.getElementById('planBox').style.display='none';" style="color:#f87171;cursor:pointer;">Clear</span>
        </div>
        <div id="planList"></div>
      </div>
    </div>
    <div id="proPanel" class="pro-panel">
      <div class="pro-row">
        <span>Movie Episodes:</span>
        <select id="movieLen" class="pro-input" style="width:185px;" onchange="userEditedBudget=false;calcCost()">
          <option value="3" selected>3 Episodes</option>
          <option value="6">6 Episodes (30s)</option>
          <option value="12">12 Episodes (1 Min)</option>
          <option value="24">24 Episodes (2 Mins)</option>
        </select>
      </div>
      <div class="pro-row" style="margin-bottom:0;">
        <span>My Budget (\$ USD):</span>
        <div style="display:flex;gap:5px;">
          <input type="number" id="userBudget" class="pro-input" style="width:85px;" value="1.00" step="0.1" min="0.1" oninput="userEditedBudget=true;calcCost()">
          <button type="button" onclick="userEditedBudget=false;calcCost()" style="background:#f59e0b;color:#000;border:none;border-radius:7px;padding:6px 8px;font-size:0.72rem;font-weight:800;">Auto</button>
        </div>
      </div>
    </div>
    <div id="videoChips" class="chip-grid">
      <div class="chip"><select id="modelSelect" onchange="onModelChange()">
        <option value="kwaivgi/kling-v3" data-rate="0.12">Kling 3.0 (\$0.12/s)</option>
        <option value="google/veo-3.1" data-rate="0.15">Veo 3.1 (\$0.15/s)</option>
        <option value="kwaivgi/kling-v2.6" data-rate="0.10">Kling 2.6 (\$0.10/s)</option>
        <option value="bytedance/seedance-2.0" data-rate="0.08">Seedance 2 (\$0.08/s)</option>
        <option value="minimax/video-01" data-rate="0.06">MiniMax 01 (\$0.06/s)</option>
        <option value="wan-video/wan-2.1-t2v-720p" data-rate="0.04">Wan 2.1 (\$0.04/s)</option>
      </select></div>
      <div class="chip"><select id="aspectRatio"><option value="9:16">9:16 Vertical</option><option value="16:9">16:9 Cinema</option><option value="1:1">1:1 Square</option></select></div>
      <div class="chip"><select id="resolution" onchange="calcCost()"><option value="720p" selected>720p HD</option><option value="1080p">1080p FHD</option></select></div>
      <div class="chip"><select id="duration" onchange="calcCost()"><option value="4">4s (Veo)</option><option value="5" selected>5s</option><option value="6">6s (Veo)</option><option value="8">8s (Veo)</option><option value="10">10s</option></select></div>
      <div class="chip" id="sceneChip" style="display:none;"><select id="sceneCount" onchange="calcCost()"><option value="2">2 Episodes</option><option value="3" selected>3 Episodes</option><option value="4">4 Episodes</option><option value="5">5 Episodes</option></select></div>
      <div class="chip"><select id="camMove"><option value="">Auto Cam</option><option value="fpv drone dive">FPV Drone</option><option value="360 orbit camera">360 Orbit</option><option value="bullet time frozen sweep">Bullet Time</option><option value="smooth dolly in">Dolly In</option><option value="handheld tracking shot">Handheld Track</option><option value="low angle hero shot">Low Angle</option></select></div>
      <div class="chip"><select id="lensLight"><option value="">Auto Lens</option><option value="35mm anamorphic cinema lens">35mm Anamorphic</option><option value="IMAX 70mm film lens">IMAX 70mm</option><option value="85mm portrait bokeh lens">85mm Portrait</option></select></div>
      <div class="chip" id="autoImgChip" onclick="toggleAutoImg()" style="cursor:pointer;border-color:#10b981;color:#6ee7b7;">ChatGPT Auto-Img: ON</div>
      <label class="chip" style="cursor:pointer;"><span id="imgLbl">+ Ref Img</span><input type="file" accept="image/*" style="display:none;" onchange="loadImg(event)"></label>
      <div class="chip" id="audioChip" onclick="toggleAudio()" style="cursor:pointer;border-color:#10b981;color:#6ee7b7;">Audio: ON</div>
    </div>
    <div id="imageChips" class="chip-grid" style="display:none;">
      <div class="chip"><select id="imgModel" onchange="calcCost()"><option value="gpt-image-1" data-icost="0.04">ChatGPT GPT-Image-1 (\$0.04)</option><option value="dall-e-3" data-icost="0.04">ChatGPT DALL-E 3 HD (\$0.04)</option></select></div>
      <div class="chip"><select id="imgAspect"><option value="9:16">9:16 Portrait</option><option value="16:9">16:9 Landscape</option><option value="1:1">1:1 Square</option></select></div>
    </div>
    <div id="costStrip" class="cost-strip"></div>
    <button id="btnGen" class="gen-btn" onclick="startGen()">Generate PRO Movie Episodes</button>
  </div>
  <div id="progCard" class="progress-card">
    <div style="display:flex;justify-content:space-between;font-size:0.82rem;font-weight:700;"><span id="progStep">Starting...</span><span id="progPct" style="color:#34d399;">0%</span></div>
    <div class="bar-track"><div id="barFill" class="bar-fill"></div></div>
    <div style="display:flex;justify-content:space-between;font-size:0.74rem;color:var(--muted);"><span id="timerTxt">00:00</span><span onclick="cancelJob()" style="color:#f87171;cursor:pointer;font-weight:700;">Cancel</span></div>
  </div>
  <div id="resultsArea"></div>
</div>
<div id="historyView" style="display:none;"></div>
<script>
const TZS = 2650;
let mode = 'pro', audioOn = true, autoImgOn = true, refImg = null, jobId = null, pollT = null, clkT = null, t0 = 0, allowedProScenes = 3, userEditedBudget = false, characterSheet = [], plannedEpisodes = [], editingEpIndex = -1;
window.onload = function() {
  refreshKeyUI();
  const k = localStorage.getItem('rep_api_key'), ok = localStorage.getItem('oai_api_key');
  if (!k || !ok) document.getElementById('apiDrawer').style.display = 'block';
  updateWallet(); calcCost();
};
function refreshKeyUI() {
  const k = localStorage.getItem('rep_api_key'), ok = localStorage.getItem('oai_api_key');
  const kIn = document.getElementById('apiKey'), kBadge = document.getElementById('repSavedBadge');
  const oIn = document.getElementById('openaiKey'), oBadge = document.getElementById('oaiSavedBadge');
  if (k) { kIn.value = k; kIn.style.display = 'none'; kBadge.style.display = 'flex'; } else { kIn.style.display = 'block'; kBadge.style.display = 'none'; }
  if (ok) { oIn.value = ok; oIn.style.display = 'none'; oBadge.style.display = 'flex'; } else { oIn.style.display = 'block'; oBadge.style.display = 'none'; }
}
function editKey(which) {
  if (which === 'rep') { document.getElementById('apiKey').value = ''; document.getElementById('apiKey').style.display = 'block'; document.getElementById('repSavedBadge').style.display = 'none'; }
  else { document.getElementById('openaiKey').value = ''; document.getElementById('openaiKey').style.display = 'block'; document.getElementById('oaiSavedBadge').style.display = 'none'; }
}
function showErr(m) { document.getElementById('alertText').innerText = m; document.getElementById('alertBox').style.display = 'flex'; }
function showToast(m) { const t = document.getElementById('toastBox'); t.innerText = m; t.style.display = 'block'; setTimeout(function() { t.style.display = 'none'; }, 3500); }
function toggleEl(id) { const e = document.getElementById(id); e.style.display = e.style.display === 'none' ? 'block' : 'none'; }
function toggleHistory() {
  const h = document.getElementById('historyView'), s = document.getElementById('studioView'), show = h.style.display === 'none';
  h.style.display = show ? 'block' : 'none'; s.style.display = show ? 'none' : 'block';
  if (show) renderHist();
}
function setMode(m) {
  mode = m;
  ['tPro','tAuto','tSingle','tImg'].forEach(function(id) { document.getElementById(id).className = 'tab'; });
  document.getElementById(m === 'pro' ? 'tPro' : m === 'auto' ? 'tAuto' : m === 'manual' ? 'tSingle' : 'tImg').className = m === 'pro' ? 'tab pro-active' : (m === 'image' ? 'tab gpt-active' : 'tab active');
  document.getElementById('proPanel').style.display = m === 'pro' ? 'block' : 'none';
  document.getElementById('sheetSection').style.display = (m === 'pro' || m === 'auto') ? 'block' : 'none';
  document.getElementById('videoChips').style.display = m === 'image' ? 'none' : 'flex';
  document.getElementById('imageChips').style.display = m === 'image' ? 'flex' : 'none';
  document.getElementById('sceneChip').style.display = m === 'auto' ? 'inline-flex' : 'none';
  const btn = document.getElementById('btnGen');
  btn.className = m === 'image' ? 'gpt-btn' : 'gen-btn';
  btn.innerText = m === 'image' ? 'Generate Image via ChatGPT API' : (m === 'pro' ? 'Generate PRO Movie Episodes' : 'Generate Video');
  calcCost();
}
async function analyzeStoryPlan() {
  document.getElementById('alertBox').style.display = 'none';
  const story = document.getElementById('mainPrompt').value.trim();
  if (!story) return showErr('Write your story first so the app can read it!');
  const epCount = mode === 'pro' ? allowedProScenes : document.getElementById('sceneCount').value;
  const btn = document.getElementById('btnSheet'); btn.disabled = true; btn.innerText = 'Reading Story (FREE)...';
  try {
    const r = await fetch('/api/analyze-story', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ story: story, episodeCount: epCount }) });
    const d = await r.json();
    characterSheet = (d.characters || []).map(function(c) { return { name: c.name, visual: c.visual, img: null }; });
    plannedEpisodes = (d.episodes || []).map(function(ep) { return { character: ep.character || '', scene: ep.scene || '' }; });
    renderSheet(); renderPlan();
  } catch (e) { showErr(e.message); }
  btn.disabled = false;
  btn.innerHTML = 'Read Story &amp; Open Sheet — FREE (<span id="sheetCount">' + characterSheet.length + '</span>)';
}
function renderPlan() {
  const box = document.getElementById('planBox'), list = document.getElementById('planList');
  if (!plannedEpisodes.length) { box.style.display = 'none'; return; }
  box.style.display = 'block'; list.innerHTML = '';
  plannedEpisodes.forEach(function(ep, idx) {
    const row = document.createElement('div'); row.className = 'ep-row-card';
    const sum = document.createElement('div'); sum.className = 'ep-summary';
    sum.innerHTML = '<div class="ep-summary-title">Episode ' + (idx + 1) + ' • Lead: ' + (ep.character || 'Auto') + '</div><div class="ep-summary-snippet">' + ep.scene + '</div>';
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'prev-btn'; btn.innerText = 'Preview / Edit';
    btn.onclick = function() { openEpModal(idx); };
    row.appendChild(sum); row.appendChild(btn); list.appendChild(row);
  });
}
function openEpModal(idx) {
  editingEpIndex = idx;
  const ep = plannedEpisodes[idx];
  document.getElementById('modalTitle').innerText = 'Episode ' + (idx + 1) + ' — Preview & Edit';
  document.getElementById('modalTextarea').value = ep.scene;
  const sel = document.getElementById('modalCharSelect'); sel.innerHTML = '';
  characterSheet.forEach(function(c) {
    const opt = document.createElement('option'); opt.value = c.name; opt.text = c.name;
    if (ep.character === c.name) opt.selected = true;
    sel.appendChild(opt);
  });
  document.getElementById('epModal').style.display = 'flex';
}
function closeEpModal() { document.getElementById('epModal').style.display = 'none'; editingEpIndex = -1; }
function saveEpModal() {
  if (editingEpIndex >= 0 && plannedEpisodes[editingEpIndex]) {
    plannedEpisodes[editingEpIndex].scene = document.getElementById('modalTextarea').value.trim();
    plannedEpisodes[editingEpIndex].character = document.getElementById('modalCharSelect').value;
    renderPlan();
  }
  closeEpModal();
}
function renderSheet() {
  const grid = document.getElementById('sheetGrid'); grid.innerHTML = '';
  characterSheet.forEach(function(c, idx) {
    const card = document.createElement('div'); card.className = 'char-card';
    const head = document.createElement('div'); head.className = 'char-head';
    head.innerHTML = '<span>' + (idx + 1) + '. ' + c.name + '</span>' + (c.img ? '<span style="color:#34d399;">Ready</span>' : '');
    const prev = document.createElement('div'); prev.className = 'char-preview';
    if (c.img) { const im = document.createElement('img'); im.src = c.img; im.style.cssText = 'width:100%;height:100%;object-fit:cover;'; prev.appendChild(im); }
    else prev.innerText = 'Single Portrait';
    const acts = document.createElement('div'); acts.className = 'char-actions';
    const upLbl = document.createElement('label'); upLbl.className = 'mini-btn'; upLbl.innerText = 'Upload (Free)';
    const upIn = document.createElement('input'); upIn.type = 'file'; upIn.accept = 'image/*'; upIn.style.display = 'none';
    upIn.onchange = function(ev) { uploadCharImg(idx, ev); };
    upLbl.appendChild(upIn);
    const aiBtn = document.createElement('button'); aiBtn.type = 'button'; aiBtn.className = 'mini-btn';
    aiBtn.style.cssText = 'background:rgba(16,185,129,0.25);border-color:#10b981;color:#a7f3d0;'; aiBtn.innerText = 'ChatGPT Img';
    aiBtn.onclick = function() { generateCharImg(idx, aiBtn); };
    acts.appendChild(upLbl); acts.appendChild(aiBtn); card.appendChild(head); card.appendChild(prev); card.appendChild(acts); grid.appendChild(card);
  });
  calcCost();
}
function uploadCharImg(idx, e) {
  const f = e.target.files[0]; if (!f) return;
  const r = new FileReader();
  r.onload = function(ev) {
    const im = new Image();
    im.onload = function() {
      const c = document.createElement('canvas'); let w = im.width, h = im.height, max = 1280;
      if (w > max || h > max) { if (w > h) { h = Math.round(h*max/w); w = max; } else { w = Math.round(w*max/h); h = max; } }
      c.width = w; c.height = h; c.getContext('2d').drawImage(im, 0, 0, w, h);
      const dataUrl = c.toDataURL('image/jpeg', 0.92);
      characterSheet[idx].img = dataUrl;
      saveHist(characterSheet[idx].name + ' Portrait', dataUrl, 'image', characterSheet[idx].visual);
      renderSheet();
    };
    im.src = ev.target.result;
  };
  r.readAsDataURL(f);
}
async function generateCharImg(idx, btn) {
  const openaiKey = localStorage.getItem('oai_api_key') || document.getElementById('openaiKey').value.trim();
  if (!openaiKey) { document.getElementById('apiDrawer').style.display = 'block'; return showErr('Weka kwanza ChatGPT API Key (sk-...)!'); }
  btn.disabled = true; btn.innerText = 'ChatGPT...';
  try {
    const prompt = 'Ultra-realistic 8k movie character portrait of ' + characterSheet[idx].name + ': ' + characterSheet[idx].visual + ', cinematic lighting, 35mm lens';
    const r = await fetch('/api/generate-image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'gpt-image-1', prompt: prompt, aspectRatio: document.getElementById('aspectRatio').value, openaiKey: openaiKey }) });
    const d = await r.json(); if (!r.ok) throw new Error(d.error);
    characterSheet[idx].img = d.url;
    saveHist(characterSheet[idx].name + ' (ChatGPT)', d.url, 'image', prompt);
    renderSheet();
  } catch (e) { showErr(e.message); btn.disabled = false; btn.innerText = 'ChatGPT Img'; }
}
function onModelChange() {
  if (document.getElementById('modelSelect').value.includes('veo')) {
    const d = document.getElementById('duration'); if (d.value === '5') d.value = '6'; if (d.value === '10') d.value = '8';
  }
  calcCost();
}
function toggleAutoImg() {
  autoImgOn = !autoImgOn; const c = document.getElementById('autoImgChip');
  c.innerText = autoImgOn ? 'ChatGPT Auto-Img: ON' : 'ChatGPT Auto-Img: OFF';
  c.style.borderColor = autoImgOn ? '#10b981' : 'rgba(255,255,255,0.1)'; c.style.color = autoImgOn ? '#6ee7b7' : '#94a3b8'; calcCost();
}
function toggleAudio() {
  audioOn = !audioOn; const c = document.getElementById('audioChip');
  c.innerText = audioOn ? 'Audio: ON' : 'Audio: OFF';
  c.style.borderColor = audioOn ? '#10b981' : 'rgba(255,255,255,0.1)'; c.style.color = audioOn ? '#6ee7b7' : '#94a3b8';
}
function saveKey() {
  const k = document.getElementById('apiKey').value.trim(), ok = document.getElementById('openaiKey').value.trim();
  if (k) localStorage.setItem('rep_api_key', k);
  if (ok) localStorage.setItem('oai_api_key', ok);
  if (!k && !ok) return showErr('Enter at least one API key!');
  refreshKeyUI();
  document.getElementById('apiDrawer').style.display = 'none';
  showToast('API Keys Saved!');
}
function setBudget() {
  const v = prompt('Enter your current Replicate USD balance (e.g. 1.05):');
  if (v && !isNaN(parseFloat(v))) { localStorage.setItem('rep_wallet_usd', parseFloat(v).toFixed(2)); updateWallet(); }
}
function updateWallet() {
  const b = parseFloat(localStorage.getItem('rep_wallet_usd') || '0');
  document.getElementById('walletShort').innerText = '$' + b.toFixed(2);
  document.getElementById('walletDisplay').innerText = '$' + b.toFixed(2) + ' (TZS ' + Math.round(b * TZS).toLocaleString() + ')';
}
function calcCost() {
  const strip = document.getElementById('costStrip');
  if (mode === 'image') {
    const s = document.getElementById('imgModel'), c = parseFloat(s.options[s.selectedIndex].getAttribute('data-icost'));
    strip.innerHTML = 'ChatGPT API Image: <b>$' + c + ' (~TZS ' + Math.round(c * TZS).toLocaleString() + ')</b> (OpenAI API Key)'; return { singleUsd: c };
  }
  const s = document.getElementById('modelSelect'), rate = parseFloat(s.options[s.selectedIndex].getAttribute('data-rate'));
  const dur = parseInt(document.getElementById('duration').value), mult = document.getElementById('resolution').value === '1080p' ? 1.5 : 1;
  const singleUsd = rate * dur * mult;
  const mSel = document.getElementById('movieLen'), mLabels = { '3': '3 Eps', '6': '6 Eps (30s)', '12': '12 Eps (1m)', '24': '24 Eps (2m)' };
  for (let i = 0; i < mSel.options.length; i++) { const n = parseInt(mSel.options[i].value), usd = (singleUsd * n).toFixed(2); mSel.options[i].text = mLabels[mSel.options[i].value] + ' — $' + usd + ' (TZS ' + Math.round(usd * TZS).toLocaleString() + ')'; }
  const sSel = document.getElementById('sceneCount');
  for (let i = 0; i < sSel.options.length; i++) { const n = parseInt(sSel.options[i].value), usd = (singleUsd * n).toFixed(2); sSel.options[i].text = n + ' Episodes — $' + usd + ' (TZS ' + Math.round(usd * TZS).toLocaleString() + ')'; }
  if (mode === 'pro') {
    const totalClips = parseInt(mSel.value), fullMovieUsd = singleUsd * totalClips, budInput = document.getElementById('userBudget');
    if (!userEditedBudget) budInput.value = fullMovieUsd.toFixed(2);
    const myBud = parseFloat(budInput.value) || fullMovieUsd;
    allowedProScenes = Math.max(1, Math.min(totalClips, Math.floor(myBud / singleUsd)));
    const actualUsd = allowedProScenes * singleUsd;
    strip.innerHTML = 'Replicate Video (1 Ep: <b>$' + singleUsd.toFixed(2) + '</b>) | Full Movie: <b>$' + fullMovieUsd.toFixed(2) + '</b><br>Replicate Cost for <b>First ' + allowedProScenes + ' Episodes</b>: <b>$' + actualUsd.toFixed(2) + ' (TZS ' + Math.round(actualUsd * TZS).toLocaleString() + ')</b>';
    return { singleUsd: singleUsd };
  }
  const sc = mode === 'auto' ? parseInt(sSel.value) : 1, tot = singleUsd * sc;
  strip.innerHTML = 'Replicate Video (' + sc + ' Ep): <b>$' + tot.toFixed(2) + ' (~TZS ' + Math.round(tot * TZS).toLocaleString() + ')</b>';
  return { singleUsd: singleUsd };
}
function loadImg(e) {
  const f = e.target.files[0]; if (!f) return; const r = new FileReader();
  r.onload = function(ev) {
    const im = new Image(); im.onload = function() {
      const c = document.createElement('canvas'); let w = im.width, h = im.height, max = 1280;
      if (w > max || h > max) { if (w > h) { h = Math.round(h*max/w); w = max; } else { w = Math.round(w*max/h); h = max; } }
      c.width = w; c.height = h; c.getContext('2d').drawImage(im, 0, 0, w, h);
      refImg = c.toDataURL('image/jpeg', 0.92); const th = document.getElementById('imgThumb'); th.src = refImg; th.style.display = 'block';
      document.getElementById('imgLbl').innerText = 'Uploaded'; calcCost();
    }; im.src = ev.target.result;
  }; r.readAsDataURL(f);
}
function clearImg() { refImg = null; document.getElementById('imgThumb').style.display = 'none'; document.getElementById('imgLbl').innerText = '+ Ref Img'; calcCost(); }
function useGeneratedImage(url) { refImg = url; const th = document.getElementById('imgThumb'); th.src = url; th.style.display = 'block'; document.getElementById('imgLbl').innerText = 'ChatGPT Ref Ready'; setMode('pro'); calcCost(); }
async function startGen() {
  document.getElementById('alertBox').style.display = 'none';
  const apiKey = localStorage.getItem('rep_api_key') || document.getElementById('apiKey').value.trim();
  const openaiKey = localStorage.getItem('oai_api_key') || document.getElementById('openaiKey').value.trim();
  const text = document.getElementById('mainPrompt').value.trim();
  if (!text) return showErr('Write your story or image prompt first!');
  if (mode === 'image' && !openaiKey) { document.getElementById('apiDrawer').style.display = 'block'; return showErr('Weka kwanza ChatGPT API Key (sk-...)!'); }
  if (mode !== 'image' && !apiKey) { document.getElementById('apiDrawer').style.display = 'block'; return showErr('Weka kwanza Replicate API Token (r8_...)!'); }
  if (mode !== 'image' && !refImg && !characterSheet.some(function(c) { return !!c.img; }) && autoImgOn && !openaiKey) {
    document.getElementById('apiDrawer').style.display = 'block';
    return showErr('Weka ChatGPT API Key (sk-...) kwa ajili ya Auto-Image, au zima ChatGPT Auto-Img!');
  }
  const btn = document.getElementById('btnGen'); btn.disabled = true; document.getElementById('resultsArea').innerHTML = '';
  if (mode === 'image') {
    document.getElementById('progCard').style.display = 'block';
    document.getElementById('progStep').innerText = 'ChatGPT Generating Image...';
    document.getElementById('barFill').style.width = '50%';
    document.getElementById('progPct').innerText = '50%';
    try {
      const r = await fetch('/api/generate-image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: document.getElementById('imgModel').value, prompt: text, aspectRatio: document.getElementById('imgAspect').value, openaiKey: openaiKey }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error);
      document.getElementById('barFill').style.width = '100%'; document.getElementById('progPct').innerText = '100%'; document.getElementById('progStep').innerText = 'ChatGPT Image Ready!';
      const div = document.createElement('div'); div.className = 'media-card';
      const im = document.createElement('img'); im.src = d.url; im.className = 'out-img';
      const ub = document.createElement('button'); ub.className = 'act-btn'; ub.style.background = '#8b5cf6'; ub.innerText = 'Use in Video';
      ub.onclick = function() { useGeneratedImage(d.url); };
      const dl = document.createElement('a'); dl.href = d.url; dl.download = 'IZE_ChatGPT.png'; dl.target = '_blank'; dl.className = 'act-btn'; dl.innerText = 'Download Image';
      div.appendChild(im); div.appendChild(ub); div.appendChild(dl);
      document.getElementById('resultsArea').appendChild(div);
      saveHist('ChatGPT Image', d.url, 'image', text);
    } catch (e) { showErr(e.message); }
    btn.disabled = false; return;
  }
  const cost = calcCost();
  const count = mode === 'pro' ? allowedProScenes : document.getElementById('sceneCount').value;
  document.getElementById('progCard').style.display = 'block'; t0 = Date.now(); clearInterval(clkT);
  clkT = setInterval(function() { const s = Math.floor((Date.now() - t0) / 1000); document.getElementById('timerTxt').innerText = String(Math.floor(s/60)).padStart(2,'0') + ':' + String(s%60).padStart(2,'0'); }, 1000);
  const r = await fetch('/api/start-job', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: mode === 'pro' ? 'auto' : mode, model: document.getElementById('modelSelect').value, prompt: text, idea: text, count: count, aspectRatio: document.getElementById('aspectRatio').value, resolution: document.getElementById('resolution').value, duration: document.getElementById('duration').value, enableAudio: audioOn, imageBase64: refImg, autoImage: autoImgOn, characterSheet: characterSheet, plannedEpisodes: plannedEpisodes, camMove: document.getElementById('camMove').value, lensLight: document.getElementById('lensLight').value, apiKey: apiKey, openaiKey: openaiKey, singleUsd: cost.singleUsd }) });
  const d = await r.json(); jobId = d.jobId; pollJob(jobId);
}
function pollJob(id) {
  clearInterval(pollT); let shown = 0, imgShown = false;
  pollT = setInterval(async function() {
    const r = await fetch('/api/job/' + id); if (!r.ok) { clearInterval(pollT); clearInterval(clkT); document.getElementById('btnGen').disabled = false; return; }
    const j = await r.json();
    document.getElementById('barFill').style.width = j.progress + '%'; document.getElementById('progPct').innerText = j.progress + '%'; document.getElementById('progStep').innerText = j.stepText;
    if (j.autoImgUrl && !imgShown) { imgShown = true; const div = document.createElement('div'); div.className = 'media-card'; div.innerHTML = '<b style="color:#38bdf8;font-size:0.84rem;">ChatGPT Auto Ref Image</b><img src="' + j.autoImgUrl + '" class="out-img" style="margin-top:6px;">'; document.getElementById('resultsArea').appendChild(div); saveHist('ChatGPT Ref', j.autoImgUrl, 'image', document.getElementById('mainPrompt').value.trim()); }
    while (shown < j.videos.length) {
      const v = j.videos[shown], div = document.createElement('div'); div.className = 'media-card';
      div.innerHTML = '<b style="color:#c4b5fd;font-size:0.86rem;">' + v.title + '</b><p style="font-size:0.75rem;color:var(--muted);">' + v.desc + '</p><video src="' + v.url + '" controls playsinline></video><a href="' + v.url + '" download target="_blank" class="act-btn">Download MP4</a>';
      document.getElementById('resultsArea').appendChild(div); saveHist(v.title, v.url, 'video', v.desc);
      let cur = parseFloat(localStorage.getItem('rep_wallet_usd') || '0');
      if (cur > 0) { localStorage.setItem('rep_wallet_usd', Math.max(0, cur - v.cost).toFixed(2)); updateWallet(); }
      shown++;
    }
    if (j.status === 'completed' || j.status === 'failed') { clearInterval(pollT); clearInterval(clkT); document.getElementById('btnGen').disabled = false; if (j.status === 'failed') showErr(j.error); }
  }, 2500);
}
async function cancelJob() { if (jobId) await fetch('/api/job/' + jobId + '/cancel', { method: 'POST' }); }
function saveHist(title, url, type, prompt) {
  const h = JSON.parse(localStorage.getItem('ize_hist') || '[]');
  h.unshift({ title: title, url: url, type: type, prompt: prompt || '', date: new Date().toLocaleDateString() });
  localStorage.setItem('ize_hist', JSON.stringify(h.slice(0, 40)));
}
function copyHistPrompt(idx) {
  const h = JSON.parse(localStorage.getItem('ize_hist') || '[]');
  if (h[idx] && navigator.clipboard) { navigator.clipboard.writeText(h[idx].prompt).catch(function() {}); showToast('Prompt copied!'); }
}
function renderHist() {
  const view = document.getElementById('historyView'), h = JSON.parse(localStorage.getItem('ize_hist') || '[]');
  if (!h.length) { view.innerHTML = '<div class="media-card" style="text-align:center;color:var(--muted);">No history yet.</div>'; return; }
  view.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;"><strong style="font-size:0.95rem;color:#c4b5fd;">Gallery &amp; Prompts (' + h.length + ')</strong><button onclick="localStorage.removeItem(\'ize_hist\');renderHist();" style="background:rgba(239,68,68,0.2);border:1px solid #ef4444;color:#fca5a5;padding:4px 9px;border-radius:8px;font-size:0.72rem;">Clear All</button></div><div class="flow-grid" id="flowGrid"></div>';
  const grid = document.getElementById('flowGrid');
  h.forEach(function(x, idx) {
    const card = document.createElement('div'); card.className = 'flow-card';
    if (x.type === 'image') { const im = document.createElement('img'); im.src = x.url; im.className = 'flow-media'; im.onerror = function() { im.style.display='none'; }; card.appendChild(im); }
    else { const vid = document.createElement('video'); vid.src = x.url; vid.className = 'flow-media'; vid.controls = true; vid.playsInline = true; card.appendChild(vid); }
    const body = document.createElement('div'); body.className = 'flow-body';
    body.innerHTML = '<div class="flow-tag"><span>' + x.title + '</span><span>' + x.date + '</span></div><div class="flow-prompt">' + (x.prompt || 'No prompt saved') + '</div>';
    const acts = document.createElement('div'); acts.className = 'flow-actions';
    const cp = document.createElement('button'); cp.type = 'button'; cp.className = 'flow-btn'; cp.innerText = 'Copy Prompt';
    cp.onclick = function() { copyHistPrompt(idx); };
    const dl = document.createElement('a'); dl.href = x.url; dl.download = 'IZE_media'; dl.target = '_blank'; dl.className = 'flow-btn'; dl.innerText = 'Save';
    acts.appendChild(cp); acts.appendChild(dl); body.appendChild(acts); card.appendChild(body); grid.appendChild(card);
  });
}
</script>
</body>
</html>
