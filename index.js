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

async function callFreeImg(prompt, ar, res, gemKey, repKey, refImgs, castProfiles, videoFrame) {
  const qTag = res === '4K' ? ', 4K UHD ultra-sharp' : (res === '1080p' ? ', 1080p Full HD' : '');
  const castTxt = Array.isArray(castProfiles) && castProfiles.length ? (' Cast & Environment: ' + castProfiles.join(' | ') + '.') : '';
  const p = (videoFrame
    ? 'Using Image 1 ONLY for body pose, camera angle, and composition layout, generate a NEW scene matching this exact Image Prompt: ' + prompt + '.' + castTxt + ' Replace all characters and scenery with the EXACT people and environment shown in the subsequent reference images.'
    : prompt + castTxt) + ', full-color live-action cinema still, 35mm lens, dramatic lighting, no white wall' + qTag;

  if (gemKey && (videoFrame || (Array.isArray(refImgs) && refImgs.length))) {
    try {
      const parts = [];
      if (videoFrame && videoFrame.startsWith('data:image')) {
        parts.push({ text: 'Image 1 (Pose & Camera Angle Reference Only):' });
        parts.push({ inline_data: { mime_type: 'image/jpeg', data: videoFrame.split(',')[1] } });
      }
      (refImgs || []).slice(0, 3).forEach((im, idx) => {
        if (im && im.startsWith('data:image')) {
          parts.push({ text: 'Target Cast/Environment Reference #' + (idx + 1) + ':' });
          parts.push({ inline_data: { mime_type: 'image/jpeg', data: im.split(',')[1] } });
        }
      });
      parts.push({ text: p });
      const r = await fetch(gemHost + '/v1beta/models/gemini-2.5-flash-image:generateContent?key=' + encodeURIComponent(gemKey), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }] })
      });
      if (r.ok) {
        const d = await r.json();
        const imgPart = (d.candidates?.[0]?.content?.parts || []).find(pt => pt.inlineData || pt.inline_data);
        const b64 = imgPart?.inlineData?.data || imgPart?.inline_data?.data;
        const mime = imgPart?.inlineData?.mimeType || imgPart?.inline_data?.mime_type || 'image/png';
        if (b64) return 'data:' + mime + ';base64,' + b64;
      }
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
    name, type: 'Character', videoObservation: 'Appears in story scene', imagePrompt: 'Medium portrait of ' + name + ' inside story environment: ' + story.slice(0, 160), visual: 'Medium portrait of ' + name
  }));
  characters.push({ name: 'Main Environment', type: 'Location', videoObservation: 'Primary story setting', imagePrompt: 'Wide establishing shot of the environment: ' + story.slice(0, 180), visual: 'Wide shot of setting' });
  const sents = story.split(/[.!?]+/).map(s => s.trim()).filter(s => s.length > 6);
  const episodes = Array.from({ length: n }, (_, i) => {
    const ch = sents[i % Math.max(1, sents.length)] || story;
    const inv = characters.map(c => c.name);
    return {
      timeRange: (i * 10) + '-' + ((i + 1) * 10) + 's',
      durationSec: 10,
      character: inv[0],
      charactersInScene: inv,
      microShots: [{ time: (i * 10) + '-' + ((i + 1) * 10) + 's', action: ch, elements: inv, imagePrompt: 'Dynamic tracking shot: ' + ch }],
      storyboardPrompt: 'Dynamic tracking shot: ' + ch,
      scene: ch + '. Live-action cinema, smooth tracking shot, 24fps.'
    };
  });
  return { characters, episodes };
}

