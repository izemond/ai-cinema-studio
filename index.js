const express = require('express');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

const app = express();
app.use(express.json({ limit: '60mb' }));
app.use(express.static(__dirname));

const jobs = {};
const repHost = ['https://', 'api.', 'replicate.com'].join('');
const oaiHost = ['https://', 'api.', 'openai.com'].join('');
const gemHost = ['https://', 'generativelanguage.', 'googleapis.com'].join('');
const polHost = ['https://', 'image.pollinations.ai', '/prompt/'].join('');
const GEM_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];

async function callFreeImg(prompt, ar, gemKey, repKey) {
  const p = prompt + ', realistic live-action cinema still inside exact story environment, 35mm lens, no white studio wall';
  if (gemKey) {
    try {
      const r = await fetch(gemHost + '/v1beta/models/imagen-3.0-generate-002:predict?key=' + encodeURIComponent(gemKey), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instances: [{ prompt: p }], parameters: { sampleCount: 1, aspectRatio: ar || '16:9' } })
      });
      if (r.ok) { const d = await r.json(); const b = d.predictions?.[0]?.bytesBase64Encoded; if (b) return 'data:image/png;base64,' + b; }
    } catch (e) {}
  }
  try {
    const w = ar === '16:9' ? 1024 : (ar === '1:1' ? 1024 : 768), h = ar === '16:9' ? 576 : 1024;
    const r2 = await fetch(polHost + encodeURIComponent(p) + '?width=' + w + '&height=' + h + '&nologo=true&model=flux&seed=' + Math.floor(Math.random() * 999999));
    const ct = r2.headers.get('content-type') || '';
    if (r2.ok && ct.includes('image')) { const buf = Buffer.from(await r2.arrayBuffer()); if (buf.length > 2000) return 'data:' + ct + ';base64,' + buf.toString('base64'); }
  } catch (e) {}
  if (repKey) {
    const u = await callReplicate('black-forest-labs/flux-schnell', { prompt: p, aspect_ratio: ar || '16:9', output_format: 'jpg' }, repKey, null);
    const r3 = await fetch(u); return 'data:image/jpeg;base64,' + Buffer.from(await r3.arrayBuffer()).toString('base64');
  }
  throw new Error('Free image server busy. Please upload an image (+ Upload) or add a Replicate Key.');
}

async function callOpenAIImg(prompt, ar, oaiKey, mdl) {
  if (!oaiKey) throw new Error('Enter ChatGPT API Key (sk-...) first!');
  const m = mdl || 'gpt-image-1';
  const size = ar === '16:9' ? '1536x1024' : (ar === '1:1' ? '1024x1024' : '1024x1536');
  const res = await fetch(oaiHost + '/v1/images/generations', {
    method: 'POST', headers: { 'Authorization': 'Bearer ' + oaiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: m, prompt, n: 1, size })
  });
  const d = await res.json();
  if (!res.ok) throw new Error('ChatGPT Error: ' + (d.error?.message || JSON.stringify(d)));
  return d.data[0].b64_json ? 'data:image/png;base64,' + d.data[0].b64_json : d.data[0].url;
}

async function callReplicate(model, input, apiKey, job) {
  const res = await fetch(repHost + '/v1/models/' + model + '/predictions', {
    method: 'POST', headers: { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ input })
  });
  let pred = {};
  try { pred = JSON.parse(await res.text()); } catch (e) { throw new Error('Model (' + model + ') not found on Replicate.'); }
  if (!res.ok) throw new Error('Replicate (' + res.status + '): ' + (pred.detail || pred.title || JSON.stringify(pred)));
  while (pred.status !== 'succeeded' && pred.status !== 'failed' && pred.status !== 'canceled') {
    if (job && job.cancelled) throw new Error('Stopped by user.');
    await new Promise(r => setTimeout(r, 3000));
    pred = await (await fetch(pred.urls.get, { headers: { 'Authorization': 'Bearer ' + apiKey } })).json();
  }
  if (pred.status !== 'succeeded') throw new Error('Failed: ' + (pred.error || 'GPU error'));
  return Array.isArray(pred.output) ? pred.output[0] : pred.output;
}

