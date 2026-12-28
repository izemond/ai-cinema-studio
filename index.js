const express = require('express');
const path = require('path');

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use(express.static(__dirname));

const oaiHost = ['https://', 'api.', 'openai.com'].join('');
const gemHost = ['https://', 'generativelanguage.', 'googleapis.com'].join('');
const polHost = ['https://', 'image.pollinations.ai', '/prompt/'].join('');
const GEM_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];

const FORENSIC_PROMPT_RULES =
  'STRICT FIELD ROLES (DO NOT SWAP THEM!):\n' +
  '- "action" (Video Observation): Literal 1-to-2 sentence description of ONLY what physically moves inside the frame at this exact timestamp (body direction, limb movement, camera motion, speed—NO invented backstory).\n' +
  '- "imagePrompt" (Deep Forensic Image Prompt): Write ONE seamless 5-sentence cinematic paragraph (NO numbered labels, NO copyrighted anime/movie names). MUST follow these exact rules:\n' +
  '  Sentence 1 (EXACT SHOT & PARTIAL/OFF-SCREEN FOREGROUND): State the exact camera shot/angle and describe ONLY what is physically inside the frame—if only an attacker\'s fist/wrist enters from off-screen while their body is out of frame, explicitly state "ONLY a massive fist and wrist enter from off-screen, with the attacker\'s body and face out of frame".\n' +
  '  Sentence 2 (EXACT SUBJECT POSE & GAZE): Describe the visible character\'s exact screen position (left/center/right), torso tilt, head angle, eye gaze, and exact arm/hand positions.\n' +
  '  Sentence 3 (EXACT WARDROBE & ANATOMY): Describe exact face, skin tone, mask, horns, armor, cuffs, and outfits matching the locked cast visuals.\n' +
  '  Sentence 4-5 (360-DEGREE SHARP ENVIRONMENT): Describe exact ground texture, left terrain, right terrain, overhead sky/structures, and distant horizon in sharp focus.\n';

function getImgDims(ar) {
  const map = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [1024, 1024] };
  return map[ar] || map['16:9'];
}

function stripAnimeNames(txt) {
  return String(txt || '')
    .replace(/\b(Son\s+)?Goku\b/gi, 'the horned masked warrior')
    .replace(/\bMajin\s+Buu\b/gi, 'the towering muscular warrior')
    .replace(/\bVegeta\b/gi, 'the armored warrior')
    .replace(/\bNaruto\b/gi, 'the shinobi fighter');
}

function buildDeepSegmentScript(ep) {
  const header = '=== SEGMENT ' + (ep.timeRange || '') + ' (' + (ep.microShots || []).length + ' Shots) ===\n' + (ep.scene || '');
  const shots = (ep.microShots || []).map((m, i) =>
    '\n[SHOT ' + (i + 1) + ' | ' + (m.time || '') + ']\n' +
    '• Action & Camera: ' + (m.action || '') + '\n' +
    '• Image Generation Prompt: ' + (m.imagePrompt || m.prompt || '') + '\n' +
    '• Cast & Elements: ' + (m.elements || []).join(', ')
  ).join('\n');
  return header + '\n' + shots;
}

async function callFreeImg(prompt, ar, gemKey, refImgs, castProfiles, videoFrame) {
  const cleanPrompt = stripAnimeNames(prompt);
  const castTxt = Array.isArray(castProfiles) && castProfiles.length ? (' Locked Cast & Environment Reference Visuals: ' + stripAnimeNames(castProfiles.join(' | ')) + '.') : '';
  const p = (videoFrame
    ? 'STRICT SHOT-BY-SHOT FRAME CLONE: Image 1 is the EXACT camera frame from the original video. Copy Image 1\'s exact camera lens, framing, foreground fist/limb cropping (do NOT draw an off-screen body if only a fist appears in Image 1!), subject positions (left/right/center), head tilt, and background horizon line with 100% precision. Replace ONLY the people and scenery with the exact faces, masks, horns, skin tones, outfits, and environment shown in the subsequent reference images, following this shot description: ' + cleanPrompt + '.' + castTxt
    : cleanPrompt + castTxt) + ', photorealistic live-action film still, 35mm anamorphic lens, deep depth of field with sharp background details, natural outdoor lighting, strict character continuity';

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

  const [w, h] = getImgDims(ar || '16:9');
  const r2 = await fetch(polHost + encodeURIComponent(p) + '?width=' + w + '&height=' + h + '&nologo=true&model=flux&seed=' + Math.floor(Math.random() * 999999));
  const ct = r2.headers.get('content-type') || '';
  if (r2.ok && ct.includes('image')) {
    const buf = Buffer.from(await r2.arrayBuffer());
    if (buf.length > 2000) return 'data:' + ct + ';base64,' + buf.toString('base64');
  }
  throw new Error('Free image server busy. Please add your Gemini FREE API Key (AIza...) or upload an image.');
}

