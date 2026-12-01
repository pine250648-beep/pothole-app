// supabase functions deploy analyze-pothole
// supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
const H = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const J = { ...H, 'content-type': 'application/json' };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: H });
  if (req.method !== 'POST') return new Response(JSON.stringify({ severity: null }), { status: 405, headers: J });

  try {
    const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
    if (!apiKey) return new Response(JSON.stringify({ severity: null, error: 'missing_api_key' }), { status: 500, headers: J });

    const body = await req.json();
    const image = body?.image;
    if (typeof image !== 'string' || !image.length) {
      return new Response(JSON.stringify({ severity: null, error: 'missing_image' }), { status: 400, headers: J });
    }

    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 20,
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
            { type: 'text', text: 'ภาพนี้คือหลุมบนถนนหรือไม่ ถ้าใช่ ประเมินความรุนแรงจากขนาดและความลึกที่เห็นในภาพ ตอบคำเดียวเท่านั้น: high, medium หรือ low ถ้าไม่ใช่ภาพหลุมถนนให้ตอบ none' },
          ],
        }],
      }),
    });

    if (!r.ok) {
      return new Response(JSON.stringify({ severity: null, error: 'upstream_error' }), { status: 502, headers: J });
    }

    const data = await r.json();
    const t = data.content?.[0]?.text ?? '';
    const m = t.match(/\b(high|medium|low)\b/i);
    return new Response(JSON.stringify({ severity: m ? m[1].toLowerCase() : null }), { headers: J });
  } catch {
    return new Response(JSON.stringify({ severity: null, error: 'internal_error' }), { status: 500, headers: J });
  }
});