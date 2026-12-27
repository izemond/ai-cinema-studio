const express = require('express');
const path = require('path');
const app = express();
app.use(express.json({ limit: '50mb' }));
app.use(express.static(__dirname));

const jobs = {};
const repHost = ['https://', 'replicate.com'].join('');
const oaiHost = ['https://', 'openai.com'].join('');
const gemHost = ['https://', 'googleapis.com'].join('');
const polHost = ['https://', 'image.pollinations.ai', '/prompt/'].join('');

async function callGeminiOrFreeImage(prompt, aspectRatio, geminiKey, repKey) {
  const fullPrompt = prompt + ', ultra-realistic 8k cinema still, 35mm film lens';

  if (geminiKey) {
    try {
      const r1 = await fetch(gemHost + '/v1beta/models/imagen-3.0-generate-002:predict?key=' + encodeURIComponent(geminiKey), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instances: [{ prompt: fullPrompt }],
          parameters: { sampleCount: 1, aspectRatio: aspectRatio || '1:1' }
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
      aspect_ratio: aspectRatio || '1:1',
      output_format: 'jpg'
    }, repKey, null);
    const r3 = await fetch(url);
    const buf = Buffer.from(await r3.arrayBuffer());
    return 'data:image/jpeg;base64,' + buf.toString('base64');
  }

  throw new Error('Seva ya picha za bure iko busy. Pakia picha (+ Upload) au weka Replicate Key!');
}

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
  const raw = await res.text();
  let pred = {};
  try {
    pred = JSON.parse(raw);
  } catch (e) {
    throw new Error('Model (' + model + ') haikupatikana kwenye Replicate (HTTP ' + res.status + ').');
  }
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

function smartCharacterMatch(chunk, characters) {
  let bestChar = characters[0];
  let earliestPos = Infinity;
  for (const c of characters) {
    const m = chunk.match(new RegExp('\\b' + c.name + '\\b', 'i'));
    if (m && m.index < earliestPos) {
      earliestPos = m.index;
      bestChar = c;
    }
  }
  return bestChar;
}

function localAnalyzeStory(story, episodeCount) {
  const count = Math.max(1, parseInt(episodeCount) || 3);
  const stop = new Set(['The','This','That','When','Where','While','After','Before','In','On','At','To','From','With','By','For','Of','And','But','Or','As','He','She','It','They','We','You','His','Her','Action','Paris','Boma','Kwa','Lakini','Hapo','Siku','Muda','Watu','Vijana','Nchi']);
  const matches = story.match(/\b[A-Z][a-zA-Z]{2,}\b/g) || [];
  const freq = {};
  matches.forEach(w => { if (!stop.has(w)) freq[w] = (freq[w] || 0) + 1; });
  const characters = Object.keys(freq).sort((a, b) => freq[b] - freq[a]).slice(0, 4).map(name => ({
    name, visual: 'Cinematic portrait of ' + name + ', 8k film still: ' + story.slice(0, 150)
  }));
  if (!characters.length) characters.push({ name: 'Main Hero', visual: 'Cinematic hero portrait: ' + story.slice(0, 150) });

  const sents = story.split(/[.!?]+/).map(s => s.trim()).filter(s => s.length > 8);
  const cams = ['handheld tracking shot', 'wide cinematic shot', 'low angle hero shot', 'FPV action sweep'];
  const episodes = Array.from({ length: count }, (_, i) => {
    const chunk = sents[i % Math.max(1, sents.length)] || story;
    const found = smartCharacterMatch(chunk, characters);
    return {
      character: found.name,
      scene: chunk + '. Live-action cinema, ' + cams[i % cams.length] + ', realistic sound, 24fps.'
    };
  });
  return { characters, episodes };
}