async function callOpenAIImg(prompt, ar, oaiKey) {
  if (!oaiKey) throw new Error('Enter ChatGPT API Key (sk-...) first!');
  const size = ar === '16:9' ? '1536x1024' : (ar === '1:1' ? '1024x1024' : '1024x1536');
  const res = await fetch(oaiHost + '/v1/images/generations', {
    method: 'POST', headers: { 'Authorization': 'Bearer ' + oaiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-image-1', prompt: stripAnimeNames(prompt), n: 1, size })
  });
  const d = await res.json();
  if (!res.ok) throw new Error('ChatGPT Error: ' + (d.error?.message || JSON.stringify(d)));
  return d.data[0].b64_json ? 'data:image/png;base64,' + d.data[0].b64_json : d.data[0].url;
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
    const prompt = 'You are an Elite Action Film Screenwriter & Storyboard Director.\n' +
      FORENSIC_PROMPT_RULES +
      'Extract EVERY visible character, opponent, prop, and location. Break the story into ' + count + ' sequential 10s segments. Inside each segment, create sequential event shots in "microShots" with detailed image prompts and camera directions.\n' +
      'Story: "' + story + '"\n' +
      'Return ONLY valid JSON: {"characters":[{"name":"EXACT_NAME","type":"Character | Location | Prop","videoObservation":"Short 1-sentence role summary","imagePrompt":"Detailed 3-sentence portrait/establishing prompt","visual":"Detailed 3-sentence portrait/establishing prompt"}],"episodes":[{"timeRange":"0-10s","durationSec":10,"character":"PRIMARY_SUBJECT","charactersInScene":["ALL_NAMES"],"microShots":[{"time":"0-3s","action":"Short 1-2 sentence action & camera summary","elements":["NAMES"],"imagePrompt":"Seamless 5-sentence photorealistic reference image paragraph"}],"storyboardPrompt":"Composition prompt","scene":"Complete 3-sentence cinematic scene script."}]}';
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
    const { sampledFrames, userNotes, videoDuration, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini FREE API Key (AIza...) first!' });

    const frames = Array.isArray(sampledFrames) ? sampledFrames.filter(f => f && f.img && f.img.startsWith('data:image')) : [];
    if (!frames.length) return res.status(400).json({ error: 'No video frames received.' });

    const totalSec = Math.max(1, Math.round(parseFloat(videoDuration) || 10));
    const suggestedSegs = totalSec <= 10 ? 1 : Math.min(8, Math.max(2, Math.round(totalSec / 5)));

    const parts = [];
    frames.forEach((f, idx) => {
      parts.push({ text: 'ACTUAL VIDEO FRAME #' + (idx + 1) + ' AT TIMESTAMP ' + f.time + 's:' });
      parts.push({ inline_data: { mime_type: 'image/jpeg', data: f.img.split(',')[1] } });
    });

    const sysText = 'You are an Elite Forensic Video-to-Script Analyst inspecting ACTUAL frames from a ' + totalSec + 's video.\n' +
      'CRITICAL PRECISION & ZERO-HALLUCINATION RULE:\n' +
      '1) Describe ONLY the exact physical motion, camera angle, body mechanics, and timing visible in these frames—NEVER invent plot points or generic summaries!\n' +
      '2) OFF-SCREEN BODY RULE: If only an attacker\'s fist/arm enters from off-screen while their body/face is out of frame, explicitly state "ONLY a fist and wrist enter from off-screen, with the attacker\'s body out of frame".\n' +
      '3) NO ANIME/MOVIE NAMES: Assign descriptive role names (e.g., "Young Martial Artist", "Muscular Giant")—never use copyrighted character names.\n' +
      FORENSIC_PROMPT_RULES +
      'Divide the ' + totalSec + 's timeline into ' + suggestedSegs + ' continuous segments ending at EXACTLY ' + totalSec + 's with ZERO gaps.\n' +
      'Inside each segment in "episodes", list every distinct action beat or camera cut in "microShots" with exact timestamps.\n' +
      (userNotes ? ('CRITICAL USER DIRECTOR NOTES: "' + userNotes + '"\n') : '') +
      'Return ONLY valid JSON: {"storySummary":"2-sentence literal summary of exact physical actions visible in the video","characters":[{"name":"Descriptive Name","type":"Character | Location | Prop","videoObservation":"Literal 1-sentence role & motion seen in frames","imagePrompt":"Detailed 3-sentence visual prompt matching the frames","visual":"Detailed 3-sentence visual prompt"}],"episodes":[{"timeRange":"0-5s","durationSec":5,"character":"PRIMARY","charactersInScene":["ALL_VISIBLE_NAMES"],"microShots":[{"time":"0-1.5s","action":"Literal 1-2 sentence description of exact movement, camera angle, and body positions at this timestamp","elements":["ALL_VISIBLE_NAMES"],"imagePrompt":"Seamless 5-sentence cinematic paragraph capturing exact camera shot, foreground cropping, visible limb positions, and full 360-degree environment"}],"storyboardPrompt":"Composition prompt","scene":"Detailed 3-sentence director scene script describing exact camera movement, lighting, SFX, and subject choreography."}]}';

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
            p.fullScript = 'IZE SCRIPT STUDIO — FULL VIDEO SCRIPT (0-' + totalSec + 's)\n' + (p.storySummary || '') + '\n\n' + p.episodes.map(e => e.deepScript).join('\n\n');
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

    const sysText = 'You are an Elite Script Continuity Director. ERASE all old character names and replace them with fresh descriptive names & exact visual traits from the uploaded replacement images!\n' +
      FORENSIC_PROMPT_RULES +
      (notes ? ('CRITICAL USER DIRECTOR PROMPT (HIGHEST PRIORITY): "' + notes + '"\n\n') : '') +
      'RULES:\n' +
      '1) MOTION & CAMERA LOCK: Keep the EXACT camera angle, foreground cropping (off-screen fist stays off-screen fist!), and physical choreography from the input microShots.\n' +
      '2) FULL CAST & ENV REPLACEMENT: Replace ONLY the characters and environment with the EXACT faces, skin tones, masks, horns, outfits, and scenery shown in the uploaded replacement images and User Director Prompt.\n' +
      'Input Data:\n' + JSON.stringify({ storySummary, characters: sheet.map(c => ({ oldName: c.name, type: c.type, replaced: !!c.img })), episodes: compactEps }) + '\n' +
      'Return ONLY valid JSON: {"storySummary":"Updated 2-sentence summary","characters":[{"name":"New descriptive name","videoObservation":"Short 1-sentence role summary","imagePrompt":"Detailed 3-sentence visual prompt matching uploaded image","visual":"Detailed 3-sentence visual prompt"}],"episodes":[{"idx":0,"scene":"Complete 3-sentence production script preserving original choreography with new cast & environment","microShots":[{"time":"0-1.2s","action":"Short 1-2 sentence action summary with new cast names","imagePrompt":"Seamless 5-sentence forensic reference image paragraph keeping exact camera/cropping/poses while fully describing the NEW cast visuals and NEW 360-degree environment"}]}]}';
    parts.push({ text: sysText });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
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
                const um = (upd.microShots || [])[k] || {};
                const newAct = cleanStr(um.action || om.action);
                const newImgPrm = cleanStr(um.imagePrompt || um.prompt || om.imagePrompt || om.prompt);
                return { ...om, action: newAct, imagePrompt: newImgPrm, prompt: newImgPrm, elements: mapNames(om.elements) };
              });
              const epObj = { ...orig, charactersInScene: mapNames(orig.charactersInScene), scene: cleanStr(upd.scene || orig.scene), microShots: mergedMicro };
              epObj.deepScript = buildDeepSegmentScript(epObj);
              return epObj;
            });
            const rebuiltFull = 'IZE SCRIPT STUDIO — FULL VIDEO SCRIPT\n' + cleanStr(p.storySummary || storySummary) + '\n\n' + mergedEps.map(e => e.deepScript).join('\n\n');
            clearTimeout(timer);
            return res.json({ storySummary: cleanStr(p.storySummary || storySummary), fullScript: rebuiltFull, characters: p.characters || sheet, episodes: mergedEps });
          } catch (e) { lastErr = e.message; }
        }
      }
    } finally { clearTimeout(timer); }
    res.status(500).json({ error: lastErr });
  } catch (e) { res.status(500).json({ error: e.name === 'AbortError' ? 'Request took too long. Try again with 1-2 images.' : e.message }); }
});

