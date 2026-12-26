const express = require('express');
const cors = require('cors');
const app = express();

app.use(cors());
app.use(express.json({ limit: '10mb' }));

const HTML_UI = `
<!DOCTYPE html>
<html lang="sw">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>IZE AI Cinema Studio Pro</title>
  <style>
    :root {
      --bg: #070b14;
      --card: #111827;
      --border: #1f2937;
      --accent: #38bdf8;
      --accent2: #818cf8;
      --text: #f3f4f6;
      --muted: #9ca3af;
      --success: #10b981;
    }
    * { box-sizing: border-box; font-family: 'Segoe UI', system-ui, sans-serif; }
    body { margin: 0; background: var(--bg); color: var(--text); padding: 16px; }
    .container { max-width: 900px; margin: 0 auto; }
    header {
      display: flex; justify-content: space-between; align-items: center;
      background: linear-gradient(135deg, #0f172a, #1e1b4b);
      padding: 18px 22px; border-radius: 16px; border: 1px solid var(--border);
      margin-bottom: 18px;
    }
    header h1 { margin: 0; font-size: 1.35rem; color: var(--accent); }
    header span { font-size: 0.85rem; color: var(--muted); }
    .tabs { display: flex; gap: 8px; margin-bottom: 18px; flex-wrap: wrap; }
    .tab-btn {
      flex: 1; min-width: 120px; padding: 12px; border-radius: 12px;
      border: 1px solid var(--border); background: var(--card); color: var(--text);
      font-weight: 600; cursor: pointer; transition: 0.2s;
    }
    .tab-btn.active { background: var(--accent); color: #030712; border-color: var(--accent); }
    .card {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 16px; padding: 20px; margin-bottom: 18px;
    }
    label { display: block; font-size: 0.88rem; color: var(--muted); margin: 12px 0 6px; }
    input, select, textarea {
      width: 100%; padding: 12px; border-radius: 10px;
      border: 1px solid #374151; background: #090d16; color: var(--text);
      font-size: 0.95rem;
    }
    textarea { min-height: 110px; resize: vertical; }
    .mode-switch { display: flex; gap: 10px; margin-top: 8px; }
    .mode-btn {
      flex: 1; padding: 13px; border-radius: 12px;
      border: 1px solid #374151; background: #090d16; color: var(--text);
      font-weight: 700; font-size: 0.95rem; cursor: pointer; transition: 0.2s;
    }
    .mode-btn.active {
      background: linear-gradient(90deg, #0284c7, #4f46e5);
      color: #ffffff; border-color: var(--accent);
    }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    @media (max-width: 600px) { .row { grid-template-columns: 1fr; } }
    .btn-primary {
      width: 100%; margin-top: 12px; padding: 14px; border: none; border-radius: 12px;
      background: linear-gradient(90deg, var(--accent), var(--accent2));
      color: #030712; font-weight: 700; font-size: 1rem; cursor: pointer;
    }
    .btn-story {
      width: 100%; margin-top: 14px; padding: 14px; border: none; border-radius: 12px;
      background: linear-gradient(90deg, #10b981, #059669);
      color: #030712; font-weight: 700; font-size: 1rem; cursor: pointer;
    }
    .budget-box {
      display: flex; justify-content: space-between; align-items: center;
      background: #090d16; border: 1px dashed var(--accent);
      padding: 14px 18px; border-radius: 12px; margin-top: 16px;
    }
    .budget-val { font-size: 1.2rem; font-weight: 800; color: var(--success); }
    .output {
      white-space: pre-wrap; background: #05080f; border: 1px solid var(--border);
      padding: 16px; border-radius: 12px; margin-top: 16px; font-size: 0.92rem;
      line-height: 1.55; max-height: 500px; overflow-y: auto;
    }
    .hidden { display: none; }
  </style>
</head>
<body>
<div class="container">
  <header>
    <div>
      <h1>🎬 IZE AI Cinema Studio Pro</h1>
      <span>Time & Episode Drama Engine • Image Studio & Bajeti</span>
    </div>
  </header>

  <div class="card" style="padding: 14px 20px;">
    <label style="margin-top:0;">Gemini API Key (AIza...)</label>
    <input type="password" id="apiKey" placeholder="Weka Gemini API Key yako hapa..." />
  </div>

  <div class="tabs">
    <button class="tab-btn active" onclick="switchTab('movie', this)">🎥 Pro Movie & Drama Story</button>
    <button class="tab-btn" onclick="switchTab('image', this)">🖼️ Image Studio</button>
  </div>

  <!-- SEHEMU YA 1: PRO MOVIE & DRAMA STORY -->
  <div id="tab-movie" class="card">
    <h3 style="margin-top:0; color:var(--accent);">Mpangilio wa Filamu / Tamthilia</h3>

    <label>Wazo Lako la Story (Story Idea)</label>
    <textarea id="storyPrompt" placeholder="Andika wazo lako la story au drama hapa (AI itapanga scenes na mtiririko wote wenye mvuto)..."></textarea>

    <label>Chagua Mtindo wa Urefu (Bonyeza Kitufe Kimoja)</label>
    <div class="mode-switch">
      <button type="button" id="btnModeTime" class="mode-btn active" onclick="selectMode('time')">⏱️ Time (Muda)</button>
      <button type="button" id="btnModeEpisode" class="mode-btn" onclick="selectMode('episode')">📺 Episode (Vipande)</button>
    </div>

    <!-- SEHEMU YA TIME (IKIBONYEZWA TIME) -->
    <div id="timeBox" class="row" style="margin-top: 8px;">
      <div>
        <label>Andika Muda (Namba)</label>
        <input type="number" id="timeAmount" value="30" min="1" step="any" oninput="calcBudget()" placeholder="Mfano: 30 au 2" />
      </div>
      <div>
        <label>Chagua Kipimo (Sec / Min / Hrs)</label>
        <select id="timeUnit" onchange="calcBudget()">
          <option value="sec" selected>Sec (Sekunde)</option>
          <option value="min">Min (Dakika)</option>
          <option value="hrs">Hrs (Masaa)</option>
        </select>
      </div>
    </div>

    <!-- SEHEMU YA EPISODE (IKIBONYEZWA EPISODE) -->
    <div id="episodeBox" class="hidden" style="margin-top: 8px;">
      <label>Andika Idadi ya Episodes (1, 2, 3, 10, 100...)</label>
      <input type="number" id="episodeCount" value="1" min="1" oninput="calcBudget()" placeholder="Andika idadi ya episodes unazotaka (mfano: 10 au 100)" />
    </div>

    <div class="row" style="margin-top: 8px;">
      <div>
        <label>Mtindo wa Picha (Visual Style)</label>
        <select id="cinemaStyle">
          <option value="Hollywood Realistic 8K">Hollywood Realistic 8K</option>
          <option value="African Cinema Drama">African Cinema Drama</option>
          <option value="3D Pixar Animation">3D Animation</option>
          <option value="Cyberpunk Sci-Fi">Cyberpunk Sci-Fi</option>
        </select>
      </div>
      <div>
        <label>Lugha ya Script</label>
        <select id="scriptLang">
          <option value="Kiswahili na Prompts za Kiingereza">Kiswahili (Prompts za AI kwa Kiingereza)</option>
          <option value="Kiswahili Kitupu">Kiswahili Kitupu</option>
          <option value="English">English</option>
        </select>
      </div>
    </div>

    <!-- HESABU YA BAJETI (ILEILE) -->
    <div class="budget-box">
      <div>
        <div style="font-size:0.85rem; color:var(--muted);">Makadirio ya Bajeti & AI Scenes</div>
        <div id="sceneSummary" style="font-size:0.82rem; color:var(--accent);">Scenes: 6 • Muda: 30 Sec</div>
      </div>
      <div class="budget-val" id="budgetDisplay">$1.20 / TZS 3,120</div>
    </div>

    <button class="btn-story" onclick="generateFullStory()">📖 Tengeneza Story Nzima (Full Drama Script)</button>
    <button class="btn-primary" onclick="generateMoviePrompts()">🎬 Tengeneza AI Video Prompts (Scene kwa Scene)</button>

    <div id="movieOutput" class="output hidden"></div>
  </div>

  <!-- SEHEMU YA 2: IMAGE STUDIO -->
  <div id="tab-image" class="card hidden">
    <h3 style="margin-top:0; color:var(--accent);">🎨 Image Studio (Wahusika & Mandhari)</h3>
    <label>Maelezo ya Picha (Character / Scene Description)</label>
    <textarea id="imagePrompt" placeholder="Mfano: Shujaa wa Kitanzania akiwa amevaa koti jeusi la ngozi katikati ya jiji la Dar es Salaam usiku..."></textarea>

    <div class="row">
      <div>
        <label>Idadi ya Picha (Bajeti Picha)</label>
        <input type="number" id="imageCount" value="1" min="1" oninput="calcImageBudget()" />
      </div>
      <div>
        <label>Uwiano (Aspect Ratio)</label>
        <select id="aspectRatio">
          <option value="16:9">16:9 (YouTube / Filamu)</option>
          <option value="9:16">9:16 (TikTok / Reels / Shorts)</option>
          <option value="1:1">1:1 (Instagram Square)</option>
        </select>
      </div>
    </div>

    <div class="budget-box">
      <div>
        <div style="font-size:0.85rem; color:var(--muted);">Bajeti ya Picha</div>
        <div id="imgSummary" style="font-size:0.82rem; color:var(--accent);">Picha 1 • High Res</div>
      </div>
      <div class="budget-val" id="imgBudgetDisplay">$0.04 / TZS 105</div>
    </div>

    <button class="btn-primary" onclick="generateImagePrompts()">✨ Tengeneza Prompts za Picha</button>
    <div id="imageOutput" class="output hidden"></div>
  </div>
</div>

<script>
  let currentMode = 'time';

  function switchTab(tab, btn) {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('tab-movie').classList.toggle('hidden', tab !== 'movie');
    document.getElementById('tab-image').classList.toggle('hidden', tab !== 'image');
  }

  function selectMode(mode) {
    currentMode = mode;
    document.getElementById('btnModeTime').classList.toggle('active', mode === 'time');
    document.getElementById('btnModeEpisode').classList.toggle('active', mode === 'episode');
    document.getElementById('timeBox').classList.toggle('hidden', mode !== 'time');
    document.getElementById('episodeBox').classList.toggle('hidden', mode !== 'episode');
    calcBudget();
  }

  function getTotalSeconds() {
    if (currentMode === 'time') {
      const amount = Math.max(1, parseFloat(document.getElementById('timeAmount').value || 1));
      const unit = document.getElementById('timeUnit').value;
      if (unit === 'sec') return amount;
      if (unit === 'min') return amount * 60;
      if (unit === 'hrs') return amount * 3600;
    } else {
      const eps = Math.max(1, parseInt(document.getElementById('episodeCount').value || 1));
      return eps * 15 * 60; // Kila episode inakadiriwa dakika 15 kwa bajeti
    }
    return 30;
  }

  function calcBudget() {
    const totalSeconds = getTotalSeconds();
    const scenes = Math.max(1, Math.ceil(totalSeconds / 5));
    const usd = (scenes * 0.20).toFixed(2);
    const tzs = Math.round(usd * 2600).toLocaleString();

    let summaryText = '';
    if (currentMode === 'time') {
      const amount = document.getElementById('timeAmount').value || 1;
      const unit = document.getElementById('timeUnit').value.toUpperCase();
      summaryText = \`Scenes: \${scenes} • Muda: \${amount} \${unit}\`;
    } else {
      const eps = document.getElementById('episodeCount').value || 1;
      summaryText = \`Episodes: \${eps} • Est. Scenes: \${scenes}\`;
    }

    document.getElementById('sceneSummary').innerText = summaryText;
    document.getElementById('budgetDisplay').innerText = \`$\${usd} / TZS \${tzs}\`;
  }

  function calcImageBudget() {
    const count = Math.max(1, parseInt(document.getElementById('imageCount').value || 1));
    const usd = (count * 0.04).toFixed(2);
    const tzs = Math.round(usd * 2600).toLocaleString();
    document.getElementById('imgSummary').innerText = \`Picha \${count} • High Res\`;
    document.getElementById('imgBudgetDisplay').innerText = \`$\${usd} / TZS \${tzs}\`;
  }

  async function callApi(endpoint, payload, outEl) {
    const apiKey = document.getElementById('apiKey').value.trim();
    if (!apiKey) { alert('Tafadhali weka Gemini API Key yako juu kwanza!'); return; }
    outEl.classList.remove('hidden');
    outEl.innerText = '⏳ AI inapanga scenes na kuandika story yako... Tafadhali subiri...';

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, apiKey })
      });
      const data = await res.json();
      outEl.innerText = data.result || data.error || 'Hakuna majibu.';
    } catch (err) {
      outEl.innerText = 'Hitilafu ya mtandao: ' + err.message;
    }
  }

  function getPayload() {
    return {
      idea: document.getElementById('storyPrompt').value,
      mode: currentMode,
      timeAmount: document.getElementById('timeAmount').value,
      timeUnit: document.getElementById('timeUnit').value,
      episodeCount: document.getElementById('episodeCount').value,
      totalSeconds: getTotalSeconds(),
      style: document.getElementById('cinemaStyle').value,
      lang: document.getElementById('scriptLang').value
    };
  }

  function generateFullStory() {
    callApi('/api/generate-full-story', getPayload(), document.getElementById('movieOutput'));
  }

  function generateMoviePrompts() {
    callApi('/api/generate-movie', getPayload(), document.getElementById('movieOutput'));
  }

  function generateImagePrompts() {
    const payload = {
      idea: document.getElementById('imagePrompt').value,
      count: document.getElementById('imageCount').value,
      ratio: document.getElementById('aspectRatio').value
    };
    callApi('/api/generate-image', payload, document.getElementById('imageOutput'));
  }

  calcBudget();
</script>
</body>
</html>
`;

