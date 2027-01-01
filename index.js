const express = require('express');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

const app = express();
app.use(express.json({ limit: '80mb' }));
app.use(express.static(__dirname));

const jobs = {};
const repHost = ['https://', 'api.', 'replicate.com'].join('');
const oaiHost = ['https://', 'api.', 'openai.com'].join('');
const gemHost = ['https://', 'generativelanguage.', 'googleapis.com'].join('');
const polHost = ['https://', 'image.pollinations.ai', '/prompt/'].join('');
const GEM_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-flash'];

const FORENSIC_PROMPT_RULES =
  'STRICT FIELD ROLES (DO NOT SWAP THEM!):\n' +
  '- "action" (Video Motion Prompt for AI Video Generators): Write a rich, actionable 2-to-3 sentence Image-to-Video motion prompt describing EXACTLY what happens after the user uploads this panel image into an AI video tool (Kling/Runway/Seedance): exact body movement, limb motion, impact/reaction physics, camera movement (push-in, whip-pan, handheld shake), pacing, and cinematic SFX.\n' +
  '- "imagePrompt" (Panel Image Prompt): Write ONE seamless 5-sentence cinematic paragraph (NO numbered labels, NO copyrighted anime/movie names) derived directly from this storyboard panel\'s visual frame:\n' +
  '  Sentence 1 (EXACT SHOT & FOREGROUND): State the exact camera shot/angle and describe ONLY what is physically inside the panel—if only an attacker\'s fist/wrist enters from off-screen while their body is out of frame, explicitly state "ONLY a massive fist and wrist enter from off-screen, with the attacker\'s body and face out of frame".\n' +
  '  Sentence 2 (EXACT SUBJECT POSE & GAZE): Describe the visible character\'s exact screen position (left/center/right), torso tilt, head angle, eye gaze, and exact arm/hand positions.\n' +
  '  Sentence 3 (EXACT WARDROBE & ANATOMY): Describe exact face, skin tone, mask, horns, armor, cuffs, and outfits matching the locked cast visuals.\n' +
  '  Sentence 4-5 (360-DEGREE SHARP ENVIRONMENT & ELEMENTS): Describe exact ground texture, left terrain, right terrain, overhead sky/structures, props/elements, and distant horizon in sharp focus.\n';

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
  const header = '=== SEGMENT ' + (ep.timeRange || '') + ' (' + (ep.microShots || []).length + ' Storyboard Panels) ===\n' + (ep.scene || '');
  const shots = (ep.microShots || []).map((m, i) =>
    '\n[PANEL #' + (m.panelNum || (i + 1)) + ' | ' + (m.time || '') + ']\n' +
    '• Detected Inside Frame: ' + (m.elements || []).join(', ') + '\n' +
    '• Video Motion Prompt (For Video Tools): ' + (m.action || '') + '\n' +
    '• Panel Image Prompt: ' + (m.imagePrompt || m.prompt || '')
  ).join('\n');
  return header + '\n' + shots;
}