app.post('/api/analyze-story', async (req, res) => {
  const { story, episodeCount, geminiKey } = req.body;
  res.json(await aiBreakdown(story, Math.max(1, parseInt(episodeCount) || 3), process.env.GEMINI_API_KEY || geminiKey));
});

app.post('/api/generate-image', async (req, res) => {
  try {
    const { provider, prompt, aspectRatio, openaiKey, geminiKey, refImgs, castProfiles, videoFrame } = req.body;
    const url = provider === 'gemini' ? await callFreeImg(prompt, aspectRatio, geminiKey, refImgs, castProfiles, videoFrame) : await callOpenAIImg(prompt, aspectRatio, openaiKey);
    res.json({ url });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/full-story', async (req, res) => {
  try {
    const { prompt, mode, timeVal, timeUnit, episodeCount, ratio } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || req.body.apiKey;
    if (!apiKey) return res.status(400).json({ error: 'Enter Gemini API Key (AIza...) first!' });
    const rule = mode === 'episode' ? ('DRAMA SERIES with ' + episodeCount + ' Episodes.') : ('TIMED FILM of ' + timeVal + ' ' + timeUnit + '.');
    const fullPrompt = 'Write a DEEP, COMPLETE PRODUCTION SCRIPT for: "' + prompt + '" (' + rule + ', Aspect Ratio: ' + ratio + '). Include: 1) TITLE & LOGLINE, 2) ALL CHARACTERS, ENVIRONMENTS & PROPS WITH IMAGE PROMPTS, 3) SHOT-BY-SHOT STORYBOARD & DIALOGUE WITH CAMERA, LIGHTING & SFX.';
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

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('IZE Script Studio Live on ' + PORT));