app.post('/api/analyze-story', async (req, res) => {
  const { story, episodeCount, geminiKey } = req.body;
  const count = Math.max(1, parseInt(episodeCount) || 3);
  const apiKey = process.env.GEMINI_API_KEY || geminiKey;

  if (apiKey && story) {
    try {
      const sysPrompt = `Analyze this film story and break it into exactly ${count} sequential video scenes/episodes.
Story: "${story}"
Return ONLY valid JSON (no markdown) in this exact structure:
{
  "characters": [
    { "name": "CHARACTER_NAME", "visual": "Detailed English visual description of face, age, clothing, ethnicity for portrait generation" }
  ],
  "episodes": [
    { "character": "PRIMARY_CHARACTER_NAME_IN_THIS_SCENE", "scene": "Detailed English cinematic prompt describing the exact action, character appearance/clothing, setting, camera angle, and sound effects so a video AI renders it accurately." }
  ]
}`;
      const gemUrl = gemHost + '/v1beta/models/gemini-2.5-flash:generateContent?key=' + encodeURIComponent(apiKey);
      const r = await fetch(gemUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: sysPrompt }] }] })
      });
      if (r.ok) {
        const d = await r.json();
        let txt = d.candidates?.[0]?.content?.parts?.[0]?.text || '';
        txt = txt.replace(/```json/gi, '').replace(/```/g, '').trim();
        const parsed = JSON.parse(txt);
        if (Array.isArray(parsed.characters) && Array.isArray(parsed.episodes) && parsed.episodes.length) {
          return res.json(parsed);
        }
      }
    } catch (e) {}
  }

  res.json(localAnalyzeStory(story || '', count));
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
  const { mode, model, prompt, idea, count, aspectRatio, duration, enableAudio, imageBase64, autoImage, characterSheet, plannedEpisodes, apiKey, openaiKey, geminiKey, singleUsd } = req.body;
  jobs[jobId] = { id: jobId, status: 'running', progress: 5, stepText: 'Initializing...', videos: [], autoImgUrl: null, error: null, cancelled: false };
  res.json({ jobId });
  (async () => {
    const job = jobs[jobId];
    try {
      const sheet = Array.isArray(characterSheet) ? characterSheet : [];
      let fallbackImg = imageBase64 || (sheet.find(c => c.img) || {}).img || null;
      if (!fallbackImg && autoImage) {
        job.progress = 12; job.stepText = 'Creating Reference Image...';
        fallbackImg = await callGeminiOrFreeImage('Cinematic 8k movie still: ' + (idea || prompt), aspectRatio, geminiKey, apiKey);
        job.autoImgUrl = fallbackImg;
      }

      const buildInput = (txt, img) => {
        const p = txt + (enableAudio ? ', realistic sound effects' : '');
        const d = parseInt(duration) || 10;

        if (model.includes('minimax/video-01')) {
          const inp = { prompt: p, prompt_optimizer: true };
          if (img) inp.first_frame_image = img;
          return inp;
        }
        if (model.includes('hailuo')) {
          const inp = { prompt: p, duration: d <= 6 ? 6 : 10, resolution: '768p', prompt_optimizer: true };
          if (img) inp.first_frame_image = img;
          return inp;
        }
        if (model.includes('seedance')) {
          const inp = { prompt: p, duration: Math.min(12, Math.max(4, d)), aspect_ratio: aspectRatio || '16:9', resolution: '720p', generate_audio: !!enableAudio };
          if (img) inp.image = img;
          return inp;
        }
        if (model.includes('kling-v4')) {
          const inp = { prompt: p, duration: Math.min(30, Math.max(3, d)), aspect_ratio: aspectRatio || '16:9', resolution: '720p' };
          if (img) inp.start_image = img;
          return inp;
        }
        if (model.includes('kling-v3')) {
          const inp = { prompt: p, duration: Math.min(15, Math.max(3, d)), aspect_ratio: aspectRatio || '16:9', mode: 'standard', generate_audio: !!enableAudio };
          if (img) inp.start_image = img;
          return inp;
        }
        const inp = { prompt: p, aspect_ratio: aspectRatio || '16:9', duration: d <= 5 ? 5 : 10 };
        if (img) inp.start_image = img;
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
          job.stepText = 'Rendering Ep ' + (i + 1) + '/' + scenes.length + '...';
          job.progress = Math.round(20 + ((i / scenes.length) * 75));
          const url = await callReplicate(model, buildInput(it.scene, mc ? mc.img : fallbackImg), apiKey, job);
          job.videos.push({ title: 'Episode ' + (i + 1) + '/' + scenes.length, desc: it.scene, url, cost: singleUsd });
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
    if (!apiKey) return res.status(400).json({ error: 'Weka kwanza Gemini API Key (AIza...) kwenye kitufe cha Rep/API juu!' });

    const durationRule = mode === 'episode'
      ? `Format: DRAMA SERIES with ${episodeCount} Episodes. As an AI Showrunner, automatically determine the ideal number of scenes per episode to create gripping pacing, emotional depth, and strong cliffhangers.`
      : `Format: TIMED FILM / VIDEO of ${timeVal} ${timeUnit === 'sec' ? 'Seconds' : 'Hours'}. As an AI Director, automatically determine the ideal number of scenes and pacing so the complete story fits naturally within ${timeVal} ${timeUnit}.`;

    const fullPrompt = `You are a master film and drama screenwriter.
User Story Idea: "${prompt}"
${durationRule}
Visual Style: ${model || 'Kling 4.0 Cinema'} (${ratio || '16:9'}).

Write a COMPLETE FULL STORY SCRIPT including:
1. TITLE
2. MAIN CHARACTERS
3. FULL SCENE-BY-SCENE BREAKDOWN & DIALOGUE with strong dramatic flow.`;

    const gemUrl = gemHost + '/v1beta/models/gemini-2.5-flash:generateContent?key=' + encodeURIComponent(apiKey);

    const response = await fetch(gemUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: fullPrompt }] }] })
    });
    const rawText = await response.text();
    let data = {};
    try { data = JSON.parse(rawText); } catch (e) { return res.status(500).json({ error: 'Gemini API imerudisha majibu yasiyo sahihi: ' + rawText.slice(0, 120) }); }
    if (!response.ok) return res.status(response.status).json({ error: data.error?.message || 'Hitilafu ya Gemini API' });

    const story = data.candidates?.[0]?.content?.parts?.[0]?.text || 'Imeshindwa kutengeneza story.';
    res.json({ story, result: story });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('IZE Cinema Live on ' + PORT));