async function callFreeImg(prompt, ar, res, gemKey, repKey, refImgs, castProfiles, videoFrame) {
  const qTag = res === '4K' ? ', 4K UHD ultra-sharp' : (res === '1080p' ? ', 1080p Full HD' : '');
  const cleanPrompt = stripAnimeNames(prompt);
  const castTxt = Array.isArray(castProfiles) && castProfiles.length ? (' Locked Character Sheet & Environment Visuals: ' + stripAnimeNames(castProfiles.join(' | ')) + '.') : '';
  const p = (videoFrame
    ? 'STRICT CHARACTER SHEET SWAP ON ORIGINAL FRAME: Image 1 is the EXACT original storyboard frame. Completely REMOVE the original character(s) from Image 1 and replace them with the EXACT new character(s) shown in the subsequent Character Sheet Reference image(s). Keep Image 1\'s exact camera lens, framing, exact screen coordinates (left/center/right), exact body pose, limb angles, foreground fist/limb cropping (do NOT draw an off-screen body if only a fist appears in Image 1!), and background horizon line with 100% precision. Follow this panel description: ' + cleanPrompt + '.' + castTxt
    : cleanPrompt + castTxt) + ', photorealistic live-action film still, 35mm anamorphic lens, deep depth of field with sharp background details, natural outdoor lighting, strict character continuity' + qTag;

  if (gemKey && (videoFrame || (Array.isArray(refImgs) && refImgs.length))) {
    try {
      const parts = [];
      if (videoFrame && videoFrame.startsWith('data:image')) {
        parts.push({ text: 'Image 1 (ORIGINAL STORYBOARD FRAME — Copy exact pose, screen position, camera angle & foreground cropping, REMOVE old character):' });
        parts.push({ inline_data: { mime_type: 'image/jpeg', data: videoFrame.split(',')[1] } });
      }
      (refImgs || []).slice(0, 4).forEach((im, idx) => {
        if (im && im.startsWith('data:image')) {
          parts.push({ text: 'REFERENCE PHOTO #' + (idx + 1) + ' (COMPOSITE THIS EXACT SUBJECT/OBJECT INTO THE SCENE):' });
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
  throw new Error('Free image server busy. Please upload an image (+ Upload) or add a Gemini Key.');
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
  if (job) { job.stepText = 'Connecting to ' + model + '...'; job.progress = 15; }
  let res, rawTxt, pred = {};
  for (let attempt = 0; attempt < 3; attempt++) {
    res = await fetch(repHost + '/v1/models/' + model + '/predictions', {
      method: 'POST', headers: { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ input })
    });
    rawTxt = await res.text();
    try { pred = JSON.parse(rawTxt); } catch (e) { throw new Error('Model (' + model + ') error: ' + rawTxt.slice(0, 120)); }
    if (res.status === 429 && attempt < 2) {
      if (job) job.stepText = 'Replicate queue busy (429) — waiting 8s to retry...';
      await new Promise(r => setTimeout(r, 8000));
      continue;
    }
    break;
  }
  if (!res.ok) throw new Error('Replicate (' + res.status + '): ' + (pred.detail || pred.title || JSON.stringify(pred)));
  if (job) { job.cancelUrl = pred.urls?.cancel || null; job.repKey = apiKey; job.stepText = 'Rendering on GPU (' + model + ')...'; job.progress = 35; }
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
    if (job && job.progress < 85) job.progress += 4;
  }
  if (pred.status !== 'succeeded') throw new Error('Failed: ' + (pred.error || 'GPU error'));
  return Array.isArray(pred.output) ? pred.output[0] : pred.output;
}

function localAnalyze(story, count, totalSec) {
  const n = Math.max(1, parseInt(count) || 3);
  const dur = Math.max(5, parseInt(totalSec) || (n * 10));
  const segLen = Math.max(1, Math.round(dur / n));
  const stop = new Set([
    'The','This','That','These','Those','There','Their','Then','Thus','Therefore','However','Meanwhile','Behind','Because','Unaware','After','Before','When','Where','While','Every','Each','One','Two','First','Second','Third','Finally','Worse','Inside','Outside','During','Under','Over','Into','From','With','Without','Upon','Across','Through','Against','Between','Among','Until','Unless','Although','Though','Since','Once','Later','Soon','Now','Here','Today','Tonight','Yesterday','Tomorrow',
    'Movie','Title','World','Rite','Double','Life','Secret','Villain','Trap','Birth','Monster','Battle','Climax','Signature','Weapons','Powers','Weapon','Project','Super','Soldier','Living','Sacred','Arena','Ship','Earth','African','Protection','Protector','Story','Scene','Shot','Panel','Action','Video','Image','Prompt','Part','Chapter','Episode','Act','Fashion','Icon','Secretly'
  ]);
  const placeWords = new Set(['Paris','France','Boma','London','Tokyo','Nairobi','Tanzania','Kenya','Africa','City','Village','Canyon','Lab','Laboratory','Street','Rooftop']);
  const elemWords = new Set(['Shuka','Horns','Horn','Chain','Sword','Shield','Ship','Spacecraft','Remote','Serum','Dna','Skyboard','Jet','Motorcycle','Avatar','Suit','Armor']);

  const freq = {};
  (story.match(/\b[A-Z][a-z]{2,}\b/g) || []).forEach(w => {
    if (!stop.has(w) && w === w.toUpperCase()) return;
    if (!stop.has(w)) freq[w] = (freq[w] || 0) + 1;
  });

  const characters = [];
  Object.keys(freq).sort((a, b) => freq[b] - freq[a]).slice(0, 8).forEach(name => {
    if (placeWords.has(name)) {
      characters.push({ name, type: 'Environment', videoObservation: 'Key story location (' + name + ')', imagePrompt: 'Wide cinematic establishing shot of ' + name + ', photorealistic 35mm film', visual: 'Establishing shot of ' + name });
    } else if (elemWords.has(name)) {
      characters.push({ name, type: 'Element', videoObservation: 'Signature prop / element (' + name + ')', imagePrompt: 'Detailed studio close-up of ' + name + ' with dramatic lighting', visual: 'Close-up of ' + name });
    } else {
      characters.push({ name, type: 'Cast', videoObservation: 'Main character — upload a clean Character Sheet portrait for consistency', imagePrompt: 'Character sheet turnaround portrait of ' + name + ' in neutral studio lighting, front and 3/4 view', visual: 'Character sheet portrait of ' + name });
    }
  });

  if (!characters.some(c => c.type === 'Cast')) {
    characters.unshift({ name: 'Main Hero', type: 'Cast', videoObservation: 'Primary protagonist', imagePrompt: 'Character sheet portrait of the main hero in studio lighting', visual: 'Main hero portrait' });
  }
  if (!characters.some(c => c.type === 'Environment')) {
    characters.push({ name: 'Main Environment', type: 'Environment', videoObservation: 'Primary filming location', imagePrompt: 'Wide establishing shot of the main environment: ' + story.slice(0, 160), visual: 'Wide shot of setting' });
  }
  if (!characters.some(c => c.type === 'Element')) {
    characters.push({ name: 'Key Story Element', type: 'Element', videoObservation: 'Essential visual prop/element', imagePrompt: 'Close-up studio prop shot of the key story element', visual: 'Close-up of key prop' });
  }

  const sents = story.split(/[.!?]+/).map(s => s.trim()).filter(s => s.length > 8);
  let pCounter = 1;
  const episodes = Array.from({ length: n }, (_, i) => {
    const ch = sents[i % Math.max(1, sents.length)] || story;
    const inv = characters.map(c => c.name);
    const s0 = i * segLen, s1 = i === n - 1 ? dur : (i + 1) * segLen, mid = Math.round((s0 + s1) / 2);
    const microShots = [
      { panelNum: pCounter++, time: s0 + '-' + mid + 's', action: 'Animate this panel: ' + ch + '. Smooth cinematic camera push-in, natural body physics, realistic ambient sound.', elements: inv, imagePrompt: 'Establishing shot: ' + ch },
      { panelNum: pCounter++, time: mid + '-' + s1 + 's', action: 'Animate this panel: ' + ch + '. Dynamic close-up tracking motion, intense facial expression, crisp impact SFX.', elements: inv, imagePrompt: 'Close action shot: ' + ch }
    ];
    const ep = {
      timeRange: s0 + '-' + s1 + 's',
      durationSec: Math.max(1, s1 - s0),
      character: inv[0],
      charactersInScene: inv,
      microShots,
      storyboardPrompt: 'Dynamic tracking shot: ' + ch,
      scene: ch + '. Live-action cinema, smooth tracking shot, 24fps.'
    };
    ep.deepScript = buildDeepSegmentScript(ep);
    return ep;
  });
  const fullScript = 'FULL DEEP PRODUCTION SCRIPT (' + dur + 's)\n' + story + '\n\n' + episodes.map(e => e.deepScript).join('\n\n');
  return { storySummary: story, fullScript, characters, episodes };
}

async function aiBreakdown(story, count, apiKey, totalSec) {
  const dur = Math.max(5, parseInt(totalSec) || 30);
  const segCount = Math.min(12, Math.max(2, parseInt(count) || Math.ceil(dur / 10)));
  if (apiKey && story) {
    const prompt = 'You are an Elite Hollywood Story Editor, Screenwriter & AI Film Director.\n' +
      'HUMAN-LEVEL COMPREHENSION RULE: Even if the user\'s raw notes contain typos, broken English/Swahili, messy formatting, or incomplete sentences, deeply understand their true creative vision, fix narrative logic seamlessly, and extract ONLY real characters, real locations, and real props (NEVER extract adjectives, verbs, or title words like "Fashion", "Secretly", "Icon", "However", "Project" as characters!).\n' +
      FORENSIC_PROMPT_RULES +
      'Analyze the user\'s story deeply for a ' + dur + '-second production (' + segCount + ' continuous segments from 0s to ' + dur + 's). Extract:\n' +
      '1) "Cast" (ONLY actual living characters/beings—e.g. "Masai", "Mutated Official", "Boma Elders"),\n' +
      '2) "Environment" (ONLY actual locations/settings—e.g. "Boma Canyon Arena", "Paris Fashion Runway", "Secret Underground Lab"),\n' +
      '3) "Element" (ONLY actual physical objects/powers/vehicles—e.g. "Sacred Living Shuka", "Dual Chained Bull Horns", "Boma Spacecraft").\n' +
      'Break the ' + dur + 's timeline into ' + segCount + ' sequential segments ending at EXACTLY ' + dur + 's. Inside each segment, create 2 sequential storyboard panels in "microShots" where "action" is the exact Image-to-Video motion prompt.\n' +
      'User Raw Story:\n"""\n' + story + '\n"""\n' +
      'Return ONLY valid JSON: {"storySummary":"2-sentence polished cinematic logline & summary","characters":[{"name":"EXACT_REAL_NAME","type":"Cast | Environment | Element","videoObservation":"Role & visual description","imagePrompt":"Detailed 3-sentence Character Sheet / asset prompt","visual":"Detailed 3-sentence visual prompt"}],"episodes":[{"timeRange":"0-10s","durationSec":10,"character":"PRIMARY_CAST_NAME","charactersInScene":["REAL_CAST_NAMES"],"microShots":[{"time":"0-5s","action":"2-3 sentence Image-to-Video motion prompt describing exact physical movement, camera motion & SFX","elements":["REAL_ASSET_NAMES"],"imagePrompt":"Seamless 5-sentence photorealistic panel image prompt"}],"storyboardPrompt":"Composition prompt","scene":"Complete 3-sentence polished cinematic script."}]}';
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
              let pNum = 1;
              p.episodes.forEach(ep => {
                (ep.microShots || []).forEach(ms => { ms.panelNum = pNum++; });
                ep.deepScript = buildDeepSegmentScript(ep);
              });
              p.fullScript = 'FULL DEEP PRODUCTION SCRIPT (' + dur + 's)\n' + (p.storySummary || story) + '\n\n' + p.episodes.map(e => e.deepScript).join('\n\n');
              return p;
            }
          }
        }
      } catch (e) {}
    }
  }
  return localAnalyze(story || '', segCount, dur);
}
app.post('/api/analyze-video', async (req, res) => {
  try {
    const { sampledFrames, userNotes, videoDuration, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });

    const frames = Array.isArray(sampledFrames) ? sampledFrames.filter(f => f && f.img && f.img.startsWith('data:image')) : [];
    if (!frames.length) return res.status(400).json({ error: 'No video frames received.' });

    const totalSec = Math.max(1, Math.round(parseFloat(videoDuration) || 10));
    const suggestedSegs = totalSec <= 8 ? 1 : Math.min(8, Math.max(2, Math.round(totalSec / 6)));

    const parts = [];
    frames.forEach((f, idx) => {
      const nextT = frames[idx + 1] ? frames[idx + 1].time : totalSec;
      parts.push({ text: 'STORYBOARD PANEL #' + (idx + 1) + ' (frameIdx=' + idx + ', Start=' + f.time + 's -> Next Panel at ' + nextT + 's):' });
      parts.push({ inline_data: { mime_type: 'image/jpeg', data: f.img.split(',')[1] } });
    });

    const sysText = 'You are an Elite Forensic Cinematographer & Frame-by-Frame AI Video Director inspecting ' + frames.length + ' HD keyframe panels extracted from a ' + totalSec + 's video (starting at 0.0s).\n' +
      'SOLVE THESE 3 CRITICAL ACCURACY RULES WITH 100% PRECISION:\n' +
      '1) 1-TO-1 PANEL MAPPING & FORENSIC OBJECT INVENTORY: Produce EXACTLY ' + frames.length + ' panels in "microShots" (frameIdx 0 to ' + (frames.length - 1) + '). For EVERY panel, list EVERY visible object, clothing detail, prop, weapon, vehicle, lighting source, and background landmark in "elements".\n' +
      '2) PAIRED-FRAME MOTION ACCURACY ("action" = Image-to-Video Motion Prompt): Look at Panel #N AND Panel #(N+1) together! Describe the EXACT physical movement that transitions Panel #N into Panel #(N+1) while keeping the EXACT SAME environment, outfits, and lighting from Panel #N (NEVER invent a new location or new clothes!). Include exact camera movement (static, dolly push-in, pan, whip-pan, tracking) and realistic SFX.\n' +
      '3) ENVIRONMENT & COMPOSITION LOCK ("imagePrompt"): Write a 5-sentence photorealistic Image Prompt describing ONLY what is literally inside Panel #N: exact camera angle/lens, exact foreground/midground/background layout (left/center/right), exact subject pose/gaze/clothing, exact visible props, and exact locked background environment so regenerating this frame NEVER changes the setting!\n' +
      '4) OFF-SCREEN CROPPING RULE: If only an arm/fist/object enters from off-screen while the body is outside the frame, state that explicitly.\n' +
      '5) NO COPYRIGHTED NAMES: Use clear descriptive names.\n' +
      FORENSIC_PROMPT_RULES +
      'Group the ' + frames.length + ' panels into ' + suggestedSegs + ' continuous segments ending at EXACTLY ' + totalSec + 's.\n' +
      (userNotes ? ('USER DIRECTOR NOTES: "' + userNotes + '"\n') : '') +
      'Return ONLY valid JSON: {"storySummary":"2-sentence literal summary of exact physical actions & locked environment in the video","characters":[{"name":"Descriptive Name","type":"Cast | Environment | Element","videoObservation":"Exact visual details seen in video","imagePrompt":"Detailed 3-sentence visual prompt matching video appearance","visual":"Detailed 3-sentence visual prompt"}],"episodes":[{"timeRange":"0-6s","durationSec":6,"character":"PRIMARY","charactersInScene":["ALL_VISIBLE_NAMES"],"microShots":[{"frameIdx":0,"time":"0-0.8s","action":"2-3 sentence Image-to-Video motion prompt transitioning Panel #1 into Panel #2 inside the EXACT same environment","elements":["Exact visible objects, clothes, props & setting details"],"imagePrompt":"Seamless 5-sentence forensic paragraph describing ONLY what is literally visible inside Panel #1 with locked environment"}],"storyboardPrompt":"Composition prompt","scene":"Detailed 3-sentence director scene script for this segment."}]}';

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
            let cursor = 0, globalFrameCursor = 0;
            p.episodes.forEach((ep, idx) => {
              const em = String(ep.timeRange || '').match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/);
              let endSec = em ? Math.round(parseFloat(em[2])) : (cursor + (parseInt(ep.durationSec) || 6));
              if (idx === p.episodes.length - 1 || endSec > totalSec) endSec = totalSec;
              if (endSec <= cursor) endSec = Math.min(totalSec, cursor + 1);
              ep.timeRange = cursor + '-' + endSec + 's';
              ep.durationSec = Math.max(1, endSec - cursor);

              if (!Array.isArray(ep.microShots) || !ep.microShots.length) {
                const fIdx = Math.min(frames.length - 1, globalFrameCursor++);
                ep.microShots = [{
                  frameIdx: fIdx,
                  panelNum: fIdx + 1,
                  time: cursor + '-' + endSec + 's',
                  action: ep.scene || 'Animate this frame with smooth cinematic motion and realistic physics.',
                  elements: ep.charactersInScene || p.characters.map(c => c.name),
                  imagePrompt: ep.storyboardPrompt || ep.scene || 'Cinematic action frame'
                }];
              } else {
                let mCursor = cursor;
                const step = ep.durationSec / ep.microShots.length;
                ep.microShots.forEach((ms, mIdx) => {
                  const fIdx = typeof ms.frameIdx === 'number' && frames[ms.frameIdx] ? ms.frameIdx : Math.min(frames.length - 1, globalFrameCursor);
                  ms.frameIdx = fIdx;
                  ms.panelNum = globalFrameCursor + 1;
                  globalFrameCursor++;
                  const mm = String(ms.time || '').match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/);
                  let mStart = mm ? Math.max(cursor, Math.min(endSec, parseFloat(mm[1]))) : Math.round((cursor + mIdx * step) * 10) / 10;
                  let mEnd = mm ? Math.max(mStart + 0.2, Math.min(endSec, parseFloat(mm[2]))) : Math.round((cursor + (mIdx + 1) * step) * 10) / 10;
                  if (mIdx === 0) mStart = cursor;
                  if (mIdx === ep.microShots.length - 1 || mEnd > endSec) mEnd = endSec;
                  if (mStart < mCursor) mStart = mCursor;
                  if (mEnd <= mStart) mEnd = Math.min(endSec, Math.round((mStart + 0.4) * 10) / 10);
                  ms.time = (Math.round(mStart * 10) / 10) + '-' + (Math.round(mEnd * 10) / 10) + 's';
                  mCursor = mEnd;
                  if (!Array.isArray(ms.elements) || !ms.elements.length) ms.elements = ep.charactersInScene || [];
                });
              }
              ep.deepScript = buildDeepSegmentScript(ep);
              cursor = endSec;
            });
            p.fullScript = 'FULL DEEP VIDEO STORYBOARD SCRIPT (0-' + totalSec + 's)\n' + (p.storySummary || '') + '\n\n' + p.episodes.map(e => e.deepScript).join('\n\n');
            return res.json(p);
          }
        } catch (e) { lastErr = e.message; }
      }
    }
    res.status(500).json({ error: lastErr });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/inspect-panel', async (req, res) => {
  try {
    const { panelNum, timeRange, panelImg, currentAction, currentImagePrompt, segmentScene, userQuestion, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });
    if (!userQuestion) return res.status(400).json({ error: 'Please write your question or report what looks wrong in Panel #' + panelNum + '.' });

    const parts = [];
    if (panelImg && panelImg.startsWith('data:image')) {
      parts.push({ text: 'ACTUAL STORYBOARD PANEL #' + panelNum + ' (' + (timeRange || '') + ') IMAGE:' });
      parts.push({ inline_data: { mime_type: 'image/jpeg', data: panelImg.split(',')[1] } });
    }

    const sysText = 'You are an Honest, Expert Film Director & Forensic Visual Inspector auditing Panel #' + panelNum + ' (' + (timeRange || '') + ').\n' +
      'Current AI Description for Panel #' + panelNum + ':\n' +
      '- Video Motion Prompt ("action"): "' + (currentAction || '') + '"\n' +
      '- Image Prompt ("imagePrompt"): "' + (currentImagePrompt || '') + '"\n' +
      '- Segment Scene: "' + (segmentScene || '') + '"\n\n' +
      'User\'s Question / Complaint about Panel #' + panelNum + ': "' + userQuestion + '"\n\n' +
      'INSTRUCTIONS:\n' +
      '1) Compare the ACTUAL panel image carefully against the current prompts and the user\'s question.\n' +
      '2) Decide honestly:\n' +
      '   - "user_misunderstood": If the current prompt/analysis is actually accurate to what is visible in the image (e.g., due to camera angle, perspective, foreshortening, motion blur, or off-screen framing), kindly explain what is really happening in Panel #' + panelNum + ' so the user understands clearly.\n' +
      '   - "ai_corrected": If the AI genuinely made a mistake (wrong side left/right, wrong pose, missing object, wrong action, or hallucinated detail), admit the mistake clearly and provide the FIXED "fixedAction" (Video Motion Prompt), "fixedImagePrompt" (5-sentence forensic image prompt), and "fixedScene" (updated segment script).\n' +
      '3) Reply in the SAME language the user used in their question (e.g., Swahili or English) for the "explanation" field, while keeping "fixedAction", "fixedImagePrompt", and "fixedScene" in clean English for AI video/image tools.\n' +
      'Return ONLY valid JSON: {"verdict":"user_misunderstood | ai_corrected","explanation":"Clear, helpful explanation answering the user directly","fixedAction":"Corrected 2-3 sentence Video Motion Prompt (or same if accurate)","fixedImagePrompt":"Corrected 5-sentence Image Prompt (or same if accurate)","fixedScene":"Corrected 3-sentence segment scene script (or same if accurate)"}';

    parts.push({ text: sysText });

    for (const mdl of GEM_MODELS) {
      const r = await fetch(gemHost + '/v1beta/models/' + mdl + ':generateContent?key=' + encodeURIComponent(apiKey), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json' } })
      });
      if (r.ok) {
        const d = await r.json();
        const m = (d.candidates?.[0]?.content?.parts?.[0]?.text || '').match(/\{[\s\S]*\}/);
        if (m) {
          const parsed = JSON.parse(m[0]);
          if (parsed.fixedAction) parsed.fixedAction = stripAnimeNames(parsed.fixedAction);
          if (parsed.fixedImagePrompt) parsed.fixedImagePrompt = stripAnimeNames(parsed.fixedImagePrompt);
          if (parsed.fixedScene) parsed.fixedScene = stripAnimeNames(parsed.fixedScene);
          return res.json(parsed);
        }
      }
    }
    res.status(500).json({ error: 'Could not inspect Panel #' + panelNum + ' right now.' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/recharacterize', async (req, res) => {
  try {
    const { sheet, episodes, storySummary, userPrompt, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });
    const uploaded = (sheet || []).filter(c => c.img && c.img.startsWith('data:image'));
    const notes = String(userPrompt || '').trim();
    if (!uploaded.length && !notes) return res.status(400).json({ error: 'Upload at least 1 Character Sheet image (+ Upload) OR write your custom character instructions first!' });

    const parts = [];
    uploaded.forEach((c, idx) => {
      parts.push({ text: 'NEW Character Sheet / Replacement Image #' + (idx + 1) + ' replacing "' + c.name + '" (' + (c.type || 'Asset') + '):' });
      parts.push({ inline_data: { mime_type: 'image/jpeg', data: c.img.split(',')[1] } });
    });

    const compactEps = (episodes || []).map((e, i) => ({
      idx: i,
      timeRange: e.timeRange,
      scene: e.scene,
      microShots: (e.microShots || []).map((m, k) => ({ panelIdx: k, panelNum: m.panelNum || (k + 1), time: m.time, action: m.action, currentPrompt: m.imagePrompt || m.prompt || '' }))
    }));

    const sysText = 'You are an Elite Storyboard & AI Video Prompt Continuity Director. Read EVERY panel in the storyboard and UPDATE the ENTIRE STORY, EVERY VIDEO MOTION PROMPT ("action"), AND EVERY PANEL IMAGE PROMPT ("imagePrompt") when the user changes characters, environments, or elements!\n' +
      FORENSIC_PROMPT_RULES +
      (notes ? ('CRITICAL USER DIRECTOR PROMPT (HIGHEST PRIORITY): "' + notes + '"\n\n') : '') +
      'RULES:\n' +
      '1) PANEL VISUAL & POSE LOCK: Keep the EXACT camera angle, screen position (left/center/right), foreground cropping (off-screen fist stays off-screen fist!), and physical motion from each storyboard panel.\n' +
      '2) FULL STORY + VIDEO MOTION PROMPT UPDATE: Rewrite the overall storySummary, every segment scene, every panel Video Motion Prompt ("action" — describing what happens when the swapped panel image is animated in a video generator), and every panel Image Prompt ("imagePrompt") with the NEW characters, outfits, masks, horns, props, and 360-degree environment!\n' +
      'Input Data:\n' + JSON.stringify({ storySummary, characters: sheet.map(c => ({ oldName: c.name, type: c.type, replaced: !!c.img })), episodes: compactEps }) + '\n' +
      'Return ONLY valid JSON: {"storySummary":"Updated 2-sentence story summary reflecting the new characters & environment","characters":[{"name":"New descriptive name","videoObservation":"Short 1-sentence role summary","imagePrompt":"Detailed 3-sentence visual prompt matching uploaded Character Sheet","visual":"Detailed 3-sentence visual prompt"}],"episodes":[{"idx":0,"scene":"Complete 3-sentence updated story scene preserving panel choreography with the NEW cast & environment","microShots":[{"panelIdx":0,"time":"0-0.7s","action":"Updated 2-3 sentence Image-to-Video motion prompt describing exact movement, camera motion & SFX with new cast","imagePrompt":"Seamless 5-sentence forensic panel image prompt derived from this panel\'s composition while fully describing the NEW cast visuals and NEW 360-degree environment"}]}]}';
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
                const um = (upd.microShots || []).find(x => x.panelIdx === k) || (upd.microShots || [])[k] || {};
                const newAct = cleanStr(um.action || om.action);
                const newImgPrm = cleanStr(um.imagePrompt || um.prompt || om.imagePrompt || om.prompt);
                return { ...om, action: newAct, imagePrompt: newImgPrm, prompt: newImgPrm, elements: mapNames(om.elements) };
              });
              const epObj = { ...orig, charactersInScene: mapNames(orig.charactersInScene), scene: cleanStr(upd.scene || orig.scene), microShots: mergedMicro };
              epObj.deepScript = buildDeepSegmentScript(epObj);
              return epObj;
            });
            const rebuiltFull = 'FULL DEEP PRODUCTION SCRIPT\n' + cleanStr(p.storySummary || storySummary) + '\n\n' + mergedEps.map(e => e.deepScript).join('\n\n');
            clearTimeout(timer);
            return res.json({ storySummary: cleanStr(p.storySummary || storySummary), fullScript: rebuiltFull, characters: p.characters || sheet, episodes: mergedEps });
          } catch (e) { lastErr = e.message; }
        }
      }
    } finally { clearTimeout(timer); }
    res.status(500).json({ error: lastErr });
  } catch (e) { res.status(500).json({ error: e.name === 'AbortError' ? 'Request took too long. Try again with 1-2 images.' : e.message }); }
});

