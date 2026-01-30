
export const config = {
  maxDuration: 60, // Allow up to 60s for generation and polling
};

export default async function handler(req: any, res: any) {
  // CORS Headers
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const apiKey = process.env.ARK_API_KEY;
    const baseUrl = process.env.ARK_BASE_URL;

    if (!apiKey || !baseUrl) {
      return res.status(500).json({ error: "Server config error: BytePlus API Key/URL missing" });
    }

    const { prompt, imageBase64, refImageBase64 } = req.body;
    
    if (!prompt || !imageBase64) {
      return res.status(400).json({ error: "Missing prompt or image" });
    }

    // 1. Prepare Payload for Seedream
    // Seedream usually works via the Ark Generations Task endpoint
    const endpoint = `${baseUrl.replace(/\/$/, '')}/contents/generations/tasks`;
    
    const contentPayload: any[] = [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: imageBase64 } } // Base64 Data URI is supported
    ];

    // If Reference Image is provided (Style Reference), add it
    if (refImageBase64) {
        contentPayload.push({ type: "image_url", image_url: { url: refImageBase64 } });
    }

    const payload = {
        model: "seedream-4-5-251128",
        content: contentPayload,
        parameters: {
            // Standard parameters for image generation
            // You might want to expose aspect_ratio or others if needed
        }
    };

    console.log(`[Seedream] Submitting task to ${endpoint}...`);

    // 2. Submit Task
    const submitRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
    });

    if (!submitRes.ok) {
        const errText = await submitRes.text();
        console.error("[Seedream] Submit Failed:", errText);
        throw new Error(`Seedream Submit Failed: ${submitRes.status} ${errText}`);
    }

    const submitData = await submitRes.json();
    const taskId = submitData.id || submitData.Result?.id;

    if (!taskId) {
        throw new Error("No Task ID received from Seedream");
    }

    console.log(`[Seedream] Task ID: ${taskId}. Polling...`);

    // 3. Poll for Result
    const pollEndpoint = `${endpoint}/${taskId}`;
    let resultUrl = null;
    let attempts = 0;
    const maxAttempts = 20; // 20 * 2s = 40s max wait

    while (!resultUrl && attempts < maxAttempts) {
        await new Promise(r => setTimeout(r, 2000)); // Wait 2s
        attempts++;

        const statusRes = await fetch(pollEndpoint, {
            headers: { 'Authorization': `Bearer ${apiKey}` }
        });

        if (statusRes.ok) {
            const statusData = await statusRes.json();
            const resultObj = statusData.Result || statusData.data || statusData;
            const status = (resultObj.status || 'processing').toLowerCase();

            if (status === 'succeeded' || status === 'success') {
                resultUrl = resultObj.content?.image_url || resultObj.output?.image_url || resultObj.image_url;
                if (!resultUrl && resultObj.content?.url) resultUrl = resultObj.content.url;
            } else if (status === 'failed' || status === 'error' || status === 'canceled') {
                throw new Error(`Seedream Task Failed: ${JSON.stringify(resultObj.error || 'Unknown Error')}`);
            }
        }
    }

    if (!resultUrl) {
        throw new Error("Seedream Timeout: Result not ready in time.");
    }

    console.log("[Seedream] Success. Fetching result image...");

    // 4. Download Image and Convert to Base64
    // The client expects a Base64 string to display immediately
    const imgRes = await fetch(resultUrl);
    const imgBuffer = await imgRes.arrayBuffer();
    const base64Output = Buffer.from(imgBuffer).toString('base64');
    
    return res.status(200).json({ 
      imageBase64: `data:image/png;base64,${base64Output}` 
    });

  } catch (error: any) {
    console.error("Seedream API Error:", error);
    return res.status(500).json({ 
      error: error.message || "Seedream Generation Failed" 
    });
  }
}