async function askGemini(apiKey, prompt) {
  const url = \`https://googleapis.com{apiKey}\`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }]
    })
  });
  const data = await response.json();
  if (data.error) throw new Error(data.error.message);
  return data.candidates?.[0]?.content?.parts?.[0]?.text || 'Imeshindikana kupata majibu.';
}

app.get('/', (req, res) => {
  res.send(HTML_UI);
});

// TENGENEZA STORY NZIMA (KWA TIME AU EPISODES)
app.post('/api/generate-full-story', async (req, res) => {
  try {
    const { apiKey, idea, mode, timeAmount, timeUnit, episodeCount, style, lang } = req.body;

    const structureInstruction = mode === 'episode'
      ? \`Mtindo wa TAMTHILIA (DRAMA SERIES) yenye jumla ya EPISODE \${episodeCount}.
Wewe mwenyewe kama AI Showrunner amua mgawanyo bora wa scenes ndani ya kila episode ili hadithi ivutie sana, iwe na migogoro, hisia kali, na mwisho wa kusisimua (cliffhanger) unaomfanya mtazamaji atake kuona episode inayofuata. (Kama episodes ni nyingi kama 20-100, pangilia Season Arcs na utoe muhtasari wa kila episode kisha uandike script kamili ya Episodes za mwanzo kwa kina).\`
      : \`Mtindo wa FILAMU / VIDEO YA MUDA MAALUM wa \${timeAmount} \${timeUnit} (\${timeUnit === 'sec' ? 'Sekunde' : timeUnit === 'min' ? 'Dakika' : 'Masaa'}).
Wewe mwenyewe kama AI Director amua idadi kamili ya scenes na kasi ya matukio ili story ianze, ikolee, na iishe vizuri ndani ya \${timeAmount} \${timeUnit} bila kuwahi wala kuchelewa.\`;

    const prompt = \`Wewe ni mwandishi gwiji wa tamthilia na filamu zenye mvuto mkubwa (Master AI Drama & Cinema Director).
Wazo la Mtumiaji: "\${idea}"
Mtindo wa Picha: \${style}
Lugha: \${lang}

\${structureInstruction}

Andika STORY NZIMA KAMILI (Full Script & Dialogue) yenye:
1. KICHWA CHA STORY / TAMTHILIA
2. WAHUSIKA WAKUU & TABIA ZAO
3. MPANGILIO WA SCENES & SCRIPT KAMILI YA MAZUNGUMZO (Dialogue) yenye hisia na mvuto wa hali ya juu.\`;

    const result = await askGemini(apiKey, prompt);
    res.json({ result });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// AI VIDEO PROMPTS (SCENE KWA SCENE)
app.post('/api/generate-movie', async (req, res) => {
  try {
    const { apiKey, idea, mode, timeAmount, timeUnit, episodeCount, style, lang } = req.body;
    const targetDesc = mode === 'episode'
      ? \`Tamthilia ya Episode \${episodeCount}\`
      : \`Video ya muda wa \${timeAmount} \${timeUnit}\`;

    const prompt = \`Wewe ni AI Video Director. Kulingana na wazo hili: "\${idea}" na lengo la \${targetDesc}, amua idadi ya scenes zinazofaa ili story ikae sawa na kuvutia kama drama kubwa, kisha utengeneze AI Video Prompts (kwa Runway Gen-3 / Kling / Sora) kwa mtindo wa \${style}.
Lugha ya maelezo: \${lang}. Toa Camera movement, lighting, na English AI prompt kwa kila scene.\`;

    const result = await askGemini(apiKey, prompt);
    res.json({ result });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// IMAGE STUDIO
app.post('/api/generate-image', async (req, res) => {
  try {
    const { apiKey, idea, count, ratio } = req.body;
    const prompt = \`Tengeneza prompts \${count} za ubora wa juu za picha (Midjourney / Flux / Imagen 3) zenye uwiano wa \${ratio} kwa ajili ya: \${idea}.\`;
    const result = await askGemini(apiKey, prompt);
    res.json({ result });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(\`IZE AI Cinema Studio Pro inaendesha kwenye port \${PORT}\`));