app.post('/api/custom-shot-slots', async (req, res) => {
  try {
    const { shotIdea, geminiKey } = req.body;
    const gemK = process.env.GEMINI_API_KEY || geminiKey;
    if (!shotIdea) return res.status(400).json({ error: 'Write a short shot idea first!' });
    let slots = ['Main Character', 'Second Subject / Object', 'Environment / Background'];
    let camAngle = 'Over-the-Shoulder (OTS) Framing';
    let camMove = 'Smooth Dolly Push-In Toward Subject';
    if (gemK) {
      const sys = 'Given this film shot idea: "' + shotIdea + '", list 3 to 4 concrete visual photo upload slots needed to composite this shot (e.g. ["Car Photo","Person Inside Car","Person Outside Window","Street Environment"]), plus best "camAngle" and "camMove". Return ONLY JSON: {"slots":["..."],"camAngle":"...","camMove":"..."}';
      for (const mdl of GEM_MODELS) {
        try {
          const r = await fetch(gemHost + '/v1beta/models/' + mdl + ':generateContent?key=' + encodeURIComponent(gemK), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts: [{ text: sys }] }], generationConfig: { responseMimeType: 'application/json' } })
          });
          if (r.ok) {
            const d = await r.json();
            const m = (d.candidates?.[0]?.content?.parts?.[0]?.text || '').match(/\{[\s\S]*\}/);
            if (m) {
              const p = JSON.parse(m[0]);
              if (Array.isArray(p.slots) && p.slots.length) slots = p.slots.slice(0, 5);
              if (p.camAngle) camAngle = p.camAngle;
              if (p.camMove) camMove = p.camMove;
              break;
            }
          }
        } catch (e) {}
      }
    }
    res.json({ slots, camAngle, camMove });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/build-template', async (req, res) => {
  try {
    const { categoryName, templateName, templateBase, slotItems, camAngle, camMove, aspectRatio, geminiKey } = req.body;
    const gemK = process.env.GEMINI_API_KEY || geminiKey;
    const items = Array.isArray(slotItems) ? slotItems : [];
    const filled = items.filter(x => (x.img && x.img.startsWith('data:image')) || (x.text && x.text.trim()));
    const hasAngle = camAngle && camAngle !== 'OFF';
    const hasMove = camMove && camMove !== 'OFF';

    if (!filled.length && !hasAngle && !hasMove) {
      return res.status(400).json({ error: 'Upload a photo OR pick a Camera Angle / Movement first!' });
    }

    const angleTxt = hasAngle ? camAngle : 'natural cinematic framing';
    const moveTxt = hasMove ? camMove : 'smooth natural camera movement';
    const slotSummary = filled.length
      ? items.map(x => x.label + ': ' + (x.text && x.text.trim() ? x.text.trim() : (x.img ? '[Reference Photo Uploaded]' : 'Default'))).join(' | ')
      : 'Cinematic film demonstration subjects inside "' + (templateName || 'Action Scene') + '"';

    let imagePrompt = 'Cinematic ' + angleTxt + ' demonstrating "' + (templateName || 'Film Shot') + '" (' + (templateBase || '') + '). Scene composition: ' + slotSummary + ', photorealistic 35mm anamorphic film still, sharp focus, dramatic cinema lighting, 8k.';
    let motionPrompt = moveTxt + ' filmed from a ' + angleTxt + ' perspective capturing "' + (templateName || 'the scene') + '" (' + slotSummary + '), realistic physical momentum, natural lighting, immersive cinematic SFX, 24fps.';
    let directorTip = 'Angle: ' + (hasAngle ? camAngle : 'OFF') + ' | Movement: ' + (hasMove ? camMove : 'OFF') + '. Copy the Image Prompt or Video Motion Prompt separately using their copy buttons.';

    const refImgs = [];
    const castProfiles = [];
    items.forEach(x => {
      if (x.img && x.img.startsWith('data:image')) {
        refImgs.push(x.img);
        castProfiles.push(x.label + (x.text ? ' (' + x.text + ')' : ''));
      }
    });

    if (gemK) {
      const parts = [];
      items.forEach((x, idx) => {
        if (x.img && x.img.startsWith('data:image')) {
          parts.push({ text: 'REFERENCE PHOTO #' + (idx + 1) + ' FOR SLOT "' + x.label + '"' + (x.text ? ' (' + x.text + ')' : '') + ':' });
          parts.push({ inline_data: { mime_type: 'image/jpeg', data: x.img.split(',')[1] } });
        }
      });
      const sys = 'You are an Elite Hollywood Cinematographer & AI Video Prompt Architect.\n' +
        'Category: "' + (categoryName || '') + '" | Shot Template: "' + (templateName || '') + '" (' + (templateBase || '') + ').\n' +
        'Camera Angle: "' + (hasAngle ? camAngle : 'Disabled / Natural') + '"\n' +
        'Camera Movement Trick: "' + (hasMove ? camMove : 'Disabled / Natural') + '"\n' +
        'Subject/Slot Details: ' + slotSummary + '\n' +
        (filled.length ? 'Inspect all uploaded photos and place those exact subjects/objects into the shot.\n' : 'No user character photos were uploaded—design an iconic, crystal-clear Hollywood demonstration scene showcasing this exact Camera Angle and Camera Movement!\n') +
        'Generate:\n' +
        '1) "imagePrompt": A 4-sentence photorealistic Image Prompt clearly depicting this exact camera angle and composition (NEVER write "[Reference Photo Uploaded]" in the prompt—describe the actual visual subjects!).\n' +
        '2) "motionPrompt": A 3-sentence Image-to-Video Motion Prompt describing exact movement, physics, and the chosen camera movement trick + sound effects.\n' +
        '3) "directorTip": 1 short tip explaining how this camera angle/movement creates cinematic impact.\n' +
        'Return ONLY valid JSON: {"imagePrompt":"...","motionPrompt":"...","directorTip":"..."}';
      parts.push({ text: sys });

      for (const mdl of GEM_MODELS) {
        try {
          const r = await fetch(gemHost + '/v1beta/models/' + mdl + ':generateContent?key=' + encodeURIComponent(gemK), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json' } })
          });
          if (r.ok) {
            const d = await r.json();
            const m = (d.candidates?.[0]?.content?.parts?.[0]?.text || '').match(/\{[\s\S]*\}/);
            if (m) {
              const p = JSON.parse(m[0]);
              if (p.imagePrompt) imagePrompt = stripAnimeNames(p.imagePrompt);
              if (p.motionPrompt) motionPrompt = stripAnimeNames(p.motionPrompt);
              if (p.directorTip) directorTip = p.directorTip;
              break;
            }
          }
        } catch (e) {}
      }
    }

    let previewUrl = null;
    try {
      previewUrl = await callFreeImg(imagePrompt, aspectRatio || '16:9', '1080p', gemK, null, refImgs, castProfiles, null);
    } catch (e) {}

    res.json({ imagePrompt, motionPrompt, directorTip, previewUrl });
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
  const { story, episodeCount, totalSec, geminiKey } = req.body;
  res.json(await aiBreakdown(story, episodeCount, process.env.GEMINI_API_KEY || geminiKey, totalSec));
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
  const { mode, isProMovie, model, prompt, idea, count, aspectRatio, resolution, duration, enableAudio, imageBase64, endImageBase64, autoImage, characterSheet, plannedEpisodes, apiKey, geminiKey, singleUsd } = req.body;
  jobs[jobId] = { id: jobId, status: 'running', progress: 10, stepText: 'Preparing GPU job...', videos: [], error: null, cancelled: false };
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
            try { sheet[k].img = await callFreeImg(sheet[k].imagePrompt || sheet[k].visual, aspectRatio, resolution, gemK, null, null, null, null); } catch (e) {}
          }
        }
      }
      const allSheetImgs = sheet.filter(c => c.img).map(c => c.img);
      const fallbackStart = imageBase64 || allSheetImgs[0] || null;
      const fallbackEnd = endImageBase64 || null;

      const buildIn = (txt, imgs, startFrame, endFrame, segDur) => {
        const p = stripAnimeNames(txt) + qPromptTag + (enableAudio ? ', realistic sound effects' : '') + ', photorealistic live-action cinema, strict character and environment continuity';
        const reqDur = parseInt(segDur) || parseInt(duration) || 10;
        const primaryFrame = startFrame || imgs[0] || null;
        const tailFrame = endFrame || fallbackEnd || null;

        if (model.includes('seedance-2.6')) {
          const sdRes = resolution === '4K' ? '4k' : '720p';
          const inp = { prompt: p, duration: Math.min(30, Math.max(5, reqDur)), aspect_ratio: aspectRatio || '16:9', resolution: sdRes, generate_audio: Boolean(enableAudio) };
          if (primaryFrame) inp.image = primaryFrame;
          if (tailFrame && tailFrame !== primaryFrame) inp.last_frame_image = tailFrame;
          return inp;
        }
        if (model.includes('kling-v4.5')) {
          const inp = { prompt: p, duration: Math.min(30, Math.max(5, reqDur)), aspect_ratio: aspectRatio || '16:9', mode: vidRes === '1080p' ? 'pro' : 'standard' };
          if (primaryFrame) inp.start_image = primaryFrame;
          if (tailFrame && tailFrame !== primaryFrame) inp.tail_image = tailFrame;
          return inp;
        }
        if (model.includes('happywan')) {
          const inp = { prompt: p, duration: Math.min(30, Math.max(5, reqDur)), aspect_ratio: aspectRatio || '16:9' };
          if (primaryFrame) inp.first_frame = primaryFrame;
          if (tailFrame && tailFrame !== primaryFrame) inp.last_frame = tailFrame;
          return inp;
        }
        const d = reqDur > 7 ? 10 : 5;
        if (model.includes('seedance')) {
          const inp = { prompt: p, duration: d, aspect_ratio: aspectRatio || '16:9', resolution: vidRes };
          if (primaryFrame) inp.image = primaryFrame;
          if (tailFrame && tailFrame !== primaryFrame) inp.last_frame_image = tailFrame;
          return inp;
        }
        const inp = { prompt: p, duration: d, aspect_ratio: aspectRatio || '16:9', mode: vidRes === '1080p' ? 'pro' : 'standard' };
        if (primaryFrame) inp.start_image = primaryFrame;
        if (tailFrame && tailFrame !== primaryFrame) inp.tail_image = tailFrame;
        return inp;
      };

      if (mode === 'manual') {
        const imgs = allSheetImgs.length ? allSheetImgs : (fallbackStart ? [fallbackStart] : []);
        const url = await callReplicate(model, buildIn(prompt, imgs, fallbackStart, fallbackEnd, duration), apiKey, job);
        job.videos.push({ title: 'Single Clip (' + (duration || 10) + 's · ' + (resolution || '720p') + ')', desc: prompt, url, cost: singleUsd });
      } else {
        const num = parseInt(count) || 3;
        let scenes = (Array.isArray(plannedEpisodes) && plannedEpisodes.length) ? plannedEpisodes.slice(0, num) : (await aiBreakdown(idea || prompt, num, gemK)).episodes;
        const urls = [];
        for (let i = 0; i < scenes.length; i++) {
          if (job.cancelled) throw new Error('Stopped by user.');
          const it = typeof scenes[i] === 'string' ? { character: '', charactersInScene: [], scene: scenes[i] } : scenes[i];
          const names = Array.isArray(it.charactersInScene) && it.charactersInScene.length ? it.charactersInScene : (it.character ? [it.character] : []);
          const sImgs = [];
          names.forEach(nm => { const f = sheet.find(c => c.img && c.name.toLowerCase().includes(nm.toLowerCase())); if (f && !sImgs.includes(f.img)) sImgs.push(f.img); });
          allSheetImgs.forEach(im => { if (!sImgs.includes(im) && sImgs.length < 4) sImgs.push(im); });
          if (!sImgs.length && fallbackStart) sImgs.push(fallbackStart);

          const mShots = Array.isArray(it.microShots) ? it.microShots : [];
          const firstMicroImg = mShots[0]?.img ? mShots[0].img : (sImgs[0] || fallbackStart || null);
          const lastMicroImg = mShots.length > 1 && mShots[mShots.length - 1]?.img ? mShots[mShots.length - 1].img : (i === scenes.length - 1 ? fallbackEnd : null);
          job.stepText = 'Rendering Shot ' + (i + 1) + '/' + scenes.length + ' (' + (resolution || '720p') + ')...';
          job.progress = Math.round(25 + ((i / scenes.length) * 65));
          const url = await callReplicate(model, buildIn(it.scene, sImgs, firstMicroImg, lastMicroImg, it.durationSec || 10), apiKey, job);
          urls.push(url);
        }
        if (urls.length && !job.cancelled) {
          job.stepText = 'Merging Shots into Single Clip...'; job.progress = 94;
          let finalUrl = urls[0];
          if (urls.length > 1) { try { finalUrl = await mergeClips(urls, jobId); } catch (e) {} }
          job.videos = [{ title: 'PRO Full Movie [' + (resolution || '720p') + ']', desc: idea || prompt, url: finalUrl, cost: singleUsd * urls.length }];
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

app.post('/api/replicate-balance', async (req, res) => {
  try {
    const apiKey = req.body.apiKey || process.env.REPLICATE_API_TOKEN;
    if (!apiKey) return res.status(400).json({ error: 'Enter Replicate Key (r8_...) first!' });
    const r = await fetch(repHost + '/v1/account', {
      headers: { 'Authorization': 'Bearer ' + apiKey }
    });
    const d = await r.json();
    if (!r.ok) return res.status(r.status).json({ error: d.detail || 'Invalid Replicate Key' });
    const bal = typeof d.balance === 'number' ? d.balance : (typeof d.credit_balance === 'number' ? d.credit_balance : null);
    res.json({ ok: true, username: d.username || 'Connected', balance: bal });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('IZE Cinema Live on ' + PORT));
