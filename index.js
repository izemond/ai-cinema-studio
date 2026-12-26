const express = require('express');
const path = require('path');
const app = express();
app.use(express.json({ limit: '50mb' }));
app.use(express.static(__dirname));

const jobs = {};
const repHost = 'https://replicate.com';
const oaiHost = 'https://openai.com';
const gemHost = 'https://googleapis.com';

async function callGeminiImage(prompt, aspectRatio, geminiKey) {
  if (!geminiKey) throw new Error('Weka kwanza Gemini Free API Key (AIza...)!');
  const fullPrompt = prompt + ', ultra-realistic 8k cinema still, 35mm film lens';

  // 1. Jaribu Imagen 3 rasmi ya Google AI Studio
  try {
    const r1 = await fetch(gemHost + '/v1beta/models/imagen-3.0-generate-002:predict?key=' + encodeURIComponent(geminiKey), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instances: [{ prompt: fullPrompt }],
        parameters: { sampleCount: 1, aspectRatio: aspectRatio || '9:16' }
      })
    });
    if (r1.ok) {
      const d1 = await r1.json();
      const b64 = (((d1.predictions || [])[0]) || {}).bytesBase64Encoded;
      if (b64) return 'data:image/png;base64,' + b64;
    }
  } catch (e) {}

  // 2. Jaribu Gemini Flash Preview Image Generation
  try {
    const r2 = await fetch(gemHost + '/v1beta/models/gemini-2.0-flash-preview-image-generation:generateContent?key=' + encodeURIComponent(geminiKey), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: fullPrompt }] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'] }
      })
    });
    if (r2.ok) {
      const d2 = await r2.json();
      const parts = (((d2.candidates || [])[0] || {}).content || {}).parts || [];
      const imgPart = parts.find(p => p.inlineData && p.inlineData.data);
      if (imgPart) return 'data:' + (imgPart.inlineData.mimeType || 'image/png') + ';base64,' + imgPart.inlineData.data;
    }
  } catch (e) {}

  // 3. Fallback ya Bure 100% (Flux Cinema Free) ikiwa Google AI Studio imefunga picha kwenye eneo lako
  const w = aspectRatio === '16:9' ? 1280 : (aspectRatio === '1:1' ? 1024 : 768);
  const h = aspectRatio === '16:9' ? 768 : (aspectRatio === '1:1' ? 1024 : 1280);
  const freeUrl = 'https://pollinations.ai' + encodeURIComponent(fullPrompt) + '?width=' + w + '&height=' + h + '&nologo=true&seed=' + Date.now();
  const r3 = await fetch(freeUrl);
  if (!r3.ok) throw new Error('Free Image Server busy. Jaribu tena baada ya sekunde chache.');
  const buf = Buffer.from(await r3.arrayBuffer());
  return 'data:image/jpeg;base64,' + buf.toString('base64');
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
  const characters = Object.keys(freq).sort((a, b) => freq[b] - freq[a]).slice(0, 3).map(name => ({
    name, visual: 'Cinematic portrait of ' + name + ', 8k film still: ' + story.slice(0, 130)
  }));
  if (!characters.length) characters.push({ name: 'Main Hero', visual: 'Cinematic hero portrait: ' + story.slice(0, 140) });
  const sents = story.split(/[.!?]+/).map(s => s.trim()).filter(s => s.length > 8);
  const cams = ['handheld tracking shot', 'wide cinematic shot', 'low angle hero shot', 'FPV action sweep'];
  const episodes = Array.from({ length: count }, (_, i) => {
    const chunk = sents[i % Math.max(1, sents.length)] || story;
    const found = characters.find(c => new RegExp('\\b' + c.name + '\\b', 'i').test(chunk)) || characters[0];
    return { character: found.name, scene: chunk + '. Live-action cinema, ' + cams[i % cams.length] + ', realistic sound, 24fps.' };
  });
  return { characters, episodes };
}

app.post('/api/analyze-story', (req, res) => res.json(localAnalyzeStory(req.body.story || '', req.body.episodeCount || 3)));
app.post('/api/generate-image', async (req, res) => {
  try {
    const { provider, prompt, aspectRatio, openaiKey, geminiKey, model } = req.body;
    const url = provider === 'gemini'
      ? await callGeminiImage(prompt, aspectRatio, geminiKey)
      : await callOpenAIImage(prompt, aspectRatio, openaiKey, model);
    res.json({ url });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/start-job', async (req, res) => {
  const jobId = 'job_' + Date.now();
  const { mode, model, prompt, idea, count, aspectRatio, resolution, duration, enableAudio, imageBase64, autoImage, characterSheet, plannedEpisodes, camMove, lensLight, apiKey, openaiKey, geminiKey, singleUsd } = req.body;
  jobs[jobId] = { id: jobId, status: 'running', progress: 5, stepText: 'Initializing...', videos: [], autoImgUrl: null, error: null, cancelled: false };
  res.json({ jobId });
  (async () => {
    const job = jobs[jobId];
    try {
      const sheet = Array.isArray(characterSheet) ? characterSheet : [];
      let fallbackImg = imageBase64 || (sheet.find(c => c.img) || {}).img || null;
      if (!fallbackImg && autoImage) {
        job.progress = 12;
        if (geminiKey) {
          job.stepText = 'Gemini Free creating Ref Image...';
          fallbackImg = await callGeminiImage('Cinematic 8k movie still: ' + (idea || prompt), aspectRatio, geminiKey);
        } else {
          job.stepText = 'ChatGPT creating Ref Image...';
          fallbackImg = await callOpenAIImage('Cinematic 8k movie still: ' + (idea || prompt), aspectRatio, openaiKey, 'gpt-image-1');
        }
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
          job.stepText = 'Rendering Ep ' + (i + 1) + '/' + scenes.length + '...';
          job.progress = Math.round(25 + ((i / scenes.length) * 72));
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
app.listen(3000, () => console.log('IZE Cinema Live on 3000'));
