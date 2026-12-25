// Screenshot OCR Engine (Tesseract.js local + optional Gemini/OpenAI Vision) & Brazilian Address Parser

const STREET_PREFIX_RE = /\b(rua|r\.|avenida|av\.|alameda|al\.|travessa|tv\.|praça|praca|pç\.|pc\.|estrada|estr\.|rodovia|rod\.|largo|viaduto|viela|calle|carrera)\b/i;
const CEP_RE = /\b(\d{5})[-\s]?(\d{3})\b/g;

// Common UI noise from delivery apps to skip
const NOISE_LINE_RE = /^(r\$\s*\d|total|subtotal|taxa|gorjeta|pedido\s*#?\d*$|entregar|entregue|retirar|retirada|aceitar|recusar|iniciar|cheguei|finalizar|detalhes|cliente|telefone|ligar|mensagem|chat|ajuda|mapa|waze|google|km|min|\d{1,2}:\d{2}(\s*(am|pm))?$|\d+%$|4g|5g|lte|wi-?fi|ok$|voltar$|próximo$|proximo$)/i;

// Preprocess screenshot image on canvas to boost OCR legibility
export async function preprocessImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const maxWidth = 1800;
        const scale = img.width < 900 ? 1.8 : Math.min(1.3, maxWidth / img.width);
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        const imgData = ctx.getImageData(0, 0, w, h);
        const d = imgData.data;

        // Detect dark mode screenshot by sampling average luminance
        let lumSum = 0;
        let samples = 0;
        for (let i = 0; i < d.length; i += 40) {
          lumSum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          samples++;
        }
        const isDarkBg = samples > 0 && lumSum / samples < 115;

        // Grayscale + contrast boost (+ invert if dark UI screenshot)
        for (let i = 0; i < d.length; i += 4) {
          let gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          if (isDarkBg) gray = 255 - gray;
          // Stretch contrast around midpoint
          gray = (gray - 128) * 1.45 + 128;
          gray = Math.max(0, Math.min(255, gray));
          d[i] = d[i + 1] = d[i + 2] = gray;
        }
        ctx.putImageData(imgData, 0, 0);

        URL.revokeObjectURL(url);
        resolve(canvas);
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const base64 = res.includes(',') ? res.split(',')[1] : res;
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export async function fileToThumbUrl(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
}

// Extract addresses from an image using selected engine
export async function extractAddressesFromImage(file, settings, onProgress = () => {}) {
  const provider = settings?.ocrProvider || 'tesseract';

  if (provider === 'gemini' && settings?.geminiKey) {
    return extractWithGeminiVision(file, settings.geminiKey, settings.defaultCity, onProgress);
  }
  if (provider === 'openai' && settings?.openaiKey) {
    return extractWithOpenAIVision(file, settings.openaiKey, settings.defaultCity, onProgress);
  }

  // Fallback to free local Tesseract.js OCR
  return extractWithTesseract(file, onProgress);
}

async function extractWithTesseract(file, onProgress) {
  if (!window.Tesseract) {
    throw new Error('Tesseract.js no cargó. Verifica tu conexión a internet o agrega una clave de Visión IA en Ajustes.');
  }
  onProgress({ label: 'Optimizando contraste de imagen...', pct: 8 });
  const canvas = await preprocessImage(file);

  onProgress({ label: 'Iniciando OCR local (por + spa)...', pct: 18 });
  const worker = await window.Tesseract.createWorker('por+spa', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text') {
        const pct = Math.round(25 + (m.progress || 0) * 70);
        onProgress({ label: 'Leyendo direcciones en captura...', pct });
      } else if (m.status === 'loading language traineddata') {
        onProgress({ label: 'Descargando modelo de idioma...', pct: 22 });
      }
    }
  });

  try {
    const result = await worker.recognize(canvas);
    const rawText = result?.data?.text || '';
    const candidates = parseBrazilianAddresses(rawText);
    onProgress({ label: 'Lectura completada', pct: 100 });
    return { engine: 'Tesseract.js (por+spa)', rawText, candidates };
  } finally {
    await worker.terminate();
  }
}

async function extractWithGeminiVision(file, apiKey, defaultCity, onProgress) {
  onProgress({ label: 'Enviando imagen a Gemini Vision...', pct: 30 });
  const base64 = await fileToBase64(file);
  const mimeType = file.type || 'image/jpeg';
  const prompt = `Extrae TODAS las direcciones postales de entrega visibles en esta captura de pantalla de una app de entregas (Brasil u otro país).
Ignora precios, botones, horas, teléfonos y nombres de restaurantes salvo que sean parte de la dirección.
Ciudad de referencia si falta en la imagen: ${defaultCity || 'São Paulo, SP'}.
Devuelve ÚNICAMENTE un JSON válido con el formato:
{"addresses": ["Rua Ejemplo, 123 - Bairro, Cidade - SP, 01234-567"], "rawText": "texto relevante leído"}`;

  const resp = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mimeType, data: base64 } }
            ]
          }
        ],
        generationConfig: { response_mime_type: 'application/json' }
      })
    }
  );
  if (!resp.ok) {
    throw new Error(`Gemini Vision respondió HTTP ${resp.status}. Revisa tu clave API.`);
  }
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  const parsed = JSON.parse(text);
  const candidates = Array.isArray(parsed.addresses)
    ? parsed.addresses.map((a) => cleanAddressString(a)).filter(Boolean)
    : [];
  onProgress({ label: 'Lectura completada', pct: 100 });
  return { engine: 'Gemini Vision IA', rawText: parsed.rawText || candidates.join('\n'), candidates };
}

