import { getGeminiApiKey, IMAGE_MODEL } from './openai.js';

export const GEMINI_GENERATE_CONTENT_URL =
  `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_MODEL}:generateContent`;

/**
 * Fetch an image URL and return it as a Gemini inlineData part.
 */
export async function fetchImagePart(imageUrl, signal) {
  const response = await fetch(imageUrl, { signal });
  if (!response.ok) {
    const err = new Error(`Failed to fetch input image (${response.status})`);
    err.status = response.status;
    throw err;
  }
  const mimeType = response.headers.get('content-type')?.split(';')[0] || 'image/png';
  const buffer = Buffer.from(await response.arrayBuffer());
  return { inlineData: { mimeType, data: buffer.toString('base64') } };
}

/**
 * Build the Gemini generateContent request body for image generation/editing.
 */
export async function buildGeminiImageRequestBody({ prompt, imageUrls = [], signal }) {
  const parts = [{ text: prompt }];
  for (const imageUrl of imageUrls) {
    parts.push(await fetchImagePart(imageUrl, signal));
  }
  return {
    contents: [{ parts }],
    generationConfig: { responseModalities: ['IMAGE'] },
  };
}

/**
 * Extract the generated image buffer from a Gemini generateContent response.
 */
export function parseGeminiImageResponse(response) {
  const parts = response?.candidates?.[0]?.content?.parts || [];
  const imagePart = parts.find((part) => part.inlineData?.data || part.inline_data?.data);
  const data = imagePart?.inlineData?.data || imagePart?.inline_data?.data;
  if (!data) {
    throw new Error('Invalid response from Gemini API');
  }
  return Buffer.from(data, 'base64');
}

/**
 * Generate or edit an image with Gemini. Returns a PNG/JPEG Buffer.
 */
export async function generateGeminiImage({ prompt, imageUrls = [], signal }) {
  const body = await buildGeminiImageRequestBody({ prompt, imageUrls, signal });

  const apiResponse = await fetch(GEMINI_GENERATE_CONTENT_URL, {
    method: 'POST',
    headers: {
      'x-goog-api-key': getGeminiApiKey(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!apiResponse.ok) {
    const errBody = await apiResponse.json().catch(() => ({}));
    const err = new Error(errBody.error?.message || `Gemini API returned ${apiResponse.status}`);
    err.status = apiResponse.status;
    throw err;
  }

  return parseGeminiImageResponse(await apiResponse.json());
}