async function aiBreakdown(story, count, apiKey) {
  if (apiKey && story) {
    const prompt = 'You are an Action Film Pre-Vis Storyboard Director.\n' +
      'Extract EVERY visible character, opponent, prop, and location.\n' +
      'Break the story into ' + count + ' sequential 10s segments. Inside each segment list 4 rapid beat-by-beat panels in "microShots" (every 2-2.5 seconds).\n' +
      'NEVER output placeholder ellipsis "..." in any field—write complete, rich English sentences.\n' +
      'Story: "' + story + '"\n' +
      'Return ONLY valid JSON: {"characters":[{"name":"EXACT_NAME","type":"Character | Location | Prop","videoObservation":"Role in story","imagePrompt":"Full detailed image generation prompt","visual":"Full detailed image generation prompt"}],"episodes":[{"timeRange":"0-10s","durationSec":10,"character":"PRIMARY_SUBJECT","charactersInScene":["ALL_NAMES"],"microShots":[{"time":"0-2s","action":"Story beat description","elements":["NAMES"],"imagePrompt":"Full image generation prompt with camera framing and pose"}],"storyboardPrompt":"Full image prompt","scene":"Cinematic video prompt."}]}';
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
    const { videoBase64, videoMime, userNotes, videoDuration, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });
    if (!videoBase64) return res.status(400).json({ error: 'No video data received.' });

    const totalSec = Math.max(1, Math.round(parseFloat(videoDuration) || 10));
    const suggestedSegs = totalSec <= 12 ? 1 : Math.min(10, Math.max(2, Math.round(totalSec / 6)));
    const b64 = videoBase64.includes(',') ? videoBase64.split(',')[1] : videoBase64;
    const mime = videoMime || 'video/mp4';

    const sysText = 'Watch this attached video carefully from 0.0s to ' + totalSec + '.0s.\n' +
      'NEVER write "..." or placeholders in any field! Every field must contain full descriptive sentences.\n' +
      'Provide TWO distinct descriptions for every character/environment and every micro-shot:\n' +
      'A) "videoObservation" / "action": Literally what you SEE in the original video at that timestamp (so the user can verify you understood the original video).\n' +
      'B) "imagePrompt": A dedicated, standalone AI image-generation prompt specifying camera angle, pose, lighting, and subjects so an image generator can draw that exact frame.\n' +
      'Divide the ' + totalSec + 's video into ' + suggestedSegs + ' continuous segments ending at EXACTLY ' + totalSec + 's with ZERO gaps, and inside each segment provide 4 sequential panels in "microShots".\n' +
      (userNotes ? ('CRITICAL USER DIRECTOR PROMPT (APPLY TO NAMES, STYLE & DESCRIPTIONS): "' + userNotes + '"\n') : '') +
      'Return ONLY valid JSON: {"storySummary":"Literal summary of what happens in the video","fullScript":"Complete scene-by-scene breakdown from 0s to ' + totalSec + 's","characters":[{"name":"EXACT_NAME","type":"Character | Location | Prop","videoObservation":"How this character/location/prop looks in the video","imagePrompt":"Detailed standalone portrait or environment image prompt","visual":"Detailed standalone portrait or environment image prompt"}],"episodes":[{"timeRange":"0-6s","durationSec":6,"character":"PRIMARY","charactersInScene":["ALL_VISIBLE_NAMES"],"microShots":[{"time":"0-1.5s","action":"Literal action seen in the video at this timestamp","elements":["ALL_VISIBLE_NAMES"],"imagePrompt":"Detailed standalone image generation prompt with camera angle, pose, and environment"}],"storyboardPrompt":"Detailed composition prompt","deepScript":"Literal frame-by-frame script for this segment","scene":"Video motion prompt preserving exact choreography."}]}';

    const parts = [
      { inline_data: { mime_type: mime, data: b64 } },
      { text: sysText }
    ];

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
              const em = String(ep.timeRange || '').match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/);
              let endSec = em ? Math.round(parseFloat(em[2])) : (cursor + (parseInt(ep.durationSec) || 6));
              if (idx === p.episodes.length - 1 || endSec > totalSec) endSec = totalSec;
              if (endSec <= cursor) endSec = Math.min(totalSec, cursor + 1);
              ep.timeRange = cursor + '-' + endSec + 's';
              ep.durationSec = Math.max(1, endSec - cursor);
              if (Array.isArray(ep.microShots) && ep.microShots.length) {
                const step = ep.durationSec / ep.microShots.length;
                ep.microShots.forEach((ms, mIdx) => {
                  const sT = Math.round((cursor + mIdx * step) * 10) / 10;
                  const eT = mIdx === ep.microShots.length - 1 ? endSec : Math.round((cursor + (mIdx + 1) * step) * 10) / 10;
                  ms.time = sT + '-' + eT + 's';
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
    const { sheet, episodes, storySummary, fullScript, userPrompt, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });
    const uploaded = (sheet || []).filter(c => c.img && c.img.startsWith('data:image'));
    const notes = String(userPrompt || '').trim();
    if (!uploaded.length && !notes) return res.status(400).json({ error: 'Upload at least 1 custom image (+ Upload) OR write your prompt instructions first!' });

    const parts = [];
    uploaded.forEach((c, idx) => {
      parts.push({ text: 'Replacement Image #' + (idx + 1) + ' replacing old slot "' + c.name + '" (' + (c.type || 'Asset') + '):' });
      parts.push({ inline_data: { mime_type: 'image/jpeg', data: c.img.split(',')[1] } });
    });

    const compactEps = (episodes || []).map((e, i) => ({
      idx: i,
      timeRange: e.timeRange,
      scene: e.scene,
      deepScript: e.deepScript || '',
      microShots: (e.microShots || []).map(m => ({ time: m.time, action: m.action, imagePrompt: m.imagePrompt || m.prompt || '' }))
    }));

    const sysText = 'You are a Hollywood Cinematographer & Continuity Prompt Writer.\n' +
      'NEVER write "..." or repeat words (e.g., never repeat location names twice).\n' +
      (notes ? ('CRITICAL USER DIRECTOR PROMPT (HIGHEST PRIORITY — APPLY TO EVERY FRAME & DESCRIPTION):\n"' + notes + '"\n\n') : '') +
      '1) Look closely at the uploaded replacement image(s) AND the User Director Prompt above.\n' +
      '2) For each slot in "characters", assign a clean, single NEW name (e.g., "Horned Warrior", "Elder Warlord", "Red Rock Canyon") and write a clean, vivid "imagePrompt" describing ONLY what is visible in the uploaded image.\n' +
      '3) Rewrite EVERY field cleanly:\n' +
      '   - "action": 1 crisp, natural sentence describing the exact physical movement from the video using the NEW cast names.\n' +
      '   - "imagePrompt": A clean, natural 1-2 sentence AI image prompt written like a film director (Camera angle + exact physical pose from video + exact visual look of the new cast & environment + lighting). Do NOT repeat any noun twice.\n' +
      'Input Data:\n' + JSON.stringify({ storySummary, characters: sheet.map(c => ({ oldName: c.name, type: c.type, videoObservation: c.videoObservation || c.visual, imagePrompt: c.imagePrompt || c.visual, replaced: !!c.img })), episodes: compactEps }) + '\n' +
      'Return ONLY clean valid JSON: {"storySummary":"Clean 2-sentence summary","characters":[{"name":"Clean single name","videoObservation":"Clean role description","imagePrompt":"Clean visual prompt matching uploaded image","visual":"Clean visual prompt matching uploaded image"}],"episodes":[{"idx":0,"scene":"Clean cinematic video prompt","deepScript":"Clean frame-by-frame script","microShots":[{"time":"0-1.5s","action":"Clean 1-sentence video action with new cast names","imagePrompt":"Clean, non-repetitive cinematic image generation prompt matching exact pose, new cast, and environment"}]}]}';
    parts.push({ text: sysText });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35000);
    let lastErr = 'Timed out or failed to apply prompt & cast.';
    try {
      for (const mdl of GEM_MODELS) {
        const r = await fetch(gemHost + '/v1beta/models/' + mdl + ':generateContent?key=' + encodeURIComponent(apiKey), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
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
            const nameMap = {};
            (sheet || []).forEach((oldC, i) => {
              const newC = (p.characters || [])[i];
              if (newC && newC.name && oldC.name !== newC.name) nameMap[oldC.name] = newC.name;
            });
            const cleanStr = str => {
              let out = String(str || '');
              Object.keys(nameMap).sort((a, b) => b.length - a.length).forEach(oldN => {
                const re = new RegExp('\\b' + oldN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi');
                out = out.replace(re, nameMap[oldN]);
              });
              return out.replace(/\b(\w+(?:\s+\w+){0,3})\s+\1\b/gi, '$1');
            };
            const mapNames = arr => (arr || []).map(n => nameMap[n] || cleanStr(n));
            const mergedEps = (episodes || []).map((orig, i) => {
              const upd = (p.episodes || []).find(x => x.idx === i) || (p.episodes || [])[i] || {};
              const mergedMicro = (orig.microShots || []).map((om, k) => {
                const um = (upd.microShots || [])[k] || {};
                const newAct = cleanStr(um.action || om.action);
                const newImgPrm = cleanStr(um.imagePrompt || um.prompt || om.imagePrompt || om.prompt);
                return { ...om, action: newAct, imagePrompt: newImgPrm, prompt: newImgPrm, elements: mapNames(om.elements) };
              });
              return { ...orig, charactersInScene: mapNames(orig.charactersInScene), scene: cleanStr(upd.scene || orig.scene), deepScript: cleanStr(upd.deepScript || upd.scene || orig.deepScript), microShots: mergedMicro };
            });
            const rebuiltFull = cleanStr(p.storySummary || storySummary) + '\n\n' + mergedEps.map(e => '=== ' + e.timeRange + ' ===\n' + e.deepScript).join('\n\n');
            clearTimeout(timer);
            return res.json({ storySummary: cleanStr(p.storySummary || storySummary), fullScript: rebuiltFull, characters: p.characters || sheet, episodes: mergedEps });
          } catch (e) { lastErr = e.message; }
        }
      }
    } finally { clearTimeout(timer); }
    res.status(500).json({ error: lastErr });
  } catch (e) { res.status(500).json({ error: e.name === 'AbortError' ? 'Request took too long. Try again with 1-2 images.' : e.message }); }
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
    const { provider, prompt, aspectRatio, resolution, openaiKey, geminiKey, apiKey, model, refImgs, castProfiles, videoFrame } = req.body;
    const url = provider === 'gemini' ? await callFreeImg(prompt, aspectRatio, resolution, geminiKey, apiKey, refImgs, castProfiles, videoFrame) : await callOpenAIImg(prompt, aspectRatio, openaiKey, model);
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
            try { sheet[k].img = await callFreeImg(sheet[k].imagePrompt || sheet[k].visual, aspectRatio, resolution, gemK, apiKey, null, null, null); } catch (e) {}
          }
        }
      }
      const allSheetImgs = sheet.filter(c => c.img).map(c => c.img);
      let fallback = imageBase64 || allSheetImgs[0] || null;

      const buildIn = (txt, imgs, refVid, startFrame, segDur, beatGuide) => {
        const beats = beatGuide ? (' Follow exact frame-by-frame action escalation: ' + beatGuide + '.') : '';
        const userNote = prompt && prompt !== txt ? (' Director Instructions: ' + prompt + '.') : '';
        const p = txt + userNote + beats + qPromptTag + (enableAudio ? ', realistic sound effects' : '') + ', full-color live-action cinema';
        const d = Math.min(15, Math.max(4, parseInt(segDur) || parseInt(duration) || 10));
        const primaryFrame = startFrame || imgs[0] || null;
        if (refVid) {
          const sp = 'CRITICAL MOTION & SCENE LOCK: Preserve 100% of the exact camera movement, blocking, choreography, timing, and physics from the reference video without altering anything except placing the custom subjects/environments from the reference images into those exact roles. ' + p;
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
        const url = await callReplicate(model, buildIn(prompt, imgs, null, null, duration, ''), apiKey, job);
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

          const beatGuide = Array.isArray(it.microShots) ? it.microShots.map(m => '[' + (m.time || '') + '] ' + (m.imagePrompt || m.action || '')).join(' -> ') : '';
          const firstMicroImg = Array.isArray(it.microShots) && it.microShots[0]?.img ? it.microShots[0].img : (sImgs[0] || fallback || null);
          const rangeLbl = it.timeRange ? (' [' + it.timeRange + ']') : '';
          job.stepText = (isProMovie || isVidClone) ? ('Rendering Shot ' + (i + 1) + '/' + scenes.length + rangeLbl + ' (' + (resolution || '720p') + ')...') : ('Rendering Ep ' + (i + 1) + '/' + scenes.length + '...');
          job.progress = Math.round(25 + ((i / scenes.length) * 65));
          const url = await callReplicate(model, buildIn(it.scene, sImgs, isVidClone ? refVideoBase64 : null, firstMicroImg, it.durationSec, beatGuide), apiKey, job);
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

async function callFreeImg(prompt, ar, res, gemKey, repKey, refImgs, castProfiles, videoFrame) {
  const qTag = res === '4K' ? ', 4K UHD ultra-sharp' : (res === '1080p' ? ', 1080p Full HD' : '');
  const castTxt = Array.isArray(castProfiles) && castProfiles.length ? (' Cast & Environment: ' + castProfiles.join(' | ') + '.') : '';
  const p = (videoFrame
    ? 'Using Image 1 ONLY for body pose, camera angle, and composition layout, generate a NEW scene matching this exact Image Prompt: ' + prompt + '.' + castTxt + ' Replace all characters and scenery with the EXACT people and environment shown in the subsequent reference images.'
    : prompt + castTxt) + ', full-color live-action cinema still, 35mm lens, dramatic lighting, no white wall' + qTag;

  if (gemKey && (videoFrame || (Array.isArray(refImgs) && refImgs.length))) {
    try {
      const parts = [];
      if (videoFrame && videoFrame.startsWith('data:image')) {
        parts.push({ text: 'Image 1 (Pose & Camera Angle Reference Only):' });
        parts.push({ inline_data: { mime_type: 'image/jpeg', data: videoFrame.split(',')[1] } });
      }
      (refImgs || []).slice(0, 3).forEach((im, idx) => {
        if (im && im.startsWith('data:image')) {
          parts.push({ text: 'Target Cast/Environment Reference #' + (idx + 1) + ':' });
          parts.push({ inline_data: { mime_type: 'image/jpeg', data: im.split(',')[1] } });
        }
      });
      parts.push({ text: p });
      const r = await fetch(gemHost + '/v1beta/models/gemini-2.5-flash-image:generateContent?key=' + encodeURIComponent(gemKey), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }] })
      });
      if (r.ok) {
        const d = await r.json();
        const imgPart = (d.candidates?.[0]?.content?.parts || []).find(pt => pt.inlineData || pt.inline_data);
        const b64 = imgPart?.inlineData?.data || imgPart?.inline_data?.data;
        const mime = imgPart?.inlineData?.mimeType || imgPart?.inline_data?.mime_type || 'image/png';
        if (b64) return 'data:' + mime + ';base64,' + b64;
      }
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
    name, type: 'Character', videoObservation: 'Appears in story scene', imagePrompt: 'Medium portrait of ' + name + ' inside story environment: ' + story.slice(0, 160), visual: 'Medium portrait of ' + name
  }));
  characters.push({ name: 'Main Environment', type: 'Location', videoObservation: 'Primary story setting', imagePrompt: 'Wide establishing shot of the environment: ' + story.slice(0, 180), visual: 'Wide shot of setting' });
  const sents = story.split(/[.!?]+/).map(s => s.trim()).filter(s => s.length > 6);
  const episodes = Array.from({ length: n }, (_, i) => {
    const ch = sents[i % Math.max(1, sents.length)] || story;
    const inv = characters.map(c => c.name);
    return {
      timeRange: (i * 10) + '-' + ((i + 1) * 10) + 's',
      durationSec: 10,
      character: inv[0],
      charactersInScene: inv,
      microShots: [{ time: (i * 10) + '-' + ((i + 1) * 10) + 's', action: ch, elements: inv, imagePrompt: 'Dynamic tracking shot: ' + ch }],
      storyboardPrompt: 'Dynamic tracking shot: ' + ch,
      scene: ch + '. Live-action cinema, smooth tracking shot, 24fps.'
    };
  });
  return { characters, episodes };
}