async function extractWithOpenAIVision(file, apiKey, defaultCity, onProgress) {
  onProgress({ label: 'Enviando imagen a OpenAI Vision...', pct: 30 });
  const base64 = await fileToBase64(file);
  const mimeType = file.type || 'image/jpeg';

  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `Extract all delivery street addresses visible in this screenshot (Brazil format preferred: Rua/Av/Al + number + bairro + city + CEP). Ignore prices, times, buttons, order IDs. Default city hint: ${defaultCity || 'São Paulo, SP'}. Return JSON: {"addresses": ["..."], "rawText": "..."}`
            },
            {
              type: 'image_url',
              image_url: { url: `data:${mimeType};base64,${base64}` }
            }
          ]
        }
      ]
    })
  });
  if (!resp.ok) {
    throw new Error(`OpenAI Vision respondió HTTP ${resp.status}. Revisa tu clave API.`);
  }
  const data = await resp.json();
  const text = data?.choices?.[0]?.message?.content || '{}';
  const parsed = JSON.parse(text);
  const candidates = Array.isArray(parsed.addresses)
    ? parsed.addresses.map((a) => cleanAddressString(a)).filter(Boolean)
    : [];
  onProgress({ label: 'Lectura completada', pct: 100 });
  return { engine: 'OpenAI Vision IA', rawText: parsed.rawText || candidates.join('\n'), candidates };
}

export function cleanAddressString(str) {
  return String(str || '')
    .replace(/[|•·▪►▸◆◇]+/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[,.\-:\s]+|[,.\-:\s]+$/g, '')
    .replace(/,\s*,+/g, ', ')
    .trim();
}

export function extractCep(text) {
  const m = String(text || '').match(/\b(\d{5})[-\s]?(\d{3})\b/);
  return m ? `${m[1]}-${m[2]}` : null;
}

// Parse messy multi-line OCR text into candidate Brazilian delivery addresses
export function parseBrazilianAddresses(rawText) {
  if (!rawText) return [];

  const rawLines = rawText
    .split(/\r?\n/)
    .map((l) => cleanAddressString(l))
    .filter((l) => l.length >= 6 && !NOISE_LINE_RE.test(l));

  const results = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const hasPrefix = STREET_PREFIX_RE.test(line);
    const hasCep = /\b\d{5}[-\s]?\d{3}\b/.test(line);
    const hasNumberComma = /,\s*\d{1,5}\b/.test(line) || /\bn[ºo°.]?\s*\d{1,5}\b/i.test(line);

    if (hasPrefix || hasCep) {
      let combined = line;
      // Often screenshots put Bairro / City / CEP on the very next line
      const next = rawLines[i + 1];
      if (next && !STREET_PREFIX_RE.test(next) && !NOISE_LINE_RE.test(next)) {
        const nextLooksLikeLocation =
          /\b\d{5}[-\s]?\d{3}\b/.test(next) ||
          /-\s*[A-Z]{2}\b/.test(next) ||
          /\b(são paulo|sao paulo|sp|rio|rj|bh|mg|curitiba|pr|porto alegre|rs|brasília|brasilia|df|salvador|ba|recife|pe|fortaleza|ce|campinas|guarulhos|osasco|santos|jardim|vila|parque|centro|bela vista|pinheiros|moema|itaim|consolação|tatuapé|santana)\b/i.test(next) ||
          next.length < 48;
        if (nextLooksLikeLocation && !/\d{1,2}:\d{2}/.test(next) && !/r\$/i.test(next)) {
          combined = `${combined} - ${next}`;
          i++;
        }
      }
      // If a CEP alone was detected, keep it so ViaCEP can resolve the exact street!
      if (combined.length >= 8 || hasCep) {
        results.push(cleanAddressString(combined));
      }
    } else if (hasNumberComma && line.length >= 12 && !/r\$/i.test(line)) {
      results.push(cleanAddressString(line));
    }
  }

  // Deduplicate case-insensitively
  const seen = new Set();
  const deduped = [];
  for (const addr of results) {
    const key = addr.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (key.length < 6 || seen.has(key)) continue;
    seen.add(key);
    deduped.push(addr);
  }
  return deduped;
}

// Enrich a Brazilian CEP via public ViaCEP API (no key needed, fast!)
export async function lookupViaCep(cep) {
  const digits = String(cep || '').replace(/\D/g, '');
  if (digits.length !== 8) return null;
  try {
    const resp = await fetch(`https://viacep.com.br/ws/${digits}/json/`);
    if (!resp.ok) return null;
    const data = await resp.json();
    if (data.erro) return null;
    return {
      cep: `${digits.slice(0, 5)}-${digits.slice(5)}`,
      street: data.logradouro || '',
      neighborhood: data.bairro || '',
      city: data.localidade || '',
      state: data.uf || ''
    };
  } catch {
    return null;
  }
}
