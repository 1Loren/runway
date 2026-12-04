import { getOpenAIClient, CHAT_MODEL } from './_lib/openai.js';
import { buildStyleDnaPrompt } from './_lib/prompts.js';
import { verifyAuth } from './_lib/auth.js';

export const config = { maxDuration: 60 };

/**
 * POST /api/generate-style-dna
 *
 * Body: { wardrobeItems, profile, outfitHistory }
 * Response: { archetype, colorProfile, categoryBalance, styleInsights, gapAnalysis }
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const user = await verifyAuth(req, res);
  if (!user) return;

  try {
    const { wardrobeItems, profile, outfitHistory } = req.body;

    if (!wardrobeItems || !Array.isArray(wardrobeItems) || wardrobeItems.length === 0) {
      return res.status(400).json({ error: 'wardrobeItems array is required' });
    }

    const openai = getOpenAIClient();
    const systemPrompt = buildStyleDnaPrompt({ wardrobeItems, profile, outfitHistory });

    const completion = await openai.chat.completions.create({
      model: CHAT_MODEL,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: 'Analyze my wardrobe and generate my Style DNA report.' },
      ],
      temperature: 0.7,
      max_completion_tokens: 3000,
      response_format: { type: 'json_object' },
    });

    const rawContent = completion.choices[0]?.message?.content || '';

    let report;
    try {
      let jsonStr = rawContent.trim();
      const fenceMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
      if (fenceMatch) jsonStr = fenceMatch[1].trim();
      report = JSON.parse(jsonStr);
    } catch {
      return res.status(500).json({ error: 'Failed to parse style report' });
    }

    return res.json(report);
  } catch (error) {
    console.error('[/api/generate-style-dna] Error:', error?.message || error);

    if (error?.status === 401) {
      return res.status(401).json({ error: 'Invalid Gemini API key' });
    }
    if (error?.status === 429) {
      return res.status(429).json({ error: 'Rate limited. Please try again in a moment.' });
    }

    return res.status(500).json({ error: 'Failed to generate style report' });
  }
}
