const express = require('express');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

const app = express();
app.use(express.json({ limit: '60mb' }));
app.use(express.static(__dirname));

const jobs = {};
const repHost = ['https://', 'replicate.com'].join('');
const oaiHost = ['https://', 'openai.com'].join('');
const gemHost = ['https://', 'googleapis.com'].join('');
const polHost = ['https://', 'image.pollinations.ai', '/prompt/'].join('');

async function callGeminiOrFreeImage(prompt, aspectRatio, geminiKey, repKey) {
  const fullPrompt = prompt + ', realistic live-action cinema still inside the exact story environment, 35mm film lens, no white studio wall';

  if (geminiKey) {
    try {
      const r1 = await fetch(gemHost + '/v1beta/models/imagen-3.0-generate-002:predict?key=' + encodeURIComponent(geminiKey), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instances: [{ prompt: fullPrompt }],
          parameters: { sampleCount: 1, aspectRatio: aspectRatio || '16:9' }
        })
      });
      if (r1.ok) {
        const d1 = await r1.json();
        const b64 = d1.predictions?.[0]?.bytesBase64Encoded;
        if (b64) return 'data:image/png;base64,' + b64;
      }
    } catch (e) {}
  }

  try {
    const w = aspectRatio === '16:9' ? 1024 : (aspectRatio === '1:1' ? 1024 : 768);
    const h = aspectRatio === '16:9' ? 576 : (aspectRatio === '1:1' ? 1024 : 1024);
    const r2 = await fetch(polHost + encodeURIComponent(fullPrompt) + '?width=' + w + '&height=' + h + '&nologo=true&model=flux&seed=' + Math.floor(Math.random() * 999999));
    const cType = r2.headers.get('content-type') || '';
    if (r2.ok && cType.includes('image')) {
      const buf = Buffer.from(await r2.arrayBuffer());
      if (buf.length > 2000) return 'data:' + cType + ';base64,' + buf.toString('base64');
    }
  } catch (e) {}

  if (repKey) {
    const url = await callReplicate('black-forest-labs/flux-schnell', {
      prompt: fullPrompt,
      aspect_ratio: aspectRatio || '16:9',
      output_format: 'jpg'
    }, repKey, null);
    const r3 = await fetch(url);
    const buf = Buffer.from(await r3.arrayBuffer());
    return 'data:image/jpeg;base64,' + buf.toString('base64');
  }

  throw new Error('Free image server is busy. Please upload an image (+ Upload) or add a Replicate Key!');
}

async function callOpenAIImage(prompt, aspectRatio, openaiKey, modelName) {
  if (!openaiKey) throw new Error('Please enter your ChatGPT API Key (sk-...) first!');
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
  const raw = await res.text();
  let pred = {};
  try { pred = JSON.parse(raw); } catch (e) { throw new Error('Model (' + model + ') not found on Replicate (HTTP ' + res.status + ').'); }
  if (!res.ok) throw new Error('Replicate (' + res.status + '): ' + (pred.detail || pred.title || JSON.stringify(pred)));
  while (pred.status !== 'succeeded' && pred.status !== 'failed' && pred.status !== 'canceled') {
    if (job && job.cancelled) throw new Error('Stopped by user.');
    await new Promise(r => setTimeout(r, 3000));
    const st = await fetch(pred.urls.get, { headers: { 'Authorization': 'Bearer ' + apiKey } });
    pred = await st.json();
  }
  if (pred.status !== 'succeeded') throw new Error('Failed: ' + (pred.error || 'GPU error'));
  return Array.isArray(pred.output) ? pred.output[0] : pred.output;
}

