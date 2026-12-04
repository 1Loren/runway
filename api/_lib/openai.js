import OpenAI from 'openai';

// AI provider: Google Gemini via its OpenAI-compatible endpoint.
// Chat/vision calls keep using the OpenAI SDK shape; only the base URL,
// API key and model names change.
export const CHAT_MODEL = process.env.AI_CHAT_MODEL || 'gemini-2.5-flash';
export const IMAGE_MODEL = process.env.AI_IMAGE_MODEL || 'gemini-2.5-flash-image';

export function getGeminiApiKey() {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new Error(
      'Missing GEMINI_API_KEY environment variable. ' +
      'Ensure it is set in .env.local'
    );
  }
  return apiKey;
}

let client = null;

export function getOpenAIClient() {
  if (!client) {
    client = new OpenAI({
      apiKey: getGeminiApiKey(),
      baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    });
  }
  return client;
}
