const express = require('express');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

const app = express();
app.use(express.json({ limit: '90mb' }));
app.use(express.static(__dirname));

const jobs = {};
const repFileCache = new Map();
const repHost = ['https://', 'api.', 'replicate.com'].join('');
const oaiHost = ['https://', 'api.', 'openai.com'].join('');
const gemHost = ['https://', 'generativelanguage.', 'googleapis.com'].join('');
const polHost = ['https://', 'image.pollinations.ai', '/prompt/'].join('');
const GEM_MODELS = ['gemini-3.5-flash', 'gemini-3.5-flash-lite'];

const FORENSIC_PROMPT_RULES =
  'STRICT FIELD ROLES (DO NOT SWAP THEM!):\n' +
  '- "action" (Video Observation): Literal 1-to-2 sentence description of ONLY what physically moves inside the frame at this exact timestamp (body direction, limb movement, camera motion, speed—NO invented backstory).\n' +
  '- "imagePrompt" (Deep Forensic Reference Prompt): Write ONE seamless 5-sentence cinematic paragraph (NO numbered labels, NO copyrighted anime/movie names). MUST follow these exact rules:\n' +
  '  Sentence 1 (EXACT SHOT & PARTIAL/OFF-SCREEN FOREGROUND): State the exact camera shot/angle and describe ONLY what is physically inside the frame—if only an attacker\'s fist/wrist enters from off-screen while their body is out of frame, explicitly state "ONLY a massive fist and wrist enter from off-screen, with the attacker\'s body and face out of frame".\n' +
  '  Sentence 2 (EXACT SUBJECT POSE & GAZE): Describe the visible character\'s exact screen position (left/center/right), torso tilt, head angle, eye gaze, and exact arm/hand positions.\n' +
  '  Sentence 3 (EXACT WARDROBE & ANATOMY): Describe exact face, skin tone, mask, horns, armor, cuffs, and outfits matching the locked cast visuals.\n' +
  '  Sentence 4-5 (360-DEGREE SHARP ENVIRONMENT): Describe exact ground texture, left terrain, right terrain, overhead sky/structures, and distant horizon in sharp focus.\n';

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

function stripAnimeNames(txt) {
  return String(txt || '')
    .replace(/\b(Son\s+)?Goku\b/gi, 'the horned masked warrior')
    .replace(/\bMajin\s+Buu\b/gi, 'the towering muscular warrior')
    .replace(/\bVegeta\b/gi, 'the armored warrior')
    .replace(/\bNaruto\b/gi, 'the shinobi fighter');
}

function buildDeepSegmentScript(ep) {
  const header = '=== SEGMENT ' + (ep.timeRange || '') + ' (' + (ep.microShots || []).length + ' Events) ===\n' + (ep.scene || '');
  const shots = (ep.microShots || []).map((m, i) =>
    '\n[EVENT ' + (i + 1) + ' | ' + (m.time || '') + ']\n' +
    '• Video Action: ' + (m.action || '') + '\n' +
    '• Deep Forensic Image Prompt: ' + (m.imagePrompt || m.prompt || '') + '\n' +
    '• Elements: ' + (m.elements || []).join(', ')
  ).join('\n');
  return header + '\n' + shots;
}

async function uploadToReplicate(dataUrl, apiKey, defaultName) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  if (dataUrl.startsWith('http://') || dataUrl.startsWith('https://')) return dataUrl;
  const cacheKey = dataUrl.length + '_' + dataUrl.slice(0, 64) + '_' + dataUrl.slice(-48);
  if (repFileCache.has(cacheKey)) return repFileCache.get(cacheKey);
  const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return dataUrl;
  const mime = m[1], buf = Buffer.from(m[2], 'base64');
  const ext = mime.includes('mp4') ? 'mp4' : (mime.includes('webm') ? 'webm' : (mime.includes('png') ? 'png' : 'jpg'));
  const fd = new FormData();
  fd.append('content', new Blob([buf], { type: mime }), (defaultName || 'asset') + '.' + ext);
  const r = await fetch(repHost + '/v1/files', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + apiKey },
    body: fd
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.urls?.get) {
    if (buf.length < 18 * 1024 * 1024) return dataUrl;
    throw new Error('Replicate File Upload Error: ' + (d.detail || r.status));
  }
  repFileCache.set(cacheKey, d.urls.get);
  return d.urls.get;
}