function localAnalyzeStory(story, episodeCount) {
  const count = Math.max(1, parseInt(episodeCount) || 3);
  const stop = new Set(['The','This','That','When','Where','While','After','Before','In','On','At','To','From','With','By','For','Of','And','But','Or','As','He','She','It','They','We','You','His','Her','Action']);
  const matches = story.match(/\b[A-Z][a-zA-Z]{2,}\b/g) || [];
  const freq = {};
  matches.forEach(w => { if (!stop.has(w)) freq[w] = (freq[w] || 0) + 1; });

  const characters = Object.keys(freq).sort((a, b) => freq[b] - freq[a]).map(name => ({
    name,
    type: 'Character/Element',
    visual: 'Cinematic movie frame of ' + name + ' inside the exact story environment: ' + story.slice(0, 180)
  }));
  if (!characters.length) characters.push({ name: 'Main Scene', type: 'Element', visual: 'Cinematic movie frame in scene setting: ' + story.slice(0, 180) });

  const sents = story.split(/[.!?]+/).map(s => s.trim()).filter(s => s.length > 8);
  const cams = ['smooth tracking shot', 'wide cinematic shot', 'medium action shot', 'dynamic follow shot'];
  const episodes = Array.from({ length: count }, (_, i) => {
    const chunk = sents[i % Math.max(1, sents.length)] || story;
    const involved = characters.filter(c => new RegExp('\\b' + c.name + '\\b', 'i').test(chunk)).map(c => c.name);
    if (!involved.length) involved.push(characters[0].name);
    return {
      character: involved[0],
      charactersInScene: involved,
      scene: chunk + '. Seamless live-action cinema, ' + cams[i % cams.length] + ', realistic sound, 24fps.'
    };
  });
  return { characters, episodes };
}

async function generateAIBreakdown(story, count, apiKey) {
  if (apiKey && story) {
    try {
      const sysPrompt = `You are a master AI Film Director & Production Designer with NO LIMITS.
Analyze this story deeply and extract EVERY single character, key prop/object (e.g., lampposts, cars, special items), and distinct environment/location needed to visualize the entire story faithfully. Do NOT limit the number of items—list every visual element required.
Then break the story into ${count} sequential continuous film scenes (each 10 seconds) that flow seamlessly from start to finish.

Story: "${story}"

Return ONLY valid JSON (no markdown) in this exact format:
{
  "characters": [
    {
      "name": "EXACT_NAME_OF_CHARACTER_PROP_OR_LOCATION",
      "type": "Character | Prop | Location",
      "visual": "Detailed cinematic film-still prompt showing this character, prop, or location INSIDE the exact story environment (never a blank white studio background), 8k, 35mm lens."
    }
  ],
  "episodes": [
    {
      "character": "PRIMARY_SUBJECT_NAME",
      "charactersInScene": ["ALL_SUBJECTS_AND_PROPS_APPEARING_IN_THIS_SCENE"],
      "scene": "Complete English cinematic video prompt describing continuous action, explicit appearance/clothing of every character present, exact props/environment, camera movement, and sound effects."
    }
  ]
}`;
      const gemUrl = gemHost + '/v1beta/models/gemini-2.5-flash:generateContent?key=' + encodeURIComponent(apiKey);
      const r = await fetch(gemUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: sysPrompt }] }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      });
      if (r.ok) {
        const d = await r.json();
        const txt = d.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const jsonMatch = txt.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          if (Array.isArray(parsed.characters) && Array.isArray(parsed.episodes) && parsed.episodes.length) {
            return parsed;
          }
        }
      }
    } catch (e) {}
  }
  return localAnalyzeStory(story || '', count);
}