function localAnalyze(story, count) {
  const n = Math.max(1, parseInt(count) || 3);
  const stop = new Set(['The','This','That','When','Where','While','After','Before','In','On','At','To','From','With','By','For','Of','And','But','Or','As','He','She','It','They','We','You','His','Her']);
  const freq = {};
  (story.match(/\b[A-Z][a-zA-Z]{2,}\b/g) || []).forEach(w => { if (!stop.has(w)) freq[w] = (freq[w] || 0) + 1; });
  const characters = Object.keys(freq).sort((a, b) => freq[b] - freq[a]).map(name => ({
    name, type: 'Character', visual: 'Cinematic movie still of ' + name + ' inside story environment: ' + story.slice(0, 160)
  }));
  characters.push({ name: 'Main Environment', type: 'Location', visual: 'Wide cinematic establishing shot of the environment: ' + story.slice(0, 180) });
  const sents = story.split(/[.!?]+/).map(s => s.trim()).filter(s => s.length > 6);
  const episodes = Array.from({ length: n }, (_, i) => {
    const ch = sents[i % Math.max(1, sents.length)] || story;
    const inv = characters.filter(c => new RegExp('\\b' + c.name + '\\b', 'i').test(ch)).map(c => c.name);
    if (!inv.length) inv.push(characters[0].name);
    return { character: inv[0], charactersInScene: inv, storyboardPrompt: 'Storyboard panel ' + (i + 1) + ': ' + ch + ', wide cinematic composition, 35mm film still', scene: ch + '. Live-action cinema, smooth tracking shot, 24fps.' };
  });
  return { characters, episodes };
}

async function aiBreakdown(story, count, apiKey) {
  if (apiKey && story) {
    const prompt = 'You are a master Hollywood Film Director & Storyboard Artist.\n' +
      'Analyze this story deeply and extract EVERY single: 1) Character (with full appearance, age, outfit), 2) Environment / Location (MUST include every setting/background!), 3) Key Prop / Visual Effect.\n' +
      'Then break the story into ' + count + ' sequential storyboard shots & continuous 10s film scenes.\n' +
      'Story: "' + story + '"\n' +
      'Return ONLY valid JSON: {"characters":[{"name":"EXACT_NAME","type":"Character | Location | Prop","visual":"Ultra-detailed 8k photorealistic film still prompt inside scene lighting, no white studio wall"}],"episodes":[{"character":"PRIMARY_SUBJECT","charactersInScene":["ALL_SUBJECTS_LOCATIONS_AND_PROPS_IN_SHOT"],"storyboardPrompt":"Detailed visual keyframe prompt for this exact shot","scene":"Complete English cinematic video prompt describing camera lens, movement, lighting, character action, and sound effects."}]}';
    for (const mdl of GEM_MODELS) {
      try {
        const r = await fetch(gemHost + '/v1beta/models/' + mdl + ':generateContent?key=' + encodeURIComponent(apiKey), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json' } })
        });
        if (r.ok) {
          const d = await r.json();
          const m = (d.candidates?.[0]?.content?.parts?.[0]?.text || '').match(/\{[\s\S]*\}/);
          if (m) { const p = JSON.parse(m[0]); if (p.characters && p.episodes) return p; }
        }
      } catch (e) {}
    }
  }
  return localAnalyze(story || '', count);
}

