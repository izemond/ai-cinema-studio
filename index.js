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
