import { put } from '@vercel/blob';
import { randomUUID } from 'crypto';
import { verifyAuth } from './_lib/auth.js';
import { getGeminiApiKey } from './_lib/openai.js';
import { GEMINI_GENERATE_CONTENT_URL, buildGeminiImageRequestBody, parseGeminiImageResponse } from './_lib/gemini-image.js';

const VALID_POSES = ['front', 'angle', 'seated'];
const VISUALIZATION_OUTPUT_SIZE = '1024x1536';
const VISUALIZATION_BLOB_PREFIX = 'runway/visualizations/v2';

const POSE_CONFIGS = {
  front: {
    preservation: "Keep the subject's face, facial structure, skin, hair, expression, body pose, proportions, and the entire background pixel-identical to the input photo. Do not alter lighting, camera angle, or depth of field.",
    framing: 'Maintain the same camera distance and perspective as the input photo while preserving a full-body composition. Keep the subject fully visible from head to toe, including all footwear, with no crop, zoom, or truncation of limbs.',
  },
  angle: {
    preservation: "The subject's face, facial structure, skin tone, hair, and expression must remain exactly as shown in the input photo — do not regenerate or reimagine any facial features. Preserve the subject's body proportions and build exactly.",
    pose: "Transform the subject into a 30-50 degree three-quarter turn showing the side silhouette, with the head turned slightly toward the camera. The background should remain a clean, neutral environment consistent with the original scene lighting.",
    framing: "Full body visible from head to toe, including all footwear. This angle should clearly show how the garment drapes along the side of the body, back pocket placement, jacket vents, and how the hem sits at the side.",
    faceGuard: "CRITICAL: The face must be identical to the input — do not alter, regenerate, or reinterpret any facial features, expression, or skin texture.",
  },
  seated: {
    preservation: "The subject's face, facial structure, skin tone, hair, and expression must remain exactly as shown in the input photo — do not regenerate or reimagine any facial features. Preserve the subject's body proportions and build exactly.",
    pose: "Transform the subject into a natural seated position on a simple, neutral stool or bench. Posture is relaxed and upright with a slight forward lean. Full torso and lap visible, legs visible to at least mid-calf. The background should remain a clean, neutral environment consistent with the original scene lighting.",
    framing: "For tops: show how fabric bunches, pulls, or gaps when seated. For bottoms: show how pants rise at the shin, how a skirt falls, and whether the waistband digs in.",
    faceGuard: "CRITICAL: The face must be identical to the input — do not alter, regenerate, or reinterpret any facial features, expression, or skin texture.",
  },
};

/**
 * Build prompt for outfit visualization
 * Preserves face, hair, skin tone, body shape
 * Only changes clothing items
 * Supports multiple poses: 'front' (default), 'angle', 'seated'
 */
export function buildVisualizationPrompt(outfit, userProfile, pose = 'front') {
  if (!VALID_POSES.includes(pose)) pose = 'front';

  const items = outfit.items
    .filter(item => item.name)
    .map(item => {
      const parts = [item.name];
      if (item.color) parts.push(`in ${item.color}`);
      if (item.category) parts.push(`(${item.category.toLowerCase()})`);
      return parts.join(' ');
    })
    .join('; ');

  if (!items) {
    throw new Error('No valid items to visualize');
  }

  const contextParts = [];
  if (userProfile?.style?.genderPreference) {
    contextParts.push(`Gender presentation: ${userProfile.style.genderPreference}.`);
  }
  const contextBlock = contextParts.length > 0
    ? `\nSubject context: ${contextParts.join(' ')}`
    : '';

  const config = POSE_CONFIGS[pose];

  const poseBlock = config.pose ? `\n\n${config.pose}` : '';
  const framingBlock = config.framing ? `\n\n${config.framing}` : '';
  const faceGuardBlock = config.faceGuard ? `\n\n${config.faceGuard}` : '';

  return `Virtual try-on edit. ${config.preservation}${poseBlock}

Replace ONLY the clothing with: ${items}.
Style direction: ${outfit.vibe || 'casual'}, photorealistic editorial look.${contextBlock}${framingBlock}

The replacement garments must drape naturally on the existing body with physically correct wrinkles, shadows, and fabric weight. Match the scene lighting on the new clothing surfaces exactly.${faceGuardBlock}`.trim();
}

const IMAGE_TIMEOUT_MS = 55_000;
const MAX_TRANSIENT_RETRIES = 2;
const RETRY_BACKOFF_BASE_MS = 500;
const MAX_429_RETRY_WAIT_MS = 15_000;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);

  const loweredName = name.toLowerCase();
  return headers[name] ?? headers[loweredName] ?? null;
}

function parseRetryAfterSeconds(value) {
  if (value == null || value === '') return null;

  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) {
    return numeric;
  }

  const retryAt = Date.parse(value);
  if (Number.isNaN(retryAt)) return null;

  const secondsUntilRetry = Math.ceil((retryAt - Date.now()) / 1000);
  return secondsUntilRetry > 0 ? secondsUntilRetry : null;
}