async function trimVideoClip(videoUrlOrData, startSec, endSec, jobId) {
  const dir = path.join(__dirname, 'renders');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const inPath = path.join(dir, jobId + '_src.mp4');
  const outPath = path.join(dir, jobId + '_trim.mp4');
  if (videoUrlOrData.startsWith('data:')) {
    const b64 = videoUrlOrData.split(',')[1];
    fs.writeFileSync(inPath, Buffer.from(b64, 'base64'));
  } else {
    const r = await fetch(videoUrlOrData);
    fs.writeFileSync(inPath, Buffer.from(await r.arrayBuffer()));
  }
  const dur = Math.max(1.5, Math.min(10, (endSec - startSec) || 5));
  await new Promise((res, rej) => {
    execFile(ffmpegPath, ['-y', '-ss', String(Math.max(0, startSec)), '-i', inPath, '-t', String(dur), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-an', outPath], e => e ? rej(e) : res());
  });
  const outBuf = fs.readFileSync(outPath);
  try { fs.unlinkSync(inPath); } catch (e) {}
  try { fs.unlinkSync(outPath); } catch (e) {}
  return 'data:video/mp4;base64,' + outBuf.toString('base64');
}

async function callFreeImg(prompt, ar, res, gemKey, repKey, refImgs, castProfiles, videoFrame) {
  const qTag = res === '4K' ? ', 4K UHD ultra-sharp' : (res === '1080p' ? ', 1080p Full HD' : '');
  const cleanPrompt = stripAnimeNames(prompt);
  const castTxt = Array.isArray(castProfiles) && castProfiles.length ? (' Locked Cast & Environment Visuals: ' + stripAnimeNames(castProfiles.join(' | ')) + '.') : '';
  const p = (videoFrame
    ? 'STRICT SHOT-BY-SHOT FRAME CLONE: Image 1 is the EXACT camera frame from the original video. Copy Image 1\'s exact camera lens, framing, foreground fist/limb cropping (do NOT draw an off-screen body if only a fist appears in Image 1!), subject positions (left/right/center), head tilt, and background horizon line with 100% precision. Replace ONLY the people and scenery with the exact faces, masks, horns, skin tones, outfits, and environment shown in the subsequent reference images, following this shot description: ' + cleanPrompt + '.' + castTxt
    : cleanPrompt + castTxt) + ', photorealistic live-action film still, 35mm anamorphic lens, deep depth of field with sharp background details, natural outdoor lighting, strict character continuity' + qTag;

  if (gemKey && (videoFrame || (Array.isArray(refImgs) && refImgs.length))) {
    try {
      const parts = [];
      if (videoFrame && videoFrame.startsWith('data:image')) {
        parts.push({ text: 'Image 1 (EXACT Camera Placement, Foreground Cropping & Limb Positions from Video):' });
        parts.push({ inline_data: { mime_type: 'image/jpeg', data: videoFrame.split(',')[1] } });
      }
      (refImgs || []).slice(0, 3).forEach((im, idx) => {
        if (im && im.startsWith('data:image')) {
          parts.push({ text: 'Locked Cast/Environment Reference #' + (idx + 1) + ' (MUST match this exact face, skin tone, mask, horns, and outfit):' });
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
    body: JSON.stringify({ model: m, prompt: stripAnimeNames(prompt), n: 1, size })
  });
  const d = await res.json();
  if (!res.ok) throw new Error('ChatGPT Error: ' + (d.error?.message || JSON.stringify(d)));
  return d.data[0].b64_json ? 'data:image/png;base64,' + d.data[0].b64_json : d.data[0].url;
}

async function callReplicate(model, input, apiKey, job) {
  if (job) { job.stepText = 'Sending to ' + model + '...'; job.progress = Math.max(job.progress || 15, 20); }
  const res = await fetch(repHost + '/v1/models/' + model + '/predictions', {
    method: 'POST', headers: { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ input })
  });
  const rawTxt = await res.text();
  let pred = {};
  try { pred = JSON.parse(rawTxt); } catch (e) { throw new Error('Model (' + model + ') error: ' + rawTxt.slice(0, 140)); }
  if (!res.ok) throw new Error('Replicate (' + res.status + '): ' + (pred.detail || pred.title || JSON.stringify(pred)));
  if (job) { job.cancelUrl = pred.urls?.cancel || null; job.repKey = apiKey; job.stepText = 'Rendering on GPU (' + model + ')...'; job.progress = 38; }
  while (pred.status !== 'succeeded' && pred.status !== 'failed' && pred.status !== 'canceled') {
    if (job && job.cancelled) {
      if (pred.urls?.cancel) fetch(pred.urls.cancel, { method: 'POST', headers: { 'Authorization': 'Bearer ' + apiKey } }).catch(() => {});
      throw new Error('Stopped by user.');
    }
    await new Promise(r => setTimeout(r, 2500));
    if (job && job.cancelled) {
      if (pred.urls?.cancel) fetch(pred.urls.cancel, { method: 'POST', headers: { 'Authorization': 'Bearer ' + apiKey } }).catch(() => {});
      throw new Error('Stopped by user.');
    }
    pred = await (await fetch(pred.urls.get, { headers: { 'Authorization': 'Bearer ' + apiKey } })).json();
    if (job && job.progress < 88) job.progress += 4;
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
    const s0 = i * 10;
    const microShots = [
      { time: s0 + '-' + (s0 + 5) + 's', action: ch, elements: inv, imagePrompt: 'Beginning the sequence: ' + ch },
      { time: (s0 + 5) + '-' + (s0 + 10) + 's', action: ch, elements: inv, imagePrompt: 'Advancing closer mid-action: ' + ch }
    ];
    const ep = {
      timeRange: s0 + '-' + (s0 + 10) + 's',
      durationSec: 10,
      character: inv[0],
      charactersInScene: inv,
      microShots,
      storyboardPrompt: 'Dynamic tracking shot: ' + ch,
      scene: ch + '. Live-action cinema, smooth tracking shot, 24fps.'
    };
    ep.deepScript = buildDeepSegmentScript(ep);
    return ep;
  });
  return { characters, episodes };
}

async function aiBreakdown(story, count, apiKey) {
  if (apiKey && story) {
    const prompt = 'You are an Elite Forensic Action Film Director.\n' +
      FORENSIC_PROMPT_RULES +
      'Extract EVERY visible character, opponent, prop, and location. Break the story into ' + count + ' sequential 10s segments. Inside each segment, create as many sequential event frames in "microShots" as there are distinct action beats or camera cuts in those 10 seconds. Never output "...".\n' +
      'Story: "' + story + '"\n' +
      'Return ONLY valid JSON: {"characters":[{"name":"EXACT_NAME","type":"Character | Location | Prop","videoObservation":"Short 1-sentence role summary","imagePrompt":"Detailed 3-sentence portrait/establishing prompt","visual":"Detailed 3-sentence portrait/establishing prompt"}],"episodes":[{"timeRange":"0-10s","durationSec":10,"character":"PRIMARY_SUBJECT","charactersInScene":["ALL_NAMES"],"microShots":[{"time":"0-3s","action":"Short 1-2 sentence action summary","elements":["NAMES"],"imagePrompt":"Seamless 5-sentence photorealistic reference image paragraph"}],"storyboardPrompt":"Composition prompt","scene":"Complete 3-sentence cinematic video motion prompt."}]}';
    for (const mdl of GEM_MODELS) {
      try {
        const r = await fetch(gemHost + '/v1beta/models/' + mdl + ':generateContent?key=' + encodeURIComponent(apiKey), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json' } })
        });
        if (r.ok) {
          const d = await r.json();
          const m = (d.candidates?.[0]?.content?.parts?.[0]?.text || '').match(/\{[\s\S]*\}/);
          if (m) {
            const p = JSON.parse(m[0]);
            if (p.characters && Array.isArray(p.episodes)) {
              p.episodes.forEach(ep => { ep.deepScript = buildDeepSegmentScript(ep); });
              return p;
            }
          }
        }
      } catch (e) {}
    }
  }
  return localAnalyze(story || '', count);
}

app.post('/api/analyze-video', async (req, res) => {
  try {
    const { sampledFrames, videoBase64, videoMime, userNotes, videoDuration, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });

    const frames = Array.isArray(sampledFrames) ? sampledFrames.filter(f => f && f.img && f.img.startsWith('data:image')) : [];
    if (!frames.length && !videoBase64) return res.status(400).json({ error: 'No video frames received.' });

    const totalSec = Math.max(1, Math.round(parseFloat(videoDuration) || 10));
    const suggestedSegs = totalSec <= 10 ? 1 : Math.min(8, Math.max(2, Math.round(totalSec / 5)));

    const parts = [];
    if (frames.length) {
      frames.forEach((f, idx) => {
        parts.push({ text: 'ACTUAL VIDEO FRAME #' + (idx + 1) + ' AT TIMESTAMP ' + f.time + 's:' });
        parts.push({ inline_data: { mime_type: 'image/jpeg', data: f.img.split(',')[1] } });
      });
    } else {
      const b64 = videoBase64.includes(',') ? videoBase64.split(',')[1] : videoBase64;
      parts.push({ inline_data: { mime_type: videoMime || 'video/mp4', data: b64 } });
    }

    const sysText = 'You are an Elite Forensic Video Analyst inspecting ACTUAL frames from a ' + totalSec + 's video.\n' +
      'CRITICAL PRECISION & ZERO-HALLUCINATION RULE:\n' +
      '1) Describe ONLY the exact physical motion, camera angle, body mechanics, and timing visible in these frames—NEVER invent plot points or generic summaries!\n' +
      '2) OFF-SCREEN BODY RULE: If only an attacker\'s fist/arm enters from off-screen while their body/face is out of frame, explicitly state "ONLY a fist and wrist enter from off-screen, with the attacker\'s body out of frame".\n' +
      '3) NO ANIME/MOVIE NAMES: Assign descriptive role names (e.g., "Young Martial Artist", "Muscular Giant")—never use copyrighted character names.\n' +
      FORENSIC_PROMPT_RULES +
      'Divide the ' + totalSec + 's timeline into ' + suggestedSegs + ' continuous segments ending at EXACTLY ' + totalSec + 's with ZERO gaps.\n' +
      'Inside each segment in "episodes", list every distinct action beat or camera cut in "microShots" with exact timestamps.\n' +
      (userNotes ? ('CRITICAL USER DIRECTOR PROMPT: "' + userNotes + '"\n') : '') +
      'Return ONLY valid JSON: {"storySummary":"2-sentence literal summary of exact physical actions visible in the video","characters":[{"name":"Descriptive Name","type":"Character | Location | Prop","videoObservation":"Literal 1-sentence role & motion seen in frames","imagePrompt":"Detailed 3-sentence visual prompt matching the frames","visual":"Detailed 3-sentence visual prompt"}],"episodes":[{"timeRange":"0-5s","durationSec":5,"character":"PRIMARY","charactersInScene":["ALL_VISIBLE_NAMES"],"microShots":[{"time":"0-1.5s","action":"Literal 1-2 sentence description of exact movement, camera angle, and body positions at this timestamp","elements":["ALL_VISIBLE_NAMES"],"imagePrompt":"Seamless 5-sentence cinematic paragraph capturing exact camera shot, foreground cropping, visible limb positions, and full 360-degree environment"}],"storyboardPrompt":"Composition prompt","scene":"Detailed 3-sentence motion-locked video prompt describing exact camera movement and subject choreography so a video-to-video model replicates the exact motion."}]}';

    parts.push({ text: sysText });

    let lastErr = 'Failed to analyze video frames.';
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
              let endSec = em ? Math.round(parseFloat(em[2])) : (cursor + (parseInt(ep.durationSec) || 5));
              if (idx === p.episodes.length - 1 || endSec > totalSec) endSec = totalSec;
              if (endSec <= cursor) endSec = Math.min(totalSec, cursor + 1);
              ep.timeRange = cursor + '-' + endSec + 's';
              ep.durationSec = Math.max(1, endSec - cursor);

              if (!Array.isArray(ep.microShots) || !ep.microShots.length) {
                ep.microShots = [{
                  time: cursor + '-' + endSec + 's',
                  action: ep.scene || 'Continuous action sequence',
                  elements: ep.charactersInScene || p.characters.map(c => c.name),
                  imagePrompt: ep.storyboardPrompt || ep.scene || 'Cinematic action frame'
                }];
              } else {
                let mCursor = cursor;
                const step = ep.durationSec / ep.microShots.length;
                ep.microShots.forEach((ms, mIdx) => {
                  const mm = String(ms.time || '').match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/);
                  let mStart = mm ? Math.max(cursor, Math.min(endSec, parseFloat(mm[1]))) : Math.round((cursor + mIdx * step) * 10) / 10;
                  let mEnd = mm ? Math.max(mStart + 0.2, Math.min(endSec, parseFloat(mm[2]))) : Math.round((cursor + (mIdx + 1) * step) * 10) / 10;
                  if (mIdx === 0) mStart = cursor;
                  if (mIdx === ep.microShots.length - 1 || mEnd > endSec) mEnd = endSec;
                  if (mStart < mCursor) mStart = mCursor;
                  if (mEnd <= mStart) mEnd = Math.min(endSec, Math.round((mStart + 0.5) * 10) / 10);
                  ms.time = (Math.round(mStart * 10) / 10) + '-' + (Math.round(mEnd * 10) / 10) + 's';
                  mCursor = mEnd;
                  if (!Array.isArray(ms.elements) || !ms.elements.length) ms.elements = ep.charactersInScene || [];
                });
              }
              ep.deepScript = buildDeepSegmentScript(ep);
              cursor = endSec;
            });
            p.fullScript = 'FULL DEEP VIDEO BREAKDOWN (0-' + totalSec + 's)\n' + (p.storySummary || '') + '\n\n' + p.episodes.map(e => e.deepScript).join('\n\n');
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
    const { sheet, episodes, storySummary, userPrompt, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });
    const uploaded = (sheet || []).filter(c => c.img && c.img.startsWith('data:image'));
    const notes = String(userPrompt || '').trim();
    if (!uploaded.length && !notes) return res.status(400).json({ error: 'Upload at least 1 custom image (+ Upload) OR write your prompt instructions first!' });

    const parts = [];
    uploaded.forEach((c, idx) => {
      parts.push({ text: 'NEW Replacement Image #' + (idx + 1) + ' replacing "' + c.name + '" (' + (c.type || 'Asset') + '):' });
      parts.push({ inline_data: { mime_type: 'image/jpeg', data: c.img.split(',')[1] } });
    });

    const compactEps = (episodes || []).map((e, i) => ({
      idx: i,
      timeRange: e.timeRange,
      scene: e.scene,
      microShots: (e.microShots || []).map(m => ({ time: m.time, action: m.action }))
    }));

    const sysText = 'You are an Elite Continuity Director. ERASE all old character names and replace them with fresh descriptive names & exact visual traits from the uploaded replacement images!\n' +
      FORENSIC_PROMPT_RULES +
      (notes ? ('CRITICAL USER DIRECTOR PROMPT (HIGHEST PRIORITY): "' + notes + '"\n\n') : '') +
      'RULES:\n' +
      '1) MOTION & CAMERA LOCK: Keep the EXACT camera angle, foreground cropping (off-screen fist stays off-screen fist!), and physical choreography from the input microShots.\n' +
      '2) FULL CAST & ENV REPLACEMENT: Replace ONLY the characters and environment with the EXACT faces, skin tones, masks, horns, outfits, and scenery shown in the uploaded replacement images and User Director Prompt.\n' +
      'Input Data:\n' + JSON.stringify({ storySummary, characters: sheet.map(c => ({ oldName: c.name, type: c.type, replaced: !!c.img })), episodes: compactEps }) + '\n' +
      'Return ONLY valid JSON: {"storySummary":"Updated 2-sentence summary","characters":[{"name":"New descriptive name","videoObservation":"Short 1-sentence role summary","imagePrompt":"Detailed 3-sentence visual prompt matching uploaded image","visual":"Detailed 3-sentence visual prompt"}],"episodes":[{"idx":0,"scene":"Complete 3-sentence video-to-video motion prompt preserving original choreography with new cast & environment","microShots":[{"time":"0-1.2s","action":"Short 1-2 sentence action summary with new cast names","imagePrompt":"Seamless 5-sentence forensic reference image paragraph keeping exact camera/cropping/poses while fully describing the NEW cast visuals and NEW 360-degree environment"}]}]}';
    parts.push({ text: sysText });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let lastErr = 'Timed out or failed to apply prompt & cast.';
    try {
      for (const mdl of ['gemini-3.5-flash-lite', 'gemini-3.5-flash']) {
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
              if (newC && newC.name) {
                if (oldC.name !== newC.name) nameMap[oldC.name] = newC.name;
                newC.name = stripAnimeNames(newC.name);
                if (newC.imagePrompt) newC.imagePrompt = stripAnimeNames(newC.imagePrompt);
                if (newC.visual) newC.visual = stripAnimeNames(newC.visual);
              }
            });
            const cleanStr = str => {
              let out = String(str || '');
              Object.keys(nameMap).sort((a, b) => b.length - a.length).forEach(oldN => {
                const re = new RegExp('\\b' + oldN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi');
                out = out.replace(re, nameMap[oldN]);
              });
              out = stripAnimeNames(out);
              return out.replace(/\b(\w+(?:\s+\w+){0,3})\s+\1\b/gi, '$1');
            };
            const mapNames = arr => (arr || []).map(n => stripAnimeNames(nameMap[n] || cleanStr(n)));
            const mergedEps = (episodes || []).map((orig, i) => {
              const upd = (p.episodes || []).find(x => x.idx === i) || (p.episodes || [])[i] || {};
              const mergedMicro = (orig.microShots || []).map((om, k) => {
                const um = (upd.microShots || [])[k] || {};
                const newAct = cleanStr(um.action || om.action);
                const newImgPrm = cleanStr(um.imagePrompt || um.prompt || om.imagePrompt || om.prompt);
                return { ...om, action: newAct, imagePrompt: newImgPrm, prompt: newImgPrm, elements: mapNames(om.elements) };
              });
              const epObj = { ...orig, charactersInScene: mapNames(orig.charactersInScene), scene: cleanStr(upd.scene || orig.scene), microShots: mergedMicro };
              epObj.deepScript = buildDeepSegmentScript(epObj);
              return epObj;
            });
            const rebuiltFull = 'FULL DEEP VIDEO BREAKDOWN\n' + cleanStr(p.storySummary || storySummary) + '\n\n' + mergedEps.map(e => e.deepScript).join('\n\n');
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
  jobs[jobId] = { id: jobId, status: 'running', progress: 8, stepText: 'Preparing assets & video...', videos: [], error: null, cancelled: false };
  res.json({ jobId });
  (async () => {
    const job = jobs[jobId];
    try {
      const sheet = Array.isArray(characterSheet) ? JSON.parse(JSON.stringify(characterSheet)) : [];
      const gemK = process.env.GEMINI_API_KEY || geminiKey;
      const vidRes = (resolution === '4K' || resolution === '1080p') ? '1080p' : '720p';
      const qPromptTag = resolution === '4K' ? ', 4K UHD ultra-sharp cinema' : (resolution === '1080p' ? ', 1080p Full HD' : '');

      if (autoImage) {
        if (!sheet.length) (await aiBreakdown(idea || prompt, parseInt(count) || 3, gemK)).characters.forEach(c => sheet.push(c));
        for (let k = 0; k < sheet.length; k++) {
          if (job.cancelled) throw new Error('Stopped by user.');
          if (!sheet[k].img) {
            job.stepText = 'Generating Asset ' + (k + 1) + '/' + sheet.length + ': ' + sheet[k].name + '...';
            try { sheet[k].img = await callFreeImg(sheet[k].imagePrompt || sheet[k].visual, aspectRatio, resolution, gemK, apiKey, null, null, null); } catch (e) {}
          }
        }
      }

      job.stepText = 'Uploading Cast & Env images to GPU cloud...';
      job.progress = 14;
      const uploadedSheetUrls = [];
      for (let k = 0; k < sheet.length; k++) {
        if (sheet[k].img) {
          sheet[k].repUrl = await uploadToReplicate(sheet[k].img, apiKey, 'cast_' + k);
          if (sheet[k].repUrl) uploadedSheetUrls.push(sheet[k].repUrl);
        }
      }
      let fallback = imageBase64 ? await uploadToReplicate(imageBase64, apiKey, 'ref_img') : (uploadedSheetUrls[0] || null);

      const buildIn = async (txt, sImgUrls, vidClipUrl, startFrameUrl, endFrameUrl, segDur, beatGuide) => {
        const beats = beatGuide ? (' Exact frame-by-frame motion choreography: ' + stripAnimeNames(beatGuide) + '.') : '';
        const userNote = prompt && prompt !== txt ? (' Director notes: ' + stripAnimeNames(prompt) + '.') : '';
        const baseP = stripAnimeNames(txt) + userNote + beats + qPromptTag + (enableAudio ? ', realistic sound effects' : '') + ', photorealistic live-action cinema';
        const d = (parseInt(segDur) || parseInt(duration) || 5) > 7 ? 10 : 5;
        const primaryFrame = startFrameUrl || sImgUrls[0] || null;

        if (vidClipUrl) {
          const v2vPrompt = 'STRICT VIDEO-TO-VIDEO MOTION & CAMERA LOCK: Replicate 100% of the exact physical movement, timing, camera angle, framing, and action choreography from the input reference video, changing ONLY the characters and environment to match the provided reference images and description: ' + baseP;
          if (model.includes('kling-o1')) {
            const inp = { prompt: v2vPrompt, video: vidClipUrl, aspect_ratio: aspectRatio || '16:9', mode: vidRes === '1080p' ? 'pro' : 'standard' };
            if (sImgUrls.length) inp.reference_images = sImgUrls.slice(0, 4);
            else if (primaryFrame) inp.start_image = primaryFrame;
            return inp;
          }
          if (model.includes('gen-4-aleph')) {
            const inp = { prompt: v2vPrompt, video: vidClipUrl, aspect_ratio: aspectRatio || '16:9' };
            if (primaryFrame) inp.reference_image = primaryFrame;
            return inp;
          }
          if (model.includes('wan-2.1-v2v')) {
            return { prompt: v2vPrompt, video: vidClipUrl, strength: 0.72, aspect_ratio: aspectRatio || '16:9' };
          }
          if (model.includes('seedance')) {
            const inp = { prompt: v2vPrompt, duration: d, aspect_ratio: aspectRatio || '16:9', resolution: vidRes };
            if (primaryFrame) inp.image = primaryFrame;
            if (endFrameUrl && endFrameUrl !== primaryFrame) inp.last_frame_image = endFrameUrl;
            if (sImgUrls.length) inp.reference_images = sImgUrls.slice(0, 4);
            return inp;
          }
          const inp = { prompt: v2vPrompt, duration: d, aspect_ratio: aspectRatio || '16:9', mode: vidRes === '1080p' ? 'pro' : 'standard' };
          if (primaryFrame) inp.start_image = primaryFrame;
          if (endFrameUrl && endFrameUrl !== primaryFrame) inp.tail_image = endFrameUrl;
          return inp;
        }

        if (model.includes('minimax/video-01')) return primaryFrame ? { prompt: baseP, first_frame_image: primaryFrame, prompt_optimizer: true } : { prompt: baseP, prompt_optimizer: true };
        if (model.includes('seedance')) {
          const inp = { prompt: baseP, duration: d, aspect_ratio: aspectRatio || '16:9', resolution: vidRes };
          if (primaryFrame) inp.image = primaryFrame;
          if (sImgUrls.length) inp.reference_images = sImgUrls.slice(0, 4);
          return inp;
        }
        const inp = { prompt: baseP, duration: d, aspect_ratio: aspectRatio || '16:9', mode: vidRes === '1080p' ? 'pro' : 'standard' };
        if (primaryFrame) inp.start_image = primaryFrame;
        if (endFrameUrl && endFrameUrl !== primaryFrame) inp.tail_image = endFrameUrl;
        return inp;
      };

      if (mode === 'manual') {
        const imgs = uploadedSheetUrls.length ? uploadedSheetUrls : (fallback ? [fallback] : []);
        const url = await callReplicate(model, await buildIn(prompt, imgs, null, null, null, duration, ''), apiKey, job);
        job.videos.push({ title: 'Generated Shot (' + (resolution || '720p') + ')', desc: prompt, url, cost: singleUsd });
      } else {
        const num = isVidClone ? Math.max(1, (Array.isArray(plannedEpisodes) && plannedEpisodes.length) ? plannedEpisodes.length : 1) : (parseInt(count) || 3);
        let scenes = (Array.isArray(plannedEpisodes) && plannedEpisodes.length) ? plannedEpisodes.slice(0, num) : (await aiBreakdown(idea || prompt, num, gemK)).episodes;
        if (isVidClone && !refVideoBase64) throw new Error('Reference Video is required in Vid Clone mode!');
        if (isVidClone && !uploadedSheetUrls.length && !fallback) throw new Error('Upload or generate at least 1 custom Cast/Env image in the sheet!');

        const urls = [];
        for (let i = 0; i < scenes.length; i++) {
          if (job.cancelled) throw new Error('Stopped by user.');
          const it = typeof scenes[i] === 'string' ? { character: '', charactersInScene: [], scene: scenes[i] } : scenes[i];
          const names = Array.isArray(it.charactersInScene) && it.charactersInScene.length ? it.charactersInScene : (it.character ? [it.character] : []);
          const sImgs = [];
          names.forEach(nm => { const f = sheet.find(c => c.repUrl && c.name.toLowerCase().includes(nm.toLowerCase())); if (f && !sImgs.includes(f.repUrl)) sImgs.push(f.repUrl); });
          uploadedSheetUrls.forEach(im => { if (!sImgs.includes(im) && sImgs.length < 4) sImgs.push(im); });
          if (!sImgs.length && fallback) sImgs.push(fallback);

          let segVidUrl = null;
          if (isVidClone && refVideoBase64) {
            job.stepText = 'Trimming & locking motion for segment ' + (it.timeRange || (i + 1)) + '...';
            const tm = String(it.timeRange || '').match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/);
            const s0 = tm ? parseFloat(tm[1]) : (i * 5);
            const s1 = tm ? parseFloat(tm[2]) : (s0 + (parseFloat(it.durationSec) || 5));
            try {
              const trimmedData = await trimVideoClip(refVideoBase64, s0, s1, jobId + '_' + i);
              segVidUrl = await uploadToReplicate(trimmedData, apiKey, 'motion_seg_' + i);
            } catch (e) {
              segVidUrl = await uploadToReplicate(refVideoBase64, apiKey, 'motion_full');
            }
          }

          const beatGuide = Array.isArray(it.microShots) ? it.microShots.map(m => '[' + (m.time || '') + '] ' + (m.action || '')).join(' -> ') : '';
          const mShots = Array.isArray(it.microShots) ? it.microShots : [];
          const firstMicroImg = mShots[0]?.img ? await uploadToReplicate(mShots[0].img, apiKey, 'ms_start_' + i) : (sImgs[0] || fallback || null);
          const lastMicroImg = mShots.length > 1 && mShots[mShots.length - 1]?.img ? await uploadToReplicate(mShots[mShots.length - 1].img, apiKey, 'ms_end_' + i) : null;
          const rangeLbl = it.timeRange ? (' [' + it.timeRange + ']') : '';
          job.stepText = (isProMovie || isVidClone) ? ('Rendering Shot ' + (i + 1) + '/' + scenes.length + rangeLbl + ' (' + (resolution || '720p') + ')...') : ('Rendering Ep ' + (i + 1) + '/' + scenes.length + '...');
          job.progress = Math.round(25 + ((i / scenes.length) * 65));
          const url = await callReplicate(model, await buildIn(it.scene, sImgs, segVidUrl, firstMicroImg, lastMicroImg, it.durationSec, beatGuide), apiKey, job);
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
    } catch (e) { job.status = 'failed'; job.error = e.message; job.stepText = 'Stopped / Failed'; }
  })();
});

app.get('/api/job/:id', (req, res) => jobs[req.params.id] ? res.json(jobs[req.params.id]) : res.status(404).json({ error: 'Expired' }));
app.post('/api/job/:id/cancel', (req, res) => {
  const j = jobs[req.params.id];
  if (j) {
    j.cancelled = true;
    j.status = 'failed';
    j.error = 'Stopped by user.';
    if (j.cancelUrl && j.repKey) fetch(j.cancelUrl, { method: 'POST', headers: { 'Authorization': 'Bearer ' + j.repKey } }).catch(() => {});
  }
  res.json({ ok: true });
});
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