app.post('/api/analyze-video', async (req, res) => {
  try {
    const { frames, videoBase64, mimeType, userNotes, geminiKey } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || geminiKey;
    if (!apiKey) return res.status(400).json({ error: 'Please enter your Gemini FREE API Key (AIza...) in the top menu first!' });

    const parts = [];
    if (Array.isArray(frames) && frames.length > 0) {
      frames.forEach(f => {
        const b64 = f.includes(',') ? f.split(',')[1] : f;
        parts.push({ inline_data: { mime_type: 'image/jpeg', data: b64 } });
      });
    } else if (videoBase64) {
      const cleanBase64 = videoBase64.includes(',') ? videoBase64.split(',')[1] : videoBase64;
      parts.push({ inline_data: { mime_type: mimeType || 'video/mp4', data: cleanBase64 } });
    } else {
      return res.status(400).json({ error: 'No video frames provided.' });
    }

    const promptTxt = `You are an expert AI Film Director & Visual Reverse-Engineering Specialist.
Look closely at these sequential keyframes from a reference video.
Extract EVERY character, key prop/object, and environment/location so the user can generate matching reference images from external AI image tools and recreate the exact video.
${userNotes ? `User custom notes: "${userNotes}"` : ''}

Respond ONLY with a valid JSON object matching this exact schema:
{
  "storySummary": "Detailed English motion, action, and camera choreography prompt from the reference video",
  "fullScript": "A comprehensive, well-formatted production script detailing: 1) VIDEO OVERVIEW & VISUAL STYLE, 2) EVERY CHARACTER, PROP & ENVIRONMENT WITH COPY-READY IMAGE GENERATION PROMPTS, and 3) SECOND-BY-SECOND CAMERA & ACTION BREAKDOWN.",
  "characters": [
    {
      "name": "CHARACTER_OR_ELEMENT_NAME",
      "type": "Character | Prop | Location",
      "visual": "Ultra-detailed standalone English image generation prompt (Midjourney/Flux ready) describing this exact character, clothing, pose, prop, or location inside the scene lighting, 8k photorealistic, 35mm lens"
    }
  ],
  "episodes": [
    {
      "character": "PRIMARY_CHARACTER_NAME",
      "charactersInScene": ["ALL_CHARACTERS_AND_PROPS_IN_SCENE"],
      "scene": "Preserve exact camera movement, blocking, timing, lighting, and action from the reference video, replacing only the characters with the new reference subjects."
    }
  ]
}`;
    parts.push({ text: promptTxt });

    const modelsToTry = ['gemini-2.5-flash', 'gemini-2.0-flash'];
    let lastError = 'Failed to analyze video.';

    for (const mdl of modelsToTry) {
      const gemUrl = gemHost + `/v1beta/models/${mdl}:generateContent?key=` + encodeURIComponent(apiKey);
      const response = await fetch(gemUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      });

      const rawText = await response.text();
      let data = {};
      try {
        data = JSON.parse(rawText);
      } catch (e) {
        lastError = `API Error (${response.status}): ${rawText.slice(0, 100)}`;
        continue;
      }

      if (!response.ok) {
        lastError = data.error?.message || `Gemini Error (${response.status})`;
        continue;
      }

      const txt = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const jsonMatch = txt.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          const parsed = JSON.parse(jsonMatch[0]);
          if (parsed.characters && parsed.episodes) {
            return res.json(parsed);
          }
        } catch (parseErr) {
          lastError = 'JSON parse error: ' + parseErr.message;
        }
      } else {
        lastError = 'No JSON returned from AI: ' + txt.slice(0, 100);
      }
    }

    return res.status(500).json({ error: lastError });
  } catch (err) {
    res.status(500).json({ error: 'Video Analysis Error: ' + err.message });
  }
});

async function mergeVideosToSingleClip(videoUrls, jobId) {
  const outDir = path.join(__dirname, 'renders');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const tempFiles = [];
  const listFile = path.join(outDir, `${jobId}_list.txt`);
  const finalName = `${jobId}_full_movie.mp4`;
  const finalPath = path.join(outDir, finalName);

  for (let i = 0; i < videoUrls.length; i++) {
    const res = await fetch(videoUrls[i]);
    const buf = Buffer.from(await res.arrayBuffer());
    const p = path.join(outDir, `${jobId}_part_${i}.mp4`);
    fs.writeFileSync(p, buf);
    tempFiles.push(p);
  }

  fs.writeFileSync(listFile, tempFiles.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));

  await new Promise((resolve, reject) => {
    execFile(ffmpegPath, ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', finalPath], (err) => {
      if (err) {
        execFile(ffmpegPath, ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', finalPath], (err2) => {
          if (err2) reject(err2); else resolve();
        });
      } else {
        resolve();
      }
    });
  });

  tempFiles.forEach(f => { try { fs.unlinkSync(f); } catch (e) {} });
  try { fs.unlinkSync(listFile); } catch (e) {}

  return '/renders/' + finalName;
}

