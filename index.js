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

function getImgDims(ar, res) {
  const map = {
    '480p': { '16:9': [854, 480], '9:16': [480, 854], '1:1': [512, 512] },
    '720p': { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [1024, 1024] },
    '1080p': { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1440, 1440] },
    '4K': { '16:9': [2560, 1440], '9:16': [1440, 2560], '1:1': [2048, 2048] }
  };
  const r = map[res] || map['1080p'];
  return r[ar] || r['16:9'];
}

async function callFreeImg(prompt, ar, res, gemKey, repKey, refImgs) {
  const qTag = res === '4K' ? ', 4K UHD ultra-sharp' : (res === '1080p' ? ', 1080p Full HD' : '');
  const p = prompt + ', realistic live-action cinema still inside exact story environment, 35mm lens, no white studio wall' + qTag;
  if (repKey && Array.isArray(refImgs) && refImgs.length > 0) {
    try {
      return await callReplicate('black-forest-labs/flux-dev', {
        prompt: p, image: refImgs[0], prompt_strength: 0.65, aspect_ratio: ar || '16:9', output_format: 'jpg'
      }, repKey, null);
    } catch (e) {}
  }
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
    const [w, h] = getImgDims(ar || '16:9', res || '1080p');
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
    const inv = characters.map(c => c.name);
    return {
      timeRange: (i * 10) + '-' + ((i + 1) * 10) + 's',
      durationSec: 10,
      character: inv[0],
      charactersInScene: inv,
      microShots: [{ time: (i * 10) + '-' + ((i + 1) * 10) + 's', action: ch, elements: inv, prompt: 'Storyboard keyframe: ' + ch }],
      storyboardPrompt: 'Storyboard panel ' + (i + 1) + ': ' + ch,
      scene: ch + '. Live-action cinema, smooth tracking shot, 24fps.'
    };
  });
  return { characters, episodes };
}