function buildRetryDelayMs(attempt) {
  return (RETRY_BACKOFF_BASE_MS * Math.pow(2, attempt)) + Math.floor(Math.random() * 250);
}

/**
 * Fetch with retry for transient errors (429, 5xx).
 * Shares a single AbortController so the overall timeout spans all attempts.
 * 429 retries respect the Retry-After header but are capped at MAX_429_RETRY_WAIT_MS
 * and skipped when insufficient time remains before the deadline.
 */
async function fetchWithRetry(url, options, signal, context = {}, deadline = Infinity) {
  let lastError;
  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
    const startedAt = Date.now();
    try {
      const response = await fetch(url, { ...options, signal });
      const requestId = getHeader(response.headers, 'x-request-id');
      const retryAfter = parseRetryAfterSeconds(getHeader(response.headers, 'retry-after'));
      const elapsedMs = Date.now() - startedAt;
      if (response.ok) {
        console.log('[fetchWithRetry] Gemini image edit completed', {
          pose: context.pose,
          attempt: attempt + 1,
          elapsedMs,
          status: response.status,
          retryAfter,
          requestId,
        });
        return response;
      }

      const errBody = await response.json().catch(() => ({}));
      const errMsg = errBody.error?.message || `Gemini API returned ${response.status}`;
      const err = new Error(errMsg);
      err.status = response.status;
      err.code = errBody.error?.code;
      err.retryAfter = retryAfter;
      err.requestId = requestId;

      console.error('[fetchWithRetry] Gemini image edit failed', {
        pose: context.pose,
        attempt: attempt + 1,
        elapsedMs,
        status: response.status,
        retryAfter,
        requestId,
      });

      if (response.status === 429 && attempt < MAX_TRANSIENT_RETRIES) {
        const retryWaitMs = retryAfter != null
          ? Math.min(retryAfter * 1000, MAX_429_RETRY_WAIT_MS)
          : buildRetryDelayMs(attempt);
        const remainingMs = deadline - Date.now();

        if (retryWaitMs + 5000 < remainingMs) {
          console.log('[fetchWithRetry] Retrying after 429 rate limit', {
            pose: context.pose,
            attempt: attempt + 1,
            delayMs: retryWaitMs,
            retryAfter,
            requestId,
            remainingMs,
          });
          await sleep(retryWaitMs);
          lastError = err;
          continue;
        }
        console.log('[fetchWithRetry] 429 received but not enough time to retry', {
          pose: context.pose,
          attempt: attempt + 1,
          retryWaitMs,
          remainingMs,
          requestId,
        });
      }

      if (response.status >= 500 && attempt < MAX_TRANSIENT_RETRIES) {
        const delay = buildRetryDelayMs(attempt);
        console.log('[fetchWithRetry] Retrying transient Gemini failure', {
          pose: context.pose,
          attempt: attempt + 1,
          delayMs: delay,
          status: response.status,
          requestId,
        });
        await sleep(delay);
        lastError = err;
        continue;
      }
      throw err;
    } catch (error) {
      if (error.name === 'AbortError') throw error;

      const elapsedMs = Date.now() - startedAt;
      if (!error.status) {
        console.error('[fetchWithRetry] Network error talking to Gemini', {
          pose: context.pose,
          attempt: attempt + 1,
          elapsedMs,
          status: null,
          retryAfter: null,
          requestId: null,
        });
      }

      if (!error.status && attempt < MAX_TRANSIENT_RETRIES) {
        const delay = buildRetryDelayMs(attempt);
        console.log('[fetchWithRetry] Retrying transient network failure', {
          pose: context.pose,
          attempt: attempt + 1,
          delayMs: delay,
        });
        await sleep(delay);
        lastError = error;
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

/**
 * Generate outfit visualization using Gemini image editing
 */
async function generateOutfitVisualization({ referencePhotoUrl, outfit, userProfile, pose = 'front' }) {
  const prompt = buildVisualizationPrompt(outfit, userProfile, pose);

  console.log('[generateOutfitVisualization] Starting visualization request', {
    pose,
    promptLength: prompt.length,
  });

  const controller = new AbortController();
  const deadline = Date.now() + IMAGE_TIMEOUT_MS;
  const timeoutId = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS);

  try {
    // Call Gemini image editing with the reference photo as inline input
    const geminiBody = await buildGeminiImageRequestBody({
      prompt,
      imageUrls: [referencePhotoUrl],
      signal: controller.signal,
    });
    const apiResponse = await fetchWithRetry(GEMINI_GENERATE_CONTENT_URL, {
      method: 'POST',
      headers: {
        'x-goog-api-key': getGeminiApiKey(),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(geminiBody)
    }, controller.signal, { pose }, deadline);

    // Fetch succeeded — clear the abort timeout so body parsing + blob upload
    // aren't killed if the API call took most of the 50s budget
    clearTimeout(timeoutId);

    const response = await apiResponse.json();

    const generatedImageBuffer = parseGeminiImageResponse(response);

    // Upload to Vercel Blob
    const blob = await put(
      `${VISUALIZATION_BLOB_PREFIX}/${randomUUID()}.png`,
      generatedImageBuffer,
      {
        access: 'public',
        token: process.env.runway_READ_WRITE_TOKEN,
        contentType: 'image/png'
      }
    );

    console.log('[generateOutfitVisualization] Successfully generated and uploaded', {
      pose,
      blobUrl: blob.url,
    });

    return blob.url;
  } catch (error) {
    console.error('[generateOutfitVisualization] Failed to generate visualization', {
      pose,
      message: error.message,
      status: error.status ?? null,
      code: error.code ?? null,
      retryAfter: error.retryAfter ?? null,
      requestId: error.requestId ?? null,
      type: error.type ?? null,
    });

    if (error.name === 'AbortError') {
      const timeoutErr = new Error('Gemini API request timed out');
      timeoutErr.status = 504;
      timeoutErr.code = 'timeout';
      throw timeoutErr;
    }

    // Re-throw with more context
    if (error.status === 429 || error.code === 'rate_limit_exceeded' || error.code === 'rate_limit') {
      const rateLimitError = new Error('Rate limit exceeded');
      rateLimitError.status = 429;
      rateLimitError.code = 'rate_limit';
      rateLimitError.retryAfter = error.retryAfter;
      rateLimitError.requestId = error.requestId;
      throw rateLimitError;
    }

    if (error.status === 401 || error.code === 'invalid_api_key') {
      const authError = new Error('Invalid Gemini API key');
      authError.status = 401;
      authError.code = 'invalid_api_key';
      throw authError;
    }

    // Add more context to the error
    const enhancedError = new Error(error.message || 'Failed to generate visualization');
    enhancedError.status = error.status;
    enhancedError.code = error.code;
    enhancedError.retryAfter = error.retryAfter;
    enhancedError.requestId = error.requestId;
    throw enhancedError;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * API handler for outfit visualization generation
 */
export default async function handler(req, res) {
  // Only allow POST requests
  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'method_not_allowed',
      message: 'Method not allowed'
    });
  }

  const user = await verifyAuth(req, res);
  if (!user) return;

  try {
    const { referencePhotoUrl, outfit, userProfile, pose } = req.body;
    const validatedPose = VALID_POSES.includes(pose) ? pose : 'front';

    // Validation
    if (!referencePhotoUrl) {
      return res.status(400).json({
        success: false,
        error: 'missing_reference_photo',
        message: 'referencePhotoUrl is required'
      });
    }

    if (!outfit || !outfit.items || !Array.isArray(outfit.items) || outfit.items.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'invalid_outfit',
        message: 'outfit with items array is required'
      });
    }

    // Validate reference photo is accessible before expensive OpenAI call
    try {
      const headResponse = await fetch(referencePhotoUrl, { method: 'HEAD' });
      if (!headResponse.ok) {
        return res.status(400).json({
          success: false,
          error: 'reference_photo_inaccessible',
          message: 'We can\'t find your photo anymore. Please re-upload it in your profile.'
        });
      }
    } catch {
      return res.status(400).json({
        success: false,
        error: 'reference_photo_inaccessible',
        message: 'We had trouble loading your photo. Please try re-uploading it.'
      });
    }

    const imageUrl = await generateOutfitVisualization({
      referencePhotoUrl,
      outfit,
      userProfile,
      pose: validatedPose
    });

    // Return success response
    return res.status(200).json({
      success: true,
      imageUrl,
      generatedAt: new Date().toISOString(),
      cached: false
    });
  } catch (error) {
    console.error('[/api/generate-outfit-visualization] Error:', error);
    console.error('[/api/generate-outfit-visualization] Stack:', error.stack);

    // Handle specific error types
    if (error.status === 504 || error.code === 'timeout') {
      return res.status(504).json({
        success: false,
        error: 'timeout',
        message: 'This is taking longer than usual. Please try again.'
      });
    }

    if (error.status === 429 || error.code === 'rate_limit') {
      return res.status(429).json({
        success: false,
        error: 'rate_limit',
        message: 'We\'re a little busy right now. Please try again in a moment.',
        retryAfter: error.retryAfter || 30
      });
    }

    if (error.status === 401 || error.code === 'invalid_api_key') {
      return res.status(500).json({
        success: false,
        error: 'configuration_error',
        message: 'Something went wrong on our end. Please try again later.'
      });
    }

    // Always surface the real error message so we can debug
    return res.status(500).json({
      success: false,
      error: 'api_error',
      message: 'Something went wrong. Please try again.'
    });
  }
}