app.post('/api/analyze-story', async (req, res) => {
  const { story, episodeCount, geminiKey } = req.body;
  const count = Math.max(1, parseInt(episodeCount) || 3);
  const apiKey = process.env.GEMINI_API_KEY || geminiKey;
  const result = await generateAIBreakdown(story, count, apiKey);
  res.json(result);
});

app.post('/api/generate-image', async (req, res) => {
  try {
    const { provider, prompt, aspectRatio, openaiKey, geminiKey, apiKey, model } = req.body;
    const url = provider === 'gemini'
      ? await callGeminiOrFreeImage(prompt, aspectRatio, geminiKey, apiKey)
      : await callOpenAIImage(prompt, aspectRatio, openaiKey, model);
    res.json({ url });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/start-job', async (req, res) => {
  const jobId = 'job_' + Date.now();
  const { mode, isProMovie, isVidClone, refVideoBase64, model, prompt, idea, count, aspectRatio, duration, enableAudio, imageBase64, autoImage, characterSheet, plannedEpisodes, apiKey, openaiKey, geminiKey, singleUsd } = req.body;
  jobs[jobId] = { id: jobId, status: 'running', progress: 5, stepText: 'Initializing Studio Engine...', videos: [], autoImgUrl: null, error: null, cancelled: false };
  res.json({ jobId });
  (async () => {
    const job = jobs[jobId];
    try {
      const sheet = Array.isArray(characterSheet) ? JSON.parse(JSON.stringify(characterSheet)) : [];
      const gemK = process.env.GEMINI_API_KEY || geminiKey;

      if (autoImage) {
        if (!sheet.length) {
          job.progress = 8; job.stepText = 'Extracting All Characters & Assets...';
          const autoPlan = await generateAIBreakdown(idea || prompt, parseInt(count) || 3, gemK);
          autoPlan.characters.forEach(c => sheet.push(c));
        }
        for (let k = 0; k < sheet.length; k++) {
          if (job.cancelled) break;
          if (!sheet[k].img) {
            job.progress = Math.round(10 + ((k / Math.max(1, sheet.length)) * 12));
            job.stepText = `Generating Asset (${k + 1}/${sheet.length}): ${sheet[k].name}...`;
            try {
              sheet[k].img = await callGeminiOrFreeImage(sheet[k].visual, aspectRatio, gemK, apiKey);
            } catch (imgErr) {}
          }
        }
      }

      let fallbackImg = imageBase64 || (sheet.find(c => c.img) || {}).img || null;
      if (!fallbackImg && autoImage) {
        job.progress = 22; job.stepText = 'Creating Master Reference Scene...';
        fallbackImg = await callGeminiOrFreeImage('Cinematic 8k movie still: ' + (idea || prompt), aspectRatio, gemK, apiKey);
        job.autoImgUrl = fallbackImg;
      }

      const buildInput = (txt, imgsList, refVid) => {
        const p = txt + (enableAudio ? ', realistic sound effects' : '');
        const d = parseInt(duration) || 10;
        const primaryImg = imgsList[0] || null;

        if (refVid) {
          const swapPrompt = `Exact motion, camera movement, timing, and background from the reference video, replacing only the characters with the provided reference character images. ${p}`;
          if (model.includes('seedance')) {
            const inp = {
              prompt: swapPrompt,
              video: refVid,
              duration: Math.min(12, Math.max(4, d)),
              aspect_ratio: aspectRatio || '16:9',
              resolution: '720p',
              generate_audio: !!enableAudio
            };
            if (imgsList.length > 0) inp.reference_images = imgsList.slice(0, 4);
            if (primaryImg) inp.image = primaryImg;
            return inp;
          }
          const inp = {
            prompt: swapPrompt,
            video: refVid,
            duration: Math.min(15, Math.max(5, d)),
            aspect_ratio: aspectRatio || '16:9',
            resolution: '720p'
          };
          if (imgsList.length > 0) inp.reference_images = imgsList.slice(0, 4);
          if (primaryImg) inp.start_image = primaryImg;
          return inp;
        }

        if (model.includes('minimax/video-01')) {
          const inp = { prompt: p, prompt_optimizer: true };
          if (primaryImg) inp.first_frame_image = primaryImg;
          return inp;
        }
        if (model.includes('seedance')) {
          const inp = { prompt: p, duration: Math.min(12, Math.max(4, d)), aspect_ratio: aspectRatio || '16:9', resolution: '720p', generate_audio: !!enableAudio };
          if (primaryImg) inp.image = primaryImg;
          if (imgsList.length > 1) inp.reference_images = imgsList.slice(0, 4);
          return inp;
        }
        if (model.includes('kling-v4')) {
          const inp = { prompt: p, duration: Math.min(30, Math.max(3, d)), aspect_ratio: aspectRatio || '16:9', resolution: '720p' };
          if (primaryImg) inp.start_image = primaryImg;
          if (imgsList.length > 1) inp.reference_images = imgsList.slice(0, 4);
          return inp;
        }
        if (model.includes('kling-v3')) {
          const inp = { prompt: p, duration: Math.min(15, Math.max(3, d)), aspect_ratio: aspectRatio || '16:9', mode: 'standard', generate_audio: !!enableAudio };
          if (primaryImg) inp.start_image = primaryImg;
          return inp;
        }
        const inp = { prompt: p, aspect_ratio: aspectRatio || '16:9', duration: d <= 5 ? 5 : 10 };
        if (primaryImg) inp.start_image = primaryImg;
        return inp;
      };

      if (isVidClone) {
        if (!refVideoBase64) throw new Error('Please upload a Reference Video first!');
        const allCharImgs = sheet.filter(c => c.img).map(c => c.img);
        if (!allCharImgs.length && fallbackImg) allCharImgs.push(fallbackImg);
        if (!allCharImgs.length) throw new Error('Please upload or generate at least one new character image in the sheet!');

        job.stepText = 'Cloning Reference Video Motion with New Characters...';
        job.progress = 35;
        const cloneDesc = (plannedEpisodes && plannedEpisodes[0] && plannedEpisodes[0].scene) ? plannedEpisodes[0].scene : (idea || prompt);
        const url = await callReplicate(model, buildInput(cloneDesc, allCharImgs, refVideoBase64), apiKey, job);
        job.videos.push({ title: 'Cloned Video (New Characters)', desc: cloneDesc, url, cost: singleUsd });
      } else if (mode === 'manual') {
        job.stepText = 'Rendering shot...'; job.progress = 35;
        const allImgs = sheet.filter(c => c.img).map(c => c.img);
        if (!allImgs.length && fallbackImg) allImgs.push(fallbackImg);
        const url = await callReplicate(model, buildInput(prompt, allImgs, null), apiKey, job);
        job.videos.push({ title: 'Generated Shot', desc: prompt, url, cost: singleUsd });
      } else {
        const num = parseInt(count) || 3;
        let scenes = (Array.isArray(plannedEpisodes) && plannedEpisodes.length) ? plannedEpisodes.slice(0, num) : null;

        if (!scenes) {
          job.stepText = 'Building Story & Full Scene Breakdown...'; job.progress = 24;
          const autoPlan = await generateAIBreakdown(idea || prompt, num, gemK);
          scenes = autoPlan.episodes;
        }

        const renderedUrls = [];
        for (let i = 0; i < scenes.length; i++) {
          if (job.cancelled) break;
          const it = typeof scenes[i] === 'string' ? { character: '', charactersInScene: [], scene: scenes[i] } : scenes[i];
          const namesInScene = Array.isArray(it.charactersInScene) && it.charactersInScene.length
            ? it.charactersInScene
            : (it.character ? [it.character] : []);

          const sceneImgs = [];
          namesInScene.forEach(nm => {
            const found = sheet.find(c => c.img && c.name.toLowerCase().includes(nm.toLowerCase()));
            if (found && !sceneImgs.includes(found.img)) sceneImgs.push(found.img);
          });
          if (!sceneImgs.length && fallbackImg) sceneImgs.push(fallbackImg);

          job.stepText = isProMovie
            ? `Rendering Movie Part ${i + 1}/${scenes.length}...`
            : `Rendering Ep ${i + 1}/${scenes.length}...`;
          job.progress = Math.round(25 + ((i / scenes.length) * 65));
          const url = await callReplicate(model, buildInput(it.scene, sceneImgs, null), apiKey, job);
          renderedUrls.push(url);

          if (!isProMovie) {
            job.videos.push({ title: 'Episode ' + (i + 1) + '/' + scenes.length, desc: it.scene, url, cost: singleUsd });
          }
        }

        if (isProMovie && renderedUrls.length > 0 && !job.cancelled) {
          job.stepText = 'Merging Full Movie into Single Clip...';
          job.progress = 94;
          let singleMovieUrl = renderedUrls[0];
          if (renderedUrls.length > 1) {
            try {
              singleMovieUrl = await mergeVideosToSingleClip(renderedUrls, jobId);
            } catch (mergeErr) {
              singleMovieUrl = renderedUrls[0];
            }
          }
          job.videos = [{
            title: `PRO Full Movie (${renderedUrls.length * (parseInt(duration) || 10)}s Continuous Clip)`,
            desc: idea || prompt,
            url: singleMovieUrl,
            cost: singleUsd * renderedUrls.length
          }];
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
    if (!apiKey) return res.status(400).json({ error: 'Please enter your Gemini API Key (AIza...) in the top menu first!' });

    const durationRule = mode === 'episode'
      ? `Format: DRAMA SERIES with ${episodeCount} Episodes. As an AI Showrunner, automatically determine the ideal number of scenes per episode to create gripping pacing, emotional depth, and strong cliffhangers.`
      : `Format: TIMED FILM / VIDEO of ${timeVal} ${timeUnit === 'sec' ? 'Seconds' : (timeUnit === 'min' ? 'Minutes' : 'Hours')}. As an AI Director, automatically determine the ideal number of scenes and pacing so the complete story fits naturally within ${timeVal} ${timeUnit}.`;

    const fullPrompt = `You are a master film and drama screenwriter.
User Story Idea: "${prompt}"
${durationRule}
Visual Style: ${model || 'Kling 4.0 Cinema'} (${ratio || '16:9'}).

Write a COMPLETE FULL STORY SCRIPT including:
1. TITLE
2. ALL CHARACTERS, KEY PROPS & LOCATIONS (unlimited)
3. FULL SCENE-BY-SCENE BREAKDOWN & DIALOGUE with strong dramatic flow.`;

    const gemUrl = gemHost + '/v1beta/models/gemini-2.5-flash:generateContent?key=' + encodeURIComponent(apiKey);
    const response = await fetch(gemUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: fullPrompt }] }] })
    });
    const rawText = await response.text();
    let data = {};
    try { data = JSON.parse(rawText); } catch (e) { return res.status(500).json({ error: 'Invalid response from Gemini API: ' + rawText.slice(0, 120) }); }
    if (!response.ok) return res.status(response.status).json({ error: data.error?.message || 'Gemini API Error' });

    const story = data.candidates?.[0]?.content?.parts?.[0]?.text || 'Failed to generate full story.';
    res.json({ story, result: story });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('IZE Cinema Live on ' + PORT));
