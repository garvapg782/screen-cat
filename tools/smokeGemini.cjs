/**
 * Exercises the Gemini client against a local stub server, so the request shape
 * and every error path are verified without a real API key or network access.
 *
 * Run with: npm run smoke
 */
const http = require('node:http');
const path = require('node:path');

const results = [];
let failures = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failures++;
}

function equal(name, actual, expected) {
  const ok = actual === expected;
  check(name, ok, ok ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const MODEL_LIST = {
  models: [
    { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.1-flash-lite', displayName: 'Gemini 3.1 Flash-Lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.1-flash-image', displayName: 'Flash Image', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-embedding', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/text-bison', displayName: 'Legacy', supportedGenerationMethods: ['generateContent'] },
  ],
};

function verdictResponse(payload) {
  return { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] };
}

/** Per-test behaviour, swapped between requests. */
let handler = () => ({ status: 200, body: {} });
const seen = [];

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => (raw += chunk));
  req.on('end', () => {
    const record = {
      url: req.url,
      method: req.method,
      apiKey: req.headers['x-goog-api-key'],
      body: raw ? JSON.parse(raw) : null,
    };
    seen.push(record);
    const { status, body } = handler(record);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
});

server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  process.env.SCREEN_CAT_API_ROOT = `http://127.0.0.1:${port}/v1beta`;

  const gemini = require(path.join(__dirname, '..', 'dist', 'main', 'ai', 'geminiClient.js'));
  const jpeg = Buffer.from('fake-jpeg-bytes');

  // ------------------------------------------------------------------- listModels
  handler = () => ({ status: 200, body: MODEL_LIST });
  const models = await gemini.listModels('test-key');
  const ids = models.map((m) => m.id);

  equal('the key travels in the header, not the query string', seen[0].apiKey, 'test-key');
  check('the key is not in the URL', !seen[0].url.includes('test-key'), seen[0].url);
  check('image and embedding models are filtered out',
    !ids.some((id) => /image|embedding/.test(id)), ids.join(','));
  check('non-gemini models are filtered out', !ids.includes('text-bison'), ids.join(','));
  equal('flash-lite is offered first', ids[0], 'gemini-3.1-flash-lite');
  check('pro is ranked last', ids[ids.length - 1] === 'gemini-2.5-pro', ids.join(','));

  // ------------------------------------------------------------- happy path review
  seen.length = 0;
  handler = () => ({
    status: 200,
    body: verdictResponse({
      found_issue: true,
      confidence: 0.88,
      language: 'python',
      one_liner: 'The loop runs one past the end of the list',
      explanation: 'range(len(items) + 1) walks off the end.',
      suggested_fix: 'for i in range(len(items)):',
    }),
  });

  const { verdict, usedModel } = await gemini.reviewScreenshot('k', 'gemini-3.1-flash-lite', jpeg);
  const request = seen[0];

  equal('it posts to the configured model', request.url, '/v1beta/models/gemini-3.1-flash-lite:generateContent');
  equal('it posts', request.method, 'POST');
  const parts = request.body.contents[0].parts;
  const imagePart = parts.find((p) => p.inline_data);
  check('the screenshot is sent inline as jpeg',
    imagePart?.inline_data?.mime_type === 'image/jpeg', JSON.stringify(imagePart?.inline_data?.mime_type));
  equal('the image is base64 encoded',
    Buffer.from(imagePart.inline_data.data, 'base64').toString(), 'fake-jpeg-bytes');
  check('a system instruction is included',
    /stay quiet/i.test(request.body.systemInstruction.parts[0].text));
  equal('json output is requested', request.body.generationConfig.responseMimeType, 'application/json');
  check('a response schema is attached',
    request.body.generationConfig.responseSchema.required.includes('found_issue'));

  equal('the verdict is parsed', verdict.foundIssue, true);
  equal('confidence is parsed', verdict.confidence, 0.88);
  equal('the one-liner is parsed', verdict.oneLiner, 'The loop runs one past the end of the list');
  equal('the fix is parsed', verdict.suggestedFix, 'for i in range(len(items)):');
  equal('the model used is reported', usedModel, 'gemini-3.1-flash-lite');

  // ------------------------------------------------------------------ quiet verdict
  handler = () => ({ status: 200, body: verdictResponse({ found_issue: false, confidence: 0.1, one_liner: '' }) });
  const quiet = await gemini.reviewScreenshot('k', 'gemini-3.1-flash-lite', jpeg);
  equal('a clean screen yields no issue', quiet.verdict.foundIssue, false);

  // ------------------------------------------------------------- truncated output
  handler = () => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: '{"found_issue": tr' }] } }] } });
  const truncated = await gemini.reviewScreenshot('k', 'gemini-3.1-flash-lite', jpeg);
  equal('truncated json is treated as silence, not an error', truncated.verdict, null);

  // ------------------------------------------------------------------ model fallback
  seen.length = 0;
  handler = (req) =>
    req.url.includes('retired-model')
      ? { status: 404, body: { error: { code: 404, message: 'model not found' } } }
      : { status: 200, body: verdictResponse({ found_issue: false, confidence: 0, one_liner: '' }) };
  const fallback = await gemini.reviewScreenshot('k', 'retired-model', jpeg);
  check('a retired model falls through to the next one',
    fallback.usedModel === 'gemini-3.1-flash-lite' && seen.length === 2,
    `${fallback.usedModel} after ${seen.length} attempts`);

  // ---------------------------------------------------------------------- errors
  const expectError = async (name, response, matcher) => {
    handler = () => response;
    try {
      await gemini.reviewScreenshot('k', 'gemini-3.1-flash-lite', jpeg);
      check(name, false, 'no error was thrown');
      return null;
    } catch (error) {
      check(name, matcher(error), `${error.constructor.name}: ${error.message}`);
      return error;
    }
  };

  await expectError(
    'a bad key raises InvalidKeyError',
    { status: 400, body: { error: { message: 'API key not valid. Please pass a valid API key.' } } },
    (e) => e instanceof gemini.InvalidKeyError,
  );

  await expectError(
    'a 403 raises InvalidKeyError',
    { status: 403, body: { error: { message: 'permission denied' } } },
    (e) => e instanceof gemini.InvalidKeyError,
  );

  const rateLimited = await expectError(
    'a 429 raises RateLimitError',
    {
      status: 429,
      body: {
        error: {
          code: 429,
          message: 'Resource exhausted',
          details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '24s' }],
        },
      },
    },
    (e) => e instanceof gemini.RateLimitError,
  );
  equal('the retry delay is parsed from the error details', rateLimited?.retryAfterMs, 24_000);

  await expectError(
    'a 500 raises TransientError',
    { status: 503, body: { error: { message: 'overloaded' } } },
    (e) => e instanceof gemini.TransientError,
  );

  console.log('');
  for (const { name, ok, detail } of results) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `\n        ${detail}` : ''}`);
  }
  console.log(`\n${results.length - failures}/${results.length} checks passed`);

  // Set the code and let the loop drain. Calling process.exit() here races the
  // keep-alive sockets fetch left open and trips a libuv assertion.
  process.exitCode = failures === 0 ? 0 : 1;
  server.closeAllConnections();
  server.close();
});
