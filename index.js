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
      const r1 = await fetch(gemHost + '/v1beta/models/gemini-2.5-flash-image:generateContent?key=' + encodeURIComponent(geminiKey), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: fullPrompt }] }], generationConfig: { responseModalities: ['IMAGE'] } })
      });
      if (r1.ok) {
        const d1 = await r1.json();
        const parts = (((d1.candidates || [])[0] || {}).content || {}).parts || [];
        const imgPart = parts.find(p => p.inlineData && p.inlineData.data);
        if (imgPart) return 'data:' + (imgPart.inlineData.mimeType || 'image/png') + ';base64,' + imgPart.inlineData.data;
      }
    } catch (e) {}
  }
  try {
    const w = aspectRatio === '16:9' ? 1024 : (aspectRatio === '1:1' ? 1024 : 768);
    const h = aspectRatio === '16:9' ? 576 : (aspectRatio === '1:1' ? 1024 : 1024);
    const r2 = await fetch(polHost + encodeURIComponent(fullPrompt) + '?width=' + w + '&height=' + h + '&nologo=true&seed=' + Date.now());
    const cType = r2.headers.get('content-type') || '';
    if (r2.ok && cType.includes('image')) {
      const buf = Buffer.from(await r2.arrayBuffer());
      if (buf.length > 5000) return 'data:' + cType + ';base64,' + buf.toString('base64');
    }
  } catch (e) {}
  
  const altHost = ['https://', 'image.pollinations.', 'ai/prompt/'].join('');
  const seed2 = Math.floor(Math.random() * 999999);
  const rFree = await fetch(altHost + encodeURIComponent(fullPrompt) + '?width=768&height=1024&model=turbo&seed=' + seed2 + '&nologo=true');
  if (rFree.ok) {
    const bufFree = Buffer.from(await rFree.arrayBuffer());
    return 'data:image/jpeg;base64,' + bufFree.toString('base64');
  }
  if (repKey) {
    const url = await callReplicate('google/imagen-3-fast', { prompt: fullPrompt, aspect_ratio: aspectRatio }, repKey);
    const r3 = await fetch(url);
    const buf = Buffer.from(await r3.arrayBuffer());
    return 'data:image/jpeg;base64,' + buf.toString('base64');
  }
  throw new Error('Please check your internet connection and try Free Portrait again!');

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
  try { pred = JSON.parse(raw); } catch (e) { throw new Error('Model (' + model + ') haikupatikana kwenye Replicate (HTTP ' + res.status + '). Chagua modeli nyingine!'); }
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
        let p = txt + (enableAudio ? ', realistic sound effects' : '');
        let d = parseInt(duration) || 5;
        if (model.includes('veo')) d = d <= 6 ? 6 : 8;
        else if (model.includes('kling') || model.includes('seedance')) d = d <= 5 ? 5 : 10;
        const inp = { prompt: p, aspect_ratio: aspectRatio, duration: d };
        if (model.includes('kling')) inp.mode = 'pro';
        if (model.includes('veo')) inp.generate_audio = !!enableAudio;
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

app.post('/api/full-story', async (req, res) => {
  try {
    const { prompt, mode, timeVal, timeUnit, episodeCount, model, ratio } = req.body;
    const apiKey = process.env.GEMINI_API_KEY || req.body.apiKey;

    const durationRule = mode === 'episode'
      ? `Format: DRAMA SERIES with ${episodeCount} Episodes. As an AI Showrunner, automatically determine the ideal number of scenes per episode to create gripping pacing, emotional depth, and strong cliffhangers.`
      : `Format: TIMED FILM / VIDEO of ${timeVal} ${timeUnit === 'sec' ? 'Seconds' : 'Hours'}. As an AI Director, automatically determine the ideal number of scenes and pacing so the complete story fits naturally within ${timeVal} ${timeUnit}.`;

    const fullPrompt = `You are a master film and drama screenwriter.
User Story Idea: "${prompt}"
${durationRule}
Visual Style: ${model || 'Kling 3.0 Pro'} (${ratio || '16:9'}).

Write a COMPLETE FULL STORY SCRIPT including:
1. TITLE
2. MAIN CHARACTERS
3. FULL SCENE-BY-SCENE BREAKDOWN & DIALOGUE with strong dramatic flow.`;

    const gemUrl = [
      'https://',
      'generativelanguage.',
      'googleapis.com',
      '/v1beta/models/gemini-2.5-flash:generateContent?key='
    ].join('') + apiKey;

    const response = await fetch(gemUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: fullPrompt }] }] })
    });
    const data = await response.json();
    const story = data.candidates?.[0]?.content?.parts?.[0]?.text || 'Failed to generate full story.';
    res.json({ story, result: story });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


app.listen(3000, () => console.log('IZE Cinema Live on 3000'));