app.post('/api/analyze-video', async (req, res) => {
  try {
    const { frames, userNotes, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });
    if (!Array.isArray(frames) || !frames.length) return res.status(400).json({ error: 'No video frames received.' });

    const parts = frames.map(f => ({ inline_data: { mime_type: 'image/jpeg', data: f.includes(',') ? f.split(',')[1] : f } }));
    const sysText = 'You are a Master Film Director, Cinematographer & Storyboard Designer.\n' +
      'Analyze these sequential keyframes from the reference video in extreme technical detail.\n' +
      'You MUST extract: 1) EVERY Character (label as Character), 2) EVERY Environment / Background Location (label as Location), 3) EVERY Key Prop / Special Effect (label as Prop), 4) A DEEP PRODUCTION SCRIPT covering Camera Lenses & Angles, Choreography/Blocking, Lighting, Sound Design/SFX, and Step-by-Step Shot List, 5) Step-by-step Storyboard Panels matching every key moment in the video.\n' +
      (userNotes ? 'User Custom Instructions: ' + userNotes + '\n' : '') +
      'Return ONLY valid JSON: {"storySummary":"Detailed choreography, camera movement, and visual action prompt where ANY user-uploaded character image replaces the original actor while keeping exact motion & camera.","fullScript":"DEEP PRODUCTION SCRIPT:\\n\\n1. DIRECTOR VISION & VISUAL STYLE\\n...\\n2. COMPLETE ASSET & ENVIRONMENT CHECKLIST\\n...\\n3. SHOT-BY-SHOT TIMELINE (Camera, Lens, Motion, Lighting, SFX)\\n...","characters":[{"name":"NAME","type":"Character | Location | Prop","visual":"Standalone 8k photorealistic image generation prompt inside exact scene lighting, no white studio wall"}],"episodes":[{"character":"PRIMARY_SUBJECT","charactersInScene":["ALL_CHARACTERS_LOCATIONS_AND_PROPS"],"storyboardPrompt":"Detailed cinematic storyboard keyframe prompt for this exact step/shot","scene":"Preserve exact camera movement, blocking, timing, lighting, and action from the reference video, placing the user custom uploaded reference subjects directly into the scene."}]}';
    parts.push({ text: sysText });

    let lastErr = 'Failed to analyze video.';
    for (const mdl of GEM_MODELS) {
      const r = await fetch(gemHost + '/v1beta/models/' + mdl + ':generateContent?key=' + encodeURIComponent(apiKey), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json' } })
      });
      const raw = await r.text();
      let d = {};
      try { d = JSON.parse(raw); } catch (e) { lastErr = 'Gemini HTTP ' + r.status; continue; }
      if (!r.ok) { lastErr = d.error?.message || ('Error ' + r.status); continue; }
      const m = (d.candidates?.[0]?.content?.parts?.[0]?.text || '').match(/\{[\s\S]*\}/);
      if (m) {
        try { const p = JSON.parse(m[0]); if (p.characters && p.episodes) return res.json(p); } catch (e) { lastErr = e.message; }
      }
    }
    res.status(500).json({ error: lastErr });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

async function mergeClips(urls, jobId) {
  const dir = path.join(__dirname, 'renders');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const files = [], list = path.join(dir, jobId + '_list.txt'), out = path.join(dir, jobId + '_full.mp4');
  for (let i = 0; i < urls.length; i++) {
    const p = path.join(dir, jobId + '_' + i + '.mp4');
    fs.writeFileSync(p, Buffer.from(await (await fetch(urls[i])).arrayBuffer()));
    files.push(p);
  }
  fs.writeFileSync(list, files.map(f => "file '" + f.replace(/'/g, "'\\''") + "'").join('\n'));
  await new Promise((res, rej) => {
    execFile(ffmpegPath, ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out], err => {
      if (err) execFile(ffmpegPath, ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', out], e2 => e2 ? rej(e2) : res());
      else res();
    });
  });
  files.forEach(f => { try { fs.unlinkSync(f); } catch (e) {} });
  try { fs.unlinkSync(list); } catch (e) {}
  return '/renders/' + jobId + '_full.mp4';
}

app.post('/api/analyze-story', async (req, res) => {
  const { story, episodeCount, geminiKey } = req.body;
  res.json(await aiBreakdown(story, Math.max(1, parseInt(episodeCount) || 3), process.env.GEMINI_API_KEY || geminiKey));
});

app.post('/api/generate-image', async (req, res) => {
  try {
    const { provider, prompt, aspectRatio, openaiKey, geminiKey, apiKey, model } = req.body;
    const url = provider === 'gemini' ? await callFreeImg(prompt, aspectRatio, geminiKey, apiKey) : await callOpenAIImg(prompt, aspectRatio, openaiKey, model);
    res.json({ url });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/start-job', async (req, res) => {
  const jobId = 'job_' + Date.now();
  const { mode, isProMovie, isVidClone, refVideoBase64, model, prompt, idea, count, aspectRatio, duration, enableAudio, imageBase64, autoImage, characterSheet, plannedEpisodes, apiKey, geminiKey, singleUsd } = req.body;
  jobs[jobId] = { id: jobId, status: 'running', progress: 5, stepText: 'Initializing...', videos: [], error: null, cancelled: false };
  res.json({ jobId });
  (async () => {
    const job = jobs[jobId];
    try {
      const sheet = Array.isArray(characterSheet) ? JSON.parse(JSON.stringify(characterSheet)) : [];
      const gemK = process.env.GEMINI_API_KEY || geminiKey;
      if (autoImage) {
        if (!sheet.length) (await aiBreakdown(idea || prompt, parseInt(count) || 3, gemK)).characters.forEach(c => sheet.push(c));
        for (let k = 0; k < sheet.length; k++) {
          if (!sheet[k].img) {
            job.stepText = 'Generating Asset ' + (k + 1) + '/' + sheet.length + ': ' + sheet[k].name + '...';
            try { sheet[k].img = await callFreeImg(sheet[k].visual, aspectRatio, gemK, apiKey); } catch (e) {}
          }
        }
      }
      const allSheetImgs = sheet.filter(c => c.img).map(c => c.img);
      let fallback = imageBase64 || allSheetImgs[0] || null;

      const buildIn = (txt, imgs, refVid) => {
        const p = txt + (enableAudio ? ', realistic sound effects' : ''), d = parseInt(duration) || 10, img0 = imgs[0] || null;
        if (refVid) {
          const sp = 'Strictly use the exact subject/character appearance from the provided reference images, placing them into the exact camera movement, choreography, and timing of the reference video. ' + p;
          const inp = { prompt: sp, video: refVid, duration: Math.min(12, Math.max(4, d)), aspect_ratio: aspectRatio || '16:9', resolution: '720p' };
          if (imgs.length) inp.reference_images = imgs.slice(0, 4);
          if (img0) model.includes('seedance') ? (inp.image = img0) : (inp.start_image = img0);
          return inp;
        }
        if (model.includes('minimax/video-01')) return img0 ? { prompt: p, first_frame_image: img0, prompt_optimizer: true } : { prompt: p, prompt_optimizer: true };
        if (model.includes('seedance')) {
          const inp = { prompt: p, duration: Math.min(12, Math.max(4, d)), aspect_ratio: aspectRatio || '16:9', resolution: '720p', generate_audio: !!enableAudio };
          if (img0) inp.image = img0;
          if (imgs.length > 1) inp.reference_images = imgs.slice(0, 4);
          return inp;
        }
        const inp = { prompt: p, duration: Math.min(30, Math.max(3, d)), aspect_ratio: aspectRatio || '16:9' };
        if (img0) inp.start_image = img0;
        if (imgs.length > 1 && model.includes('kling-v4')) inp.reference_images = imgs.slice(0, 4);
        return inp;
      };

      if (isVidClone) {
        if (!refVideoBase64) throw new Error('Upload a Reference Video first!');
        const imgs = allSheetImgs.length ? allSheetImgs : (fallback ? [fallback] : []);
        if (!imgs.length) throw new Error('Upload or generate at least 1 custom image in the sheet!');
        job.stepText = 'Rendering Video with Your Custom Images...'; job.progress = 35;
        const desc = (plannedEpisodes?.[0]?.scene) || idea || prompt;
        const url = await callReplicate(model, buildIn(desc, imgs, refVideoBase64), apiKey, job);
        job.videos.push({ title: 'Cloned Video (Custom Cast)', desc, url, cost: singleUsd });
      } else if (mode === 'manual') {
        job.stepText = 'Rendering shot...'; job.progress = 35;
        const imgs = allSheetImgs.length ? allSheetImgs : (fallback ? [fallback] : []);
        const url = await callReplicate(model, buildIn(prompt, imgs, null), apiKey, job);
        job.videos.push({ title: 'Generated Shot', desc: prompt, url, cost: singleUsd });
      } else {
        const num = parseInt(count) || 3;
        let scenes = (Array.isArray(plannedEpisodes) && plannedEpisodes.length) ? plannedEpisodes.slice(0, num) : (await aiBreakdown(idea || prompt, num, gemK)).episodes;
        const urls = [];
        for (let i = 0; i < scenes.length; i++) {
          if (job.cancelled) break;
          const it = typeof scenes[i] === 'string' ? { character: '', charactersInScene: [], scene: scenes[i] } : scenes[i];
          const names = Array.isArray(it.charactersInScene) && it.charactersInScene.length ? it.charactersInScene : (it.character ? [it.character] : []);
          const sImgs = [];
          names.forEach(nm => { const f = sheet.find(c => c.img && c.name.toLowerCase().includes(nm.toLowerCase())); if (f && !sImgs.includes(f.img)) sImgs.push(f.img); });
          allSheetImgs.forEach(im => { if (!sImgs.includes(im) && sImgs.length < 4) sImgs.push(im); });
          if (!sImgs.length && fallback) sImgs.push(fallback);

          job.stepText = isProMovie ? ('Rendering Movie Part ' + (i + 1) + '/' + scenes.length + '...') : ('Rendering Ep ' + (i + 1) + '/' + scenes.length + '...');
          job.progress = Math.round(25 + ((i / scenes.length) * 65));
          const url = await callReplicate(model, buildIn(it.scene, sImgs, null), apiKey, job);
          urls.push(url);
          if (!isProMovie) job.videos.push({ title: 'Episode ' + (i + 1) + '/' + scenes.length, desc: it.scene, url, cost: singleUsd });
        }
        if (isProMovie && urls.length && !job.cancelled) {
          job.stepText = 'Merging Movie into Single Clip...'; job.progress = 94;
          let finalUrl = urls[0];
          if (urls.length > 1) { try { finalUrl = await mergeClips(urls, jobId); } catch (e) {} }
          job.videos = [{ title: 'PRO Full Movie (' + (urls.length * (parseInt(duration) || 10)) + 's Single Clip)', desc: idea || prompt, url: finalUrl, cost: singleUsd * urls.length }];
        }
      }
      job.progress = 100; job.status = 'completed'; job.stepText = 'Completed!';
    } catch (e) { job.status = 'failed'; job.error = e.message; job.stepText = 'Failed'; }
  })();
});

app.get('/api/job/:id', (req, res) => jobs[req.params.id] ? res.json(jobs[req.params.id]) : res.status(404).json({ error: 'Expired' }));
app.post('/api/job/:id/cancel', (req, res) => { if (jobs[req.params.id]) jobs[req.params.id].cancelled = true; res.json({ ok: true }); });
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.post('/api/full-story', async (req, res) => {
  try {
    const { prompt, mode, timeVal, timeUnit, episodeCount, model, ratio } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || req.body.apiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini API Key (AIza...) first!' });
    const rule = mode === 'episode' ? ('DRAMA SERIES with ' + episodeCount + ' Episodes.') : ('TIMED FILM of ' + timeVal + ' ' + timeUnit + '.');
    const fullPrompt = 'Write a DEEP, COMPLETE PRODUCTION SCRIPT for: "' + prompt + '" (' + rule + ', Style: ' + model + ', Ratio: ' + ratio + '). Include: 1) TITLE & LOGLINE, 2) ALL CHARACTERS, ENVIRONMENTS & PROPS WITH IMAGE PROMPTS, 3) SHOT-BY-SHOT STORYBOARD & DIALOGUE WITH CAMERA, LIGHTING & SFX.';
    for (const mdl of GEM_MODELS) {
      const r = await fetch(gemHost + '/v1beta/models/' + mdl + ':generateContent?key=' + encodeURIComponent(apiKey), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: fullPrompt }] }] })
      });
      if (r.ok) {
        const d = await r.json();
        const story = d.candidates?.[0]?.content?.parts?.[0]?.text;
        if (story) return res.json({ story, result: story });
      }
    }
    res.status(500).json({ error: 'Failed to generate script from Gemini.' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('IZE Cinema Live on ' + PORT));