async function aiBreakdown(story, count, apiKey) {
  if (apiKey && story) {
    const prompt = 'You are an exhaustive Hollywood Production Designer & Storyboard Director.\n' +
      'Extract EVERY SINGLE visible element—characters, opponents, small props, and every location!\n' +
      'Break the story into ' + count + ' sequential 10s film segments, and inside each segment list every step-by-step micro-action in "microShots" with ZERO gaps.\n' +
      'Story: "' + story + '"\n' +
      'Return ONLY valid JSON: {"characters":[{"name":"EXACT_NAME","type":"Character | Location | Prop","visual":"Ultra-detailed 8k photorealistic film still prompt inside scene lighting, no white studio wall"}],"episodes":[{"timeRange":"0-10s","durationSec":10,"character":"PRIMARY_SUBJECT","charactersInScene":["ALL_CHARACTERS_LOCATIONS_AND_PROPS"],"microShots":[{"time":"0-3s","action":"Step-by-step action","elements":["NAMES"],"prompt":"Exact visual keyframe prompt for this micro-shot"}],"storyboardPrompt":"Exact visual composition for this segment","scene":"Complete English cinematic video prompt describing camera lens, movement, lighting, character action, and sound effects."}]}';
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
    const { frames, frameTimestamps, userNotes, videoDuration, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });
    if (!Array.isArray(frames) || !frames.length) return res.status(400).json({ error: 'No video frames received.' });

    const totalSec = Math.max(1, Math.round(parseFloat(videoDuration) || 10));
    const parts = [];
    frames.forEach((f, idx) => {
      const ts = Array.isArray(frameTimestamps) && frameTimestamps[idx] ? frameTimestamps[idx] : ('Frame ' + (idx + 1));
      parts.push({ text: 'Frame at timestamp ' + ts + ':' });
      parts.push({ inline_data: { mime_type: 'image/jpeg', data: f.includes(',') ? f.split(',')[1] : f } });
    });

    const sysText = 'You are an Intelligent Film Director, Prop Master & Adaptive Storyboard Architect.\n' +
      'EXACT TOTAL VIDEO DURATION: ' + totalSec + ' seconds (from 0s to ' + totalSec + 's).\n' +
      '1) ADAPTIVE DURATION RULE: Automatically decide the smartest segmentation scale based on the video length (' + totalSec + 's) and its actual visual pacing:\n' +
      '   - If the video is short (e.g., 1s to 10s), DO NOT force artificial splits—keep it as 1 single unified segment ("0-' + totalSec + 's") and break down its internal beat-by-beat actions in "microShots".\n' +
      '   - If the video is medium (e.g., 11s to 180s), split naturally at real camera cuts and major action shifts (e.g., 5s to 15s per segment).\n' +
      '   - If the video is very long (minutes to hours), group automatically into logical chapters/scenes based on major story shifts.\n' +
      '2) CONTINUOUS ZERO-GAP RULE: Every segment in "episodes" and every sub-action in "microShots" MUST flow back-to-back with ZERO missing seconds, starting at "0s" and ending at EXACTLY "' + totalSec + 's" (use clean whole integer seconds only).\n' +
      '3) Extract EVERY SINGLE visible character, opponent/attacker, environment/location, and small prop in the "characters" array.\n' +
      '4) In "charactersInScene" for each segment, list EVERY character, villain, prop, and location visible in those seconds.\n' +
      (userNotes ? 'User Custom Instructions: ' + userNotes + '\n' : '') +
      'Return ONLY valid JSON: {"storySummary":"Overall choreography & camera summary","fullScript":"FULL MASTER PRODUCTION SCRIPT (0-' + totalSec + 's)...","characters":[{"name":"EXACT_NAME","type":"Character | Location | Prop","visual":"Standalone 8k photorealistic image prompt inside exact scene lighting, no white wall"}],"episodes":[{"timeRange":"0-' + totalSec + 's","durationSec":' + totalSec + ',"character":"PRIMARY_SUBJECT","charactersInScene":["EVERY_CHARACTER_VILLAIN_PROP_AND_LOCATION_IN_THIS_SEGMENT"],"microShots":[{"time":"0-2s","action":"Detailed description of exact micro-action","elements":["EXACT_ASSETS_IN_THIS_SHOT"],"prompt":"Detailed 8k storyboard keyframe prompt showing the exact pose, expression, elements, and camera angle for this micro-shot"}],"storyboardPrompt":"Main storyboard keyframe for this segment","deepScript":"EXHAUSTIVE STEP-BY-STEP SCRIPT FOR THIS SEGMENT (Every micro-shot timestamp, camera lens, motion, lighting, SFX)","scene":"Preserve exact camera movement, choreography, timing, and micro-actions from the reference video, placing custom uploaded reference subjects directly into the scene."}]}';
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
        try {
          const p = JSON.parse(m[0]);
          if (p.characters && Array.isArray(p.episodes) && p.episodes.length) {
            let cursor = 0;
            p.episodes.forEach((ep, idx) => {
              const em = String(ep.timeRange || '').match(/(\d+)\s*-\s*(\d+)/);
              let endSec = em ? parseInt(em[2]) : (cursor + (parseInt(ep.durationSec) || 5));
              if (idx === p.episodes.length - 1 || endSec > totalSec) endSec = totalSec;
              if (endSec <= cursor) endSec = Math.min(totalSec, cursor + 1);
              ep.timeRange = cursor + '-' + endSec + 's';
              ep.durationSec = Math.max(1, endSec - cursor);
              if (Array.isArray(ep.microShots) && ep.microShots.length) {
                let mCur = cursor;
                ep.microShots.forEach((ms, mIdx) => {
                  const mm = String(ms.time || '').match(/(\d+)\s*-\s*(\d+)/);
                  let mEnd = mm ? parseInt(mm[2]) : (mCur + Math.max(1, Math.round(ep.durationSec / ep.microShots.length)));
                  if (mIdx === ep.microShots.length - 1 || mEnd > endSec) mEnd = endSec;
                  if (mEnd <= mCur) mEnd = Math.min(endSec, mCur + 1);
                  ms.time = mCur + '-' + mEnd + 's';
                  mCur = mEnd;
                });
              }
              cursor = endSec;
            });
            return res.json(p);
          }
        } catch (e) { lastErr = e.message; }
      }
    }
    res.status(500).json({ error: lastErr });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/recharacterize', async (req, res) => {
  try {
    const { sheet, episodes, storySummary, fullScript, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });
    const uploaded = (sheet || []).filter(c => c.img && c.img.startsWith('data:image'));
    if (!uploaded.length) return res.status(400).json({ error: 'Please upload at least 1 custom image (+ Upload) on the sheet first!' });

    const parts = [];
    uploaded.forEach((c, idx) => {
      parts.push({ text: 'Custom Uploaded Reference Image #' + (idx + 1) + ' assigned to slot "' + c.name + '" (' + (c.type || 'Asset') + '):' });
      parts.push({ inline_data: { mime_type: 'image/jpeg', data: c.img.split(',')[1] } });
    });

    const sysText = 'You are a Continuity Director & Script Rewriter.\n' +
      'The user has uploaded custom replacement images for specific characters, props, or environments.\n' +
      '1) Inspect each uploaded custom image carefully (appearance, clothing, age, gender, colors, environment details).\n' +
      '2) Update the "visual" descriptions in "characters", and rewrite ALL "scene", "deepScript", "storyboardPrompt", and "microShots" prompts in "episodes", plus "storySummary" and "fullScript", so they describe the NEW uploaded subjects/environments accurately.\n' +
      '3) CRITICAL RULE: Keep 100% of the ORIGINAL camera angles, camera movements, choreography, timing, actions, and fight/motion blocking unchanged!\n' +
      'Current JSON Data:\n' + JSON.stringify({ storySummary, fullScript, characters: sheet.map(c => ({ name: c.name, type: c.type, visual: c.visual, hasCustomUpload: !!c.img })), episodes }) + '\n' +
      'Return ONLY valid JSON with the exact same structure: {"storySummary":"...","fullScript":"...","characters":[{"name":"...","type":"...","visual":"Updated visual description matching uploaded image"}],"episodes":[...]}';
    parts.push({ text: sysText });

    let lastErr = 'Failed to update cast & environment descriptions.';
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
    const { provider, prompt, aspectRatio, resolution, openaiKey, geminiKey, apiKey, model, refImgs } = req.body;
    const url = provider === 'gemini' ? await callFreeImg(prompt, aspectRatio, resolution, geminiKey, apiKey, refImgs) : await callOpenAIImg(prompt, aspectRatio, openaiKey, model);
    res.json({ url });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/start-job', async (req, res) => {
  const jobId = 'job_' + Date.now();
  const { mode, isProMovie, isVidClone, refVideoBase64, model, prompt, idea, count, aspectRatio, resolution, duration, enableAudio, imageBase64, autoImage, characterSheet, plannedEpisodes, apiKey, geminiKey, singleUsd } = req.body;
  jobs[jobId] = { id: jobId, status: 'running', progress: 5, stepText: 'Initializing...', videos: [], error: null, cancelled: false };
  res.json({ jobId });
  (async () => {
    const job = jobs[jobId];
    try {
      const sheet = Array.isArray(characterSheet) ? JSON.parse(JSON.stringify(characterSheet)) : [];
      const gemK = process.env.GEMINI_API_KEY || geminiKey;
      const vidRes = (resolution === '4K' || resolution === '1080p') ? '1080p' : (resolution === '480p' ? '480p' : '720p');
      const qPromptTag = resolution === '4K' ? ', 4K UHD ultra-sharp cinema' : (resolution === '1080p' ? ', 1080p Full HD' : '');

      if (autoImage) {
        if (!sheet.length) (await aiBreakdown(idea || prompt, parseInt(count) || 3, gemK)).characters.forEach(c => sheet.push(c));
        for (let k = 0; k < sheet.length; k++) {
          if (!sheet[k].img) {
            job.stepText = 'Generating Asset ' + (k + 1) + '/' + sheet.length + ': ' + sheet[k].name + '...';
            try { sheet[k].img = await callFreeImg(sheet[k].visual, aspectRatio, resolution, gemK, apiKey, null); } catch (e) {}
          }
        }
      }
      const allSheetImgs = sheet.filter(c => c.img).map(c => c.img);
      let fallback = imageBase64 || allSheetImgs[0] || null;

      const buildIn = (txt, imgs, refVid, sbImg, segDur) => {
        const p = txt + qPromptTag + (enableAudio ? ', realistic sound effects' : '');
        const d = Math.min(15, Math.max(4, parseInt(segDur) || parseInt(duration) || 10));
        const primaryFrame = sbImg || imgs[0] || null;
        if (refVid) {
          const sp = 'Strictly preserve 100% of the original camera movement, choreography, blocking, and timing from the reference video, placing the new subjects/environments from the provided reference images into those exact positions. ' + p;
          const inp = { prompt: sp, video: refVid, duration: Math.min(12, d), aspect_ratio: aspectRatio || '16:9', resolution: vidRes };
          if (imgs.length) inp.reference_images = imgs.slice(0, 4);
          if (primaryFrame) model.includes('seedance') ? (inp.image = primaryFrame) : (inp.start_image = primaryFrame);
          return inp;
        }
        if (model.includes('minimax/video-01')) return primaryFrame ? { prompt: p, first_frame_image: primaryFrame, prompt_optimizer: true } : { prompt: p, prompt_optimizer: true };
        if (model.includes('seedance')) {
          const inp = { prompt: p, duration: Math.min(12, d), aspect_ratio: aspectRatio || '16:9', resolution: vidRes, generate_audio: !!enableAudio };
          if (primaryFrame) inp.image = primaryFrame;
          if (imgs.length > 1) inp.reference_images = imgs.slice(0, 4);
          return inp;
        }
        const inp = { prompt: p, duration: Math.min(30, Math.max(3, d)), aspect_ratio: aspectRatio || '16:9', resolution: vidRes };
        if (primaryFrame) inp.start_image = primaryFrame;
        if (imgs.length > 1 && model.includes('kling-v4')) inp.reference_images = imgs.slice(0, 4);
        return inp;
      };

      if (mode === 'manual') {
        job.stepText = 'Rendering shot (' + (resolution || '720p') + ')...'; job.progress = 35;
        const imgs = allSheetImgs.length ? allSheetImgs : (fallback ? [fallback] : []);
        const url = await callReplicate(model, buildIn(prompt, imgs, null, null, duration), apiKey, job);
        job.videos.push({ title: 'Generated Shot (' + (resolution || '720p') + ')', desc: prompt, url, cost: singleUsd });
      } else {
        const num = isVidClone ? Math.max(1, (Array.isArray(plannedEpisodes) && plannedEpisodes.length) ? plannedEpisodes.length : 1) : (parseInt(count) || 3);
        let scenes = (Array.isArray(plannedEpisodes) && plannedEpisodes.length) ? plannedEpisodes.slice(0, num) : (await aiBreakdown(idea || prompt, num, gemK)).episodes;
        if (isVidClone && !refVideoBase64) throw new Error('Upload a Reference Video first!');
        if (isVidClone && !allSheetImgs.length && !fallback) throw new Error('Upload or generate at least 1 custom image in the sheet!');

        const urls = [];
        for (let i = 0; i < scenes.length; i++) {
          if (job.cancelled) break;
          const it = typeof scenes[i] === 'string' ? { character: '', charactersInScene: [], scene: scenes[i] } : scenes[i];
          const names = Array.isArray(it.charactersInScene) && it.charactersInScene.length ? it.charactersInScene : (it.character ? [it.character] : []);
          const sImgs = [];
          names.forEach(nm => { const f = sheet.find(c => c.img && c.name.toLowerCase().includes(nm.toLowerCase())); if (f && !sImgs.includes(f.img)) sImgs.push(f.img); });
          allSheetImgs.forEach(im => { if (!sImgs.includes(im) && sImgs.length < 4) sImgs.push(im); });
          if (!sImgs.length && fallback) sImgs.push(fallback);

          const firstMicroImg = Array.isArray(it.microShots) && it.microShots[0]?.img ? it.microShots[0].img : (it.sbImg || null);
          const rangeLbl = it.timeRange ? (' [' + it.timeRange + ']') : '';
          job.stepText = (isProMovie || isVidClone) ? ('Rendering Shot ' + (i + 1) + '/' + scenes.length + rangeLbl + ' (' + (resolution || '720p') + ')...') : ('Rendering Ep ' + (i + 1) + '/' + scenes.length + '...');
          job.progress = Math.round(25 + ((i / scenes.length) * 65));
          const url = await callReplicate(model, buildIn(it.scene, sImgs, isVidClone ? refVideoBase64 : null, firstMicroImg, it.durationSec), apiKey, job);
          urls.push(url);
          if (!isProMovie && !isVidClone) job.videos.push({ title: 'Episode ' + (i + 1) + '/' + scenes.length, desc: it.scene, url, cost: singleUsd });
        }
        if ((isProMovie || isVidClone) && urls.length && !job.cancelled) {
          job.stepText = 'Merging Shots into Single Clip...'; job.progress = 94;
          let finalUrl = urls[0];
          if (urls.length > 1) { try { finalUrl = await mergeClips(urls, jobId); } catch (e) {} }
          const label = isVidClone ? (scenes.length === 1 && scenes[0].timeRange ? 'Cloned Clip (' + scenes[0].timeRange + ')' : 'Cloned Full Movie') : 'PRO Full Movie';
          job.videos = [{ title: label + ' [' + (resolution || '720p') + ']', desc: idea || prompt, url: finalUrl, cost: singleUsd * urls.length }];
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