async function aiBreakdown(story, count, apiKey) {
  if (apiKey && story) {
    const prompt = 'You are an Action Film Pre-Vis Storyboard Director.\n' +
      'Extract EVERY visible character, opponent, prop, and location.\n' +
      'Break the story into ' + count + ' sequential 10s segments. Inside each segment list 4 rapid beat-by-beat panels in "microShots" (every 2-2.5 seconds).\n' +
      'NEVER output placeholder ellipsis "..." in any field—write complete, rich English sentences.\n' +
      'Story: "' + story + '"\n' +
      'Return ONLY valid JSON: {"characters":[{"name":"EXACT_NAME","type":"Character | Location | Prop","videoObservation":"Role in story","imagePrompt":"Full detailed image generation prompt","visual":"Full detailed image generation prompt"}],"episodes":[{"timeRange":"0-10s","durationSec":10,"character":"PRIMARY_SUBJECT","charactersInScene":["ALL_NAMES"],"microShots":[{"time":"0-2s","action":"Story beat description","elements":["NAMES"],"imagePrompt":"Full image generation prompt with camera framing and pose"}],"storyboardPrompt":"Full image prompt","scene":"Cinematic video prompt."}]}';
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
    const { videoBase64, videoMime, userNotes, videoDuration, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });
    if (!videoBase64) return res.status(400).json({ error: 'No video data received.' });

    const totalSec = Math.max(1, Math.round(parseFloat(videoDuration) || 10));
    const suggestedSegs = totalSec <= 12 ? 1 : Math.min(10, Math.max(2, Math.round(totalSec / 6)));
    const b64 = videoBase64.includes(',') ? videoBase64.split(',')[1] : videoBase64;
    const mime = videoMime || 'video/mp4';

    const sysText = 'Watch this attached video carefully from 0.0s to ' + totalSec + '.0s.\n' +
      'NEVER write "..." or placeholders in any field! Every field must contain full descriptive sentences.\n' +
      'Provide TWO distinct descriptions for every character/environment and every micro-shot:\n' +
      'A) "videoObservation" / "action": Literally what you SEE in the original video at that timestamp (so the user can verify you understood the original video).\n' +
      'B) "imagePrompt": A dedicated, standalone AI image-generation prompt specifying camera angle, pose, lighting, and subjects so an image generator can draw that exact frame.\n' +
      'Divide the ' + totalSec + 's video into ' + suggestedSegs + ' continuous segments ending at EXACTLY ' + totalSec + 's with ZERO gaps, and inside each segment provide 4 sequential panels in "microShots".\n' +
      (userNotes ? ('CRITICAL USER DIRECTOR PROMPT (APPLY TO NAMES, STYLE & DESCRIPTIONS): "' + userNotes + '"\n') : '') +
      'Return ONLY valid JSON: {"storySummary":"Literal summary of what happens in the video","fullScript":"Complete scene-by-scene breakdown from 0s to ' + totalSec + 's","characters":[{"name":"EXACT_NAME","type":"Character | Location | Prop","videoObservation":"How this character/location/prop looks in the video","imagePrompt":"Detailed standalone portrait or environment image prompt","visual":"Detailed standalone portrait or environment image prompt"}],"episodes":[{"timeRange":"0-6s","durationSec":6,"character":"PRIMARY","charactersInScene":["ALL_VISIBLE_NAMES"],"microShots":[{"time":"0-1.5s","action":"Literal action seen in the video at this timestamp","elements":["ALL_VISIBLE_NAMES"],"imagePrompt":"Detailed standalone image generation prompt with camera angle, pose, and environment"}],"storyboardPrompt":"Detailed composition prompt","deepScript":"Literal frame-by-frame script for this segment","scene":"Video motion prompt preserving exact choreography."}]}';

    const parts = [
      { inline_data: { mime_type: mime, data: b64 } },
      { text: sysText }
    ];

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
              const em = String(ep.timeRange || '').match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/);
              let endSec = em ? Math.round(parseFloat(em[2])) : (cursor + (parseInt(ep.durationSec) || 6));
              if (idx === p.episodes.length - 1 || endSec > totalSec) endSec = totalSec;
              if (endSec <= cursor) endSec = Math.min(totalSec, cursor + 1);
              ep.timeRange = cursor + '-' + endSec + 's';
              ep.durationSec = Math.max(1, endSec - cursor);
              if (Array.isArray(ep.microShots) && ep.microShots.length) {
                const step = ep.durationSec / ep.microShots.length;
                ep.microShots.forEach((ms, mIdx) => {
                  const sT = Math.round((cursor + mIdx * step) * 10) / 10;
                  const eT = mIdx === ep.microShots.length - 1 ? endSec : Math.round((cursor + (mIdx + 1) * step) * 10) / 10;
                  ms.time = sT + '-' + eT + 's';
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
    const { sheet, episodes, storySummary, fullScript, userPrompt, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });
    const uploaded = (sheet || []).filter(c => c.img && c.img.startsWith('data:image'));
    const notes = String(userPrompt || '').trim();
    if (!uploaded.length && !notes) return res.status(400).json({ error: 'Upload at least 1 custom image (+ Upload) OR write your prompt instructions first!' });

    const parts = [];
    uploaded.forEach((c, idx) => {
      parts.push({ text: 'Replacement Image #' + (idx + 1) + ' replacing old slot "' + c.name + '" (' + (c.type || 'Asset') + '):' });
      parts.push({ inline_data: { mime_type: 'image/jpeg', data: c.img.split(',')[1] } });
    });

    const compactEps = (episodes || []).map((e, i) => ({
      idx: i,
      timeRange: e.timeRange,
      scene: e.scene,
      deepScript: e.deepScript || '',
      microShots: (e.microShots || []).map(m => ({ time: m.time, action: m.action, imagePrompt: m.imagePrompt || m.prompt || '' }))
    }));

    const sysText = 'You are a Hollywood Cinematographer & Continuity Prompt Writer.\n' +
      'NEVER write "..." or repeat words (e.g., never repeat location names twice).\n' +
      (notes ? ('CRITICAL USER DIRECTOR PROMPT (HIGHEST PRIORITY — APPLY TO EVERY FRAME & DESCRIPTION):\n"' + notes + '"\n\n') : '') +
      '1) Look closely at the uploaded replacement image(s) AND the User Director Prompt above.\n' +
      '2) For each slot in "characters", assign a clean, single NEW name (e.g., "Horned Warrior", "Elder Warlord", "Red Rock Canyon") and write a clean, vivid "imagePrompt" describing ONLY what is visible in the uploaded image.\n' +
      '3) Rewrite EVERY field cleanly:\n' +
      '   - "action": 1 crisp, natural sentence describing the exact physical movement from the video using the NEW cast names.\n' +
      '   - "imagePrompt": A clean, natural 1-2 sentence AI image prompt written like a film director (Camera angle + exact physical pose from video + exact visual look of the new cast & environment + lighting). Do NOT repeat any noun twice.\n' +
      'Input Data:\n' + JSON.stringify({ storySummary, characters: sheet.map(c => ({ oldName: c.name, type: c.type, videoObservation: c.videoObservation || c.visual, imagePrompt: c.imagePrompt || c.visual, replaced: !!c.img })), episodes: compactEps }) + '\n' +
      'Return ONLY clean valid JSON: {"storySummary":"Clean 2-sentence summary","characters":[{"name":"Clean single name","videoObservation":"Clean role description","imagePrompt":"Clean visual prompt matching uploaded image","visual":"Clean visual prompt matching uploaded image"}],"episodes":[{"idx":0,"scene":"Clean cinematic video prompt","deepScript":"Clean frame-by-frame script","microShots":[{"time":"0-1.5s","action":"Clean 1-sentence video action with new cast names","imagePrompt":"Clean, non-repetitive cinematic image generation prompt matching exact pose, new cast, and environment"}]}]}';
    parts.push({ text: sysText });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35000);
    let lastErr = 'Timed out or failed to apply prompt & cast.';
    try {
      for (const mdl of GEM_MODELS) {
        const r = await fetch(gemHost + '/v1beta/models/' + mdl + ':generateContent?key=' + encodeURIComponent(apiKey), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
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
            const nameMap = {};
            (sheet || []).forEach((oldC, i) => {
              const newC = (p.characters || [])[i];
              if (newC && newC.name && oldC.name !== newC.name) nameMap[oldC.name] = newC.name;
            });
            const cleanStr = str => {
              let out = String(str || '');
              Object.keys(nameMap).sort((a, b) => b.length - a.length).forEach(oldN => {
                const re = new RegExp('\\b' + oldN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi');
                out = out.replace(re, nameMap[oldN]);
              });
              return out.replace(/\b(\w+(?:\s+\w+){0,3})\s+\1\b/gi, '$1');
            };
            const mapNames = arr => (arr || []).map(n => nameMap[n] || cleanStr(n));
            const mergedEps = (episodes || []).map((orig, i) => {
              const upd = (p.episodes || []).find(x => x.idx === i) || (p.episodes || [])[i] || {};
              const mergedMicro = (orig.microShots || []).map((om, k) => {
                const um = (upd.microShots || [])[k] || {};
                const newAct = cleanStr(um.action || om.action);
                const newImgPrm = cleanStr(um.imagePrompt || um.prompt || om.imagePrompt || om.prompt);
                return { ...om, action: newAct, imagePrompt: newImgPrm, prompt: newImgPrm, elements: mapNames(om.elements) };
              });
              return { ...orig, charactersInScene: mapNames(orig.charactersInScene), scene: cleanStr(upd.scene || orig.scene), deepScript: cleanStr(upd.deepScript || upd.scene || orig.deepScript), microShots: mergedMicro };
            });
            const rebuiltFull = cleanStr(p.storySummary || storySummary) + '\n\n' + mergedEps.map(e => '=== ' + e.timeRange + ' ===\n' + e.deepScript).join('\n\n');
            clearTimeout(timer);
            return res.json({ storySummary: cleanStr(p.storySummary || storySummary), fullScript: rebuiltFull, characters: p.characters || sheet, episodes: mergedEps });
          } catch (e) { lastErr = e.message; }
        }
      }
    } finally { clearTimeout(timer); }
    res.status(500).json({ error: lastErr });
  } catch (e) { res.status(500).json({ error: e.name === 'AbortError' ? 'Request took too long. Try again with 1-2 images.' : e.message }); }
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
    const { provider, prompt, aspectRatio, resolution, openaiKey, geminiKey, apiKey, model, refImgs, castProfiles, videoFrame } = req.body;
    const url = provider === 'gemini' ? await callFreeImg(prompt, aspectRatio, resolution, geminiKey, apiKey, refImgs, castProfiles, videoFrame) : await callOpenAIImg(prompt, aspectRatio, openaiKey, model);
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
            try { sheet[k].img = await callFreeImg(sheet[k].imagePrompt || sheet[k].visual, aspectRatio, resolution, gemK, apiKey, null, null, null); } catch (e) {}
          }
        }
      }
      const allSheetImgs = sheet.filter(c => c.img).map(c => c.img);
      let fallback = imageBase64 || allSheetImgs[0] || null;

      const buildIn = (txt, imgs, refVid, startFrame, segDur, beatGuide) => {
        const beats = beatGuide ? (' Follow exact frame-by-frame action escalation: ' + beatGuide + '.') : '';
        const userNote = prompt && prompt !== txt ? (' Director Instructions: ' + prompt + '.') : '';
        const p = txt + userNote + beats + qPromptTag + (enableAudio ? ', realistic sound effects' : '') + ', full-color live-action cinema';
        const d = Math.min(15, Math.max(4, parseInt(segDur) || parseInt(duration) || 10));
        const primaryFrame = startFrame || imgs[0] || null;
        if (refVid) {
          const sp = 'CRITICAL MOTION & SCENE LOCK: Preserve 100% of the exact camera movement, blocking, choreography, timing, and physics from the reference video without altering anything except placing the custom subjects/environments from the reference images into those exact roles. ' + p;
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
        const url = await callReplicate(model, buildIn(prompt, imgs, null, null, duration, ''), apiKey, job);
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

          const beatGuide = Array.isArray(it.microShots) ? it.microShots.map(m => '[' + (m.time || '') + '] ' + (m.imagePrompt || m.action || '')).join(' -> ') : '';
          const firstMicroImg = Array.isArray(it.microShots) && it.microShots[0]?.img ? it.microShots[0].img : (sImgs[0] || fallback || null);
          const rangeLbl = it.timeRange ? (' [' + it.timeRange + ']') : '';
          job.stepText = (isProMovie || isVidClone) ? ('Rendering Shot ' + (i + 1) + '/' + scenes.length + rangeLbl + ' (' + (resolution || '720p') + ')...') : ('Rendering Ep ' + (i + 1) + '/' + scenes.length + '...');
          job.progress = Math.round(25 + ((i / scenes.length) * 65));
          const url = await callReplicate(model, buildIn(it.scene, sImgs, isVidClone ? refVideoBase64 : null, firstMicroImg, it.durationSec, beatGuide), apiKey, job);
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
